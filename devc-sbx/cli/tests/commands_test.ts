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
  build,
  down,
  exec,
  herdrMachineName,
  herdrStatus,
  init,
  ls,
  reload,
  rm,
  selfCommand,
  status,
  unpushedLines,
  up,
} from '../commands.ts';
import { proxySourceHash } from '../proxy_image.ts';
import { SandboxError } from '../errors.ts';
import { policyProblems } from '../policy.ts';
import { statePaths } from '../paths.ts';
import { writeSandboxRecord } from '../names.ts';
import { parseConfig } from '../config.ts';
import { parseUserDevcontainer } from '../user_devcontainer.ts';
import { ACLI_STEP } from '../sandbox_config.ts';
import {
  type Call,
  FAKE_CLOUD_ID,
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

/** The record of a bind sandbox `work` on `folder`, as a first `up` writes it. */
async function workRecord(home: string, folder: string): Promise<void> {
  await writeSandboxRecord(home, { name: 'work', mode: 'bind', folder });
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

    const id = 'work';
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
        `devc-sbx.name=${id}`,
        `devc-sbx-${id}-int`,
      ],
    );
    assertEquals(
      runner.find('docker', 'volume', 'create').map((c) => c.args.at(-1)),
      // Bind mode: the proxy's cache and the herdr-core state; no clones or workspace volume.
      ['devc-sbx-proxy-cache', `devc-sbx-${id}-herdr-core`],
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
        `devc-sbx.name=${id}`,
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
      `devc-sbx.name=${id}`,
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
      `devc-sbx.name=${id}`,
      '--id-label',
      'devc-sbx.role=sandbox',
      '--config',
      paths.devcontainerJson,
    ]);
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    // The placeholders in remoteEnv: the CLI writes containerEnv into the image as ENV lines.
    assertEquals(merged.remoteEnv.GH_TOKEN, policy.placeholder);
    assertEquals(merged.remoteEnv.DEVC_SBX_TOKEN, policy.placeholder);
    assertEquals('GH_TOKEN' in merged.containerEnv, false);
    assertEquals('DEVC_SBX_TOKEN' in merged.containerEnv, false);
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
    await workRecord(home, folder);
    assertEquals(await up(deps, folder), 0);
    assertStringIncludes(deps.lines.join('\n'), 'already up');
    assertStringIncludes(deps.lines.join('\n'), '"devc-sbx build"');
    assertEquals(runner.find('docker', 'run').length, 0);
    assertEquals(dc.calls.length, 0);
  });
});

Deno.test('build replaces a running sandbox: removes it, then starts a new one', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = runningRunner();
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    assertEquals(await build(deps, folder), 0);
    const text = deps.lines.join('\n');
    assertEquals(text.includes('already up'), false);
    assertStringIncludes(text, 'devc-sbx is up for work');
    const rmAt = runner.calls.findIndex((c) =>
      c.cmd === 'docker' && c.args[0] === 'rm' && c.args.includes('p1') &&
      c.args.includes('s1')
    );
    const tokenAt = runner.calls.findIndex((c) =>
      c.cmd === 'gh' && c.args[0] === 'auth'
    );
    assert(rmAt >= 0, JSON.stringify(runner.calls.map((c) => c.args)));
    // The token is read before anything is removed.
    assert(tokenAt >= 0 && tokenAt < rmAt);
    assertEquals(runner.find('docker', 'run', '-d').length, 1);
    assertEquals(dc.ups.length, 1);
  });
});

Deno.test('build: a credential that cannot be read leaves the running sandbox as it was', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(
      t,
      JSON.stringify({
        workspace: { target: 'host' },
        services: {
          github: { credential: { env: 'GH_SBX_TOKEN' }, repos: { 'o/r': {} } },
        },
      }),
    );
    const runner = runningRunner();
    const dc = new FakeDevcontainer();
    await assertRejects(
      () => build(fakeDeps(home, runner, dc), folder),
      SandboxError,
    );
    assertEquals(
      runner.calls.filter((c) => c.cmd === 'docker' && c.args[0] === 'rm'),
      [],
    );
    assertEquals(dc.calls.length, 0);
  });
});

Deno.test("up when already running reads no credential, GitHub's or Claude's", async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(
      t,
      JSON.stringify({
        workspace: { target: 'host' },
        services: {
          github: { repos: { 'o/r': {} } },
          claude: { credential: { env: 'CLAUDE_SBX_TOKEN' } },
        },
      }),
    );
    const runner = healthyRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-x-proxy\tproxy\trunning\tdefault\n' +
        's1\tdevc-sbx-x-sandbox\tsandbox\trunning\tdefault\n',
    });
    const deps = fakeDeps(home, runner);
    const read: string[] = [];
    deps.env = (name) => {
      read.push(name);
      return undefined;
    };
    // Unset, it would fail: "already up" comes first.
    await workRecord(home, folder);
    assertEquals(await up(deps, folder), 0);
    assertStringIncludes(deps.lines.join('\n'), 'already up');
    assertEquals(runner.find('gh').length, 0);
    assertEquals(read, []);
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
        new FakeRunner().on(starts('docker', 'network', 'inspect'), {
          code: 1,
        }).on(
          starts('gh'),
          new Error('gh not found on PATH — install it and try again'),
        ),
        'gh auth login',
      ],
      [
        new FakeRunner().on(starts('docker', 'network', 'inspect'), {
          code: 1,
        }).on(starts('gh'), { code: 1 }),
        'gh auth login',
      ],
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

Deno.test('down removes containers and network', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);

    const runner = new FakeRunner().on(starts('docker', 'ps'), {
      stdout:
        'p1\tn\tproxy\trunning\tdefault\ns1\tm\tsandbox\trunning\tdefault\n',
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await down(deps, 'work'), 0);
    assertEquals(argsOf(runner.find('docker', 'rm')), ['rm', '-f', 'p1', 's1']);
    const id = 'work';
    assertEquals(argsOf(runner.find('docker', 'network', 'rm')), [
      'network',
      'rm',
      `devc-sbx-${id}-int`,
    ]);
    assertEquals(runner.find('docker', 'volume').length, 0);
    assertEquals(deps.lines, [
      'devc-sbx: stopped and removed the sandbox work (volumes kept)',
    ]);
    assertEquals(deps.errs, []);
  });
});

Deno.test('reload keeps the placeholder, takes the new rules, and SIGHUPs the proxy', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const first = JSON.parse(await Deno.readTextFile(paths.policy));
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({ services: { github: { repos: { 'o/new': {} } } } }),
    );
    const runner = healthyRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tn\tproxy\trunning\tdefault\n',
    });
    assertEquals(await reload(fakeDeps(home, runner), 'work'), 0);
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

Deno.test('up and reload read services.github.credential from an env variable', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(
      t,
      JSON.stringify({
        workspace: { target: 'host' },
        services: {
          github: { credential: { env: 'GH_SBX_TOKEN' }, repos: { 'o/r': {} } },
        },
      }),
    );
    const paths = statePaths(home, 'work');

    // Unset: exit 3 naming the key and the variable, before anything starts.
    const unset = healthyRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, unset), folder),
      SandboxError,
    );
    assertEquals(err.code, 3);
    assertStringIncludes(
      err.message,
      'services.github.credential: the environment variable GH_SBX_TOKEN is not set',
    );
    assertEquals(unset.find('gh').length, 0);
    assertEquals(unset.find('docker', 'run').length, 0);

    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    deps.envVars.GH_SBX_TOKEN = 'ghp_FROMENV\n';
    assertEquals(await up(deps, folder), 0);
    assertEquals(runner.find('gh').length, 0);
    assertEquals(await Deno.readTextFile(paths.token), 'ghp_FROMENV\n');

    // reload reads it again.
    const again = healthyRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tn\tproxy\trunning\tdefault\n',
    });
    const reloadDeps = fakeDeps(home, again);
    reloadDeps.envVars.GH_SBX_TOKEN = 'ghp_ROTATED';
    assertEquals(await reload(reloadDeps, 'work'), 0);
    assertEquals(await Deno.readTextFile(paths.token), 'ghp_ROTATED\n');
    for (const l of [...deps.lines, ...deps.errs, ...reloadDeps.lines]) {
      assertEquals(l.includes('ghp_'), false, l);
    }
  });
});

Deno.test('reload re-runs gh auth token by default', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const runner = new FakeRunner()
      .on(starts('gh', 'auth', 'token'), { stdout: 'ghp_NEW\n' })
      .on(starts('docker', 'ps'), {
        stdout: 'p1\tn\tproxy\trunning\tdefault\n',
      });
    assertEquals(await reload(fakeDeps(home, runner), 'work'), 0);
    assertEquals(runner.find('gh', 'auth', 'token').length, 1);
    assertEquals(await Deno.readTextFile(paths.token), 'ghp_NEW\n');
  });
});

Deno.test('reload with no running proxy is an error', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await workRecord(home, folder);
    await assertRejects(
      () => reload(fakeDeps(home, new FakeRunner()), 'work'),
      SandboxError,
      'no running sandbox for work; start one with "devc-sbx up --name work"',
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
    const execDeps = fakeDeps(home, runner);
    assertEquals(await exec(execDeps, 'work', []), 0);
    // A byte protocol (hc's --via) runs over exec: nothing of its own on stdout.
    assertEquals(execDeps.lines, []);
    const last = runner.calls.at(-1)!;
    // The saved remoteEnv (the placeholders) as -e pairs, then the rest.
    const policy = JSON.parse(
      await Deno.readTextFile(
        statePaths(home, 'work').policy,
      ),
    );
    const envPairs = last.args.flatMap((a, i) =>
      last.args[i - 1] === '-e' ? [a] : []
    );
    assertEquals(envPairs, [
      `GH_TOKEN=${policy.placeholder}`,
      `DEVC_SBX_TOKEN=${policy.placeholder}`,
    ]);
    assertEquals(
      last.args.filter((a, i) => a !== '-e' && last.args[i - 1] !== '-e'),
      [
        'exec',
        '-i',
        '-u',
        'vscode',
        '-w',
        '/x',
        's1',
        '/bin/bash',
        '-l',
      ],
    );
    await exec(fakeDeps(home, runner), 'work', ['git', 'status']);
    assertEquals(runner.calls.at(-1)!.args.slice(-3), ['s1', 'git', 'status']);
  });
});

Deno.test('status reports containers, workspace, repos and policy', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const runner = new FakeRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-x-proxy\tproxy\trunning\tdefault\n',
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await status(deps, 'work'), 0);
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
    assertEquals(text.includes('audit'), false);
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
    const paths = statePaths(home, 'work');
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
      ['{ "runArgs": ["--network=host"] }', 'only way out is the proxy'],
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
  });
});

Deno.test('warnings: up, "already up" and status name risky settings every run', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await writeUser(
      home,
      '{ "runArgs": ["--pid=host", "--device", "/dev/kvm", "--device=/dev/net/tun"] }',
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
    const riskLine =
      "devc-sbx: WARNING: the user devcontainer weakens the sandbox: --pid=host (the sandbox sees and can signal this machine's processes), --device /dev/kvm (the sandbox has a host device), device /dev/sgx [Feature " +
      kvm + '] (the sandbox has a host device)';

    const deps = fakeDeps(home, healthyRunner(), dc);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.errs.filter((e) => e.includes('WARNING')), [
      riskLine,
    ]);

    const again = fakeDeps(home, runningRunner());
    assertEquals(await up(again, folder), 0);
    assertStringIncludes(again.lines.join('\n'), 'already up');
    assertEquals(again.errs.filter((e) => e.includes('WARNING')), [
      riskLine,
    ]);

    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, 'work'), 0);
    assertStringIncludes(
      st.lines.join('\n'),
      `user devcontainer: ${home}/.config/devc-sbx/devc.jsonc`,
    );
    assertEquals(st.errs.filter((e) => e.includes('WARNING')), [
      riskLine,
    ]);

    // Another risky setting alone; with nothing risky, nothing.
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
    await status(st2, 'work');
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
    assertEquals(await status(st, 'work'), 0);
    assertEquals(st.errs.filter((e) => e.includes('WARNING')), []);
  });
});

Deno.test('status: no user file is "none"', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t);
    const deps = fakeDeps(home, new FakeRunner());
    assertEquals(await status(deps, 'work'), 0);
    assertStringIncludes(deps.lines.join('\n'), 'user devcontainer: none');
  });
});

Deno.test('reload says the user file takes build', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await reload(deps, 'work'), 0);
    assertStringIncludes(
      deps.lines.at(-1)!,
      'workspace or the user devcontainer take "devc-sbx build"',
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
    await Deno.writeTextFile(`${dir}/config.jsonc`, '{ "agents": [] }');
    const d2 = fakeDeps(home, new FakeRunner());
    assertEquals(await init(d2), 0);
    assertEquals(d2.lines, [
      `kept ${dir}/config.jsonc`,
      `wrote ${dir}/devc.jsonc`,
    ]);
    assertEquals(
      await Deno.readTextFile(`${dir}/config.jsonc`),
      '{ "agents": [] }',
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
    const paths = statePaths(home, 'work');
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
    // The devcontainer CLI still gets the host folder; the label stays a host path.
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', folder]);
    assert(merged.runArgs.includes(`--label=devc-sbx.folder=${folder}`));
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
        statePaths(home, 'work').devcontainerJson,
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
    const paths = statePaths(home, 'work');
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
    assertEquals(await status(deps, 'work'), 0);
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
    assertEquals(await status(deps, 'work'), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      `workspace: bind, the folder is /workspaces in the sandbox (agent-written files land in ${folder}) — the running sandbox has it at ${folder}; "devc-sbx build" to apply`,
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
    assertEquals(await status(deps, 'work'), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      'repos: cannot be sandboxed: ',
    );
    assertStringIncludes(deps.lines.join('\n'), 'is outside');
  });
});

// Volume mode and rm.

/** The config for a volume sandbox (target: the default unless given). */
function volConfig(target?: string): string {
  return wsConfig(target);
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

Deno.test('up without arguments: the volume sandbox default; nothing of the cwd walked or mounted', async () => {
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
    // Run from inside the folder: without PATH, the current folder plays no part.
    deps.cwd = `${folder}/app`;
    assertEquals(await up(deps, undefined), 0);
    const id = 'default';
    const paths = statePaths(home, id);
    const vol = `devc-sbx-${id}-workspace`;
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.record)),
      { name: 'default', mode: 'volume' },
    );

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
    assertEquals(JSON.stringify(merged).includes(folder), false);
    // The devcontainer CLI's local folder is the state's devcontainer/ dir.
    assertEquals(dc.calls[0].slice(1, 3), [
      '--workspace-folder',
      paths.devcontainerDir,
    ]);
    assertEquals(dc.calls[0].slice(-4), [
      '--id-label',
      'devc-sbx.name=default',
      '--id-label',
      'devc-sbx.role=sandbox',
    ]);
    assertEquals(dc.ups[0].slice(1, 3), [
      '--workspace-folder',
      paths.devcontainerDir,
    ]);
    assertEquals(merged.name, 'devc-sbx default');
    assert(merged.runArgs.includes('--hostname=default'));
    assert(merged.runArgs.includes('--name=devc-sbx-default-sandbox'));
    assert(merged.runArgs.includes('--network=devc-sbx-default-int'));
    assert(merged.runArgs.includes('--label=devc-sbx.mode=volume'));
    assertEquals(
      (merged.runArgs as string[]).some((a) => a.includes('devc-sbx.folder')),
      false,
    );
    const proxyRun = argsOf(runner.find('docker', 'run', '-d'));
    assertEquals(proxyRun[3], 'devc-sbx-default-proxy');
    assert(proxyRun.includes('devc-sbx.name=default'));
    assert(proxyRun.includes('devc-sbx.mode=volume'));
    assertEquals(proxyRun.some((a) => a.includes('devc-sbx.folder')), false);
    // No git ran anywhere but devc-sbx's cache dir.
    for (const c of runner.calls.filter((c) => c.cmd === 'git')) {
      assertEquals(c.args.slice(0, 2), ['-C', `${home}/.cache/devc-sbx`]);
    }
    assertEquals(
      runner.find('docker', 'volume', 'create').map((c) => c.args),
      [
        ['volume', 'create', 'devc-sbx-proxy-cache'],
        ['volume', 'create', '--label', `devc-sbx.name=${id}`, vol],
        [
          'volume',
          'create',
          '--label',
          `devc-sbx.name=${id}`,
          `devc-sbx-${id}-herdr-core`,
        ],
      ],
    );
    // No hooks dirs made in the folder.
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
      { target: '/workspaces', volume: vol },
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
    const { home } = await setup(t, volConfig('/srv/ws'));
    await writeUser(
      home,
      JSON.stringify({
        mounts: ['type=volume,source=nm,target=/srv/ws/app/node_modules'],
      }),
    );
    const runner = healthyRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner), undefined),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, 'inside /srv/ws');
    assertEquals(runner.calls, []);
  });
});

Deno.test('volume mode down keeps the volume', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), undefined);
    const runner = new FakeRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-x-proxy\tproxy\trunning\tdefault\n',
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await down(deps, 'default'), 0);
    assertEquals(runner.find('docker', 'network', 'rm').length, 1);
    assertEquals(runner.find('docker', 'volume', 'rm'), []);
    assertStringIncludes(deps.lines.join('\n'), '(volumes kept)');
  });
});

Deno.test('volume mode status: running, stopped, and the volume not created yet', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), undefined);
    const vol = `devc-sbx-${'default'}-workspace`;

    const running = runningRunner().on(starts('docker', 'exec'), {
      stdout: UNPUSHED_OUT,
    });
    let deps = fakeDeps(home, running);
    assertEquals(await status(deps, 'default'), 0);
    let text = deps.lines.join('\n');
    assertStringIncludes(
      text,
      `workspace: volume ${vol} at /workspaces (nothing written to this machine)\n` +
        '  /workspaces/app: 2 unpushed commit(s) on main, feat (no upstream); 3 uncommitted file(s)',
    );
    assertEquals(text.includes('/workspaces/clean'), false);
    assertEquals(text.includes('\nrepos:'), false);
    // The listing ran in the sandbox, at the target.
    const execArgs = argsOf(running.find('docker', 'exec'));
    assertEquals(execArgs.slice(-2), ['sh', '/workspaces']);

    const stopped = new FakeRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-x-proxy\tproxy\texited\tdefault\n',
    });
    deps = fakeDeps(home, stopped);
    assertEquals(await status(deps, 'default'), 0);
    text = deps.lines.join('\n');
    assertStringIncludes(text, '  start it (devc-sbx up) to see unpushed work');
    assertEquals(stopped.find('docker', 'exec'), []);

    const absent = new FakeRunner().on(starts('docker', 'volume', 'inspect'), {
      code: 1,
    });
    deps = fakeDeps(home, absent);
    assertEquals(await status(deps, 'default'), 0);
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
    await up(fakeDeps(home, healthyRunner()), undefined);
    const id = 'default';
    const paths = statePaths(home, id);
    const runner = rmRunner(id);
    const deps = fakeDeps(home, runner);
    assertEquals(await rm(deps, 'default', { yes: true }), 0);
    // Only volumes carrying this sandbox's name label are listed, and those are removed.
    assertEquals(argsOf(runner.find('docker', 'volume', 'ls')), [
      'volume',
      'ls',
      '--filter',
      `label=devc-sbx.name=${id}`,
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
    // A volume sandbox mounts no folder.
    assertEquals(text.includes('is not touched'), false);
    assertStringIncludes(text, 'devc-sbx: removed the sandbox default');
    assertEquals(
      runner.find('docker', 'volume', 'rm').flatMap((c) => c.args)
        .includes('devc-sbx-proxy-cache'),
      false,
    );
  });
});

Deno.test('rm: a stopped sandbox cannot list unpushed work; declined removes nothing', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), undefined);
    const id = 'default';
    const runner = rmRunner(id, false);
    const deps = { ...fakeDeps(home, runner), isTty: true };
    deps.answers.push('n');
    assertEquals(await rm(deps, 'default'), 1);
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
    assertEquals(await rm(yes, 'default'), 0);
  });
});

Deno.test('rm: not a terminal and no --yes is exit 2; an unknown name is exit 2', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), undefined);
    const id = 'default';
    const runner = rmRunner(id);
    const err = await assertRejects(
      () => rm(fakeDeps(home, runner), undefined),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(err.message, 'rm needs --yes when not run from a terminal');
    assertEquals(runner.find('docker', 'volume', 'rm'), []);

    const deps = fakeDeps(
      home,
      new FakeRunner().on(starts('docker', 'network', 'inspect'), { code: 1 }),
    );
    const unknown = await assertRejects(
      () => rm(deps, 'nope', { yes: true }),
      SandboxError,
    );
    assertEquals(unknown.code, 2);
    assertEquals(
      unknown.message,
      'no sandbox named nope; "devc-sbx ls" lists them',
    );
    assertEquals(deps.lines, []);
  });
});

Deno.test('rm in bind mode says the folder is not touched', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const id = 'work';
    const runner = rmRunner(id, true, []);
    const deps = fakeDeps(home, runner);
    assertEquals(await rm(deps, 'work', { yes: true }), 0);
    assertEquals(deps.errs, []);
    assertStringIncludes(
      deps.lines.join('\n'),
      `  the folder ${folder} is not touched`,
    );
    assertEquals(runner.find('docker', 'volume', 'rm'), []);
    assertEquals(runner.find('docker', 'exec'), []);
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

Deno.test('up with a target: relative worktrees enabled in place where missing, before the sandbox', async () => {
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
  for (const [config, volume] of [[CONFIG, false], [volConfig(), true]]) {
    await withTemp(async (t) => {
      const { home, folder } = await setup(t, config as string);
      const before = await Deno.readTextFile(`${folder}/app/.git/config`);
      const runner = healthyRunner();
      const deps = fakeDeps(home, runner);
      deps.cwd = folder;
      assertEquals(await up(deps, volume ? undefined : folder), 0);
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

const CLAUDE_TOKEN = 'sk-ant-oat01-REALclaudeTOKEN0123456789';

function claudeConfig(agents: string[] = ['claude', 'pi']): string {
  return JSON.stringify({
    agents,
    workspace: { target: 'host' },
    services: {
      github: { repos: { 'o/r': {} } },
      claude: { credential: { env: 'CLAUDE_SBX_TOKEN' } },
    },
  });
}

Deno.test('up with services.claude: the credential only in secrets/, a placeholder in the sandbox', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, claudeConfig());
    const runner = healthyRunner();
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    deps.envVars.CLAUDE_SBX_TOKEN = CLAUDE_TOKEN;
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, 'work');

    assertEquals(
      await Deno.readTextFile(paths.anthropicCredential),
      CLAUDE_TOKEN + '\n',
    );
    assertEquals(
      (await Deno.stat(paths.anthropicCredential)).mode! & 0o777,
      0o600,
    );
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policyProblems(policy), []);
    assertEquals(policy.version, 2);
    assertEquals(policy.anthropic.header, 'authorization-bearer');
    assertEquals(policy.anthropic.hosts, ['api.anthropic.com']);
    const ph = policy.anthropic.placeholder as string;
    assertMatch(ph, /^sk-ant-oat01-DEVCSBX_[0-9A-Za-z]{40}$/);
    assertNotEquals(ph.slice('sk-ant-oat01-'.length), policy.placeholder);

    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(merged.remoteEnv.CLAUDE_CODE_OAUTH_TOKEN, ph);
    assertEquals(merged.remoteEnv.ANTHROPIC_OAUTH_TOKEN, ph);
    assertEquals(merged.remoteEnv.ANTHROPIC_API_KEY, undefined);
    assertEquals(
      Object.keys(merged.containerEnv).filter((k) =>
        /ANTHROPIC|CLAUDE_CODE/.test(k)
      ),
      [],
    );
    assertEquals(merged.containerEnv.CLAUDE_CONFIG_DIR, '/home/vscode/.claude');

    const proxyRun = argsOf(runner.find('docker', 'run', '-d'));
    const i = proxyRun.indexOf('--anthropic-credential-file');
    assertEquals(proxyRun[i + 1], '/run/devc-sbx/anthropic-credential');

    // The real value nowhere else: files, command lines, output.
    for (const file of await filesUnder(paths.dir)) {
      if (file === paths.anthropicCredential) continue;
      assertEquals(
        (await Deno.readTextFile(file)).includes('REALclaude'),
        false,
        file,
      );
    }
    for (const c of runner.calls) {
      assertEquals(c.args.join(' ').includes('REALclaude'), false);
    }
    for (const l of [...deps.lines, ...deps.errs]) {
      assertEquals(l.includes('REALclaude'), false, l);
    }
    assertStringIncludes(
      deps.lines.join('\n'),
      '  claude: setup token held by the proxy, used on api.anthropic.com',
    );
    assertEquals(deps.lines.some((l) => l.includes('not configured')), false);
  });
});

Deno.test('up: an API key goes to ANTHROPIC_API_KEY; an unknown prefix is refused unechoed', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, claudeConfig(['opencode']));
    const deps = fakeDeps(home, healthyRunner());
    deps.envVars.CLAUDE_SBX_TOKEN = 'sk-ant-api03-REALkey';
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, 'work');
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policy.anthropic.header, 'x-api-key');
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(
      merged.remoteEnv.ANTHROPIC_API_KEY,
      policy.anthropic.placeholder,
    );
    assertEquals(merged.remoteEnv.CLAUDE_CODE_OAUTH_TOKEN, undefined);

    const bad = healthyRunner();
    const badDeps = fakeDeps(home, bad);
    badDeps.envVars.CLAUDE_SBX_TOKEN = 'xyz-SECRET';
    const err = await assertRejects(() => up(badDeps, folder), SandboxError);
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      'services.claude.credential: not a Claude',
    );
    assertEquals(err.message.includes('SECRET'), false);
    assertEquals(bad.find('docker', 'run').length, 0);
  });
});

Deno.test('up without services.claude: the note once at up, nothing at status or reload; no credential file', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    const note = deps.lines.filter((l) => l.includes('claude: not configured'));
    assertEquals(note, [
      '  claude: not configured (services.claude); each sandbox keeps its own Claude login (see "Claude without a login" in the README)',
    ]);
    const paths = statePaths(home, 'work');
    await assertRejects(() => Deno.stat(paths.anthropicCredential));
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals('anthropic' in policy, false);
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(merged.remoteEnv.CLAUDE_CODE_OAUTH_TOKEN, undefined);

    const r = fakeDeps(home, runningRunner());
    assertEquals(await reload(r, 'work'), 0);
    assertEquals(r.lines.some((l) => l.includes('not configured')), false);

    // No agent that could use it: no note.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({ agents: ['copilot'], workspace: { target: 'host' } }),
    );
    const other = fakeDeps(home, healthyRunner());
    assertEquals(await up(other, folder), 0);
    assertEquals(other.lines.some((l) => l.includes('not configured')), false);
  });
});

Deno.test('reload reads the Claude credential again, keeps its placeholder, refuses a kind change', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, claudeConfig());
    const deps = fakeDeps(home, healthyRunner());
    deps.envVars.CLAUDE_SBX_TOKEN = CLAUDE_TOKEN;
    await up(deps, folder);
    const paths = statePaths(home, 'work');
    const first = JSON.parse(await Deno.readTextFile(paths.policy));

    const rr = runningRunner();
    const r = fakeDeps(home, rr);
    r.envVars.CLAUDE_SBX_TOKEN = 'sk-ant-oat01-ROTATED';
    assertEquals(await reload(r, 'work'), 0);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(second.anthropic, first.anthropic);
    assertEquals(second.placeholder, first.placeholder);
    assertEquals(
      await Deno.readTextFile(paths.anthropicCredential),
      'sk-ant-oat01-ROTATED\n',
    );
    assertEquals(argsOf(rr.find('docker', 'kill')).at(-1), 'p1');

    // An API key now: the sandbox's env was set at up, so down and up.
    const kr = runningRunner();
    const k = fakeDeps(home, kr);
    k.envVars.CLAUDE_SBX_TOKEN = 'sk-ant-api03-NEW';
    const err = await assertRejects(() => reload(k, 'work'), SandboxError);
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      'started with a "claude setup-token" token and the config now gives a Console API key; run "devc-sbx build"',
    );
    assertEquals(kr.find('docker', 'kill').length, 0);
    assertEquals(
      await Deno.readTextFile(paths.anthropicCredential),
      'sk-ant-oat01-ROTATED\n',
    );

    // Removed from the config: the same.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({ workspace: { target: 'host' } }),
    );
    await assertRejects(
      () => reload(fakeDeps(home, runningRunner()), 'work'),
      SandboxError,
      'now gives no Claude credential',
    );
  });
});

/** The words `sh` makes of `text`. */
async function shWords(text: string): Promise<string[]> {
  const out = await new Deno.Command('sh', {
    args: ['-c', `for w in ${text}; do printf '%s\\0' "$w"; done`],
  }).output();
  assertEquals(out.code, 0);
  return new TextDecoder().decode(out.stdout).split('\0').slice(0, -1);
}

Deno.test('up: the labelled herdr-core state volume, its mount, the Dockerfile step and the hc lines', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t);
    // A space and a quote in the folder: the sandbox's name is shell-safe whatever the folder.
    const folder = `${t}/My Repo's`;
    await makeRepo(`${folder}/app`);
    const runner = healthyRunner();
    const dc = new FakeDevcontainer();
    let volumeBeforeStart = false;
    const deps = fakeDeps(home, runner, dc);
    const id = 'my-repo-s';
    const vol = `devc-sbx-${id}-herdr-core`;
    const origRun = dc.run.bind(dc);
    dc.run = (args: string[]) => {
      if (args[0] === 'up') {
        volumeBeforeStart = runner.find('docker', 'volume', 'create')
          .some((c) => c.args.at(-1) === vol);
      }
      return origRun(args);
    };
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, id);
    assertEquals(
      runner.find('docker', 'volume', 'create').map((c) => c.args),
      [
        ['volume', 'create', 'devc-sbx-proxy-cache'],
        ['volume', 'create', '--label', `devc-sbx.name=${id}`, vol],
      ],
    );
    assert(
      volumeBeforeStart,
      'the volume is created before the sandbox starts',
    );
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assert(
      (merged.mounts as string[]).includes(
        `type=volume,source=${vol},target=/home/vscode/.local/state/herdr-core`,
      ),
    );
    assertStringIncludes(
      await Deno.readTextFile(`${paths.devcontainerDir}/Dockerfile`),
      'exit 1; fi \\\n && if [ -d /home/vscode ]; then o=$(stat -c %u:%g /home/vscode); for d in /home/vscode/.local /home/vscode/.local/state /home/vscode/.local/state/herdr-core; do [ -d "$d" ] || { mkdir "$d" && chown "$o" "$d"; }; done; chmod 700 /home/vscode/.local/state/herdr-core; fi \\\n',
    );

    const at = deps.lines.indexOf(
      'Open a shell in it with "devc-sbx exec my-repo-s".',
    );
    const [add, update] = deps.lines.slice(at - 2, at);
    assertEquals(
      update,
      '  herdr: after a rebuild: hc machine update devc-sbx-my-repo-s',
    );
    const prefix =
      '  herdr: add it to Herdr once: hc machine add --name devc-sbx-my-repo-s --install --via ';
    assert(add.startsWith(prefix), add);
    const via = add.slice(prefix.length);
    assertEquals(
      via,
      `'` + `'\\''/opt/devc-sbx'\\'' exec my-repo-s -- sh -c` + `'`,
    );
    // sh reads the --via value as one word: the command hc runs, which sh splits as below.
    const [command] = await shWords(via);
    assertEquals(await shWords(command), [
      '/opt/devc-sbx',
      'exec',
      'my-repo-s',
      '--',
      'sh',
      '-c',
    ]);
  });
});

Deno.test('herdrStatus: hc missing, failing or unreadable prints both lines', async () => {
  const both = [
    "  herdr: add it to Herdr once: hc machine add --name devc-sbx-acme --install --via ''\\''/opt/devc-sbx'\\'' exec acme -- sh -c'",
    '  herdr: after a rebuild: hc machine update devc-sbx-acme',
  ];
  const answers = [
    new Error('hc not found on PATH — install it'),
    { code: 2, stderr: 'boom' },
    { stdout: 'not json' },
    { stdout: '{"other":[]}' },
  ];
  for (const a of answers) {
    const runner = new FakeRunner().on(starts('hc'), a);
    assertEquals(await herdrStatus(runner, "'/opt/devc-sbx'", 'acme'), both);
    assertEquals(runner.find('hc', 'machine', 'update'), []);
  }
});

Deno.test('herdrStatus: listed is updated; not listed prints only the add line', async () => {
  const self = "'/opt/devc-sbx'";
  const machine = (over: Record<string, unknown>) => ({
    name: 'devc-sbx-acme',
    via: true,
    state: 'unreachable',
    // A devc-sbx at another path still matches: only the sandbox part counts.
    target: "'/elsewhere/deno' run '/x/main.ts' exec acme -- sh -c",
    ...over,
  });
  const ls = (...ms: unknown[]) => ({
    stdout: JSON.stringify({ machines: ms }),
  });
  const run = async (lsAnswer: object, updateAnswer: object = {}) => {
    const runner = new FakeRunner()
      .on(starts('hc', 'machine', 'ls', '--json'), lsAnswer)
      .on(starts('hc', 'machine', 'update', 'devc-sbx-acme'), updateAnswer);
    const lines = await herdrStatus(runner, self, 'acme');
    return { lines, updates: runner.find('hc', 'machine', 'update').length };
  };
  const addOnly = [(await run(ls()).then((r) => r.lines))[0]];
  assert(addOnly[0].startsWith('  herdr: add it to Herdr once: '));

  // Listed and updated.
  assertEquals(await run(ls(machine({}))), {
    lines: ['  herdr: updated devc-sbx-acme in Herdr'],
    updates: 1,
  });
  // Listed, and the update fails: the reason, then the manual command.
  assertEquals(
    await run(ls(machine({})), {
      code: 1,
      stderr: 'connecting\ndevc-sbx-acme is unreachable\n',
    }),
    {
      lines: [
        '  herdr: hc machine update devc-sbx-acme failed: devc-sbx-acme is unreachable',
        '  herdr: after a rebuild: hc machine update devc-sbx-acme',
      ],
      updates: 1,
    },
  );
  // Not listed: none, another name, the same name for another sandbox or not a --via machine.
  for (
    const a of [
      ls(),
      ls(machine({ name: 'other' })),
      ls(machine({ target: "'/opt/devc-sbx' exec acme-2 -- sh -c" })),
      ls(machine({ via: false, target: 'devc-sbx-acme' })),
    ]
  ) {
    assertEquals(await run(a), { lines: addOnly, updates: 0 });
  }
});

Deno.test('the Herdr machine name is devc-sbx-<name>', () => {
  assertEquals(herdrMachineName('acme'), 'devc-sbx-acme');
  assertEquals(herdrMachineName('default'), 'devc-sbx-default');
  // The longest name keeps the machine within herdr-core's 32 characters.
  assertEquals(herdrMachineName('a'.repeat(23)).length, 32);
});

Deno.test('selfCommand: a compiled binary alone; deno with run, permissions and main.ts', () => {
  assertEquals(
    selfCommand('/usr/local/bin/devc-sbx', 'file:///x/main.ts'),
    "'/usr/local/bin/devc-sbx'",
  );
  assertEquals(
    selfCommand('/home/u/.deno/bin/deno', 'file:///src/my%20tools/main.ts'),
    "'/home/u/.deno/bin/deno' run --allow-run --allow-read --allow-write --allow-env --allow-sys --allow-net '/src/my tools/main.ts'",
  );
});

Deno.test('up writes the sandbox env as login-shell exports: placeholders only', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    const paths = statePaths(home, 'work');
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    const text = await Deno.readTextFile(paths.loginEnv);
    for (
      const [k, v] of Object.entries({
        ...merged.containerEnv,
        ...merged.remoteEnv,
      })
    ) {
      assertStringIncludes(text, `\nexport ${k}='${v}'\n`);
    }
    assertStringIncludes(text, "export GH_TOKEN='DEVCSBX_");
    assertEquals(text.includes(TOKEN), false);
    assert(
      (merged.mounts as string[]).includes(
        `type=bind,source=${paths.loginEnv},target=/etc/profile.d/devc-sbx-env.sh,readonly`,
      ),
    );
  });
});

// services.jira

const JIRA_TOKEN = 'ATATT3xFfGF0REALjiraTOKEN0123456789';
const JIRA = {
  credential: { env: 'JIRA_SBX_TOKEN' },
  site: 'yourcompany.atlassian.net',
  email: 'you@example.com',
};

function jiraConfig(jira: Record<string, unknown> | null = {}): string {
  return JSON.stringify({
    agents: [],
    workspace: { target: 'host' },
    services: {
      github: { repos: { 'o/r': {} } },
      ...(jira === null ? {} : { jira: { ...JIRA, ...jira } }),
    },
  });
}

/** The acli login runs (`docker exec … sh -c 'printf … | acli jira auth login …'`). */
function logins(runner: FakeRunner): Call[] {
  return runner.calls.filter((c) =>
    c.cmd === 'docker' && c.args[0] === 'exec' &&
    c.args.some((a) => a.includes('acli jira auth login'))
  );
}

function jiraDeps(home: string, runner: FakeRunner, token = JIRA_TOKEN) {
  const deps = fakeDeps(home, runner);
  deps.envVars.JIRA_SBX_TOKEN = token;
  return deps;
}

Deno.test('up with services.jira: the token only in secrets/, acli installed and logged in with a placeholder', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    const runner = healthyRunner();
    const deps = jiraDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, 'work');

    assertEquals(
      await Deno.readTextFile(paths.jiraCredential),
      JIRA_TOKEN + '\n',
    );
    assertEquals((await Deno.stat(paths.jiraCredential)).mode! & 0o777, 0o600);
    assertEquals(deps.fetches.urls, [
      'https://yourcompany.atlassian.net/_edge/tenant_info',
    ]);
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policyProblems(policy), []);
    assertEquals(policy.version, 3);
    const ph = policy.jira.placeholder as string;
    assertMatch(ph, /^DEVCSBX_[0-9A-Za-z]{40}$/);
    assertNotEquals(ph, policy.placeholder);
    assertEquals(policy.jira, {
      placeholder: ph,
      email: 'you@example.com',
      site: 'yourcompany.atlassian.net',
      cloudId: FAKE_CLOUD_ID,
      hosts: ['api.atlassian.com'],
      write: false,
    });

    const proxyRun = argsOf(runner.find('docker', 'run', '-d'));
    const i = proxyRun.indexOf('--jira-credential-file');
    assertEquals(proxyRun[i + 1], '/run/devc-sbx/jira-token');

    const dockerfile = await Deno.readTextFile(
      `${paths.devcontainerDir}/Dockerfile`,
    );
    assertStringIncludes(dockerfile, 'update-ca-certificates');
    assert(dockerfile.endsWith(ACLI_STEP), dockerfile);

    // The login: once, as the remote user, after the proxy started, with the placeholder.
    const login = logins(runner);
    assertEquals(login.length, 1);
    assertEquals(login[0].args.slice(0, 1), ['exec']);
    assertEquals(login[0].args[login[0].args.indexOf('-u') + 1], 'vscode');
    assertEquals(login[0].args.slice(-7), [
      'sh',
      '-c',
      'printf %s "$1" | acli jira auth login --site "$2" --email "$3" --token',
      'sh',
      ph,
      'yourcompany.atlassian.net',
      'you@example.com',
    ]);
    assert(
      runner.calls.indexOf(login[0]) >
        runner.calls.indexOf(runner.find('docker', 'run', '-d')[0]),
    );

    // The real value nowhere else: files, command lines, output.
    for (const file of await filesUnder(paths.dir)) {
      if (file === paths.jiraCredential) continue;
      assertEquals(
        (await Deno.readTextFile(file)).includes('REALjira'),
        false,
        file,
      );
    }
    for (const c of runner.calls) {
      assertEquals(c.args.join(' ').includes('REALjira'), false);
    }
    for (const l of [...deps.lines, ...deps.errs]) {
      assertEquals(l.includes('REALjira'), false, l);
    }
    assertStringIncludes(
      deps.lines.join('\n'),
      '  jira: API token held by the proxy, used on api.atlassian.com for yourcompany.atlassian.net; read-only',
    );
  });
});

Deno.test('up without services.jira: no acli, no login, no token file, no jira line', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig(null));
    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, 'work');
    await assertRejects(() => Deno.stat(paths.jiraCredential));
    const dockerfile = await Deno.readTextFile(
      `${paths.devcontainerDir}/Dockerfile`,
    );
    assertEquals(dockerfile.includes('acli'), false);
    assertEquals(logins(runner), []);
    assertEquals(deps.fetches.urls, []);
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policy.version, 1);
    assertEquals(deps.lines.some((l) => l.includes('jira')), false);
  });
});

Deno.test('up with services.jira: a write switch prints "writes allowed"', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig({ write: true }));
    const deps = jiraDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      '  jira: API token held by the proxy, used on api.atlassian.com for yourcompany.atlassian.net; writes allowed',
    );
  });
});

Deno.test('up with services.jira: no cloud id is exit 1 before anything starts; a failed login is exit 1, the sandbox left running', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    const runner = healthyRunner();
    const deps = jiraDeps(home, runner);
    deps.fetches.answer = () => new Response('', { status: 404 });
    const err = await assertRejects(() => up(deps, folder), SandboxError);
    assertEquals(err.code, 1);
    assertStringIncludes(
      err.message,
      'services.jira.site: could not read the cloud id of yourcompany.atlassian.net',
    );
    assertEquals(runner.find('docker', 'run').length, 0);
    assertEquals((deps.devcontainer as FakeDevcontainer).ups.length, 0);

    const lr = healthyRunner().on(
      (c) => c.cmd === 'docker' && c.args[0] === 'exec',
      { code: 1, stdout: '\x1b[31m✗ Error: Unauthorized\x1b[0m\n' },
    );
    const ld = jiraDeps(home, lr);
    const lerr = await assertRejects(() => up(ld, folder), SandboxError);
    assertEquals(lerr.code, 1);
    assertEquals(
      lerr.message,
      'services.jira: acli login failed: ✗ Error: Unauthorized',
    );
    assertEquals(lr.find('docker', 'rm').length, 0);
    assertEquals(lr.find('docker', 'run', '-d').length, 1);
  });
});

Deno.test('reload with services.jira: placeholder kept, token and rules re-read; login again only when site or email changed', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    await up(jiraDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const first = JSON.parse(await Deno.readTextFile(paths.policy));
    const writeConfig = (jira: Record<string, unknown> | null) =>
      Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        jiraConfig(jira),
      );

    // A rotated token and write: true: the policy and secrets change, no login.
    await writeConfig({ write: true });
    const rr = runningRunner();
    const r = jiraDeps(home, rr, 'ATATT3xROTATED');
    assertEquals(await reload(r, 'work'), 0);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(second.jira, { ...first.jira, write: true });
    assertEquals(second.placeholder, first.placeholder);
    assertEquals(
      await Deno.readTextFile(paths.jiraCredential),
      'ATATT3xROTATED\n',
    );
    assertEquals(r.fetches.urls, [
      'https://yourcompany.atlassian.net/_edge/tenant_info',
    ]);
    assertEquals(argsOf(rr.find('docker', 'kill')).at(-1), 'p1');
    assertEquals(logins(rr), []);
    assertStringIncludes(r.lines.join('\n'), '; writes allowed');

    // Another site: its cloud id, then the login again, after the SIGHUP.
    const otherId = 'ffffffff-4e5f-6789-abcd-ef0123456789';
    await writeConfig({ site: 'other.atlassian.net' });
    const sr = runningRunner();
    const s = jiraDeps(home, sr);
    s.fetches.answer = () => Response.json({ cloudId: otherId });
    assertEquals(await reload(s, 'work'), 0);
    const third = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(third.jira.site, 'other.atlassian.net');
    assertEquals(third.jira.cloudId, otherId);
    assertEquals(third.jira.placeholder, first.jira.placeholder);
    assertEquals(s.fetches.urls, [
      'https://other.atlassian.net/_edge/tenant_info',
    ]);
    const login = logins(sr);
    assertEquals(login.length, 1);
    assertEquals(login[0].args.slice(-3), [
      first.jira.placeholder,
      'other.atlassian.net',
      'you@example.com',
    ]);
    assert(
      sr.calls.indexOf(login[0]) >
        sr.calls.indexOf(sr.find('docker', 'kill')[0]),
    );

    // Another email: the login again.
    await writeConfig({ site: 'other.atlassian.net', email: 'me@example.org' });
    const er = runningRunner();
    const e = jiraDeps(home, er);
    e.fetches.answer = () => Response.json({ cloudId: otherId });
    assertEquals(await reload(e, 'work'), 0);
    assertEquals(logins(er).length, 1);
    assertEquals(logins(er)[0].args.at(-1), 'me@example.org');

    // No cloud id: exit 1, nothing changed.
    const before = await Deno.readTextFile(paths.policy);
    const fr = runningRunner();
    const f = jiraDeps(home, fr);
    f.fetches.answer = () => new TypeError('dns error');
    const ferr = await assertRejects(() => reload(f, 'work'), SandboxError);
    assertEquals(ferr.code, 1);
    assertEquals(await Deno.readTextFile(paths.policy), before);
    assertEquals(fr.find('docker', 'kill').length, 0);

    // Removed from the config: the image has acli; build to change it.
    await writeConfig(null);
    const xr = runningRunner();
    const xerr = await assertRejects(
      () => reload(jiraDeps(home, xr), 'work'),
      SandboxError,
    );
    assertEquals(xerr.code, 2);
    assertEquals(
      xerr.message,
      'services.jira: the sandbox was started with it; run "devc-sbx build" to change it',
    );
    assertEquals(xr.find('docker', 'kill').length, 0);
  });
});

Deno.test('reload refuses adding services.jira to a sandbox started without it', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig(null));
    await up(fakeDeps(home, healthyRunner()), folder);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      jiraConfig(),
    );
    const rr = runningRunner();
    const err = await assertRejects(
      () => reload(jiraDeps(home, rr), 'work'),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'services.jira: the sandbox was started without it; run "devc-sbx build" to change it',
    );
    assertEquals(rr.find('docker', 'kill').length, 0);
  });
});

Deno.test('status prints the jira line from the policy', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    await up(jiraDeps(home, healthyRunner()), folder);
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await status(deps, 'work'), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      '  jira: API token held by the proxy, used on api.atlassian.com for yourcompany.atlassian.net; read-only',
    );
  });
});

// Names: which sandbox up, build and the [NAME] commands are about.

Deno.test('up PATH: a bind sandbox named after the folder; its record written once', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const dc = new FakeDevcontainer();
    assertEquals(await up(fakeDeps(home, healthyRunner(), dc), folder), 0);
    const paths = statePaths(home, 'work');
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.record)),
      { name: 'work', mode: 'bind', folder },
    );
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', folder]);
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assert(merged.runArgs.includes('--hostname=work'));
    assert(merged.runArgs.includes('--label=devc-sbx.mode=bind'));
    assert(merged.runArgs.includes(`--label=devc-sbx.folder=${folder}`));
    // A second up (and a build) never rewrites it.
    const marked = JSON.stringify({
      name: 'work',
      mode: 'bind',
      folder,
      mark: 1,
    });
    await Deno.writeTextFile(paths.record, marked);
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    assertEquals(
      await build(fakeDeps(home, healthyRunner()), undefined, {
        name: 'work',
      }),
      0,
    );
    assertEquals(await Deno.readTextFile(paths.record), marked);
  });
});

Deno.test('up . --name acme-2 beside acme; up --name scratch is a volume sandbox', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(
      await up(fakeDeps(home, healthyRunner()), folder, { name: 'acme' }),
      0,
    );
    const deps = fakeDeps(home, healthyRunner());
    deps.cwd = folder;
    assertEquals(await up(deps, '.', { name: 'acme-2' }), 0);
    assertEquals(
      JSON.parse(await Deno.readTextFile(statePaths(home, 'acme-2').record)),
      { name: 'acme-2', mode: 'bind', folder },
    );
    // A volume sandbox needs a target path (CONFIG's is "host").
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig(),
    );
    const scratch = new FakeDevcontainer();
    assertEquals(
      await up(fakeDeps(home, healthyRunner(), scratch), undefined, {
        name: 'scratch',
      }),
      0,
    );
    assertEquals(
      JSON.parse(await Deno.readTextFile(statePaths(home, 'scratch').record)),
      { name: 'scratch', mode: 'volume' },
    );
    assertEquals(scratch.ups[0].slice(1, 3), [
      '--workspace-folder',
      statePaths(home, 'scratch').devcontainerDir,
    ]);
    // Two sandboxes on the current folder: a NAME is needed.
    const inFolder = fakeDeps(home, runningRunner());
    inFolder.cwd = `${folder}/app`;
    const err = await assertRejects(
      () => status(inFolder, undefined),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'the current folder is in the sandboxes acme and acme-2; name one (devc-sbx ls lists them)',
    );
  });
});

Deno.test('up refusals are exit 2 before Docker', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const other = `${t}/other`;
    await makeRepo(`${other}/x`);
    await writeSandboxRecord(home, { name: 'work', mode: 'bind', folder });
    await writeSandboxRecord(home, { name: 'default', mode: 'volume' });
    const gone = `${t}/gone`;
    await writeSandboxRecord(home, {
      name: 'gone',
      mode: 'bind',
      folder: gone,
    });
    const cases: Array<[() => Promise<number>, string]> = [
      [
        () => up(fakeDeps(home, runner), other, { name: 'work' }),
        `sandbox "work" mounts ${folder}; use --name for another sandbox`,
      ],
      [
        () => up(fakeDeps(home, runner), folder, { name: 'default' }),
        'sandbox "default" is a volume sandbox; "devc-sbx rm default" first, or pick another name',
      ],
      [
        () => up(fakeDeps(home, runner), undefined, { name: 'my box' }),
        '--name: "my box" may hold only a-z, 0-9, "." and "-"',
      ],
      [
        () => build(fakeDeps(home, runner), folder, { name: 'Acme' }),
        '--name: "Acme" may hold only a-z, 0-9, "." and "-"',
      ],
      [
        () => up(fakeDeps(home, runner), undefined, { name: 'gone' }),
        `sandbox "gone" mounts ${gone}, which no longer exists; "devc-sbx rm gone" removes the sandbox`,
      ],
      [
        () => up(fakeDeps(home, runner), `${t}/___`),
        `no such folder: ${t}/___`,
      ],
    ];
    const runner = healthyRunner();
    for (const [fn, message] of cases) {
      const err = await assertRejects(fn, SandboxError);
      assertEquals(err.code, 2);
      assertEquals(err.message, message);
    }
    await Deno.mkdir(`${t}/___`);
    const unnamed = await assertRejects(
      () => up(fakeDeps(home, runner), `${t}/___`),
      SandboxError,
    );
    assertEquals(
      unnamed.message,
      'cannot name a sandbox after the folder "___"; pass --name NAME',
    );
    // "host" is for a folder only.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig('host'),
    );
    const host = await assertRejects(
      () => up(fakeDeps(home, runner), undefined),
      SandboxError,
    );
    assertEquals(host.code, 2);
    assertEquals(
      host.message,
      'config: workspace.target: "host" is for a sandbox on a folder (devc-sbx up PATH); a volume sandbox needs a path such as /workspaces',
    );
    assertEquals(runner.calls, []);
  });
});

Deno.test('up --name on a bind record restarts it on its folder, from anywhere', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(
      await up(fakeDeps(home, healthyRunner()), folder, { name: 'acme' }),
      0,
    );
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, healthyRunner(), dc);
    assertEquals(await up(deps, undefined, { name: 'acme' }), 0);
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', folder]);
    // PATH equal to the record's folder: the same.
    const same = new FakeDevcontainer();
    assertEquals(
      await up(fakeDeps(home, healthyRunner(), same), `${folder}/.`, {
        name: 'acme',
      }),
      0,
    );
    assertEquals(same.ups[0].slice(1, 3), ['--workspace-folder', folder]);
  });
});

Deno.test('labelled resources without a record: up is exit 1, build goes on as a new sandbox', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = runningRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner), folder),
      SandboxError,
    );
    assertEquals(err.code, 1);
    assertEquals(
      err.message,
      `the sandbox's state is missing or damaged; run "devc-sbx build"`,
    );
    assertEquals(runner.find('gh'), []);
    await assertRejects(() => Deno.stat(statePaths(home, 'work').record));
    // A damaged record: the same.
    await writeSandboxRecord(home, { name: 'default', mode: 'volume' });
    await Deno.writeTextFile(statePaths(home, 'default').record, 'nope');
    const damaged = await assertRejects(
      () => up(fakeDeps(home, healthyRunner()), undefined),
      SandboxError,
    );
    assertEquals(damaged.code, 1);

    assertEquals(await build(fakeDeps(home, runningRunner()), folder), 0);
    assertEquals(
      JSON.parse(await Deno.readTextFile(statePaths(home, 'work').record)),
      { name: 'work', mode: 'bind', folder },
    );
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig(),
    );
    assertEquals(await build(fakeDeps(home, healthyRunner()), undefined), 0);
    assertEquals(
      JSON.parse(await Deno.readTextFile(statePaths(home, 'default').record)),
      { name: 'default', mode: 'volume' },
    );
  });
});

Deno.test('a volume sandbox: a devc.jsonc mount of ${localWorkspaceFolder} is refused', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, wsConfig());
    await writeUser(
      home,
      JSON.stringify({
        mounts: [
          'type=bind,source=${localWorkspaceFolder},target=/mnt/state',
        ],
      }),
    );
    const runner = healthyRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner), undefined),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, `${home}/.cache/devc-sbx`);
    assertEquals(runner.calls, []);
  });
});

Deno.test('down, status, rm, exec and reload resolve the name; an unknown one is exit 2', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    // From inside the folder, no NAME: the bind sandbox holding it.
    const inside = fakeDeps(home, runningRunner());
    inside.cwd = `${folder}/app`;
    assertEquals(await status(inside, undefined), 0);
    assertEquals(inside.lines[0], 'sandbox: work');
    assertEquals(
      argsOf(
        (inside.runner as FakeRunner).find('docker', 'ps'),
      ).includes('label=devc-sbx.name=work'),
      true,
    );
    const ex = fakeDeps(home, runningRunner());
    ex.cwd = folder;
    assertEquals(await exec(ex, undefined, ['true']), 0);
    // Elsewhere, no NAME: default, which does not exist.
    const absent = () =>
      new FakeRunner().on(starts('docker', 'network', 'inspect'), { code: 1 });
    const unknown: Array<[string, (r: FakeRunner) => Promise<number>]> = [
      ['default', (r) => down(fakeDeps(home, r), undefined)],
      ['nope', (r) => down(fakeDeps(home, r), 'nope')],
      ['nope', (r) => status(fakeDeps(home, r), 'nope')],
      ['nope', (r) => rm(fakeDeps(home, r), 'nope', { yes: true })],
      ['nope', (r) => exec(fakeDeps(home, r), 'nope', [])],
      ['nope', (r) => reload(fakeDeps(home, r), 'nope')],
      // Not a valid name: unknown too, before Docker.
      ['Not A Name', (r) => status(fakeDeps(home, r), 'Not A Name')],
    ];
    for (const [name, fn] of unknown) {
      const r = absent();
      const err = await assertRejects(() => fn(r), SandboxError);
      assertEquals(err.code, 2);
      assertEquals(
        err.message,
        `no sandbox named ${name}; "devc-sbx ls" lists them`,
      );
      assertEquals(r.find('docker', 'rm'), []);
      assertEquals(r.find('docker', 'exec'), []);
    }
    // Labelled resources without a record still make a known sandbox: rm removes them.
    await Deno.remove(statePaths(home, 'work').record);
    const leftover = new FakeRunner().on(starts('docker', 'ps'), {
      stdout: 'p1\tdevc-sbx-work-proxy\tproxy\texited\tdefault\n',
    });
    const deps = fakeDeps(home, leftover);
    assertEquals(await rm(deps, 'work', { yes: true }), 0);
    assertEquals(argsOf(leftover.find('docker', 'rm')), ['rm', '-f', 'p1']);
    await assertRejects(() => Deno.stat(statePaths(home, 'work').dir));
  });
});

Deno.test('ls: one row per sandbox, sorted; the empty case', async () => {
  await withTemp(async (home) => {
    const empty = fakeDeps(home, new FakeRunner());
    assertEquals(await ls(empty), 0);
    assertEquals(
      empty.lines.join('\n') + '\n',
      [
        'No sandboxes.',
        '',
        '  devc-sbx up           start one',
        '',
      ].join('\n'),
    );

    await writeSandboxRecord(home, { name: 'scratch', mode: 'volume' });
    await writeSandboxRecord(home, {
      name: 'acme',
      mode: 'bind',
      folder: '/Users/ana/code/acme',
    });
    await writeSandboxRecord(home, { name: 'default', mode: 'volume' });
    const ps = (name: string, state: string) =>
      `p1\tdevc-sbx-${name}-proxy\tproxy\t${state}\tdefault\n` +
      `s1\tdevc-sbx-${name}-sandbox\tsandbox\t${state}\tdefault\n`;
    const runner = new FakeRunner().on(starts('docker', 'ps'), (c) => {
      const name = c.args[3].slice('label=devc-sbx.name='.length);
      return { stdout: ps(name, name === 'scratch' ? 'exited' : 'running') };
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await ls(deps), 0);
    assertEquals(
      deps.lines.join('\n') + '\n',
      [
        'NAME      MODE    STATE     WORKSPACE',
        'acme      bind    running   /Users/ana/code/acme',
        'default   volume  running   devc-sbx-default-workspace',
        'scratch   volume  stopped   devc-sbx-scratch-workspace',
        '',
      ].join('\n'),
    );
    // Docker not running: exit 3, as other commands.
    const down = new FakeRunner().on(starts('docker', 'version'), { code: 1 });
    const err = await assertRejects(
      () => ls(fakeDeps(home, down)),
      SandboxError,
    );
    assertEquals(err.code, 3);
  });
});
