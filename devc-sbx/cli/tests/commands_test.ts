// The commands over a fake runner (no Docker, no gh) and a temp home.

import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertRejects,
  assertStringIncludes,
} from '@std/assert';
import {
  audit,
  down,
  exec,
  init,
  reload,
  rm,
  status,
  unpushedLines,
  up,
} from '../commands.ts';
import { proxySourceHash } from '../proxy_image.ts';
import { SandboxError } from '../errors.ts';
import { policyProblems } from '../policy.ts';
import { sandboxId } from '../resources.ts';
import { statePaths } from '../paths.ts';
import { parseConfig } from '../config.ts';
import { parseUserDevcontainer } from '../user_devcontainer.ts';
import {
  type Call,
  FAKE_PEM,
  fakeDeps,
  FakeDevcontainer,
  FakeRunner,
  git as gitIn,
  makeRepo,
  starts,
  withTemp,
} from './helpers.ts';

const TOKEN = 'ghp_REALTOKENrealtoken0123456789';

/** Host layout, so most tests see host paths; the default target is tested on its own. */
const CONFIG = `{
  // a comment
  "git": { "email": "cfg@example.com" },
  "workspace": { "target": "host" },
  "services": { "github": { "repos": { "o/r": { "push": [{ "branch": "*" }] } } } }
}`;

/** A runner answering like a healthy host with no sandbox yet. */
function healthyRunner(): FakeRunner {
  return new FakeRunner()
    .on(starts('gh', 'auth', 'token'), { stdout: TOKEN + '\n' })
    .on(
      (c) =>
        c.cmd === 'docker' && c.args[1] === 'inspect' &&
        c.args.some((a) => a.includes('.IPAM.Config')),
      { stdout: '172.20.0.0/16 \n' },
    )
    .on(starts('docker', 'network', 'inspect'), { code: 1 })
    .on((c) => c.cmd === 'docker' && c.args.includes('ca-cert'), {
      stdout: FAKE_PEM,
    })
    .on((c) => c.cmd === 'git' && c.args.includes('user.name'), {
      stdout: 'Host Name\n',
    })
    .on((c) => c.cmd === 'git' && c.args.includes('user.email'), {
      stdout: 'host@example.com\n',
    });
}

async function setup(
  t: string,
  config = CONFIG,
): Promise<{ home: string; folder: string }> {
  const home = `${t}/home`;
  await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
  await Deno.writeTextFile(`${home}/.config/devc-sbx/config.jsonc`, config);
  const folder = `${t}/work`;
  await makeRepo(`${folder}/app`);
  return { home, folder };
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(dir)) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory) out.push(...await filesUnder(p));
    else out.push(p);
  }
  return out;
}

function argsOf(calls: Call[]): string[] {
  assertEquals(calls.length, 1, JSON.stringify(calls));
  return calls[0].args;
}

Deno.test('up: policy, credential, proxy, network, sandbox; the token only in secrets/', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner();
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    assertEquals(await up(deps, folder), 0);

    const id = await sandboxId(folder);
    const paths = statePaths(home, id);

    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policyProblems(policy), []);
    assertEquals(policy.github.repos['o/r'].push[0].branch, '*');
    assertEquals((await Deno.stat(paths.policy)).mode! & 0o777, 0o644);
    assertEquals(await Deno.readTextFile(paths.token), TOKEN + '\n');
    assertEquals((await Deno.stat(paths.token)).mode! & 0o777, 0o600);
    assertEquals((await Deno.stat(paths.secretsDir)).mode! & 0o777, 0o700);

    // The real token is in the credential file and nowhere else on disk or on any command line.
    for (const file of await filesUnder(paths.dir)) {
      if (file === paths.token) continue;
      assertEquals(
        (await Deno.readTextFile(file)).includes(TOKEN),
        false,
        file,
      );
    }
    for (const c of runner.calls) {
      assertEquals(c.args.join(' ').includes(TOKEN), false, c.args.join(' '));
    }
    for (const a of dc.calls) {
      assertEquals(a.join(' ').includes(TOKEN), false);
    }

    assertEquals(
      argsOf(runner.find('docker', 'network', 'create')),
      [
        'network',
        'create',
        '--internal',
        '--label',
        `devc-sbx.id=${id}`,
        `devc-sbx-${id}-int`,
      ],
    );
    assertEquals(
      runner.find('docker', 'volume', 'create').map((c) => c.args.at(-1)),
      // Bind mode: the proxy's cache only; no clones or workspace volume.
      ['devc-sbx-proxy-cache'],
    );
    const proxyRun = argsOf(runner.find('docker', 'run', '-d'));
    assertEquals(proxyRun.slice(0, 4), [
      'run',
      '-d',
      '--name',
      `devc-sbx-${id}-proxy`,
    ]);
    for (
      const want of [
        `devc-sbx.id=${id}`,
        'devc-sbx.role=proxy',
        `devc-sbx.folder=${folder}`,
        'devc-sbx.profile=default',
        `devc-sbx-${id}-int`,
        'devc-sbx-proxy',
        'devc-sbx-proxy-cache:/var/lib/devc-sbx',
        `type=bind,source=${paths.policy},target=/etc/devc-sbx/policy.json,readonly`,
        `type=bind,source=${paths.secretsDir},target=/run/devc-sbx,readonly`,
        '/run/devc-sbx/github-token',
      ]
    ) {
      assert(proxyRun.includes(want), `proxy run lacks ${want}`);
    }
    // Docker Desktop (darwin here): the default user, no chown run.
    assertEquals(proxyRun.includes('--user'), false);
    assertEquals(
      argsOf(runner.find('docker', 'network', 'connect')),
      ['network', 'connect', 'bridge', `devc-sbx-${id}-proxy`],
    );
    // The proxy listens only on its address in the internal network's subnet, not on the
    // default bridge it joins for internet access.
    assertEquals(
      proxyRun.slice(
        proxyRun.indexOf('--listen'),
        proxyRun.indexOf('--listen') + 4,
      ),
      ['--listen', ':3128', '--listen-net', '172.20.0.0/16'],
    );

    // The sandbox: devcontainer up with its own id labels and the merged config.
    assertEquals(dc.calls.length, 2);
    assertEquals(dc.calls[0], [
      'read-configuration',
      '--workspace-folder',
      folder,
      '--config',
      paths.devcontainerJson,
      '--include-merged-configuration',
      '--include-features-configuration',
      '--id-label',
      `devc-sbx.id=${id}`,
      '--id-label',
      'devc-sbx.role=sandbox',
    ]);
    assertEquals(dc.calls[1], [
      'up',
      '--workspace-folder',
      folder,
      '--no-lockfile',
      '--remove-existing-container',
      '--id-label',
      `devc-sbx.id=${id}`,
      '--id-label',
      'devc-sbx.role=sandbox',
      '--config',
      paths.devcontainerJson,
    ]);
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(merged.containerEnv.GH_TOKEN, policy.placeholder);
    assertEquals(merged.containerEnv.DEVC_SBX_TOKEN, policy.placeholder);
    assert(merged.runArgs.includes(`--network=devc-sbx-${id}-int`));
    assertEquals(
      await Deno.readTextFile(`${paths.devcontainerDir}/ca.crt`),
      FAKE_PEM,
    );
    assertEquals(await Deno.readTextFile(paths.caCert), FAKE_PEM);

    // Identity: the config's email, the host's name.
    const gitconfig = await Deno.readTextFile(paths.gitconfig);
    assertStringIncludes(gitconfig, 'name = "Host Name"');
    assertStringIncludes(gitconfig, 'email = "cfg@example.com"');
    // Host git ran only from devc-sbx's own cache dir, never in the folder.
    for (const c of runner.calls.filter((c) => c.cmd === 'git')) {
      assertEquals(c.args.slice(0, 2), ['-C', `${home}/.cache/devc-sbx`]);
    }

    const snap = JSON.parse(await Deno.readTextFile(paths.audit));
    assertEquals(snap.folder, folder);
    assertEquals(snap.entries[0].path, `${folder}/app/.git`);
    const conn = JSON.parse(await Deno.readTextFile(paths.connection));
    assertEquals(conn.remoteUser, 'vscode');
  });
});

Deno.test('up: the proxy listens on every subnet of the internal network, and refuses a network with none', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const ipam = (stdout: string) => ({
      match: (c: Call) =>
        c.cmd === 'docker' && c.args.some((a) => a.includes('.IPAM.Config')),
      answer: { stdout },
    });
    const runner = healthyRunner();
    runner.rules.unshift(ipam('172.20.0.0/16 fd00:1::/64 \n'));
    assertEquals(await up(fakeDeps(home, runner), folder), 0);
    const proxyRun = argsOf(runner.find('docker', 'run', '-d'));
    assertEquals(
      proxyRun[proxyRun.indexOf('--listen-net') + 1],
      '172.20.0.0/16,fd00:1::/64',
    );

    const none = healthyRunner();
    none.rules.unshift(ipam('\n'));
    const err = await assertRejects(
      () => up(fakeDeps(`${t}/home`, none), `${t}/work`),
      SandboxError,
    );
    assertStringIncludes(err.message, 'has no subnet');
    assertEquals(none.find('docker', 'run', '-d').length, 0);
  });
});

Deno.test('up on Linux (not Docker Desktop) runs the proxy as the host user', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner().on(starts('docker', 'info'), {
      stdout: 'Ubuntu 24.04 LTS\n',
    });
    const deps = {
      ...fakeDeps(home, runner),
      platform: 'linux',
      uid: 1000,
      gid: 1000,
    };
    assertEquals(await up(deps, folder), 0);
    const chown = runner.calls.filter((c) => c.args.includes('chown'));
    assertEquals(chown.length, 1);
    assert(chown[0].args.includes('1000:1000'));
    assert(argsOf(runner.find('docker', 'run', '-d')).includes('1000:1000'));
  });
});

Deno.test('up builds the proxy image from the checkout when it is missing', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner().on(starts('docker', 'image', 'inspect'), {
      code: 1,
    });
    const deps = fakeDeps(home, runner);
    await Deno.mkdir(deps.proxySource);
    await Deno.writeTextFile(`${deps.proxySource}/Dockerfile`, 'FROM x\n');
    assertEquals(await up(deps, folder), 0);
    assertEquals(argsOf(runner.find('docker', 'build')), [
      'build',
      '-t',
      'devc-sbx-proxy:dev',
      '--label',
      `devc-sbx.source=${await proxySourceHash(deps.proxySource)}`,
      deps.proxySource,
    ]);
    assertStringIncludes(deps.lines.join('\n'), '(first run only)');
  });
});

Deno.test('up rebuilds the proxy image when its source label differs or is absent', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    for (const label of ['', 'stale', '<no value>']) {
      const runner = healthyRunner().on(starts('docker', 'image', 'inspect'), {
        stdout: label + '\n',
      });
      const deps = fakeDeps(home, runner);
      await Deno.mkdir(deps.proxySource, { recursive: true });
      await Deno.writeTextFile(`${deps.proxySource}/Dockerfile`, 'FROM x\n');
      assertEquals(await up(deps, folder), 0);
      assertEquals(runner.find('docker', 'build').length, 1, label);
      assertStringIncludes(
        deps.lines.join('\n'),
        'Rebuilding the proxy image devc-sbx-proxy:dev (its source changed)…',
      );
    }
  });
});

Deno.test('up keeps a proxy image whose source label matches, or with no checkout', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const probe = fakeDeps(home, healthyRunner());
    await Deno.mkdir(probe.proxySource, { recursive: true });
    await Deno.writeTextFile(`${probe.proxySource}/Dockerfile`, 'FROM x\n');
    const hash = await proxySourceHash(probe.proxySource);
    const runner = healthyRunner().on(starts('docker', 'image', 'inspect'), {
      stdout: hash + '\n',
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    assertEquals(runner.find('docker', 'build').length, 0);
    await Deno.remove(deps.proxySource, { recursive: true });
    const runner2 = healthyRunner().on(starts('docker', 'image', 'inspect'), {
      stdout: 'stale\n',
    });
    assertEquals(await up(fakeDeps(home, runner2), folder), 0);
    assertEquals(runner2.find('docker', 'build').length, 0);
  });
});

Deno.test('the proxy source hash is stable and follows proxy and schema files', async () => {
  await withTemp(async (t) => {
    const src = `${t}/devc-sbx/proxy`;
    await Deno.mkdir(`${src}/internal/x`, { recursive: true });
    await Deno.mkdir(`${t}/devc-sbx/schema`);
    await Deno.writeTextFile(`${src}/Dockerfile`, 'FROM x\n');
    await Deno.writeTextFile(`${src}/internal/x/a.go`, 'package x\n');
    const h1 = await proxySourceHash(src);
    assertMatch(h1, /^[0-9a-f]{64}$/);
    assertEquals(await proxySourceHash(src), h1);
    await Deno.writeTextFile(`${t}/devc-sbx/schema/policy.schema.json`, '{}');
    const h2 = await proxySourceHash(src);
    assertNotEquals(h2, h1);
    await Deno.writeTextFile(`${src}/internal/x/a.go`, 'package y\n');
    const h3 = await proxySourceHash(src);
    assertNotEquals(h3, h2);
    await Deno.rename(`${src}/internal/x/a.go`, `${src}/internal/x/b.go`);
    assertNotEquals(await proxySourceHash(src), h3);
    await Deno.rename(`${src}/internal/x/b.go`, `${src}/internal/x/a.go`);
    assertEquals(await proxySourceHash(src), h3);
    await Deno.symlink(`${src}/Dockerfile`, `${src}/link`);
    assertEquals(await proxySourceHash(src), h3);
    // The real checkout hashes.
    const real = new URL('../../proxy', import.meta.url).pathname;
    assertMatch(await proxySourceHash(real), /^[0-9a-f]{64}$/);
  });
});

Deno.test('up when already running changes nothing', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-x-proxy\tproxy\trunning\tdefault\n' +
        's1\tdevc-sbx-x-sandbox\tsandbox\trunning\tdefault\n',
    });
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    assertEquals(await up(deps, folder), 0);
    assertStringIncludes(deps.lines.join('\n'), 'already up');
    assertEquals(runner.find('docker', 'run').length, 0);
    assertEquals(dc.calls.length, 0);
  });
});

Deno.test('up: Docker or gh missing or logged out is exit 3', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const cases: Array<[FakeRunner, string]> = [
      [
        healthyRunner().on(
          starts('docker', 'version'),
          new Error('docker not found on PATH — install it and try again'),
        ),
        'Docker is not installed',
      ],
      [
        healthyRunner().on(starts('docker', 'version'), { code: 1 }),
        'not running',
      ],
      [
        new FakeRunner().on(
          starts('gh'),
          new Error('gh not found on PATH — install it and try again'),
        ),
        'gh auth login',
      ],
      [new FakeRunner().on(starts('gh'), { code: 1 }), 'gh auth login'],
    ];
    for (const [runner, needle] of cases) {
      const err = await assertRejects(
        () => up(fakeDeps(home, runner), folder),
        SandboxError,
      );
      assertEquals(err.code, 3, err.message);
      assertStringIncludes(err.message, needle);
    }
  });
});

Deno.test('up: an old clones key is exit 2 with the removal message', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        clones: { path: '/clones', volume: 'per-sandbox' },
        workspace: { target: 'host' },
      }),
    );
    const runner = healthyRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner), folder),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      'config: clones: removed; agents clone into the workspace now (see the README); remove this key',
    );
    assertEquals(runner.calls, []);
  });
});

Deno.test('up: a failed devcontainer up is reported', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const dc = new FakeDevcontainer({
      code: 1,
      stdout: JSON.stringify({ outcome: 'error', message: 'build broke' }),
    });
    const err = await assertRejects(
      () => up(fakeDeps(home, healthyRunner(), dc), folder),
      SandboxError,
    );
    assertStringIncludes(err.message, 'build broke');
  });
});

Deno.test('up keeps an unaccepted audit snapshot and reports it', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const deps = fakeDeps(home, healthyRunner());
    await up(deps, folder);
    const paths = statePaths(home, await sandboxId(folder));
    const before = await Deno.readTextFile(paths.audit);
    await Deno.writeTextFile(`${folder}/app/.git/hooks/pre-push`, 'evil\n');
    const deps2 = fakeDeps(home, healthyRunner());
    await up(deps2, folder);
    assertStringIncludes(
      deps2.errs.join('\n'),
      `new hook pre-push: ${folder}/app/.git`,
    );
    assertEquals(await Deno.readTextFile(paths.audit), before);
  });
});

Deno.test('down removes containers and network, then audits (4 on findings)', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    await makeRepo(`${folder}/app/inner`);

    const runner = new FakeRunner().on(starts('docker', 'ps'), {
      stdout:
        'p1\tn\tproxy\trunning\tdefault\ns1\tm\tsandbox\trunning\tdefault\n',
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await down(deps, folder), 4);
    assertEquals(argsOf(runner.find('docker', 'rm')), ['rm', '-f', 'p1', 's1']);
    const id = await sandboxId(folder);
    assertEquals(argsOf(runner.find('docker', 'network', 'rm')), [
      'network',
      'rm',
      `devc-sbx-${id}-int`,
    ]);
    assertEquals(runner.find('docker', 'volume').length, 0);
    assertStringIncludes(
      deps.errs.join('\n'),
      `new .git: ${folder}/app/inner/.git`,
    );

    // audit exits 4 until accepted.
    assertEquals(await audit(fakeDeps(home, new FakeRunner()), folder), 4);
    assertEquals(
      await down(fakeDeps(home, new FakeRunner()), folder, {
        acceptAudit: true,
      }),
      0,
    );
    const clean = fakeDeps(home, new FakeRunner());
    assertEquals(await audit(clean, folder), 0);
    assertStringIncludes(clean.lines.join('\n'), 'unchanged');
  });
});

Deno.test('audit with no snapshot: exit 2, or --accept takes one', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const err = await assertRejects(
      () => audit(fakeDeps(home, new FakeRunner()), folder),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      await audit(fakeDeps(home, new FakeRunner()), folder, { accept: true }),
      0,
    );
    assertEquals(await audit(fakeDeps(home, new FakeRunner()), folder), 0);
  });
});

Deno.test('reload keeps the placeholder, takes the new rules, and SIGHUPs the proxy', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, await sandboxId(folder));
    const first = JSON.parse(await Deno.readTextFile(paths.policy));
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({ services: { github: { repos: { 'o/new': {} } } } }),
    );
    const runner = healthyRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tn\tproxy\trunning\tdefault\n',
    });
    assertEquals(await reload(fakeDeps(home, runner), folder), 0);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(second.placeholder, first.placeholder);
    assertEquals(Object.keys(second.github.repos), ['o/new']);
    assertEquals(argsOf(runner.find('docker', 'kill')), [
      'kill',
      '-s',
      'HUP',
      'p1',
    ]);
  });
});

Deno.test('reload with no running proxy is an error', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await assertRejects(
      () => reload(fakeDeps(home, new FakeRunner()), folder),
      SandboxError,
      'devc-sbx up',
    );
  });
});

Deno.test('exec goes through devc-core dockerExecArgv with the saved connection', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const runner = new FakeRunner().on(starts('docker', 'ps'), {
      stdout: 's1\tm\tsandbox\trunning\tdefault\n',
    });
    assertEquals(await exec(fakeDeps(home, runner), folder, []), 0);
    const last = runner.calls.at(-1)!;
    assertEquals(last.args, [
      'exec',
      '-i',
      '-u',
      'vscode',
      '-w',
      '/x',
      's1',
      '/bin/bash',
      '-l',
    ]);
    await exec(fakeDeps(home, runner), folder, ['git', 'status']);
    assertEquals(runner.calls.at(-1)!.args.slice(-3), ['s1', 'git', 'status']);
  });
});

Deno.test('status reports containers, workspace, repos, policy and audit', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const runner = new FakeRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-x-proxy\tproxy\trunning\tdefault\n',
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await status(deps, folder), 0);
    const text = deps.lines.join('\n');
    assertStringIncludes(text, 'proxy: running (devc-sbx-x-proxy)');
    assertStringIncludes(text, 'sandbox: not created');
    assertStringIncludes(text, 'repos: 1 repos, 0 worktrees');
    assertEquals(text.includes('clones'), false);
    assertStringIncludes(
      text,
      'workspace: bind, host (the folder is at its own path; agent-written files land in it)',
    );
    assertStringIncludes(text, 'o/r: fetch; push *');
    assertStringIncludes(text, 'git audit: clean since');
  });
});

// The user devcontainer file.

async function writeUser(home: string, text: string, name = 'devc.jsonc') {
  await Deno.writeTextFile(`${home}/.config/devc-sbx/${name}`, text);
}

/** A runner whose `docker ps` reports both containers running. */
function runningRunner(): FakeRunner {
  return healthyRunner().on(starts('docker', 'ps'), {
    stdout: 'p1\tdevc-sbx-x-proxy\tproxy\trunning\tdefault\n' +
      's1\tdevc-sbx-x-sandbox\tsandbox\trunning\tdefault\n',
  });
}

Deno.test('up: the user file reaches the merged config; the folder .devcontainer is still not read', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await Deno.mkdir(`${home}/.config/devc-sbx/claude`);
    await writeUser(
      home,
      `{
  // comments are fine
  "features": { "ghcr.io/devc-tools/features/podman-as-docker:0": {} },
  "postCreateCommand": "echo user",
  "mounts": ["type=bind,source=\${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude"],
}`,
    );
    await Deno.mkdir(`${folder}/.devcontainer`);
    await Deno.writeTextFile(
      `${folder}/.devcontainer/devcontainer.json`,
      '{ "postStartCommand": "FOLDER-MARKER", "runArgs": ["--privileged"] }',
    );
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, await sandboxId(folder));
    const text = await Deno.readTextFile(paths.devcontainerJson);
    assertEquals(text.includes('FOLDER-MARKER'), false);
    const merged = JSON.parse(text);
    assertEquals(merged.postCreateCommand, 'echo user');
    assert('ghcr.io/devc-tools/features/podman-as-docker:0' in merged.features);
    assertEquals(
      merged.mounts.filter((m: string) =>
        m.includes('target=/home/vscode/.claude')
      ).length,
      1,
    );
    assertEquals(deps.errs.some((e) => e.includes('WARNING')), false);
  });
});

Deno.test('up: a refused user file or a missing bind source is exit 2 before Docker', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const cases: Array<[string, string]> = [
      ['{ "runArgs": ["--network=host"] }', 'add "network" to "unsafe"'],
      [
        '{ "mounts": ["type=bind,source=${localEnv:HOME}/.config/devc-sbx/nope,target=/n"] }',
        `the mount source ${home}/.config/devc-sbx/nope does not exist; create it (mkdir -p`,
      ],
      ['{ "gitProtect": false }', 'is a devc setting'],
    ];
    for (const [text, needle] of cases) {
      await writeUser(home, text);
      const runner = healthyRunner();
      const dc = new FakeDevcontainer();
      const err = await assertRejects(
        () => up(fakeDeps(home, runner, dc), folder),
        SandboxError,
      );
      assertEquals(err.code, 2);
      assertStringIncludes(
        err.message,
        `${home}/.config/devc-sbx/devc.jsonc: `,
      );
      assertStringIncludes(err.message, needle);
      assertEquals(runner.calls, []);
      assertEquals(dc.calls, []);
    }
    await writeUser(home, '{}', 'devcontainer.json');
    const err = await assertRejects(
      () => up(fakeDeps(home, healthyRunner()), folder),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      'devc.jsonc, devcontainer.json; keep one',
    );
  });
});

Deno.test('up: a Feature declaring privileged is refused naming it, before the proxy starts', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const id = 'ghcr.io/example/features/dind:1';
    const dc = new FakeDevcontainer(undefined, {
      code: 0,
      stdout: JSON.stringify({
        featuresConfiguration: {
          featureSets: [{
            sourceInformation: { userFeatureId: id },
            features: [{ id: 'dind', privileged: true }],
          }],
        },
        mergedConfiguration: { privileged: true },
      }),
    });
    const runner = healthyRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner, dc), folder),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, `Feature ${id}: "privileged": true`);
    assertEquals(runner.find('docker', 'run').length, 0);
    assertEquals(dc.ups.length, 0);

    // A failed read-configuration does not start the sandbox either.
    const failing = new FakeDevcontainer(undefined, { code: 1, stdout: '' });
    await assertRejects(
      () => up(fakeDeps(home, healthyRunner(), failing), folder),
      SandboxError,
      'not starting it',
    );
    assertEquals(failing.ups.length, 0);

    // Lifted by unsafe.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      '{ "unsafe": ["privileged"] }',
    );
    const deps = fakeDeps(home, healthyRunner(), dc);
    assertEquals(await up(deps, folder), 0);
    assertStringIncludes(
      deps.errs.join('\n'),
      'devc-sbx: WARNING: sandbox protections are off (config "unsafe"): privileged (the sandbox can take over the Docker host)',
    );
  });
});

Deno.test('warnings: up, "already up" and status name risky settings and unsafe values every run', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await Deno.writeTextFile(`${t}/docker.sock`, '');
    await writeUser(
      home,
      `{ "runArgs": ["--pid=host", "--device", "/dev/kvm", "--device=/dev/net/tun"], "mounts": ["type=bind,source=${t}/docker.sock,target=/var/run/docker.sock"] }`,
    );
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      '{ "unsafe": ["docker-socket", "network"] }',
    );
    const kvm = 'ghcr.io/example/features/kvm:1';
    const dc = new FakeDevcontainer(undefined, {
      code: 0,
      stdout: JSON.stringify({
        featuresConfiguration: {
          featureSets: [{
            sourceInformation: { userFeatureId: kvm },
            features: [{ id: 'kvm', devices: ['/dev/sgx'] }],
          }],
        },
        mergedConfiguration: {},
      }),
    });
    const unsafeLine =
      'devc-sbx: WARNING: sandbox protections are off (config "unsafe"): docker-socket (the sandbox controls Docker on this machine and can read your credentials), network (the sandbox can bypass the proxy)';
    const riskLine =
      "devc-sbx: WARNING: the user devcontainer weakens the sandbox: --pid=host (the sandbox sees and can signal this machine's processes), --device /dev/kvm (the sandbox has a host device), device /dev/sgx [Feature " +
      kvm + '] (the sandbox has a host device)';

    const deps = fakeDeps(home, healthyRunner(), dc);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.errs.filter((e) => e.includes('WARNING')), [
      unsafeLine,
      riskLine,
    ]);

    const again = fakeDeps(home, runningRunner());
    assertEquals(await up(again, folder), 0);
    assertStringIncludes(again.lines.join('\n'), 'already up');
    assertEquals(again.errs.filter((e) => e.includes('WARNING')), [
      unsafeLine,
      riskLine,
    ]);

    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, folder), 0);
    assertStringIncludes(
      st.lines.join('\n'),
      `user devcontainer: ${home}/.config/devc-sbx/devc.jsonc`,
    );
    assertEquals(st.errs.filter((e) => e.includes('WARNING')), [
      unsafeLine,
      riskLine,
    ]);

    // With "unsafe": [] the risky line alone; with nothing risky, nothing.
    await Deno.writeTextFile(`${home}/.config/devc-sbx/config.jsonc`, '{}');
    await writeUser(home, '{ "runArgs": ["--ipc=host"] }');
    const solo = fakeDeps(home, healthyRunner());
    assertEquals(await up(solo, folder), 0);
    assertEquals(solo.errs.filter((e) => e.includes('WARNING')), [
      "devc-sbx: WARNING: the user devcontainer weakens the sandbox: --ipc=host (the sandbox shares this machine's IPC and shared memory)",
    ]);
    await writeUser(home, '{}');
    const quiet = fakeDeps(home, healthyRunner());
    assertEquals(await up(quiet, folder), 0);
    assertEquals(quiet.errs.filter((e) => e.includes('WARNING')), []);
    const st2 = fakeDeps(home, runningRunner());
    await status(st2, folder);
    assertEquals(st2.errs.filter((e) => e.includes('WARNING')), []);
  });
});

Deno.test('warnings: a mount inside a git repo (its working tree only) gives none', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await makeRepo(`${t}/other`);
    await Deno.mkdir(`${t}/other/sub`);
    await writeUser(
      home,
      `{ "mounts": ["type=bind,source=${t}/other/sub,target=/m"] }`,
    );
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.errs.filter((e) => e.includes('WARNING')), []);
    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, folder), 0);
    assertEquals(st.errs.filter((e) => e.includes('WARNING')), []);
  });
});

Deno.test('status: no user file is "none"', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const deps = fakeDeps(home, new FakeRunner());
    assertEquals(await status(deps, folder), 0);
    assertStringIncludes(deps.lines.join('\n'), 'user devcontainer: none');
  });
});

Deno.test('reload says the user file and unsafe take down and up', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await reload(deps, folder), 0);
    assertStringIncludes(
      deps.lines.at(-1)!,
      'unsafe or the user devcontainer take "down" and "up"',
    );
  });
});

Deno.test('init writes config.jsonc and devc.jsonc, never overwrites, exit 2 when nothing is new', async () => {
  await withTemp(async (home) => {
    const dir = `${home}/.config/devc-sbx`;
    const deps = fakeDeps(home, new FakeRunner());
    assertEquals(await init(deps), 0);
    assertEquals(deps.lines.slice(0, 2), [
      `wrote ${dir}/config.jsonc`,
      `wrote ${dir}/devc.jsonc`,
    ]);
    // Both starters validate.
    parseConfig(await Deno.readTextFile(`${dir}/config.jsonc`), 'c');
    assertEquals(
      parseUserDevcontainer(await Deno.readTextFile(`${dir}/devc.jsonc`), 'u'),
      {},
    );

    const err = await assertRejects(
      () => init(fakeDeps(home, new FakeRunner())),
      SandboxError,
    );
    assertEquals(err.code, 2);

    // An existing config is kept; devc.jsonc is written.
    await Deno.remove(`${dir}/devc.jsonc`);
    await Deno.writeTextFile(`${dir}/config.jsonc`, '{ "herdr": false }');
    const d2 = fakeDeps(home, new FakeRunner());
    assertEquals(await init(d2), 0);
    assertEquals(d2.lines, [
      `kept ${dir}/config.jsonc`,
      `wrote ${dir}/devc.jsonc`,
    ]);
    assertEquals(
      await Deno.readTextFile(`${dir}/config.jsonc`),
      '{ "herdr": false }',
    );

    // Not beside an existing devcontainer.json.
    await Deno.remove(`${dir}/devc.jsonc`);
    await Deno.writeTextFile(`${dir}/devcontainer.json`, '{}');
    const d3 = fakeDeps(home, new FakeRunner());
    await assertRejects(() => init(d3), SandboxError);
    assertEquals(d3.lines, [
      `kept ${dir}/config.jsonc`,
      `kept ${dir}/devcontainer.json`,
    ]);
    await assertRejects(() => Deno.stat(`${dir}/devc.jsonc`));
  });
});

// workspace.target.

/** CONFIG with `workspace.target` set (absent: the default, `/workspaces`), plus `extra` keys. */
function wsConfig(
  target?: string,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    git: { email: 'cfg@example.com' },
    ...(target === undefined ? {} : { workspace: { target } }),
    services: { github: { repos: { 'o/r': { push: [{ branch: '*' }] } } } },
    ...extra,
  });
}

Deno.test('up: the default workspace.target mounts the folder at /workspaces and says so', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, wsConfig());
    const dc = new FakeDevcontainer({
      code: 0,
      stdout: JSON.stringify({
        outcome: 'success',
        containerId: 'sandbox123',
        remoteUser: 'vscode',
        remoteWorkspaceFolder: '/workspaces',
      }) + '\n',
    });
    const deps = fakeDeps(home, healthyRunner(), dc);
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, await sandboxId(folder));
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(merged.workspaceFolder, '/workspaces');
    assertEquals(
      merged.workspaceMount,
      `type=bind,source=${folder},target=/workspaces`,
    );
    for (
      const want of [
        `type=bind,source=${folder}/app,target=/workspaces/app`,
        `type=bind,source=${folder}/app/.git/config,target=/workspaces/app/.git/config,readonly`,
      ]
    ) {
      assert(merged.mounts.includes(want), `mounts lack ${want}`);
    }
    // The devcontainer CLI still gets the host folder; the label and the audit stay host paths.
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', folder]);
    assert(merged.runArgs.includes(`--label=devc-sbx.folder=${folder}`));
    const snap = JSON.parse(await Deno.readTextFile(paths.audit));
    assertEquals(snap.entries[0].path, `${folder}/app/.git`);
    const conn = JSON.parse(await Deno.readTextFile(paths.connection));
    assertEquals(conn.remoteWorkspaceFolder, '/workspaces');
    assertStringIncludes(
      deps.lines.join('\n'),
      `  workspace: bind, the folder is /workspaces in the sandbox (agent-written files land in ${folder})`,
    );
  });
});

Deno.test('up: host mode says so', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      '  workspace: bind, host (the folder is at its own path; agent-written files land in it)',
    );
    const merged = JSON.parse(
      await Deno.readTextFile(
        statePaths(home, await sandboxId(folder)).devcontainerJson,
      ),
    );
    assertEquals(merged.workspaceFolder, folder);
  });
});

Deno.test('up: workspace.target refusals are exit 2 before Docker', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, wsConfig());
    // A worktree in the folder whose main repo is outside it.
    await makeRepo(`${t}/main`);
    await gitIn(
      `${t}/main`,
      'worktree',
      'add',
      '-q',
      '--relative-paths',
      `${folder}/wt`,
      '-b',
      'wt',
    );
    const runner = healthyRunner();
    const dc = new FakeDevcontainer();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner, dc), folder),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      `${t}/main/.git (used by ${folder}/wt) is outside ${folder}`,
    );
    assertEquals(runner.calls, []);
    assertEquals(dc.calls, []);
    await gitIn(`${t}/main`, 'worktree', 'remove', '--force', `${folder}/wt`);

    // A reserved target is a config error.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig('/home/vscode/code'),
    );
    const reserved = await assertRejects(
      () => up(fakeDeps(home, healthyRunner()), folder),
      SandboxError,
    );
    assertEquals(reserved.code, 2);
    assertStringIncludes(reserved.message, 'workspace.target');
  });
});

Deno.test('up: workspace.target guards the user file on the mapped targets and ${containerWorkspaceFolder}', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, wsConfig());
    for (
      const target of [
        '/workspaces/app/.git/hooks',
        '${containerWorkspaceFolder}/app/.git',
        '/workspaces/app',
      ]
    ) {
      await writeUser(
        home,
        JSON.stringify({ mounts: [`type=volume,source=v,target=${target}`] }),
      );
      const runner = healthyRunner();
      const err = await assertRejects(
        () => up(fakeDeps(home, runner), folder),
        SandboxError,
      );
      assertEquals(err.code, 2, err.message);
      assertStringIncludes(err.message, 'the target /workspaces/app');
      assertEquals(runner.calls, []);
    }
  });
});

Deno.test('status: the workspace line, and a running sandbox with another layout', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, await sandboxId(folder));
    await Deno.writeTextFile(
      paths.connection,
      JSON.stringify({ remoteWorkspaceFolder: folder }),
    );
    const running = () =>
      new FakeRunner().on(starts('docker', 'ps'), {
        stdout: 'p1\tdevc-sbx-x-proxy\tproxy\trunning\tdefault\n' +
          's1\tdevc-sbx-x-sandbox\tsandbox\trunning\tdefault\n',
      });
    let deps = fakeDeps(home, running());
    assertEquals(await status(deps, folder), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      'workspace: bind, host (the folder is at its own path; agent-written files land in it)',
    );
    assertEquals(deps.lines.join('\n').includes('the running sandbox'), false);

    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig(),
    );
    deps = fakeDeps(home, running());
    assertEquals(await status(deps, folder), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      `workspace: bind, the folder is /workspaces in the sandbox (agent-written files land in ${folder}) — the running sandbox has it at ${folder}; "devc-sbx down" and "up" to apply`,
    );

    // A planning refusal: a git dir outside the folder.
    await makeRepo(`${t}/main`);
    await gitIn(
      `${t}/main`,
      'worktree',
      'add',
      '-q',
      '--relative-paths',
      `${folder}/wt`,
      '-b',
      'wt',
    );
    deps = fakeDeps(home, running());
    assertEquals(await status(deps, folder), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      'repos: cannot be sandboxed: ',
    );
    assertStringIncludes(deps.lines.join('\n'), 'is outside');
  });
});

// Volume mode and rm.

/** wsConfig with `"workspace": { "mode": "volume" }` (target: the default unless given). */
function volConfig(target?: string): string {
  return JSON.stringify({
    git: { email: 'cfg@example.com' },
    workspace: {
      mode: 'volume',
      ...(target === undefined ? {} : { target }),
    },
    services: { github: { repos: { 'o/r': { push: [{ branch: '*' }] } } } },
  });
}

/** What the unpushed-work script prints for two repos (one with work, one clean). */
const UNPUSHED_OUT = [
  'repo\t/workspaces/app',
  'branch\tmain\trefs/remotes/origin/main\tahead 2',
  'branch\tfeat\t\t',
  'branch\tdone\trefs/remotes/origin/done\t',
  'dirty\t3',
  'repo\t/workspaces/clean',
  'branch\tmain\trefs/remotes/origin/main\t',
  'dirty\t0',
].join('\n') + '\n';

Deno.test('volume mode up: the labelled workspace volume, never the folder', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, volConfig());
    // A folder bind mode would refuse (a worktree whose main repo is outside it): volume mode
    // never walks or plans it.
    await makeRepo(`${t}/main`);
    await gitIn(
      `${t}/main`,
      'worktree',
      'add',
      '-q',
      '--relative-paths',
      `${folder}/wt`,
      '-b',
      'wt',
    );
    await Deno.remove(`${folder}/app/.git/hooks`, { recursive: true });
    const runner = healthyRunner();
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    assertEquals(await up(deps, folder), 0);
    const id = await sandboxId(folder);
    const paths = statePaths(home, id);
    const vol = `devc-sbx-${id}-workspace`;

    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(
      merged.workspaceMount,
      `type=volume,source=${vol},target=/workspaces`,
    );
    assertEquals(merged.workspaceFolder, '/workspaces');
    for (const m of merged.mounts as string[]) {
      assertEquals(m.includes(folder), false, m);
    }
    assertEquals(JSON.stringify(merged).includes('DEVC_SBX_CLONES'), false);
    // The folder is the devcontainer CLI's --workspace-folder: the sandbox's identity only.
    assertEquals(dc.calls[0].slice(1, 3), ['--workspace-folder', folder]);
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', folder]);
    assertEquals(
      runner.find('docker', 'volume', 'create').map((c) => c.args),
      [
        ['volume', 'create', 'devc-sbx-proxy-cache'],
        ['volume', 'create', '--label', `devc-sbx.id=${id}`, vol],
      ],
    );
    // No audit snapshot, no hooks dirs made in the folder.
    await assertRejects(() => Deno.stat(paths.audit));
    await assertRejects(() => Deno.stat(`${folder}/app/.git/hooks`));
    assertStringIncludes(
      await Deno.readTextFile(`${paths.devcontainerDir}/Dockerfile`),
      'mkdir -p /workspaces && chmod 1777 /workspaces',
    );
    assertStringIncludes(
      await Deno.readTextFile(paths.agentNote),
      '- The workspace is /workspaces, a Docker volume',
    );
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.workspace)),
      { mode: 'volume', target: '/workspaces', volume: vol },
    );
    const text = deps.lines.join('\n');
    assertStringIncludes(
      text,
      `  workspace: volume ${vol} at /workspaces (nothing written to this machine)`,
    );
    assertEquals(text.includes('git metadata frozen'), false);
  });
});

Deno.test('volume mode: a user mount on or under the target is refused', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, volConfig('/srv/ws'));
    await writeUser(
      home,
      JSON.stringify({
        mounts: ['type=volume,source=nm,target=/srv/ws/app/node_modules'],
      }),
    );
    const runner = healthyRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner), folder),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, 'inside /srv/ws');
    assertEquals(runner.calls, []);
  });
});

Deno.test('volume mode down keeps the volume; audit says there is none', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), folder);
    const runner = new FakeRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-x-proxy\tproxy\trunning\tdefault\n',
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await down(deps, folder), 0);
    assertEquals(runner.find('docker', 'network', 'rm').length, 1);
    assertEquals(runner.find('docker', 'volume', 'rm'), []);
    assertStringIncludes(deps.lines.join('\n'), '(volumes kept)');
    assertStringIncludes(
      deps.lines.join('\n'),
      'git audit: none (volume workspace)',
    );
    const a = fakeDeps(home, new FakeRunner());
    assertEquals(await audit(a, folder), 0);
    assertEquals(a.lines, ['git audit: none (volume workspace)']);
  });
});

Deno.test('volume mode status: running, stopped, and the volume not created yet', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), folder);
    const vol = `devc-sbx-${await sandboxId(folder)}-workspace`;

    const running = runningRunner().on(starts('docker', 'exec'), {
      stdout: UNPUSHED_OUT,
    });
    let deps = fakeDeps(home, running);
    assertEquals(await status(deps, folder), 0);
    let text = deps.lines.join('\n');
    assertStringIncludes(
      text,
      `workspace: volume ${vol} at /workspaces (nothing written to this machine)\n` +
        '  /workspaces/app: 2 unpushed commit(s) on main, feat (no upstream); 3 uncommitted file(s)',
    );
    assertEquals(text.includes('/workspaces/clean'), false);
    assertStringIncludes(text, 'git audit: none (volume workspace)');
    assertEquals(text.includes('\nrepos:'), false);
    // The listing ran in the sandbox, at the target.
    const execArgs = argsOf(running.find('docker', 'exec'));
    assertEquals(execArgs.slice(-2), ['sh', '/workspaces']);

    const stopped = new FakeRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-x-proxy\tproxy\texited\tdefault\n',
    });
    deps = fakeDeps(home, stopped);
    assertEquals(await status(deps, folder), 0);
    text = deps.lines.join('\n');
    assertStringIncludes(text, '  start it (devc-sbx up) to see unpushed work');
    assertEquals(stopped.find('docker', 'exec'), []);

    const absent = new FakeRunner().on(starts('docker', 'volume', 'inspect'), {
      code: 1,
    });
    deps = fakeDeps(home, absent);
    assertEquals(await status(deps, folder), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      `workspace: volume ${vol} at /workspaces (nothing written to this machine) (not created yet)`,
    );
  });
});

Deno.test('unpushedLines: untrusted output is sanitized and capped', () => {
  assertEquals(unpushedLines(UNPUSHED_OUT), [
    '/workspaces/app: 2 unpushed commit(s) on main, feat (no upstream); 3 uncommitted file(s)',
  ]);
  assertEquals(
    unpushedLines(
      'repo\t/w/\x1b[31mevil\x07\nbranch\tm\x1b]0;x\x07ain\trefs/remotes/o/m\tgone\ndirty\tnope\n',
    ),
    ['/w/[31mevil: m]0;xain (upstream gone)'],
  );
  assertEquals(unpushedLines('garbage\nbranch\tx\t\t\n'), []);
  const many = Array.from(
    { length: 60 },
    (_, i) => `repo\t/w/r${i}\ndirty\t1`,
  ).join('\n');
  const lines = unpushedLines(many);
  assertEquals(lines.length, 51);
  assertEquals(lines.at(-1), '… and 10 more repo(s)');
});

/** A runner for rm: containers, the network and `volumes` (labelled) exist. */
function rmRunner(
  id: string,
  running = true,
  volumes = [`devc-sbx-${id}-workspace`, `devc-sbx-${id}-clones`],
): FakeRunner {
  const state = running ? 'running' : 'exited';
  return new FakeRunner()
    .on(starts('docker', 'ps'), {
      stdout: `p1\tdevc-sbx-${id}-proxy\tproxy\t${state}\tdefault\n` +
        `s1\tdevc-sbx-${id}-sandbox\tsandbox\t${state}\tdefault\n`,
    })
    .on(starts('docker', 'volume', 'ls'), {
      stdout: volumes.map((v) => v + '\n').join(''),
    })
    .on(starts('docker', 'exec'), { stdout: UNPUSHED_OUT });
}

Deno.test('rm --yes: containers, network, labelled volumes and state go; unpushed work listed first', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), folder);
    const id = await sandboxId(folder);
    const paths = statePaths(home, id);
    const runner = rmRunner(id);
    const deps = fakeDeps(home, runner);
    assertEquals(await rm(deps, folder, { yes: true }), 0);
    // Only volumes carrying this sandbox's id label are listed, and those are removed.
    assertEquals(argsOf(runner.find('docker', 'volume', 'ls')), [
      'volume',
      'ls',
      '--filter',
      `label=devc-sbx.id=${id}`,
      '--format',
      '{{.Name}}',
    ]);
    assertEquals(argsOf(runner.find('docker', 'volume', 'rm')), [
      'volume',
      'rm',
      `devc-sbx-${id}-clones`,
      `devc-sbx-${id}-workspace`,
    ]);
    assertEquals(argsOf(runner.find('docker', 'rm', '-f')), [
      'rm',
      '-f',
      'p1',
      's1',
    ]);
    assertEquals(runner.find('docker', 'network', 'rm').length, 1);
    await assertRejects(() => Deno.stat(paths.dir));
    // The folder is untouched.
    assertEquals((await Deno.stat(`${folder}/app/README`)).isFile, true);
    const text = deps.lines.join('\n');
    assertStringIncludes(
      text,
      `  volume devc-sbx-${id}-workspace\n    /workspaces/app: 2 unpushed commit(s) on main, feat (no upstream); 3 uncommitted file(s)`,
    );
    assertStringIncludes(text, `  the folder ${folder} is not touched`);
    assertStringIncludes(text, `devc-sbx: removed the sandbox for ${folder}`);
    assertEquals(
      runner.find('docker', 'volume', 'rm').flatMap((c) => c.args)
        .includes('devc-sbx-proxy-cache'),
      false,
    );
  });
});

Deno.test('rm: a stopped sandbox cannot list unpushed work; declined removes nothing', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), folder);
    const id = await sandboxId(folder);
    const runner = rmRunner(id, false);
    const deps = { ...fakeDeps(home, runner), isTty: true };
    deps.answers.push('n');
    assertEquals(await rm(deps, folder), 1);
    const text = deps.lines.join('\n');
    assertStringIncludes(
      text,
      '    the sandbox is not running, so unpushed work cannot be listed; run devc-sbx up to see it first',
    );
    assertStringIncludes(text, 'Remove these? [y/N] ');
    assertStringIncludes(text, 'devc-sbx: nothing removed');
    assertEquals(runner.find('docker', 'exec'), []);
    assertEquals(runner.find('docker', 'volume', 'rm'), []);
    assertEquals(runner.find('docker', 'rm'), []);
    assertEquals(
      (await Deno.stat(statePaths(home, id).dir)).isDirectory,
      true,
    );

    // "yes" at the prompt removes.
    const yes = { ...fakeDeps(home, rmRunner(id, false)), isTty: true };
    yes.answers.push('yes');
    assertEquals(await rm(yes, folder), 0);
  });
});

Deno.test('rm: not a terminal and no --yes is exit 2; nothing to remove is 0', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), folder);
    const id = await sandboxId(folder);
    const runner = rmRunner(id);
    const err = await assertRejects(
      () => rm(fakeDeps(home, runner), folder),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(err.message, 'rm needs --yes when not run from a terminal');
    assertEquals(runner.find('docker', 'volume', 'rm'), []);

    const other = `${t}/other`;
    await Deno.mkdir(other);
    const deps = fakeDeps(
      home,
      new FakeRunner().on(starts('docker', 'network', 'inspect'), { code: 1 }),
    );
    assertEquals(await rm(deps, other, { yes: true }), 0);
    assertEquals(deps.lines, [`devc-sbx: no sandbox for ${other}`]);
  });
});

Deno.test('rm in bind mode audits the folder first and says it is not touched', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    await makeRepo(`${folder}/planted`);
    const id = await sandboxId(folder);
    const runner = rmRunner(id, true, []);
    const deps = fakeDeps(home, runner);
    assertEquals(await rm(deps, folder, { yes: true }), 0);
    assertStringIncludes(
      deps.errs.join('\n'),
      `new .git: ${folder}/planted/.git`,
    );
    assertStringIncludes(
      deps.lines.join('\n'),
      `  the folder ${folder} is not touched`,
    );
    assertEquals(runner.find('docker', 'volume', 'rm'), []);
    assertEquals(runner.find('docker', 'exec'), []);
  });
});

Deno.test('volume mode up after bind mode: a clean snapshot goes, one with findings is kept', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const paths = statePaths(home, await sandboxId(folder));
    await up(fakeDeps(home, healthyRunner()), folder);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      volConfig(),
    );
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    await assertRejects(() => Deno.stat(paths.audit));

    // Back to bind, a change, then volume again: the findings are kept and reported.
    await Deno.writeTextFile(`${home}/.config/devc-sbx/config.jsonc`, CONFIG);
    await up(fakeDeps(home, healthyRunner()), folder);
    await makeRepo(`${folder}/planted`);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      volConfig(),
    );
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertStringIncludes(deps.errs.join('\n'), `new .git: ${folder}/planted`);
    const a = fakeDeps(home, new FakeRunner());
    assertEquals(await audit(a, folder), 4);
  });
});

/** The relative-worktree keys in `gitDir`'s config, read as a file. */
async function relativeKeys(gitDir: string): Promise<[string, string]> {
  const get = async (key: string) => {
    const out = await new Deno.Command('git', {
      args: ['config', '--file', `${gitDir}/config`, '--get', key],
      cwd: '/',
      env: { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      stdout: 'piped',
      stderr: 'null',
    }).output();
    return new TextDecoder().decode(out.stdout).trim();
  };
  return [
    await get('core.repositoryformatversion'),
    await get('extensions.relativeWorktrees'),
  ];
}

/** `wsConfig()`'s folder with `app`, `tools/bbb` (both lacking the keys) and `done` (having them). */
async function relativeSetup(t: string) {
  const { home, folder } = await setup(t, wsConfig());
  await makeRepo(`${folder}/tools/bbb`);
  await makeRepo(`${folder}/done`);
  await gitIn(`${folder}/done`, 'config', 'core.repositoryformatversion', '1');
  await gitIn(
    `${folder}/done`,
    'config',
    'extensions.relativeWorktrees',
    'true',
  );
  return { home, folder };
}

Deno.test('up with a target: relative worktrees enabled in place where missing, before the snapshot and the sandbox', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    const app = `${folder}/app/.git`;
    const inode = (await Deno.stat(`${app}/config`)).ino;
    const done = await Deno.readTextFile(`${folder}/done/.git/config`);
    // What the config held when the sandbox started.
    let atStart: [string, string] | null = null;
    const dc = new FakeDevcontainer();
    const run = dc.run.bind(dc);
    dc.run = async (args) => {
      if (args[0] === 'up') atStart = await relativeKeys(app);
      return await run(args);
    };
    const deps = fakeDeps(home, healthyRunner(), dc);
    assertEquals(await up(deps, folder), 0);

    assertEquals(await relativeKeys(app), ['1', 'true']);
    assertEquals(await relativeKeys(`${folder}/tools/bbb/.git`), ['1', 'true']);
    assertEquals((await Deno.stat(`${app}/config`)).ino, inode);
    assertEquals(await Deno.readTextFile(`${folder}/done/.git/config`), done);
    assertEquals(atStart, ['1', 'true']);
    assert(
      deps.lines.includes(
        '  relative worktrees: enabled in 2 repos (app, tools/bbb)',
      ),
      deps.lines.join('\n'),
    );
    assertEquals(deps.errs, []);
    // The snapshot holds the new configs: nothing to report.
    const clean = fakeDeps(home, new FakeRunner());
    assertEquals(await audit(clean, folder), 0);

    // Next up: nothing missing, no line.
    const again = fakeDeps(home, healthyRunner());
    assertEquals(await up(again, folder), 0);
    assertEquals(
      again.lines.some((l) => l.includes('relative worktrees')),
      false,
    );
  });
});

Deno.test('up with a target: a host git older than 2.48, or none, skips it with one line', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    const before = await Deno.readTextFile(`${folder}/app/.git/config`);
    const old = healthyRunner().on(starts('git', '--version'), {
      stdout: 'git version 2.39.5 (Apple Git-154)\n',
    });
    const deps = fakeDeps(home, old);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.errs, [
      'devc-sbx: host git is 2.39 (relative worktrees need 2.48 or later): not enabling them, so "git worktree add" in the sandbox fails in repos without extensions.relativeWorktrees.',
    ]);
    assertEquals(
      deps.lines.some((l) => l.includes('relative worktrees')),
      false,
    );
    assertEquals(await Deno.readTextFile(`${folder}/app/.git/config`), before);

    const none = healthyRunner();
    none.rules.unshift({
      match: starts('git', '--version'),
      answer: new Error('git not found on PATH — install it and try again'),
    });
    const deps2 = fakeDeps(home, none);
    assertEquals(await up(deps2, folder), 0);
    assertStringIncludes(deps2.errs.join('\n'), 'devc-sbx: host git not found');
    assertEquals(await Deno.readTextFile(`${folder}/app/.git/config`), before);
  });
});

Deno.test('up with a target: a repo whose config cannot be written is named; up goes on', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    await Deno.writeTextFile(`${folder}/app/.git/config.lock`, '');
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.errs, [
      'devc-sbx: could not enable relative worktrees in app: the repo config is locked',
    ]);
    assert(
      deps.lines.includes(
        '  relative worktrees: enabled in 1 repo (tools/bbb)',
      ),
    );
    assertEquals(await relativeKeys(`${folder}/app/.git`), ['0', '']);
  });
});

Deno.test('up: "host" target and volume mode never enable relative worktrees', async () => {
  for (const config of [CONFIG, volConfig()]) {
    await withTemp(async (t) => {
      const { home, folder } = await setup(t, config);
      const before = await Deno.readTextFile(`${folder}/app/.git/config`);
      const runner = healthyRunner();
      const deps = fakeDeps(home, runner);
      assertEquals(await up(deps, folder), 0);
      assertEquals(runner.find('git', '--version'), []);
      assertEquals(
        await Deno.readTextFile(`${folder}/app/.git/config`),
        before,
      );
      assertEquals(
        deps.lines.some((l) => l.includes('relative worktrees')),
        false,
      );
    });
  }
});

Deno.test('up with a target keeps an unaccepted snapshot, absorbing only its own config change', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    // A first up whose git is too old: the snapshot has the configs without the keys.
    const old = healthyRunner();
    old.rules.unshift({
      match: starts('git', '--version'),
      answer: { stdout: 'git version 2.40.0\n' },
    });
    await up(fakeDeps(home, old), folder);
    const paths = statePaths(home, await sandboxId(folder));
    await Deno.writeTextFile(`${folder}/app/.git/hooks/pre-push`, 'evil\n');

    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertEquals(await relativeKeys(`${folder}/app/.git`), ['1', 'true']);
    assertStringIncludes(
      deps.errs.join('\n'),
      `new hook pre-push: ${folder}/app/.git`,
    );
    // The kept snapshot still reports the hook, and not devc-sbx's own config change.
    const after = fakeDeps(home, new FakeRunner());
    assertEquals(await audit(after, folder), 4);
    const report = [...after.lines, ...after.errs].join('\n');
    assertStringIncludes(report, 'new hook pre-push');
    assertEquals(report.includes('changed config'), false, report);
    const snap = JSON.parse(await Deno.readTextFile(paths.audit));
    assertEquals(snap.taken, '2026-12-04T10:00:00.000Z');
  });
});
