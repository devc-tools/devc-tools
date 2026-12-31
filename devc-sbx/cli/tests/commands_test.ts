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
  connection,
  down,
  exec,
  herdrAddCommand,
  herdrMachineName,
  init,
  initHome,
  ls,
  policyCmd,
  policyFileText,
  pull,
  rm,
  selfCommand,
  status,
  unpushedLines,
  up,
} from '../commands.ts';
import {
  isLocalProxyImage,
  proxyImageRef,
  proxySourceHash,
  readReleasedProxyHash,
} from '../proxy_image.ts';
import { fromFileUrl } from '@std/path';
import { VERSION } from '../version.ts';
import { SandboxError } from '../errors.ts';
import { policyProblems } from '../policy.ts';
import { statePaths } from '../paths.ts';
import { readApplied, writeApplied } from '../config_diff.ts';
import { type SandboxRecord, writeSandboxRecord } from '../names.ts';
import { parseConfig } from '../config.ts';
import { parseUserDevcontainer } from '../user_devcontainer.ts';
import { ACLI_STEP, GCLOUD_STEP } from '../sandbox_config.ts';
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

/** `docker exec <proxy> devc-sbx-proxy rules --policy-json …`: the details files' rules. */
function isDetailsRules(c: { cmd: string; args: string[] }): boolean {
  return c.cmd === 'docker' && c.args[0] === 'exec' &&
    c.args.includes('rules') && c.args.includes('--policy-json');
}

const EMPTY_RULESET = {
  services: [],
  egress: { any: false, public: [], private: [], deny: [] },
};

/** A runner answering like a healthy host with no sandbox yet. */
function healthyRunner(): FakeRunner {
  return new FakeRunner()
    .on(starts('gh', 'auth', 'token'), { stdout: TOKEN + '\n' })
    // The running proxy's rules for the services' details files: none unless a test says so.
    .on(isDetailsRules, { stdout: JSON.stringify(EMPTY_RULESET) + '\n' })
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

/**
 * A temp user home with `config` as the global config, and two sandbox homes: `<t>/work` (host
 * mode; `folder` is its `mount/`, holding the repo `app`), whose sandbox is `work`, and
 * `<t>/default` (volume mode, the current folder of `fakeDeps`), whose sandbox is `default`.
 */
async function setup(
  t: string,
  config = CONFIG,
): Promise<{ home: string; folder: string }> {
  const home = `${t}/home`;
  await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
  await Deno.writeTextFile(`${home}/.config/devc-sbx/config.jsonc`, config);
  const folder = await makeHome(`${t}/work`, 'host');
  await makeRepo(`${folder}/app`);
  await makeHome(`${t}/default`, 'volume');
  return { home, folder };
}

/** Makes `dir` a sandbox home in `mode`, as `init` would; returns its `mount/`. */
async function makeHome(dir: string, mode: 'host' | 'volume'): Promise<string> {
  await Deno.mkdir(`${dir}/.devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${dir}/.devc-sbx/config.jsonc`,
    JSON.stringify({ workspace: { mode } }),
  );
  await Deno.mkdir(`${dir}/mount`, { recursive: true });
  return `${dir}/mount`;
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

/** The record of the host sandbox `work` from the home holding `folder`, as a first `up` writes it. */
async function workRecord(home: string, folder: string): Promise<void> {
  await writeSandboxRecord(home, {
    name: 'work',
    mode: 'host',
    home: folder.slice(0, folder.lastIndexOf('/')),
    folder,
  });
}

/** A volume sandbox's record from the home `/sbx/<name>` (nothing of it on disk). */
function volRecord(name: string): SandboxRecord {
  return {
    name,
    mode: 'volume',
    home: `/sbx/${name}`,
    folder: `/sbx/${name}/mount`,
  };
}

/** A host sandbox's record: `folder` is the home's `mount/`. */
function hostRecord(name: string, folder: string): SandboxRecord {
  return {
    name,
    mode: 'host',
    home: folder.slice(0, folder.lastIndexOf('/')),
    folder,
  };
}

/** The `home:` line `up` and `status` print for the sandbox `work`. */
function workHome(t: string): string {
  return `  home: ${t}/work (host; config: config.jsonc + .devc-sbx/config.jsonc)`;
}

/** The `home:` line for the volume sandbox `default` (or another from `<t>/default`). */
function defaultHome(t: string): string {
  return `  home: ${t}/default (volume; config: config.jsonc + .devc-sbx/config.jsonc)`;
}

/** The home mount line `up` (on a start) and `status` print for the sandbox `work`. */
function workMount(t: string): string {
  return `  home: ${t}/work at /sbx-home (read-only; .devc-sbx and mount hidden)`;
}

/** The home mount line for the volume sandbox `default` (or another from `<t>/default`). */
function defaultMount(t: string): string {
  return `  home: ${t}/default at /sbx-home (read-only; .devc-sbx and mount hidden)`;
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
      `${t}/work`,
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
      `${t}/work`,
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
    // Without nocopy, mounting the still empty volume resets its owner to the image's.
    const ca = runner.calls.filter((c) => c.args.includes('ca-cert'));
    assertEquals(ca.length, 1);
    assert(
      ca[0].args.includes('devc-sbx-proxy-cache:/var/lib/devc-sbx:nocopy'),
    );
    assert(argsOf(runner.find('docker', 'run', '-d')).includes('1000:1000'));
  });
});

Deno.test('up builds the proxy image from the checkout when it is missing', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner().on(starts('docker', 'image', 'inspect'), {
      code: 1,
    });
    const buildOpts: unknown[] = [];
    const run = runner.run.bind(runner);
    runner.run = (cmd, args, opts) => {
      if (cmd === 'docker' && args[0] === 'build') buildOpts.push(opts);
      return run(cmd, args, opts);
    };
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
    assertEquals(deps.errs.slice(0, 1), [
      'Building the proxy image (first run only)…',
    ]);
    assertEquals(deps.lines.join('\n').includes('proxy image'), false);
    // Its log goes to stderr: the fake runner saw the option.
    assertEquals(buildOpts, [{ inherit: 'stderr' }]);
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
        deps.errs.join('\n'),
        'Rebuilding the proxy image (its source changed)…',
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

const RELEASED = `ghcr.io/devc-tools/devc-sbx-proxy:${VERSION}`;

const HASH = '3f2a9c01d4e5b6a7'.padEnd(64, '0');
const RELEASED_SRC = 'ghcr.io/devc-tools/devc-sbx-proxy:src-3f2a9c01d4e5b6a7';

Deno.test("the proxy image: the checkout's local build, the released one when compiled, or the override", () => {
  const env = (vars: Record<string, string>) => (n: string) => vars[n];
  for (const releasedProxyHash of [null, HASH]) {
    // From source: the local build, whether or not a hash is embedded.
    assertEquals(
      proxyImageRef({ env: env({}), standalone: false, releasedProxyHash }),
      'devc-sbx-proxy:dev',
    );
    assertEquals(isLocalProxyImage({ env: env({}), standalone: false }), true);
    // Compiled: by the embedded hash; by the version without one.
    const compiled = releasedProxyHash === null ? RELEASED : RELEASED_SRC;
    assertEquals(
      proxyImageRef({ env: env({}), standalone: true, releasedProxyHash }),
      compiled,
    );
    assertEquals(isLocalProxyImage({ env: env({}), standalone: true }), false);
    for (const standalone of [false, true]) {
      const vars = { DEVC_SBX_PROXY_IMAGE: 'registry.example/p:1' };
      assertEquals(
        proxyImageRef({ env: env(vars), standalone, releasedProxyHash }),
        'registry.example/p:1',
      );
      assertEquals(isLocalProxyImage({ env: env(vars), standalone }), false);
      // Empty is unset.
      const empty = { DEVC_SBX_PROXY_IMAGE: '' };
      assertEquals(
        proxyImageRef({ env: env(empty), standalone, releasedProxyHash }),
        standalone ? compiled : 'devc-sbx-proxy:dev',
      );
    }
  }
  assert(!RELEASED.includes(':v'));
});

Deno.test('a compiled devc-sbx pulls its released proxy image when missing, never builds it', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner().on(starts('docker', 'image', 'inspect'), {
      code: 1,
    });
    const pullOpts: unknown[] = [];
    const run = runner.run.bind(runner);
    runner.run = (cmd, args, opts) => {
      if (cmd === 'docker' && args[0] === 'pull') pullOpts.push(opts);
      return run(cmd, args, opts);
    };
    const deps = { ...fakeDeps(home, runner), standalone: true };
    // A checkout beside it changes nothing: a compiled devc-sbx never builds.
    await Deno.mkdir(deps.proxySource);
    await Deno.writeTextFile(`${deps.proxySource}/Dockerfile`, 'FROM x\n');
    assertEquals(await up(deps, folder), 0);
    assertEquals(argsOf(runner.find('docker', 'pull')), ['pull', RELEASED]);
    assertEquals(pullOpts, [{ inherit: 'stderr' }]);
    assertEquals(runner.find('docker', 'build').length, 0);
    assertEquals(deps.errs.slice(0, 1), [
      `Pulling the proxy image ${RELEASED}…`,
    ]);
    // Every proxy run uses it.
    for (
      const c of runner.find('docker', 'run').filter((c) =>
        c.args.includes('ca-cert') || c.args.includes('-d') &&
          c.args.includes('--network-alias')
      )
    ) {
      assert(c.args.includes(RELEASED), c.args.join(' '));
      assertEquals(c.args.includes('devc-sbx-proxy:dev'), false);
    }
    assertEquals(
      runner.find('docker', 'run').filter((c) => c.args.includes('ca-cert'))
        .length,
      1,
    );
  });
});

Deno.test('a compiled devc-sbx uses a present released image as is; no label is read', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner();
    const deps = { ...fakeDeps(home, runner), standalone: true };
    assertEquals(await up(deps, folder), 0);
    assertEquals(runner.find('docker', 'pull').length, 0);
    assertEquals(runner.find('docker', 'build').length, 0);
    assertEquals(
      runner.calls.some((c) =>
        c.args.some((a) => a.includes('devc-sbx.source'))
      ),
      false,
    );
    assertEquals(deps.errs.some((e) => e.includes('Pulling')), false);
  });
});

Deno.test('DEVC_SBX_PROXY_IMAGE from a checkout: pulled when missing, never built', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner().on(starts('docker', 'image', 'inspect'), {
      code: 1,
    });
    const deps = fakeDeps(home, runner);
    deps.envVars.DEVC_SBX_PROXY_IMAGE = 'devc-sbx-proxy:mine';
    await Deno.mkdir(deps.proxySource);
    await Deno.writeTextFile(`${deps.proxySource}/Dockerfile`, 'FROM x\n');
    assertEquals(await up(deps, folder), 0);
    assertEquals(argsOf(runner.find('docker', 'pull')), [
      'pull',
      'devc-sbx-proxy:mine',
    ]);
    assertEquals(runner.find('docker', 'build').length, 0);
    assert(
      argsOf(runner.find('docker', 'run', '-d')).includes(
        'devc-sbx-proxy:mine',
      ),
    );
  });
});

Deno.test('a failed pull of the proxy image is exit 1 naming the ref; nothing starts', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner()
      .on(starts('docker', 'image', 'inspect'), { code: 1 })
      .on(starts('docker', 'pull'), { code: 1 });
    const deps = { ...fakeDeps(home, runner), standalone: true };
    const err = await assertRejects(() => up(deps, folder), SandboxError);
    assertEquals(err.code, 1);
    assertStringIncludes(
      err.message,
      `pulling the proxy image ${RELEASED} failed`,
    );
    assertEquals(runner.find('docker', 'run').length, 0);
  });
});

Deno.test('pull: a present image is already here, nothing pulled; no sandbox or config read', async () => {
  await withTemp(async (home) => {
    const runner = new FakeRunner();
    const deps = { ...fakeDeps(home, runner), standalone: true };
    assertEquals(await pull(deps), 0);
    assertEquals(deps.lines, [`proxy image: ${RELEASED} (already here)`]);
    assertEquals(runner.find('docker', 'pull').length, 0);
    assertEquals(runner.find('docker', 'build').length, 0);
    assertEquals(
      runner.calls.map((c) => c.args.slice(0, 2).join(' ')),
      ['version --format', 'image inspect'],
    );
    // Nothing was written under the home.
    assertEquals([...Deno.readDirSync(home)], []);
  });
});

Deno.test('pull: a compiled devc-sbx pulls its missing released image once', async () => {
  await withTemp(async (home) => {
    const runner = new FakeRunner().on(starts('docker', 'image', 'inspect'), {
      code: 1,
    });
    const deps = { ...fakeDeps(home, runner), standalone: true };
    assertEquals(await pull(deps), 0);
    assertEquals(argsOf(runner.find('docker', 'pull')), ['pull', RELEASED]);
    assertEquals(runner.find('docker', 'pull').length, 1);
    assertEquals(deps.errs, [`Pulling the proxy image ${RELEASED}…`]);
    assertEquals(deps.lines, [`proxy image: ${RELEASED} (pulled)`]);
  });
});

Deno.test('pull: from a checkout, the local image is built when its source changed', async () => {
  await withTemp(async (home) => {
    const runner = new FakeRunner().on(starts('docker', 'image', 'inspect'), {
      stdout: 'stale\n',
    });
    const deps = fakeDeps(home, runner);
    await Deno.mkdir(deps.proxySource, { recursive: true });
    await Deno.writeTextFile(`${deps.proxySource}/Dockerfile`, 'FROM x\n');
    assertEquals(await pull(deps), 0);
    assertEquals(runner.find('docker', 'build').length, 1);
    assertEquals(runner.find('docker', 'pull').length, 0);
    assertEquals(deps.errs, [
      'Rebuilding the proxy image (its source changed)…',
    ]);
    assertEquals(deps.lines, ['proxy image: devc-sbx-proxy:dev (built)']);
  });
});

Deno.test('pull: Docker not running is exit 3; a failed pull is exit 1 naming the ref', async () => {
  await withTemp(async (home) => {
    const down = new FakeRunner().on(starts('docker', 'version'), { code: 1 });
    const deps = { ...fakeDeps(home, down), standalone: true };
    const err = await assertRejects(() => pull(deps), SandboxError);
    assertEquals(err.code, 3);
    assertEquals(
      err.message,
      'Docker is installed but not running. Start Docker Desktop and try again.',
    );
    assertEquals(down.find('docker', 'pull').length, 0);
    assertEquals(deps.lines, []);

    const failing = new FakeRunner()
      .on(starts('docker', 'image', 'inspect'), { code: 1 })
      .on(starts('docker', 'pull'), { code: 1 });
    const deps2 = { ...fakeDeps(home, failing), standalone: true };
    const err2 = await assertRejects(() => pull(deps2), SandboxError);
    assertEquals(err2.code, 1);
    assertStringIncludes(
      err2.message,
      `pulling the proxy image ${RELEASED} failed`,
    );
    assertEquals(deps2.lines, []);
  });
});

Deno.test('policy --config from a compiled devc-sbx runs the released image', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t);
    const runner = healthyRunner().on(
      (c) =>
        c.cmd === 'docker' && c.args[0] === 'run' && c.args.includes('rules'),
      { stdout: JSON.stringify({ services: [], egress: {} }) + '\n' },
    );
    const deps = { ...fakeDeps(home, runner), standalone: true };
    await policyCmd(deps, undefined, { config: true }).catch(() => {});
    const rules = runner.find('docker', 'run').filter((c) =>
      c.args.includes('rules')
    );
    assertEquals(rules.length, 1);
    assertEquals(rules[0].args[2], RELEASED);
  });
});

/** A runner whose running proxy was started from `runs` and carries `label` as its source. */
function proxyRunner(runs: string, label: string): FakeRunner {
  return runningRunner()
    .on(
      (c) =>
        c.cmd === 'docker' && c.args[0] === 'container' &&
        c.args[1] === 'inspect' && c.args.includes('{{.Config.Image}}'),
      { stdout: runs + '\n' },
    )
    .on(
      (c) =>
        c.cmd === 'docker' && c.args[0] === 'container' &&
        c.args[1] === 'inspect' &&
        c.args.includes('{{index .Config.Labels "devc-sbx.source"}}'),
      { stdout: (label === '' ? '<no value>' : label) + '\n' },
    );
}

/** Puts a rule ahead of the runner's own (its rules match first-come). */
function first(
  runner: FakeRunner,
  match: (c: Call) => boolean,
  answer: { code?: number; stdout?: string; stderr?: string },
): FakeRunner {
  runner.rules.unshift({ match, answer });
  return runner;
}

/** The docker calls a proxy swap makes, as `verb …` strings, in order. */
function swapCalls(runner: FakeRunner): string[] {
  return runner.calls
    .filter((c) =>
      c.cmd === 'docker' &&
      (['create', 'rename', 'start', 'kill'].includes(c.args[0]) ||
        (c.args[0] === 'rm' && c.args[1] === '-f') ||
        (c.args[0] === 'network' && c.args[1] === 'connect'))
    )
    .map((c) => c.args[0] === 'create' ? 'create' : c.args.join(' '));
}

const OLD_PROXY = 'ghcr.io/devc-tools/devc-sbx-proxy:0.19.0';
const OTHER_HASH = 'f'.repeat(64);

/** A sandbox `work` started by a compiled devc-sbx without an embedded hash (`:<VERSION>`). */
async function startedCompiled(t: string) {
  const { home, folder } = await setup(t);
  const runner = healthyRunner();
  assertEquals(
    await up({ ...fakeDeps(home, runner), standalone: true }, folder),
    0,
  );
  const startArgs = argsOf(runner.find('docker', 'run', '-d'));
  const compiled = (r: FakeRunner) => ({
    ...fakeDeps(home, r),
    standalone: true,
    releasedProxyHash: HASH,
  });
  return { home, folder, startArgs, compiled };
}

Deno.test("up on a running sandbox whose proxy is out of date replaces the proxy alone, with start's arguments", async () => {
  await withTemp(async (t) => {
    const { folder, startArgs, compiled } = await startedCompiled(t);
    const runner = proxyRunner(OLD_PROXY, OTHER_HASH);
    const deps = compiled(runner);
    assertEquals(await up(deps, folder), 0);
    assertEquals(swapCalls(runner), [
      'rm -f devc-sbx-work-proxy-next',
      'create',
      'rm -f p1',
      'rename devc-sbx-work-proxy-next devc-sbx-work-proxy',
      'start devc-sbx-work-proxy',
      'network connect bridge devc-sbx-work-proxy',
    ]);
    // start's `run -d` arguments, but `create`, the -next name and the new image.
    const create = argsOf(runner.find('docker', 'create'));
    assertEquals(
      create.slice(1),
      startArgs.slice(2).map((a) =>
        a === 'devc-sbx-work-proxy'
          ? 'devc-sbx-work-proxy-next'
          : a === RELEASED
          ? RELEASED_SRC
          : a
      ),
    );
    assertEquals(runner.find('docker', 'kill').length, 0);
    assertEquals(deps.lines, [
      'Already up: work',
      workHome(t),
      `  proxy replaced: ${OLD_PROXY} → ${RELEASED_SRC}`,
    ]);
  });
});

Deno.test('up: a policy change and a proxy swap together; the new proxy is created after policy.json is written, no SIGHUP', async () => {
  await withTemp(async (t) => {
    const { home, folder, compiled } = await startedCompiled(t);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        git: { email: 'cfg@example.com' },
        workspace: { target: 'host' },
        services: { github: { repos: { 'o/new': {} } } },
      }),
    );
    const paths = statePaths(home, 'work');
    let policyAtCreate = '';
    const runner = proxyRunner(OLD_PROXY, OTHER_HASH);
    runner.rules.unshift({
      match: starts('docker', 'create'),
      answer: () => {
        policyAtCreate = Deno.readTextFileSync(paths.policy);
        return {};
      },
    });
    const deps = compiled(runner);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: o/new added (fetch only)',
      '  policy updated: o/r removed',
      `  proxy replaced: ${OLD_PROXY} → ${RELEASED_SRC}`,
    ]);
    assertStringIncludes(policyAtCreate, 'o/new');
    assertEquals(runner.find('docker', 'kill').length, 0);
  });
});

Deno.test('up: a proxy swap whose create fails leaves the old proxy; one whose start fails points at build', async () => {
  await withTemp(async (t) => {
    const { folder, compiled } = await startedCompiled(t);
    const creating = first(
      proxyRunner(OLD_PROXY, OTHER_HASH),
      starts('docker', 'create'),
      { code: 1, stderr: 'boom\n' },
    );
    const err = await assertRejects(
      () => up(compiled(creating), folder),
      SandboxError,
    );
    assertEquals(err.code, 1);
    assertEquals(
      err.message,
      'could not prepare the new proxy (creating the new proxy failed: boom); the running one is unchanged',
    );
    assertEquals(
      creating.calls.some((c) =>
        c.cmd === 'docker' && c.args.join(' ') === 'rm -f p1'
      ),
      false,
    );

    const starting = first(
      proxyRunner(OLD_PROXY, OTHER_HASH),
      starts('docker', 'start'),
      { code: 1, stderr: 'boom\n' },
    );
    const err2 = await assertRejects(
      () => up(compiled(starting), folder),
      SandboxError,
    );
    assertEquals(err2.code, 1);
    assertEquals(
      err2.message,
      'the sandbox has no working proxy (starting the new proxy failed: boom); run "devc-sbx build --name work"',
    );
  });
});

Deno.test('up: a capture proxy, or a new image whose CA differs, is not swapped; it needs build', async () => {
  await withTemp(async (t) => {
    const { folder, compiled } = await startedCompiled(t);
    const capture = first(
      proxyRunner(OLD_PROXY, OTHER_HASH),
      (c) =>
        c.cmd === 'docker' &&
        c.args.includes('{{index .Config.Labels "devc-sbx.capture"}}'),
      { stdout: 'github-api\n' },
    );
    const u = compiled(capture);
    assertEquals(await up(u, folder), 0);
    assertEquals(swapCalls(capture), []);
    assertStringIncludes(
      u.lines.join('\n'),
      `  needs build:\n    proxy image is ${RELEASED_SRC}; the sandbox's proxy runs ${OLD_PROXY}`,
    );

    const otherCa = first(
      proxyRunner(OLD_PROXY, OTHER_HASH),
      (c) => c.cmd === 'docker' && c.args.includes('ca-cert'),
      {
        stdout:
          '-----BEGIN CERTIFICATE-----\nMIIBother\n-----END CERTIFICATE-----\n',
      },
    );
    const v = compiled(otherCa);
    assertEquals(await up(v, folder), 0);
    assertEquals(swapCalls(otherCa), []);
    assertStringIncludes(
      v.lines.join('\n'),
      `  needs build:\n    proxy image is ${RELEASED_SRC}; its CA differs from the sandbox's`,
    );
    assertEquals(v.lines.join('\n').includes('proxy replaced'), false);
  });
});

Deno.test('a leftover devc-sbx-<name>-proxy-next: status and ls show the real proxy; a swap removes it first', async () => {
  await withTemp(async (t) => {
    const { home, folder, compiled } = await startedCompiled(t);
    const ps = {
      stdout: 'n1\tdevc-sbx-work-proxy-next\tproxy\tcreated\tdefault\n' +
        'p1\tdevc-sbx-work-proxy\tproxy\trunning\tdefault\n' +
        's1\tdevc-sbx-work-sandbox\tsandbox\trunning\tdefault\n',
    };
    const s = fakeDeps(
      home,
      first(runningRunner(), starts('docker', 'ps'), ps),
    );
    assertEquals(await status(s, 'work'), 0);
    assert(s.lines.includes('  proxy: running (devc-sbx-work-proxy)'));
    const l = fakeDeps(
      home,
      first(runningRunner(), starts('docker', 'ps'), ps),
    );
    assertEquals(await ls(l, { json: true }), 0);
    assertEquals(JSON.parse(l.lines[0]).sandboxes[0].state, 'running');

    const runner = first(
      proxyRunner(OLD_PROXY, OTHER_HASH),
      starts('docker', 'ps'),
      ps,
    );
    assertEquals(await up(compiled(runner), folder), 0);
    assertEquals(swapCalls(runner).slice(0, 3), [
      'rm -f devc-sbx-work-proxy-next',
      'create',
      'rm -f p1',
    ]);
  });
});

Deno.test('status: a proxy up would swap is a config change, not needs build; it never pulls', async () => {
  await withTemp(async (t) => {
    const { compiled } = await startedCompiled(t);
    const line =
      `  config changed:\n    proxy image ${RELEASED_SRC} (the sandbox's proxy runs ${OLD_PROXY})`;
    // The image here: its CA read, the sandbox's.
    const present = proxyRunner(OLD_PROXY, OTHER_HASH);
    const s = compiled(present);
    assertEquals(await status(s, 'work'), 0);
    const text = s.lines.join('\n');
    assertStringIncludes(text, line);
    assertEquals(text.includes('needs build'), false);
    assertStringIncludes(text, 'apply the policy change');
    assertEquals(
      present.find('docker', 'run').filter((c) => c.args.includes('ca-cert'))
        .length,
      1,
    );
    // Absent: no pull, no CA read, the same line.
    const absent = first(
      proxyRunner(OLD_PROXY, OTHER_HASH),
      starts('docker', 'image', 'inspect'),
      { code: 1 },
    );
    const a = compiled(absent);
    assertEquals(await status(a, 'work'), 0);
    assertStringIncludes(a.lines.join('\n'), line);
    assertEquals(absent.find('docker', 'pull').length, 0);
    assertEquals(
      absent.calls.some((c) =>
        c.cmd === 'docker' && c.args.includes('ca-cert')
      ),
      false,
    );
    // A capture proxy stays a build item.
    const capture = first(
      proxyRunner(OLD_PROXY, OTHER_HASH),
      (c) =>
        c.cmd === 'docker' &&
        c.args.includes('{{index .Config.Labels "devc-sbx.capture"}}'),
      { stdout: 'github-api\n' },
    );
    const c = compiled(capture);
    assertEquals(await status(c, 'work'), 0);
    assertStringIncludes(
      c.lines.join('\n'),
      `  needs build:\n    proxy image is ${RELEASED_SRC}; the sandbox's proxy runs ${OLD_PROXY}`,
    );
  });
});

Deno.test('a compiled devc-sbx with an embedded hash: a running proxy is current by its source label', async () => {
  await withTemp(async (t) => {
    const { home, folder, compiled } = await startedCompiled(t);
    // The same source, started from a `:<version>` ref: nothing to do.
    const same = compiled(proxyRunner(OLD_PROXY, HASH));
    assertEquals(await up(same, folder), 0);
    assertEquals(same.lines.join('\n').includes('proxy'), false);
    const sameStatus = compiled(proxyRunner(OLD_PROXY, HASH));
    assertEquals(await status(sameStatus, 'work'), 0);
    assertEquals(sameStatus.lines.join('\n').includes('proxy image'), false);

    // Another source, or none (an image from before source labels): swapped.
    for (const label of [OTHER_HASH, '']) {
      const u = compiled(proxyRunner(OLD_PROXY, label));
      assertEquals(await up(u, folder), 0);
      assert(
        u.lines.includes(`  proxy replaced: ${OLD_PROXY} → ${RELEASED_SRC}`),
      );
    }

    // DEVC_SBX_PROXY_IMAGE set: refs compared, the label ignored.
    const mine = 'registry.example/p:1';
    const o1 = compiled(proxyRunner(mine, OTHER_HASH));
    o1.envVars.DEVC_SBX_PROXY_IMAGE = mine;
    assertEquals(await status(o1, 'work'), 0);
    assertEquals(o1.lines.join('\n').includes('proxy image'), false);
    const o2 = compiled(proxyRunner(OLD_PROXY, HASH));
    o2.envVars.DEVC_SBX_PROXY_IMAGE = mine;
    assertEquals(await status(o2, 'work'), 0);
    assertStringIncludes(
      o2.lines.join('\n'),
      `  config changed:\n    proxy image ${mine} (the sandbox's proxy runs ${OLD_PROXY})`,
    );
    // A plain ref match with no hash known: nothing.
    const dev = fakeDeps(home, proxyRunner('devc-sbx-proxy:dev', ''));
    assertEquals(await status(dev, 'work'), 0);
    assertEquals(dev.lines.join('\n').includes('proxy image'), false);
  });
});

Deno.test("from a checkout: a running proxy whose source label differs from the checkout's source is swapped", async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const probe = fakeDeps(home, healthyRunner());
    await Deno.mkdir(probe.proxySource, { recursive: true });
    await Deno.writeTextFile(`${probe.proxySource}/Dockerfile`, 'FROM x\n');
    const hash = await proxySourceHash(probe.proxySource);
    await up(fakeDeps(home, healthyRunner()), folder);

    const stale = fakeDeps(home, proxyRunner('devc-sbx-proxy:dev', 'stale'));
    assertEquals(await status(stale, 'work'), 0);
    assertStringIncludes(
      stale.lines.join('\n'),
      "  config changed:\n    proxy image devc-sbx-proxy:dev (the sandbox's proxy runs devc-sbx-proxy:dev)",
    );
    const swap = proxyRunner('devc-sbx-proxy:dev', 'stale');
    const u = fakeDeps(home, swap);
    assertEquals(await up(u, folder), 0);
    assert(
      u.lines.includes(
        '  proxy replaced: devc-sbx-proxy:dev → devc-sbx-proxy:dev',
      ),
    );
    const current = fakeDeps(home, proxyRunner('devc-sbx-proxy:dev', hash));
    assertEquals(await status(current, 'work'), 0);
    assertEquals(current.lines.join('\n').includes('proxy image'), false);
  });
});

Deno.test('write_proxy_source.ts prints the proxy source hash and writes it to OUT', async () => {
  await withTemp(async (t) => {
    const script = fromFileUrl(
      new URL('../write_proxy_source.ts', import.meta.url),
    );
    const want = await proxySourceHash(
      fromFileUrl(new URL('../../proxy', import.meta.url)),
    );
    const run = async (args: string[]) => {
      const res = await new Deno.Command(Deno.execPath(), {
        args: ['run', ...args],
        stdout: 'piped',
        stderr: 'piped',
      }).output();
      assertEquals(res.code, 0, new TextDecoder().decode(res.stderr));
      return new TextDecoder().decode(res.stdout);
    };
    assertEquals(await run(['--allow-read', script]), want + '\n');
    const out = `${t}/proxy_source.json`;
    assertEquals(
      await run(['--allow-read', `--allow-write=${out}`, script, out]),
      want + '\n',
    );
    assertEquals(
      await Deno.readTextFile(out),
      JSON.stringify({ hash: want }) + '\n',
    );
    assertEquals(readReleasedProxyHash(new URL(`file://${out}`)), want);
    assertEquals(
      readReleasedProxyHash(new URL(`file://${t}/missing.json`)),
      null,
    );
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

Deno.test('up when already running and nothing changed: "Already up" alone, nothing restarted or signalled', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    const runner = runningRunner();
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines, ['Already up: work', workHome(t)]);
    assertEquals(deps.errs, []);
    assertEquals(runner.find('docker', 'run').length, 0);
    assertEquals(runner.find('docker', 'kill').length, 0);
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
    assertEquals(text.includes('Already up'), false);
    assertEquals(deps.lines[0], 'Rebuilt: work');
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
          github: {
            credential: { source: { env: 'GH_SBX_TOKEN' } },
            repos: { 'o/r': {} },
          },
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

Deno.test('up when already running reads every credential; one that cannot be read changes nothing', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(
      t,
      JSON.stringify({
        workspace: { target: 'host' },
        services: {
          github: {
            credential: { source: { env: 'GH_SBX_TOKEN' } },
            repos: { 'o/r': {} },
          },
        },
      }),
    );
    const first = fakeDeps(home, healthyRunner());
    first.envVars.GH_SBX_TOKEN = 'ghp_FIRST';
    assertEquals(await up(first, folder), 0);
    const paths = statePaths(home, 'work');
    const policy = await Deno.readTextFile(paths.policy);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        workspace: { target: 'host' },
        services: {
          github: {
            credential: { source: { env: 'GH_SBX_TOKEN' } },
            repos: { 'o/x': {} },
          },
        },
      }),
    );
    const runner = runningRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner), folder),
      SandboxError,
    );
    assertStringIncludes(err.message, 'GH_SBX_TOKEN is not set');
    assertEquals(await Deno.readTextFile(paths.policy), policy);
    assertEquals(await Deno.readTextFile(paths.token), 'ghp_FIRST\n');
    assertEquals(runner.find('docker', 'kill').length, 0);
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

Deno.test('up: an old clones key is exit 2 as an unknown key', async () => {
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
      'config.jsonc: clones: unknown key',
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
    assertEquals(err.code, 1);
    assertEquals(
      err.message,
      'the sandbox did not start: build broke. The proxy is still running; "devc-sbx down work" removes it.',
    );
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
      'Down: work (volumes and state kept)',
      '',
      '  devc-sbx up --name work',
      '                        start it again',
    ]);
    assertEquals(deps.errs, []);
  });
});

Deno.test('up on a running sandbox: repo rules applied in place, placeholder kept, one SIGHUP', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const first = JSON.parse(await Deno.readTextFile(paths.policy));
    const inode = (await Deno.stat(paths.policy)).ino;
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        git: { email: 'cfg@example.com' },
        workspace: { target: 'host' },
        services: { github: { repos: { 'o/new': {} } } },
      }),
    );
    const runner = runningRunner();
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: o/new added (fetch only)',
      '  policy updated: o/r removed',
    ]);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(second.placeholder, first.placeholder);
    assertEquals(Object.keys(second.github.repos), ['o/new']);
    // In place: the proxy's single-file bind mount follows the same inode.
    assertEquals((await Deno.stat(paths.policy)).ino, inode);
    assertEquals(argsOf(runner.find('docker', 'kill')), [
      'kill',
      '-s',
      'HUP',
      'p1',
    ]);
    // applied.json follows the live keys.
    const applied = JSON.parse(await Deno.readTextFile(paths.applied));
    assertEquals(Object.keys(applied.config.services.github.repos), ['o/new']);
  });
});

Deno.test('up reads services.github.credential from an env variable, again on a running sandbox', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(
      t,
      JSON.stringify({
        workspace: { target: 'host' },
        services: {
          github: {
            credential: { source: { env: 'GH_SBX_TOKEN' } },
            repos: { 'o/r': {} },
          },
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
      'services.github.credential.source: the environment variable GH_SBX_TOKEN is not set',
    );
    assertEquals(unset.find('gh').length, 0);
    assertEquals(unset.find('docker', 'run').length, 0);

    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    deps.envVars.GH_SBX_TOKEN = 'ghp_FROMENV\n';
    assertEquals(await up(deps, folder), 0);
    assertEquals(runner.find('gh').length, 0);
    assertEquals(await Deno.readTextFile(paths.token), 'ghp_FROMENV\n');

    // up on the running sandbox reads it again.
    const again = runningRunner();
    const reloadDeps = fakeDeps(home, again);
    reloadDeps.envVars.GH_SBX_TOKEN = 'ghp_ROTATED';
    assertEquals(await up(reloadDeps, folder), 0);
    assertEquals(reloadDeps.lines, [
      'Already up: work',
      workHome(t),
      '  credential updated: github',
    ]);
    assertEquals(await Deno.readTextFile(paths.token), 'ghp_ROTATED\n');
    assertEquals(again.find('docker', 'kill').length, 1);
    for (const l of [...deps.lines, ...deps.errs, ...reloadDeps.lines]) {
      assertEquals(l.includes('ghp_'), false, l);
    }
  });
});

Deno.test('up on a running sandbox re-runs gh auth token by default', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const runner = runningRunner();
    runner.rules.unshift({
      match: starts('gh', 'auth', 'token'),
      answer: { stdout: 'ghp_NEW\n' },
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    assertEquals(runner.find('gh', 'auth', 'token').length, 1);
    assertEquals(await Deno.readTextFile(paths.token), 'ghp_NEW\n');
    assertEquals(deps.lines.at(-1), '  credential updated: github');
  });
});

Deno.test('exec on a stopped sandbox is exit 1 naming the up command', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await workRecord(home, folder);
    const err = await assertRejects(
      () => exec(fakeDeps(home, new FakeRunner()), 'work', []),
      SandboxError,
    );
    assertEquals(err.code, 1);
    assertEquals(
      err.message,
      'work is not running; start it with "devc-sbx up --name work"',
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

/** The policy.txt `up` should have written now: from policy.json and applied.json, at its own time. */
async function expectedPolicyFile(home: string, name: string): Promise<string> {
  const paths = statePaths(home, name);
  const text = await Deno.readTextFile(paths.policyText);
  const when = text.match(/^updated: (.+)$/m)![1];
  return policyFileText(
    JSON.parse(await Deno.readTextFile(paths.policy)),
    (await readApplied(paths.applied))!.config,
    new Date(when),
  );
}

Deno.test('up writes policy.txt beside policy.json: the text of the applied policy, 0644', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    const paths = statePaths(home, 'work');
    const text = await Deno.readTextFile(paths.policyText);
    assertEquals(text, await expectedPolicyFile(home, 'work'));
    assertStringIncludes(text, '\npolicy:\n  o/r: fetch; push *\n');
    assertMatch(text, /^updated: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/m);
    assertEquals((await Deno.stat(paths.policyText)).mode! & 0o777, 0o644);
    assertEquals((await readApplied(paths.applied))!.policyFile, true);
  });
});

Deno.test('up on a running sandbox: a push rule change rewrites policy.txt in place; no change leaves it', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const before = await Deno.readTextFile(paths.policyText);
    const inode = (await Deno.stat(paths.policyText)).ino;
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        git: { email: 'cfg@example.com' },
        workspace: { target: 'host' },
        services: {
          github: { repos: { 'o/r': { push: [{ branch: 'feature/*' }] } } },
        },
      }),
    );
    assertEquals(await up(fakeDeps(home, runningRunner()), folder), 0);
    const after = await Deno.readTextFile(paths.policyText);
    assertNotEquals(after, before);
    assertStringIncludes(after, '\n  o/r: fetch; push feature/*\n');
    assertEquals(after, await expectedPolicyFile(home, 'work'));
    // In place: the sandbox's single-file bind mount follows the same inode.
    const st = await Deno.stat(paths.policyText);
    assertEquals(st.ino, inode);

    // Nothing changed: not rewritten.
    await new Promise((r) => setTimeout(r, 20));
    assertEquals(await up(fakeDeps(home, runningRunner()), folder), 0);
    assertEquals(
      (await Deno.stat(paths.policyText)).mtime!.getTime(),
      st.mtime!.getTime(),
    );
    assertEquals(await Deno.readTextFile(paths.policyText), after);
  });
});

Deno.test('up on a running sandbox: a stale agent note is rewritten in place, from what was built', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const current = await Deno.readTextFile(paths.agentNote);
    assertEquals((await readApplied(paths.applied))!.userMountsFrozen, false);
    // As an older devc-sbx wrote it.
    const stale = current.replace(
      /- What this sandbox may do[\s\S]*?`repo\.read`\.\n/,
      '- The GitHub API is refused for now.\n',
    );
    assertNotEquals(stale, current);
    await Deno.writeTextFile(paths.agentNote, stale);
    const inode = (await Deno.stat(paths.agentNote)).ino;
    // A build key changed since: the note still follows what the sandbox was built with.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      CONFIG.replace('"target": "host"', '"target": "/workspaces"'),
    );
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await up(deps, folder), 0);
    assert(
      deps.lines.includes('  agent note updated (new agent sessions read it)'),
      deps.lines.join('\n'),
    );
    assertEquals(await Deno.readTextFile(paths.agentNote), current);
    assertEquals((await Deno.stat(paths.agentNote)).ino, inode);
    // Up to date: not rewritten, not reported.
    const again = fakeDeps(home, runningRunner());
    assertEquals(await up(again, folder), 0);
    assertEquals(
      again.lines.some((l) => l.includes('agent note')),
      false,
      again.lines.join('\n'),
    );
  });
});

Deno.test('status: applied.json without policyFile: needs build: policy file at /etc/devc-sbx/policy.txt', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const ok = fakeDeps(home, runningRunner());
    assertEquals(await status(ok, 'work'), 0);
    assertEquals(
      ok.lines.includes('  needs build:'),
      false,
      ok.lines.join('\n'),
    );
    const applied = (await readApplied(paths.applied))!;
    delete applied.policyFile;
    await writeApplied(paths.applied, applied);
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await status(deps, 'work'), 0);
    const at = deps.lines.indexOf('  needs build:');
    assert(at >= 0, deps.lines.join('\n'));
    assert(
      deps.lines.slice(at + 1).includes(
        '    policy file at /etc/devc-sbx/policy.txt',
      ),
      deps.lines.join('\n'),
    );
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
    assertEquals(deps.lines, [
      'Status: work',
      '  sandbox: stopped',
      '  proxy: running (devc-sbx-x-proxy)',
      workHome(t),
      workMount(t),
      `  workspace: ${folder} mounted at its own path (files agents write land on this machine)`,
      '  repos: 1 repo (git settings read-only)',
      '  devc.jsonc: none',
      '  policy:',
      '    o/r: fetch; push *',
      '    other GitHub repos: public ones, without your credential',
      '    other sites: open',
      '    this machine and local network: refused',
      '',
      '  devc-sbx up --name work',
      '                        start it',
    ]);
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
    assertEquals(deps.errs.some((e) => e.includes('weakens')), false);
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
      "devc-sbx: warning: devc.jsonc weakens the sandbox: --pid=host (the sandbox sees and can signal this machine's processes), --device /dev/kvm (the sandbox has a host device), device /dev/sgx [Feature " +
      kvm + '] (the sandbox has a host device)';

    const deps = fakeDeps(home, healthyRunner(), dc);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.errs.filter((e) => e.includes('weakens')), [
      riskLine,
    ]);

    const again = fakeDeps(home, runningRunner());
    assertEquals(await up(again, folder), 0);
    assertEquals(again.lines, ['Already up: work', workHome(t)]);
    assertEquals(again.errs.filter((e) => e.includes('weakens')), [
      riskLine,
    ]);

    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, 'work'), 0);
    assertStringIncludes(
      st.lines.join('\n'),
      `devc.jsonc: ${home}/.config/devc-sbx/devc.jsonc`,
    );
    assertEquals(st.errs.filter((e) => e.includes('weakens')), [
      riskLine,
    ]);

    // Another risky setting alone; with nothing risky, nothing.
    await writeUser(home, '{ "runArgs": ["--ipc=host"] }');
    const solo = fakeDeps(home, healthyRunner());
    assertEquals(await up(solo, folder), 0);
    assertEquals(solo.errs.filter((e) => e.includes('weakens')), [
      "devc-sbx: warning: devc.jsonc weakens the sandbox: --ipc=host (the sandbox shares this machine's IPC and shared memory)",
    ]);
    await writeUser(home, '{}');
    const quiet = fakeDeps(home, healthyRunner());
    assertEquals(await up(quiet, folder), 0);
    assertEquals(quiet.errs.filter((e) => e.includes('weakens')), []);
    const st2 = fakeDeps(home, runningRunner());
    await status(st2, 'work');
    assertEquals(st2.errs.filter((e) => e.includes('weakens')), []);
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
    assertEquals(deps.errs.filter((e) => e.includes('weakens')), []);
    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, 'work'), 0);
    assertEquals(st.errs.filter((e) => e.includes('weakens')), []);
  });
});

Deno.test('up and status: a devc.jsonc bind of a repo is frozen, shown, and not warned about', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await makeRepo(`${t}/other`);
    await Deno.remove(`${t}/other/.git/hooks`, { recursive: true });
    await writeUser(
      home,
      `{ "mounts": ["type=bind,source=${t}/other,target=/workspaces/other"] }`,
    );
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    const merged = JSON.parse(
      await Deno.readTextFile(statePaths(home, 'work').devcontainerJson),
    );
    for (
      const want of [
        `type=bind,source=${t}/other,target=/workspaces/other`,
        `type=bind,source=${t}/other/.git,target=/workspaces/other/.git`,
        `type=bind,source=${t}/other/.git/config,target=/workspaces/other/.git/config,readonly`,
        `type=bind,source=${t}/other/.git/hooks,target=/workspaces/other/.git/hooks,readonly`,
      ]
    ) {
      assert(merged.mounts.includes(want), `mounts lack ${want}`);
    }
    assert((await Deno.stat(`${t}/other/.git/hooks`)).isDirectory);
    assertEquals(deps.errs.filter((e) => e.includes('weakens')), []);
    assertEquals(deps.lines.slice(0, 5), [
      'Up: work',
      workHome(t),
      workMount(t),
      `  mount ${folder} at its own path · 1 repo frozen`,
      `  mount ${t}/other at /workspaces/other · 1 repo frozen`,
    ]);

    // An older up's recorded "git repo" risk is not repeated.
    await Deno.writeTextFile(
      statePaths(home, 'work').warnings,
      JSON.stringify([{
        setting: `mount ${t}/other`,
        meaning:
          `is the git repo ${t}/other: its git metadata is writable, no freezes`,
      }]) + '\n',
    );
    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, 'work'), 0);
    const i = st.lines.findIndex((l) => l.startsWith('  repos: '));
    assertEquals(
      st.lines[i + 1],
      `  mount ${t}/other at /workspaces/other · 1 repo frozen`,
    );
    assertEquals(
      st.lines[i + 2],
      `  devc.jsonc: ${home}/.config/devc-sbx/devc.jsonc`,
    );
    assertEquals(st.errs.filter((e) => e.includes('weakens')), []);
  });
});

Deno.test('up: a devc.jsonc bind on a frozen target of another is exit 2 naming the setting', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await makeRepo(`${t}/other`);
    await Deno.mkdir(`${t}/h`);
    await writeUser(
      home,
      `{ "mounts": ["type=bind,source=${t}/other,target=/o", "type=bind,source=${t}/h,target=/o/.git/hooks"] }`,
    );
    const err = await assertRejects(
      () => up(fakeDeps(home, healthyRunner()), folder),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      `${home}/.config/devc-sbx/devc.jsonc: mount type=bind,source=${t}/h,target=/o/.git/hooks: the target /o/.git/hooks`,
    );
  });
});

Deno.test('status: no user file is "none"', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await workRecord(home, folder);
    const deps = fakeDeps(home, new FakeRunner());
    assertEquals(await status(deps, 'work'), 0);
    assertStringIncludes(deps.lines.join('\n'), '  devc.jsonc: none');
  });
});

Deno.test('up: ${containerEnv:NAME} in remoteEnv resolves against the started container', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await writeUser(
      home,
      JSON.stringify({
        remoteEnv: {
          PATH: '/shim:${containerEnv:PATH}:/stub',
          GONE: 'x${containerEnv:NOT_SET}y',
        },
      }),
    );
    const runner = healthyRunner().on(
      (c) =>
        c.cmd === 'docker' && c.args[0] === 'container' &&
        c.args[1] === 'inspect' && c.args.includes('{{json .Config.Env}}'),
      { stdout: '["PATH=/usr/bin:/bin","EMPTY=","BARE"]\n' },
    );
    assertEquals(await up(fakeDeps(home, runner), folder), 0);
    const saved = JSON.parse(
      await Deno.readTextFile(statePaths(home, 'work').connection),
    );
    assertEquals(saved.remoteEnv.PATH, '/shim:/usr/bin:/bin:/stub');
    assertEquals(saved.remoteEnv.GONE, 'xy');
    // The started container's, by the id `devcontainer up` reported.
    const inspect = runner.calls.find((c) =>
      c.args.includes('{{json .Config.Env}}')
    );
    assertEquals(inspect?.args.at(-1), 'sandbox123');
  });
});

Deno.test('up on a running sandbox: a changed devc.jsonc is a needs-build item', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    await writeUser(home, '{ "remoteUser": "vscode" }');
    const runner = runningRunner();
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines, [
      'Already up: work',
      workHome(t),
      '  needs build:',
      '    devc.jsonc changed since the sandbox was built',
      '',
      '  devc-sbx build --name work',
      '                        rebuild with these changes',
    ]);
    assertEquals(runner.find('docker', 'kill').length, 0);
  });
});

Deno.test('init --global writes config.jsonc and devc.jsonc, never overwrites, exit 2 when nothing is new', async () => {
  await withTemp(async (home) => {
    const dir = `${home}/.config/devc-sbx`;
    const deps = fakeDeps(home, new FakeRunner());
    assertEquals(await init(deps), 0);
    assertEquals(deps.lines, [
      `Wrote ${dir}/config.jsonc`,
      `Wrote ${dir}/devc.jsonc`,
      '',
      '  edit config.jsonc     list the services every sandbox may use',
      '  devc-sbx init --host  make a sandbox home in a folder (or --volume)',
    ]);
    // Both starters validate.
    parseConfig(await Deno.readTextFile(`${dir}/config.jsonc`), 'c');
    assertEquals(
      parseUserDevcontainer(await Deno.readTextFile(`${dir}/devc.jsonc`), 'u'),
      {},
    );

    const d1 = fakeDeps(home, new FakeRunner());
    const err = await assertRejects(() => init(d1), SandboxError);
    assertEquals(err.code, 2);
    assertEquals(d1.lines, [
      `Kept  ${dir}/config.jsonc (exists)`,
      `Kept  ${dir}/devc.jsonc (exists)`,
    ]);
    assertEquals(
      err.message,
      `nothing written; edit the files in ${dir}/ instead`,
    );

    // An existing config is kept; devc.jsonc is written.
    await Deno.remove(`${dir}/devc.jsonc`);
    await Deno.writeTextFile(`${dir}/config.jsonc`, '{ "agents": [] }');
    const d2 = fakeDeps(home, new FakeRunner());
    assertEquals(await init(d2), 0);
    assertEquals(d2.lines, [
      `Kept  ${dir}/config.jsonc (exists)`,
      `Wrote ${dir}/devc.jsonc`,
      '',
      '  devc-sbx init --host  make a sandbox home in a folder (or --volume)',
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
      `Kept  ${dir}/config.jsonc (exists)`,
      `Kept  ${dir}/devcontainer.json (exists)`,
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
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', `${t}/work`]);
    assert(merged.runArgs.includes(`--label=devc-sbx.folder=${folder}`));
    const conn = JSON.parse(await Deno.readTextFile(paths.connection));
    assertEquals(conn.remoteWorkspaceFolder, '/workspaces');
    assertEquals(deps.lines.slice(0, 5), [
      'Up: work',
      workHome(t),
      workMount(t),
      `  mount ${folder} at /workspaces · 1 repo frozen`,
      '  services: github (1 repo)',
    ]);
  });
});

Deno.test('up: host mode says so', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertEquals(
      deps.lines[3],
      `  mount ${folder} at its own path · 1 repo frozen`,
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

Deno.test('status: the workspace line; a build key changed and a folder that cannot be walked are needs-build items', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const running = () =>
      new FakeRunner().on(starts('docker', 'ps'), {
        stdout: 'p1\tdevc-sbx-work-proxy\tproxy\trunning\tdefault\n' +
          's1\tdevc-sbx-work-sandbox\tsandbox\trunning\tdefault\n',
      });
    let deps = fakeDeps(home, running());
    assertEquals(await status(deps, 'work'), 0);
    assertEquals(deps.lines.slice(0, 7), [
      'Status: work',
      '  sandbox: running (devc-sbx-work-sandbox)',
      '  proxy: running (devc-sbx-work-proxy)',
      workHome(t),
      workMount(t),
      `  workspace: ${folder} mounted at its own path (files agents write land on this machine)`,
      '  repos: 1 repo (git settings read-only)',
    ]);
    assertEquals(deps.lines.join('\n').includes('needs build'), false);
    assertEquals(
      deps.lines.at(-1),
      '    this machine and local network: refused',
    );

    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig(),
    );
    deps = fakeDeps(home, running());
    assertEquals(await status(deps, 'work'), 0);
    assertEquals(deps.lines.slice(-5), [
      '  needs build:',
      `    workspace.target is /workspaces in config.jsonc; the sandbox has host`,
      '',
      '  devc-sbx build --name work',
      '                        rebuild with all changes',
    ]);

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
    const text = deps.lines.join('\n');
    assertStringIncludes(text, '  repos: cannot be sandboxed: ');
    assertStringIncludes(text, `    ${folder}: `);
    assertStringIncludes(text, 'is outside');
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

Deno.test('up in a volume home: a volume at the target, the home mount/ at /host and frozen', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, volConfig());
    const vm = `${t}/default/mount`;
    await makeRepo(`${vm}/app`);
    await Deno.remove(`${vm}/app/.git/hooks`, { recursive: true });
    const runner = healthyRunner();
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    // From anywhere in the home.
    deps.cwd = `${vm}/app`;
    assertEquals(await up(deps, undefined), 0);
    const id = 'default';
    const paths = statePaths(home, id);
    const vol = `devc-sbx-${id}-workspace`;
    assertEquals(JSON.parse(await Deno.readTextFile(paths.record)), {
      name: 'default',
      mode: 'volume',
      home: `${t}/default`,
      folder: vm,
    });

    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(
      merged.workspaceMount,
      `type=volume,source=${vol},target=/workspaces`,
    );
    assertEquals(merged.workspaceFolder, '/workspaces');
    for (
      const want of [
        `type=bind,source=${vm},target=/host`,
        `type=bind,source=${vm}/app/.git/config,target=/host/app/.git/config,readonly`,
        `type=bind,source=${vm}/app/.git/hooks,target=/host/app/.git/hooks,readonly`,
      ]
    ) {
      assert(merged.mounts.includes(want), `mounts lack ${want}`);
    }
    // Nothing of the folder anywhere but under /host.
    for (const m of merged.mounts as string[]) {
      if (m.includes(vm)) assertStringIncludes(m, 'target=/host');
    }
    // The devcontainer CLI's local folder is the state's devcontainer/ dir.
    assertEquals(dc.calls[0].slice(1, 3), [
      '--workspace-folder',
      `${t}/default`,
    ]);
    assertEquals(dc.calls[0].slice(-4), [
      '--id-label',
      'devc-sbx.name=default',
      '--id-label',
      'devc-sbx.role=sandbox',
    ]);
    assertEquals(merged.name, 'devc-sbx default');
    assert(merged.runArgs.includes('--hostname=default'));
    assert(merged.runArgs.includes('--name=devc-sbx-default-sandbox'));
    assert(merged.runArgs.includes('--network=devc-sbx-default-int'));
    assert(merged.runArgs.includes('--label=devc-sbx.mode=volume'));
    assert(merged.runArgs.includes(`--label=devc-sbx.folder=${vm}`));
    assert(merged.runArgs.includes(`--label=devc-sbx.home=${t}/default`));
    const proxyRun = argsOf(runner.find('docker', 'run', '-d'));
    assertEquals(proxyRun[3], 'devc-sbx-default-proxy');
    assert(proxyRun.includes('devc-sbx.name=default'));
    assert(proxyRun.includes('devc-sbx.mode=volume'));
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
    // The frozen repo's hooks dir is made, as in host mode.
    assert((await Deno.stat(`${vm}/app/.git/hooks`)).isDirectory);
    assertStringIncludes(
      await Deno.readTextFile(`${paths.devcontainerDir}/Dockerfile`),
      'mkdir -p /workspaces && chmod 1777 /workspaces',
    );
    const note = await Deno.readTextFile(paths.agentNote);
    assertStringIncludes(
      note,
      '- The workspace is /workspaces, a Docker volume',
    );
    assertStringIncludes(
      note,
      "- /host is a folder on the user's machine for handing files to them; work in /workspaces, not\n  in /host.",
    );
    assertStringIncludes(note, 'the repos that were in /host when');
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.workspace)),
      { target: '/workspaces', volume: vol },
    );
    assertEquals(deps.lines.slice(0, 6), [
      'Up: default',
      defaultHome(t),
      defaultMount(t),
      `  volume ${vol} at /workspaces`,
      `  mount ${vm} at /host · 1 repo frozen`,
      '  services: github (1 repo)',
    ]);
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
    assertEquals(deps.lines[0], 'Down: default (volumes and state kept)');
    assertEquals(deps.lines.slice(1), [
      '',
      '  devc-sbx up           start it again',
    ]);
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
      `  workspace: volume ${vol} at /workspaces (nothing written to this machine)\n` +
        '    not pushed:\n' +
        '      /workspaces/app: 2 commits on main; feat has no upstream; 3 uncommitted files',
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
    assertStringIncludes(
      text,
      '    not pushed: unknown (the sandbox is not running)',
    );
    assertEquals(deps.lines.slice(-2), [
      '',
      '  devc-sbx up           start it',
    ]);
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
    '/workspaces/app: 2 commits on main; feat has no upstream; 3 uncommitted files',
  ]);
  // Singular.
  assertEquals(
    unpushedLines(
      'repo\t/w/a\nbranch\tmain\trefs/remotes/o/main\tahead 1\ndirty\t1\n',
    ),
    ['/w/a: 1 commit on main; 1 uncommitted file'],
  );
  assertEquals(
    unpushedLines(
      'repo\t/w/\x1b[31mevil\x07\nbranch\tm\x1b]0;x\x07ain\trefs/remotes/o/m\tgone\ndirty\tnope\n',
    ),
    ["/w/[31mevil: m]0;xain's upstream is gone"],
  );
  assertEquals(unpushedLines('garbage\nbranch\tx\t\t\n'), []);
  const many = Array.from(
    { length: 60 },
    (_, i) => `repo\t/w/r${i}\ndirty\t1`,
  ).join('\n');
  const lines = unpushedLines(many);
  assertEquals(lines.length, 51);
  assertEquals(lines.at(-1), '… and 10 more repos');
});

/** `hc machine ls --json` listing the sandbox `name`'s machine, as `up` adds it. */
function hcListing(name: string, self = "'/opt/devc-sbx'") {
  return {
    stdout: JSON.stringify({
      machines: [{
        name: `devc-sbx-${name}`,
        via: true,
        target: `${self} exec ${name} -- sh -c`,
      }],
    }),
  };
}

/** A runner for rm: containers, the network and `volumes` (labelled) exist. */
function rmRunner(
  id: string,
  running = true,
  volumes = [`devc-sbx-${id}-herdr-core`, `devc-sbx-${id}-workspace`],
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

Deno.test('rm: lists, asks, then removes containers, network, labelled volumes, the Herdr machine and state', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), undefined);
    const id = 'default';
    const paths = statePaths(home, id);
    const runner = rmRunner(id).on(
      starts('hc', 'machine', 'ls'),
      hcListing(id),
    );
    const deps = { ...fakeDeps(home, runner), isTty: true };
    deps.answers.push('y');
    assertEquals(await rm(deps, undefined), 0);
    assertEquals(deps.lines, [
      'This removes the sandbox default:',
      '  container devc-sbx-default-proxy (running)',
      '  container devc-sbx-default-sandbox (running)',
      '  network   devc-sbx-default-int',
      '  volume    devc-sbx-default-workspace',
      '    not pushed:',
      '      /workspaces/app: 2 commits on main; feat has no upstream; 3 uncommitted files',
      '  volume    devc-sbx-default-herdr-core',
      '  herdr     devc-sbx-default',
      `  state     ${home}/.cache/devc-sbx/default`,
      `The sandbox home ${t}/default and its mount/ are not touched.`,
      'Remove these? [y/N] ',
      'Removed: default',
    ]);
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
      `devc-sbx-${id}-herdr-core`,
      `devc-sbx-${id}-workspace`,
    ]);
    assertEquals(argsOf(runner.find('docker', 'rm', '-f')), [
      'rm',
      '-f',
      'p1',
      's1',
    ]);
    assertEquals(runner.find('docker', 'network', 'rm').length, 1);
    assertEquals(argsOf(runner.find('hc', 'machine', 'rm')), [
      'machine',
      'rm',
      'devc-sbx-default',
    ]);
    await assertRejects(() => Deno.stat(paths.dir));
    // The folder is untouched.
    assertEquals((await Deno.stat(`${folder}/app/README`)).isFile, true);
    assertEquals(
      runner.find('docker', 'volume', 'rm').flatMap((c) => c.args)
        .includes('devc-sbx-proxy-cache'),
      false,
    );
  });
});

Deno.test('rm --yes prints only the result; a failing hc machine rm is a warning', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), undefined);
    const runner = rmRunner('default')
      .on(starts('hc', 'machine', 'ls'), hcListing('default'))
      .on(starts('hc', 'machine', 'rm'), { code: 1, stderr: 'no such\n' });
    const deps = fakeDeps(home, runner);
    assertEquals(await rm(deps, 'default', { yes: true }), 0);
    assertEquals(deps.lines, ['Removed: default']);
    assertEquals(deps.errs, [
      'devc-sbx: warning: hc machine rm devc-sbx-default failed: no such',
    ]);
    assertEquals(runner.find('docker', 'volume', 'rm').length, 1);
  });
});

Deno.test('rm: a stopped sandbox cannot list unpushed work; declined removes nothing, exit 0', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), undefined, { name: 'scratch' });
    const id = 'scratch';
    const runner = rmRunner(id, false, [`devc-sbx-${id}-workspace`]);
    const deps = { ...fakeDeps(home, runner), isTty: true };
    deps.answers.push('n');
    assertEquals(await rm(deps, 'scratch'), 0);
    assertEquals(deps.lines, [
      'This removes the sandbox scratch:',
      '  container devc-sbx-scratch-proxy (exited)',
      '  container devc-sbx-scratch-sandbox (exited)',
      '  network   devc-sbx-scratch-int',
      '  volume    devc-sbx-scratch-workspace',
      '    not pushed: unknown (the sandbox is not running; "devc-sbx up --name scratch" to check first)',
      `  state     ${home}/.cache/devc-sbx/scratch`,
      `The sandbox home ${t}/default and its mount/ are not touched.`,
      'Remove these? [y/N] ',
      'Nothing removed.',
    ]);
    assertEquals(runner.find('docker', 'exec'), []);
    assertEquals(runner.find('docker', 'volume', 'rm'), []);
    assertEquals(runner.find('docker', 'rm'), []);
    assertEquals(
      (await Deno.stat(statePaths(home, id).dir)).isDirectory,
      true,
    );

    // "yes" at the prompt removes; end of input declines.
    const eof = { ...fakeDeps(home, rmRunner(id, false)), isTty: true };
    assertEquals(await rm(eof, 'scratch'), 0);
    assertEquals(eof.lines.at(-1), 'Nothing removed.');
    const yes = { ...fakeDeps(home, rmRunner(id, false)), isTty: true };
    yes.answers.push('yes');
    assertEquals(await rm(yes, 'scratch'), 0);
    assertEquals(yes.lines.at(-1), 'Removed: scratch');
  });
});

Deno.test('rm: not a terminal and no --yes is exit 2 after the listing; an unknown name is exit 2', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, volConfig());
    await up(fakeDeps(home, healthyRunner()), undefined);
    const id = 'default';
    const runner = rmRunner(id);
    const listing = fakeDeps(home, runner);
    const err = await assertRejects(
      () => rm(listing, undefined),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'not a terminal; rerun with --yes to remove these',
    );
    assertEquals(listing.lines[0], 'This removes the sandbox default:');
    assertEquals(
      listing.lines.at(-1),
      `The sandbox home ${t}/default and its mount/ are not touched.`,
    );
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

Deno.test('rm of a host sandbox says the home and its mount/ are not touched', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await up(fakeDeps(home, healthyRunner()), folder);
    const id = 'work';
    const runner = new FakeRunner()
      .on(starts('docker', 'ps'), {
        stdout: `p1\tdevc-sbx-${id}-proxy\tproxy\texited\tdefault\n`,
      })
      .on(starts('docker', 'network', 'inspect'), { code: 1 })
      .on(starts('docker', 'volume', 'ls'), {
        stdout: `devc-sbx-${id}-herdr-core\n`,
      });
    const deps = { ...fakeDeps(home, runner), isTty: true };
    deps.answers.push('n');
    assertEquals(await rm(deps, 'work'), 0);
    assertEquals(deps.errs, []);
    assertEquals(deps.lines, [
      'This removes the sandbox work:',
      '  container devc-sbx-work-proxy (exited)',
      '  volume    devc-sbx-work-herdr-core',
      `  state     ${home}/.cache/devc-sbx/work`,
      `The sandbox home ${t}/work and its mount/ are not touched.`,
      'Remove these? [y/N] ',
      'Nothing removed.',
    ]);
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

const RELATIVE_QUESTION =
  "Enable them now? This sets core.repositoryformatversion = 1 and extensions.relativeWorktrees = true in each repo's .git/config (git older than 2.48 can no longer read the repo). [y/N] ";

/** The warning for repos still lacking relative worktrees. */
function relativeWarning(n: number, names: string): string {
  return `devc-sbx: warning: "git worktree add" fails in the sandbox in ${
    n === 1 ? '1 repo' : `${n} repos`
  } without relative worktrees (${names}); to allow it, run "git config core.repositoryformatversion 1 && git config extensions.relativeWorktrees true" in ${
    n === 1 ? 'it' : 'each'
  } on this machine (git 2.48 or later)`;
}

Deno.test('up with a target, off a terminal: no repo written, one warning naming those lacking relative worktrees', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    const before = await Deno.readTextFile(`${folder}/app/.git/config`);
    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    assertEquals(await Deno.readTextFile(`${folder}/app/.git/config`), before);
    assertEquals(await relativeKeys(`${folder}/tools/bbb/.git`), ['0', '']);
    assertEquals(runner.find('git', '--version'), []);
    assertEquals(deps.errs, [
      relativeWarning(2, 'app, tools/bbb'),
      'Starting the sandbox…',
    ]);
    assertEquals(deps.lines.includes(RELATIVE_QUESTION), false);
  });
});

Deno.test('up with a target, on a terminal: yes writes them in place before the sandbox; next up says nothing', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    const app = `${folder}/app/.git`;
    const inode = (await Deno.stat(`${app}/config`)).ino;
    const done = await Deno.readTextFile(`${folder}/done/.git/config`);
    let atStart: [string, string] | null = null;
    const dc = new FakeDevcontainer();
    const run = dc.run.bind(dc);
    dc.run = async (args) => {
      if (args[0] === 'up') atStart = await relativeKeys(app);
      return await run(args);
    };
    const deps = fakeDeps(home, healthyRunner(), dc);
    deps.isTty = true;
    deps.answers.push('y');
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines[0], RELATIVE_QUESTION);
    assertEquals(await relativeKeys(app), ['1', 'true']);
    assertEquals(await relativeKeys(`${folder}/tools/bbb/.git`), ['1', 'true']);
    assertEquals((await Deno.stat(`${app}/config`)).ino, inode);
    assertEquals(await Deno.readTextFile(`${folder}/done/.git/config`), done);
    assertEquals(atStart, ['1', 'true']);
    assertEquals(deps.errs, [
      '"git worktree add" fails in the sandbox in these repos until relative worktrees are enabled in them: app, tools/bbb',
      'relative worktrees: enabled in 2 repos (app, tools/bbb)',
      'Starting the sandbox…',
    ]);

    const again = fakeDeps(home, healthyRunner());
    again.isTty = true;
    assertEquals(await up(again, folder), 0);
    assertEquals(again.errs, ['Starting the sandbox…']);
    assertEquals(again.lines.includes(RELATIVE_QUESTION), false);
  });
});

Deno.test('up with a target, on a terminal: no writes nothing and is remembered; a new repo is asked about alone', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    const before = await Deno.readTextFile(`${folder}/app/.git/config`);
    const deps = fakeDeps(home, healthyRunner());
    deps.isTty = true;
    deps.answers.push('');
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines[0], RELATIVE_QUESTION);
    assertEquals(await Deno.readTextFile(`${folder}/app/.git/config`), before);
    assertEquals(deps.errs.slice(-2), [
      relativeWarning(2, 'app, tools/bbb'),
      'Starting the sandbox…',
    ]);

    // Not asked again; still warned.
    const again = fakeDeps(home, healthyRunner());
    again.isTty = true;
    assertEquals(await up(again, folder), 0);
    assertEquals(again.lines.includes(RELATIVE_QUESTION), false);
    assertEquals(again.errs, [
      relativeWarning(2, 'app, tools/bbb'),
      'Starting the sandbox…',
    ]);

    // A repo added later: asked about alone, on the running sandbox too.
    await makeRepo(`${folder}/fresh`);
    const third = fakeDeps(home, runningRunner());
    third.isTty = true;
    third.answers.push('yes');
    assertEquals(await up(third, folder), 0);
    assertEquals(third.lines.includes(RELATIVE_QUESTION), true);
    assertEquals(
      third.errs.filter((l) => !l.includes('weakens')).slice(0, 3),
      [
        '"git worktree add" fails in the sandbox in this repo until relative worktrees are enabled in it: fresh',
        'relative worktrees: enabled in 1 repo (fresh)',
        relativeWarning(2, 'app, tools/bbb'),
      ],
    );
    assertEquals(await relativeKeys(`${folder}/fresh/.git`), ['1', 'true']);
  });
});

Deno.test('up with a target, on a terminal: a host git older than 2.48, or none, is not asked; a repo that cannot be written is named', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    const before = await Deno.readTextFile(`${folder}/app/.git/config`);
    const old = healthyRunner().on(starts('git', '--version'), {
      stdout: 'git version 2.39.5 (Apple Git-154)\n',
    });
    const deps = fakeDeps(home, old);
    deps.isTty = true;
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines.includes(RELATIVE_QUESTION), false);
    assertEquals(deps.errs.slice(0, 2), [
      'devc-sbx: warning: host git is 2.39 (relative worktrees need 2.48 or later): not offering to enable them',
      relativeWarning(2, 'app, tools/bbb'),
    ]);
    assertEquals(await Deno.readTextFile(`${folder}/app/.git/config`), before);

    const none = healthyRunner();
    none.rules.unshift({
      match: starts('git', '--version'),
      answer: new Error('git not found on PATH — install it and try again'),
    });
    const deps2 = fakeDeps(home, none);
    deps2.isTty = true;
    assertEquals(await up(deps2, folder), 0);
    assertStringIncludes(
      deps2.errs.join('\n'),
      'devc-sbx: warning: host git not found',
    );
    assertEquals(await Deno.readTextFile(`${folder}/app/.git/config`), before);

    await Deno.writeTextFile(`${folder}/app/.git/config.lock`, '');
    const deps3 = fakeDeps(home, healthyRunner());
    deps3.isTty = true;
    deps3.answers.push('y');
    assertEquals(await up(deps3, folder), 0);
    assertEquals(deps3.errs.slice(1, 4), [
      'devc-sbx: warning: could not enable relative worktrees in app: the repo config is locked',
      'relative worktrees: enabled in 1 repo (tools/bbb)',
      relativeWarning(1, 'app'),
    ]);
    assertEquals(await relativeKeys(`${folder}/app/.git`), ['0', '']);
  });
});

Deno.test('up with a target: the repos of a devc.jsonc mount are offered too, named from the home folder', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await relativeSetup(t);
    await makeRepo(`${home}/code/other`);
    await writeUser(
      home,
      '{ "mounts": ["type=bind,source=${localEnv:HOME}/code/other,target=/workspaces/other"] }',
    );
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertEquals(
      deps.errs[0],
      relativeWarning(3, 'app, tools/bbb, ~/code/other'),
    );
    assertEquals(await relativeKeys(`${home}/code/other/.git`), ['0', '']);
  });
});

Deno.test('up: the "host" target never enables relative worktrees', async () => {
  {
    await withTemp(async (t) => {
      const { home, folder } = await setup(t, CONFIG);
      const before = await Deno.readTextFile(`${folder}/app/.git/config`);
      const runner = healthyRunner();
      const deps = fakeDeps(home, runner);
      deps.cwd = folder;
      assertEquals(await up(deps, undefined), 0);
      assertEquals(runner.find('git', '--version'), []);
      assertEquals(
        await Deno.readTextFile(`${folder}/app/.git/config`),
        before,
      );
      assertEquals(
        [...deps.lines, ...deps.errs].some((l) =>
          l.includes('relative worktrees')
        ),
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
      claude: { credential: { source: { env: 'CLAUDE_SBX_TOKEN' } } },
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
      await Deno.readTextFile(`${paths.serviceSecretsDir}/claude`),
      CLAUDE_TOKEN + '\n',
    );
    assertEquals(
      (await Deno.stat(`${paths.serviceSecretsDir}/claude`)).mode! & 0o777,
      0o600,
    );
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policyProblems(policy), []);
    assertEquals(policy.version, 1);
    assertEquals(policy.credentials.length, 1);
    const [claude] = policy.credentials;
    assertEquals(claude.service, 'claude');
    assertEquals(claude.auth, 'bearer');
    assertEquals(claude.hosts, ['api.anthropic.com']);
    const ph = claude.placeholder as string;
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
    const i = proxyRun.indexOf('--service-credentials-dir');
    assertEquals(proxyRun[i + 1], '/run/devc-sbx/services');
    assertEquals(proxyRun.some((a) => a.includes('anthropic')), false);
    // The placeholder in its file, which the sandbox mounts read-only.
    assertEquals(
      await Deno.readTextFile(`${paths.servicePlaceholdersDir}/claude`),
      ph + '\n',
    );
    assertEquals(
      (await Deno.stat(`${paths.servicePlaceholdersDir}/claude`)).mode! &
        0o777,
      0o444,
    );
    assertEquals(
      (await Deno.stat(paths.serviceSecretsDir)).mode! & 0o777,
      0o700,
    );

    // The real value nowhere else: files, command lines, output.
    for (const file of await filesUnder(paths.dir)) {
      if (file === `${paths.serviceSecretsDir}/claude`) continue;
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
    assertEquals(deps.lines[4], '  services: github (1 repo), claude');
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
    assertEquals(policy.credentials[0].auth, { header: 'x-api-key' });
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(
      merged.remoteEnv.ANTHROPIC_API_KEY,
      policy.credentials[0].placeholder,
    );
    assertEquals(merged.remoteEnv.CLAUDE_CODE_OAUTH_TOKEN, undefined);

    const bad = healthyRunner();
    const badDeps = fakeDeps(home, bad);
    badDeps.envVars.CLAUDE_SBX_TOKEN = 'xyz-SECRET';
    const err = await assertRejects(() => up(badDeps, folder), SandboxError);
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      'services.claude.credential.source: not a Claude',
    );
    assertEquals(err.message.includes('SECRET'), false);
    assertEquals(bad.find('docker', 'run').length, 0);
  });
});

Deno.test('up without services.claude: left out of services:, no note; no credential file', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines[4], '  services: github (1 repo)');
    assertEquals(
      [...deps.lines, ...deps.errs].some((l) => l.includes('claude')),
      false,
    );
    const paths = statePaths(home, 'work');
    await assertRejects(() => Deno.stat(`${paths.serviceSecretsDir}/claude`));
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policy.credentials, []);
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(merged.remoteEnv.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  });
});

Deno.test('up on a running sandbox: the Claude credential read again, placeholder kept; a kind change or removal needs build', async () => {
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
    assertEquals(await up(r, folder), 0);
    assertEquals(r.lines, [
      'Already up: work',
      workHome(t),
      '  credential updated: claude',
    ]);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(second, first);
    assertEquals(
      await Deno.readTextFile(`${paths.serviceSecretsDir}/claude`),
      'sk-ant-oat01-ROTATED\n',
    );
    assertEquals(argsOf(rr.find('docker', 'kill')).at(-1), 'p1');

    // An API key now: the sandbox's env was made for a setup token; the old file is kept.
    const kr = runningRunner();
    const k = fakeDeps(home, kr);
    k.envVars.CLAUDE_SBX_TOKEN = 'sk-ant-api03-NEW';
    assertEquals(await up(k, folder), 0);
    assertEquals(k.lines, [
      'Already up: work',
      workHome(t),
      '  needs build:',
      '    services.claude.credential is now a Console API key; the sandbox has a "claude setup-token" token',
      '',
      '  devc-sbx build --name work',
      '                        rebuild with these changes',
    ]);
    assertEquals(kr.find('docker', 'kill').length, 0);
    assertEquals(
      await Deno.readTextFile(`${paths.serviceSecretsDir}/claude`),
      'sk-ant-oat01-ROTATED\n',
    );

    // Removed from the config: the running proxy keeps its block and file until build.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        agents: ['claude', 'pi'],
        workspace: { target: 'host' },
        services: { github: { repos: { 'o/r': {} } } },
      }),
    );
    const gone = fakeDeps(home, runningRunner());
    assertEquals(await up(gone, folder), 0);
    assertEquals(gone.lines.slice(0, 4), [
      'Already up: work',
      workHome(t),
      '  needs build:',
      '    services.claude was removed from config.jsonc',
    ]);
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.policy)).credentials,
      first.credentials,
    );
    assertEquals(
      await Deno.readTextFile(`${paths.serviceSecretsDir}/claude`),
      'sk-ant-oat01-ROTATED\n',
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
    const folder = await makeHome(`${t}/My Repo's`, 'host');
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

    // hc not answering (the fake's empty output): no herdr line, no hint.
    assertEquals(
      deps.lines.some((l) => l.includes('herdr') || l.includes('hc ')),
      false,
    );
    const add = herdrAddCommand(deps.self, id);
    const prefix = 'hc machine add --name devc-sbx-my-repo-s --install --via ';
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

/** A runner whose `hc machine ls` answers `ls` (the machine not listed by default). */
function herdrRunner(ls: object = { stdout: '{"machines":[]}' }): FakeRunner {
  const runner = healthyRunner();
  runner.rules.unshift({ match: starts('hc', 'machine', 'ls'), answer: ls });
  return runner;
}

Deno.test('Herdr at up: auto adds; prompt asks on a terminal (y, empty, n, end of input)', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, wsConfig(undefined, { herdr: 'auto' }));
    const runner = herdrRunner();
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, undefined), 0);
    assertEquals(deps.lines, [
      'Up: default',
      defaultHome(t),
      defaultMount(t),
      '  volume devc-sbx-default-workspace at /workspaces',
      `  mount ${t}/default/mount at /host · no repos`,
      '  services: github (1 repo)',
      '  herdr: added as devc-sbx-default',
      '',
      '  devc-sbx exec         open a shell',
    ]);
    assertEquals(argsOf(runner.find('hc', 'machine', 'add')), [
      'machine',
      'add',
      '--name',
      'devc-sbx-default',
      '--install',
      '--via',
      "'/opt/devc-sbx' exec default -- sh -c",
    ]);

    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig(undefined, { herdr: 'prompt' }),
    );
    const question = 'Add this sandbox to Herdr as devc-sbx-default? [Y/n] ';
    for (
      const [answer, adds] of [['y', true], ['', true], ['YES', true], [
        'n',
        false,
      ], [null, false]] as const
    ) {
      const r = herdrRunner();
      const d = { ...fakeDeps(home, r), isTty: true };
      if (answer !== null) d.answers.push(answer);
      assertEquals(await up(d, undefined), 0);
      assertEquals(d.lines.slice(6, 7), [question], String(answer));
      assertEquals(r.find('hc', 'machine', 'add').length, adds ? 1 : 0);
      assertEquals(
        d.lines.slice(7),
        adds
          ? [
            '  herdr: added as devc-sbx-default',
            '',
            '  devc-sbx exec         open a shell',
          ]
          : [
            '',
            '  devc-sbx exec         open a shell',
            `  ${herdrAddCommand(d.self, 'default')}`,
            '                        add it to Herdr',
          ],
      );
    }
  });
});

Deno.test('Herdr at up: prompt off a terminal and off print the hint; hc missing prints nothing; a failing add warns', async () => {
  await withTemp(async (t) => {
    const self = '/usr/local/bin/devc-sbx';
    const hint = [
      "  hc machine add --name devc-sbx-default --install --via '/usr/local/bin/devc-sbx exec default -- sh -c'",
      '                        add it to Herdr',
    ];
    for (const herdr of ['prompt', 'off']) {
      const { home } = await setup(t, wsConfig(undefined, { herdr }));
      const r = herdrRunner();
      const d = { ...fakeDeps(home, r), self };
      assertEquals(await up(d, undefined), 0);
      assertEquals(d.lines.slice(-3), [
        '  devc-sbx exec         open a shell',
        ...hint,
      ]);
      assertEquals(r.find('hc', 'machine', 'add').length, 0);
      await Deno.remove(t + '/home', { recursive: true });
      await Deno.remove(t + '/work', { recursive: true });
    }

    const { home } = await setup(t, wsConfig(undefined, { herdr: 'auto' }));
    const missing = herdrRunner(new Error('hc not found on PATH — install it'));
    const m = fakeDeps(home, missing);
    assertEquals(await up(m, undefined), 0);
    assertEquals(m.lines.slice(-2), [
      '',
      '  devc-sbx exec         open a shell',
    ]);

    const failing = herdrRunner().on(starts('hc', 'machine', 'add'), {
      code: 1,
      stderr: 'installing\nno route to the sandbox\n',
    });
    const f = { ...fakeDeps(home, failing), self };
    assertEquals(await up(f, undefined), 0);
    assertEquals(
      f.errs.at(-1),
      'devc-sbx: warning: hc machine add devc-sbx-default failed: no route to the sandbox',
    );
    assertEquals(f.lines.slice(-2), hint);
  });
});

Deno.test('Herdr at up: a listed machine is updated after a start; a failing update warns with its hint', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, wsConfig());
    // A devc-sbx at another path still matches: only the sandbox part counts.
    const listed = hcListing('scratch', "'/elsewhere/deno' run '/x/main.ts'");
    const runner = herdrRunner(listed);
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, undefined, { name: 'scratch' }), 0);
    assertEquals(deps.lines, [
      'Up: scratch',
      defaultHome(t),
      defaultMount(t),
      '  volume devc-sbx-scratch-workspace at /workspaces',
      `  mount ${t}/default/mount at /host · no repos`,
      '  services: github (1 repo)',
      '  herdr: updated devc-sbx-scratch',
      '',
      // The current folder is in the home whose one sandbox is scratch.
      '  devc-sbx exec         open a shell',
    ]);
    assertEquals(argsOf(runner.find('hc', 'machine', 'update')), [
      'machine',
      'update',
      'devc-sbx-scratch',
    ]);

    const failing = herdrRunner(listed).on(starts('hc', 'machine', 'update'), {
      code: 1,
      stderr: 'connecting\ndevc-sbx-scratch is unreachable\n',
    });
    const f = fakeDeps(home, failing);
    assertEquals(await build(f, undefined, { name: 'scratch' }), 0);
    assertEquals(
      f.errs.at(-1),
      'devc-sbx: warning: hc machine update devc-sbx-scratch failed: devc-sbx-scratch is unreachable',
    );
    assertEquals(f.lines.slice(-2), [
      '  hc machine update devc-sbx-scratch',
      '                        update it in Herdr',
    ]);

    // Not listed: another name, the same name for another sandbox, or not a --via machine.
    for (
      const other of [
        {
          name: 'other',
          via: true,
          target: "'/opt/devc-sbx' exec scratch -- sh -c",
        },
        {
          name: 'devc-sbx-scratch',
          via: true,
          target: "'/opt/devc-sbx' exec scratch-2 -- sh -c",
        },
        { name: 'devc-sbx-scratch', via: false, target: 'devc-sbx-scratch' },
      ]
    ) {
      const r = herdrRunner({ stdout: JSON.stringify({ machines: [other] }) });
      const d = fakeDeps(home, r);
      assertEquals(await up(d, undefined, { name: 'scratch' }), 0);
      assertEquals(r.find('hc', 'machine', 'update').length, 0);
      assertEquals(d.lines.at(-1), '                        add it to Herdr');
    }
  });
});

Deno.test('Herdr on a running sandbox: listed is nothing; missing is asked (prompt, terminal) or added (auto); off and no terminal are silent', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, wsConfig());
    assertEquals(await up(fakeDeps(home, healthyRunner()), undefined), 0);
    const running = (ls: object) => {
      const r = runningRunner();
      r.rules.unshift({ match: starts('hc', 'machine', 'ls'), answer: ls });
      return r;
    };
    const listed = fakeDeps(home, running(hcListing('default')));
    assertEquals(await up(listed, undefined), 0);
    assertEquals(listed.lines, ['Already up: default', defaultHome(t)]);

    const asked = {
      ...fakeDeps(home, running({ stdout: '{"machines":[]}' })),
      isTty: true,
    };
    asked.answers.push('y');
    assertEquals(await up(asked, undefined), 0);
    assertEquals(asked.lines, [
      'Already up: default',
      defaultHome(t),
      'Add this sandbox to Herdr as devc-sbx-default? [Y/n] ',
      '  herdr: added as devc-sbx-default',
    ]);

    const quiet = fakeDeps(home, running({ stdout: '{"machines":[]}' }));
    assertEquals(await up(quiet, undefined), 0);
    assertEquals(quiet.lines, ['Already up: default', defaultHome(t)]);

    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig(undefined, { herdr: 'auto' }),
    );
    const auto = fakeDeps(home, running({ stdout: '{"machines":[]}' }));
    assertEquals(await up(auto, undefined), 0);
    assertEquals(auto.lines, [
      'Already up: default',
      defaultHome(t),
      '  herdr: added as devc-sbx-default',
    ]);
  });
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
    '/usr/local/bin/devc-sbx',
  );
  assertEquals(
    selfCommand('/Users/A B/bin/devc-sbx', 'file:///x/main.ts'),
    "'/Users/A B/bin/devc-sbx'",
  );
  assertEquals(
    selfCommand('/home/u/.deno/bin/deno', 'file:///src/my%20tools/main.ts'),
    "/home/u/.deno/bin/deno run --allow-run --allow-read --allow-write --allow-env --allow-sys --allow-net '/src/my tools/main.ts'",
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

Deno.test('up adds the started container env and remoteEnv to the login env file', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await writeUser(
      home,
      JSON.stringify({
        remoteEnv: {
          KINECT_VENV: '/venv',
          GOPATH: '/mine',
          PATH: '${containerEnv:PATH}:/tools',
        },
      }),
    );
    const paths = statePaths(home, 'work');
    // What a program sees while the container is starting: devc-sbx's own variables only.
    let before = '';
    const runner = healthyRunner().on(
      (c) => {
        const match = c.cmd === 'docker' && c.args[0] === 'container' &&
          c.args[1] === 'inspect' && c.args.includes('{{json .Config.Env}}');
        if (match) before = Deno.readTextFileSync(paths.loginEnv);
        return match;
      },
      {
        stdout: JSON.stringify([
          'PATH=/usr/bin:/bin',
          'GOROOT=/usr/local/go',
          'GOPATH=/go',
          'HOSTNAME=work',
          'HOME=/root',
          'GH_TOKEN=other',
        ]) + '\n',
      },
    );
    assertEquals(await up(fakeDeps(home, runner), folder), 0);
    assertStringIncludes(before, "\nexport GH_TOKEN='DEVCSBX_");
    assertEquals(before.includes('KINECT_VENV'), false);
    const text = await Deno.readTextFile(paths.loginEnv);
    for (
      const line of [
        "KINECT_VENV='/venv'",
        "GOROOT='/usr/local/go'",
        "GOPATH='/mine'",
        "PATH='/usr/bin:/bin:/tools'",
        "HTTPS_PROXY='http://devc-sbx-proxy:3128'",
      ]
    ) {
      assertStringIncludes(text, `\nexport ${line}\n`);
    }
    // devc-sbx's own win; what each shell sets for itself is left out.
    assertStringIncludes(text, "\nexport GH_TOKEN='DEVCSBX_");
    assertEquals(/export (HOME|HOSTNAME)=/.test(text), false);
  });
});

// services.jira

const JIRA_TOKEN = 'ATATT3xFfGF0REALjiraTOKEN0123456789';
const JIRA = {
  credential: { source: { env: 'JIRA_SBX_TOKEN' } },
  site: 'yourcompany.atlassian.net',
  email: 'you@example.com',
  allow: ['issue.read'],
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
      await Deno.readTextFile(`${paths.serviceSecretsDir}/jira`),
      JIRA_TOKEN + '\n',
    );
    assertEquals(
      (await Deno.stat(`${paths.serviceSecretsDir}/jira`)).mode! & 0o777,
      0o600,
    );
    assertEquals(deps.fetches.urls, [
      'https://yourcompany.atlassian.net/_edge/tenant_info',
    ]);
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policyProblems(policy), []);
    assertEquals(policy.version, 1);
    const ph = policy.credentials[0].placeholder as string;
    assertMatch(ph, /^DEVCSBX_[0-9A-Za-z]{40}$/);
    assertNotEquals(ph, policy.placeholder);
    assertEquals(policy.credentials, [{
      service: 'jira',
      placeholder: ph,
      hosts: ['api.atlassian.com'],
      auth: { basic: 'you@example.com' },
      catalog: 'jira',
      params: { cloudId: FAKE_CLOUD_ID },
      groups: ['issue.read'],
    }]);
    // The site is not a credential host: open egress reaches it already.
    assertEquals(policy.egress.public, []);

    const proxyRun = argsOf(runner.find('docker', 'run', '-d'));
    const i = proxyRun.indexOf('--service-credentials-dir');
    assertEquals(proxyRun[i + 1], '/run/devc-sbx/services');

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
      if (file === `${paths.serviceSecretsDir}/jira`) continue;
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
    assertEquals(
      deps.lines[4],
      '  services: github (1 repo), jira (issue.read)',
    );
  });
});

Deno.test('up without services.jira: no acli, no login, no token file, not in services:', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig(null));
    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, 'work');
    await assertRejects(() => Deno.stat(`${paths.serviceSecretsDir}/jira`));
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

Deno.test('up with services.jira and no allow: no access, so no acli login', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig({ allow: [] }));
    const runner = healthyRunner();
    const deps = jiraDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    assertEquals(
      deps.lines[4],
      '  services: github (1 repo), jira (no access)',
    );
    assertEquals(logins(runner), []);
    const policy = JSON.parse(
      await Deno.readTextFile(statePaths(home, 'work').policy),
    );
    assertEquals(policy.credentials[0].groups, []);

    // A group listed later: the login, on the running sandbox.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      jiraConfig(),
    );
    const rr = runningRunner();
    const r = jiraDeps(home, rr);
    assertEquals(await up(r, folder), 0);
    assertEquals(r.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: services.jira now allows issue.read',
    ]);
    assertEquals(logins(rr).length, 1);
  });
});

Deno.test('up with services.jira under an egress allowlist: the site joins it', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(
      t,
      JSON.stringify({
        agents: [],
        workspace: { target: 'host' },
        egress: { public: ['registry.npmjs.org'] },
        services: { github: { repos: { 'o/r': {} } }, jira: JIRA },
      }),
    );
    assertEquals(await up(jiraDeps(home, healthyRunner()), folder), 0);
    const policy = JSON.parse(
      await Deno.readTextFile(statePaths(home, 'work').policy),
    );
    assertEquals(policy.egress.public, [
      'registry.npmjs.org',
      'yourcompany.atlassian.net',
    ]);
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

Deno.test('up on a running sandbox with services.jira: placeholder kept, token and rules re-read; login again only when site or email changed', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    await up(jiraDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const first = JSON.parse(await Deno.readTextFile(paths.policy));
    const ph = first.credentials[0].placeholder;
    const writeConfig = (jira: Record<string, unknown> | null) =>
      Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        jiraConfig(jira),
      );

    // A rotated token and no group: the policy and secrets change, no login.
    await writeConfig({ allow: [] });
    const rr = runningRunner();
    const r = jiraDeps(home, rr, 'ATATT3xROTATED');
    assertEquals(await up(r, folder), 0);
    assertEquals(r.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: services.jira now allows no access',
      '  credential updated: jira',
    ]);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(second.credentials[0], {
      ...first.credentials[0],
      groups: [],
    });
    assertEquals(second.placeholder, first.placeholder);
    assertEquals(
      await Deno.readTextFile(`${paths.serviceSecretsDir}/jira`),
      'ATATT3xROTATED\n',
    );
    assertEquals(
      await Deno.readTextFile(`${paths.servicePlaceholdersDir}/jira`),
      ph + '\n',
    );
    assertEquals(r.fetches.urls, [
      'https://yourcompany.atlassian.net/_edge/tenant_info',
    ]);
    assertEquals(argsOf(rr.find('docker', 'kill')).at(-1), 'p1');
    assertEquals(logins(rr), []);

    // Another site: its cloud id, then the login again, after the SIGHUP.
    const otherId = 'ffffffff-4e5f-6789-abcd-ef0123456789';
    await writeConfig({ site: 'other.atlassian.net' });
    const sr = runningRunner();
    const s = jiraDeps(home, sr);
    s.fetches.answer = () => Response.json({ cloudId: otherId });
    assertEquals(await up(s, folder), 0);
    assertEquals(s.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: services.jira now allows issue.read',
      `  policy updated: services.jira cloudId: ${otherId}`,
      '  credential updated: jira',
    ]);
    const third = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(third.credentials[0].params, { cloudId: otherId });
    assertEquals(third.credentials[0].placeholder, ph);
    assertEquals(s.fetches.urls, [
      'https://other.atlassian.net/_edge/tenant_info',
    ]);
    const login = logins(sr);
    assertEquals(login.length, 1);
    assertEquals(login[0].args.slice(-3), [
      ph,
      'other.atlassian.net',
      'you@example.com',
    ]);
    assert(
      sr.calls.indexOf(login[0]) >
        sr.calls.indexOf(sr.find('docker', 'kill')[0]),
    );

    // Another email: the auth user changes, and the login again.
    await writeConfig({ site: 'other.atlassian.net', email: 'me@example.org' });
    const er = runningRunner();
    const e = jiraDeps(home, er);
    e.fetches.answer = () => Response.json({ cloudId: otherId });
    assertEquals(await up(e, folder), 0);
    assertEquals(e.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: services.jira auth: Authorization: Basic (user me@example.org)',
    ]);
    assertEquals(logins(er).length, 1);
    assertEquals(logins(er)[0].args.at(-1), 'me@example.org');

    // Nothing changed: no login.
    const nr = runningRunner();
    const n = jiraDeps(home, nr);
    n.fetches.answer = () => Response.json({ cloudId: otherId });
    assertEquals(await up(n, folder), 0);
    assertEquals(logins(nr), []);

    // No cloud id: exit 1, nothing changed.
    const before = await Deno.readTextFile(paths.policy);
    const fr = runningRunner();
    const f = jiraDeps(home, fr);
    f.fetches.answer = () => new TypeError('dns error');
    const ferr = await assertRejects(() => up(f, folder), SandboxError);
    assertEquals(ferr.code, 1);
    assertEquals(await Deno.readTextFile(paths.policy), before);
    assertEquals(fr.find('docker', 'kill').length, 0);

    // Removed from the config: the image has acli; the proxy keeps its entry until build.
    const kept = await Deno.readTextFile(paths.policy);
    await writeConfig(null);
    const xr = runningRunner();
    const x = jiraDeps(home, xr);
    assertEquals(await up(x, folder), 0);
    assertEquals(x.lines.slice(0, 4), [
      'Already up: work',
      workHome(t),
      '  needs build:',
      '    services.jira was removed from config.jsonc',
    ]);
    assertEquals(await Deno.readTextFile(paths.policy), kept);
    assertEquals(xr.find('docker', 'kill').length, 0);
  });
});

Deno.test('up after a start whose acli login failed: the record is kept, the next up logs in again', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    const paths = statePaths(home, 'work');
    const failing = (r: FakeRunner) =>
      new FakeRunner([
        {
          match: (c) => c.args.some((a) => a.includes('acli jira auth login')),
          answer: { code: 1, stderr: '✗ Error: authentication failed\n' },
        },
        ...r.rules,
      ]);

    // The first start: containers up, the login fails, exit 1.
    const fr = failing(healthyRunner());
    const err = await assertRejects(
      () => up(jiraDeps(home, fr), folder),
      SandboxError,
    );
    assertEquals(
      err.message,
      'services.jira: acli login failed: ✗ Error: authentication failed',
    );
    assertEquals(logins(fr).length, 1);
    const pending = await readApplied(paths.applied);
    assert(pending !== null);
    assertEquals(pending.jiraLoginPending, true);

    // Up again on the running sandbox while it still fails: exit 1, still pending.
    const sr = failing(runningRunner());
    await assertRejects(() => up(jiraDeps(home, sr), folder), SandboxError);
    assertEquals(logins(sr).length, 1);
    assertEquals((await readApplied(paths.applied))?.jiraLoginPending, true);

    // Fixed: already up, logged in, no longer pending.
    const or = runningRunner();
    const ok = jiraDeps(home, or);
    assertEquals(await up(ok, folder), 0);
    assertEquals(ok.lines[0], 'Already up: work');
    assertEquals(logins(or).length, 1);
    assertEquals(or.find('docker', 'run', '-d'), []);
    assertEquals(
      (await readApplied(paths.applied))?.jiraLoginPending,
      undefined,
    );

    // Nothing pending: no login.
    const nr = runningRunner();
    assertEquals(await up(jiraDeps(home, nr), folder), 0);
    assertEquals(logins(nr), []);
  });
});

Deno.test('up on a running sandbox: services.jira added and workspace.target changed need build; the proxy has no jira entry', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig(null));
    await up(fakeDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const policy = await Deno.readTextFile(paths.policy);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        agents: [],
        workspace: { target: '/work' },
        services: { github: { repos: { 'o/r': {} } }, jira: JIRA },
      }),
    );
    const rr = runningRunner();
    const deps = jiraDeps(home, rr);
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines, [
      'Already up: work',
      workHome(t),
      '  needs build:',
      '    workspace.target is /work in config.jsonc; the sandbox has host',
      '    services.jira was added to config.jsonc',
      '',
      '  devc-sbx build --name work',
      '                        rebuild with these changes',
    ]);
    assertEquals(await Deno.readTextFile(paths.policy), policy);
    await assertRejects(() => Deno.stat(`${paths.serviceSecretsDir}/jira`));
    assertEquals(rr.find('docker', 'kill').length, 0);
    assertEquals(logins(rr), []);
    // applied.json keeps the build keys until build.
    const applied = JSON.parse(await Deno.readTextFile(paths.applied));
    assertEquals(applied.config.workspace.target, 'host');
    assertEquals('jira' in applied.config.services, false);
  });
});

Deno.test('status prints the services block from the policy: hosts, auth form, groups', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    await up(jiraDeps(home, healthyRunner()), folder);
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await status(deps, 'work'), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      [
        '  services:',
        '    jira (yourcompany.atlassian.net):',
        '      hosts: api.atlassian.com',
        '      auth:  Authorization: Basic (user you@example.com)',
        '      allow: issue.read',
        '',
      ].join('\n'),
    );
    assertEquals(deps.lines.join('\n').includes(JIRA_TOKEN), false);
  });
});

// services.gcloud

const GCLOUD_REFRESH = '1//REALgcloudREFRESH';
const GCLOUD_SECRET = 'GOCSPX-REALgcloudSECRET';
const GCLOUD_LOGIN = JSON.stringify(
  {
    account: '',
    client_id: '123-abc.apps.googleusercontent.com',
    client_secret: GCLOUD_SECRET,
    quota_project_id: 'acme-web',
    refresh_token: GCLOUD_REFRESH,
    type: 'authorized_user',
    universe_domain: 'googleapis.com',
  },
  null,
  2,
);
const GCLOUD = {
  credential: { source: { env: 'GCLOUD_LOGIN' } },
  projects: ['acme-web', 'acme-web-prod'],
  allow: ['logging.read'],
};

function gcloudConfig(gcloud: Record<string, unknown> | null = {}): string {
  return JSON.stringify({
    agents: [],
    workspace: { target: 'host' },
    services: {
      github: { repos: { 'o/r': {} } },
      ...(gcloud === null ? {} : { gcloud: { ...GCLOUD, ...gcloud } }),
    },
  });
}

function gcloudDeps(home: string, runner: FakeRunner, login = GCLOUD_LOGIN) {
  const deps = fakeDeps(home, runner);
  deps.envVars.GCLOUD_LOGIN = login;
  return deps;
}

Deno.test('up with services.gcloud: the login checked once and only in secrets/, the CLI installed, a minting entry', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, gcloudConfig());
    const runner = healthyRunner();
    const deps = gcloudDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, 'work');

    // One line of JSON, the four keys minting needs; 0600.
    assertEquals(
      await Deno.readTextFile(`${paths.serviceSecretsDir}/gcloud`),
      `{"type":"authorized_user","client_id":"123-abc.apps.googleusercontent.com","client_secret":"${GCLOUD_SECRET}","refresh_token":"${GCLOUD_REFRESH}"}\n`,
    );
    assertEquals(
      (await Deno.stat(`${paths.serviceSecretsDir}/gcloud`)).mode! & 0o777,
      0o600,
    );
    assertEquals(deps.fetches.urls, ['https://oauth2.googleapis.com/token']);
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policyProblems(policy), []);
    const ph = policy.credentials[0].placeholder as string;
    assertMatch(ph, /^DEVCSBX_[0-9A-Za-z]{40}$/);
    assertEquals(policy.credentials, [{
      service: 'gcloud',
      placeholder: ph,
      hosts: ['logging.googleapis.com'],
      auth: 'bearer',
      mint: 'google-authorized-user',
      catalog: 'gcloud',
      params: { project: ['acme-web', 'acme-web-prod'] },
      groups: ['logging.read'],
    }]);
    assertEquals(
      await Deno.readTextFile(`${paths.servicePlaceholdersDir}/gcloud`),
      ph + '\n',
    );
    const dockerfile = await Deno.readTextFile(
      `${paths.devcontainerDir}/Dockerfile`,
    );
    assert(dockerfile.endsWith(GCLOUD_STEP), dockerfile);

    // The login nowhere else: files, command lines, output.
    for (const file of await filesUnder(paths.dir)) {
      if (file === `${paths.serviceSecretsDir}/gcloud`) continue;
      const text = await Deno.readTextFile(file);
      for (const secret of [GCLOUD_REFRESH, GCLOUD_SECRET]) {
        assertEquals(text.includes(secret), false, file);
      }
    }
    for (const c of runner.calls) {
      assertEquals(c.args.join(' ').includes(GCLOUD_REFRESH), false);
    }
    for (const l of [...deps.lines, ...deps.errs]) {
      assertEquals(l.includes(GCLOUD_REFRESH), false, l);
    }
    assertEquals(
      deps.lines[4],
      '  services: github (1 repo), gcloud (2 projects, logging.read)',
    );
  });
});

Deno.test('up with services.gcloud: an expired login or a service account is refused before anything starts', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, gcloudConfig({ allow: [] }));
    const runner = healthyRunner();
    const deps = gcloudDeps(home, runner);
    deps.fetches.answer = () =>
      Response.json({ error: 'invalid_grant' }, { status: 400 });
    const err = await assertRejects(() => up(deps, folder), SandboxError);
    assertEquals(err.code, 1);
    assertEquals(
      err.message,
      'services.gcloud: your Google login has expired; run "gcloud auth application-default login", then devc-sbx up',
    );
    assertEquals(runner.find('docker', 'run').length, 0);
    assertEquals((deps.devcontainer as FakeDevcontainer).ups.length, 0);

    const sa = gcloudDeps(
      home,
      healthyRunner(),
      JSON.stringify({ type: 'service_account', private_key: 'REALkey' }),
    );
    const serr = await assertRejects(() => up(sa, folder), SandboxError);
    assertEquals(serr.code, 3);
    assertEquals(serr.message.includes('REALkey'), false);
    assertStringIncludes(serr.message, 'not a user login');
    assertEquals(sa.fetches.urls, []);

    // No group: the summary says so.
    const ok = gcloudDeps(home, healthyRunner());
    assertEquals(await up(ok, folder), 0);
    assertEquals(
      ok.lines[4],
      '  services: github (1 repo), gcloud (no access)',
    );
  });
});

Deno.test('up on a running sandbox with services.gcloud: allow and later projects are live; the first project needs build', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, gcloudConfig({ allow: [] }));
    await up(gcloudDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const first = JSON.parse(await Deno.readTextFile(paths.policy));
    const writeConfig = (gcloud: Record<string, unknown>) =>
      Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        gcloudConfig(gcloud),
      );

    await writeConfig({ projects: ['acme-web', 'acme-other'] });
    const r = gcloudDeps(home, runningRunner());
    assertEquals(await up(r, folder), 0);
    assertEquals(r.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: services.gcloud now allows logging.read',
      '  policy updated: services.gcloud project: acme-web, acme-other',
    ]);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(
      second.credentials[0].placeholder,
      first.credentials[0].placeholder,
    );
    assertEquals(r.fetches.urls, ['https://oauth2.googleapis.com/token']);

    // A new first project: CLOUDSDK_CORE_PROJECT changes, so build; the entry is kept.
    await writeConfig({ projects: ['acme-other'] });
    const b = gcloudDeps(home, runningRunner());
    assertEquals(await up(b, folder), 0);
    assertEquals(b.lines, [
      'Already up: work',
      workHome(t),
      '  needs build:',
      '    services.gcloud.projects[0] is acme-other in config.jsonc; the sandbox has acme-web',
      '',
      '  devc-sbx build --name work',
      '                        rebuild with these changes',
    ]);
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.policy)).credentials,
      second.credentials,
    );
    const applied = JSON.parse(await Deno.readTextFile(paths.applied));
    assertEquals(applied.config.services.gcloud.projects, [
      'acme-web',
      'acme-other',
    ]);
  });
});

Deno.test('up on a running sandbox: Maven repos are live, also from a config with none; the summary counts them', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, gcloudConfig());
    await up(gcloudDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    // As an older devc-sbx wrote it.
    const applied = JSON.parse(await Deno.readTextFile(paths.applied));
    delete applied.config.services.gcloud.artifacts;
    await Deno.writeTextFile(paths.applied, JSON.stringify(applied));
    const repo = 'us-central1-maven.pkg.dev/acme-web/libs-release';
    const write = (gcloud: Record<string, unknown>) =>
      Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        gcloudConfig(gcloud),
      );
    await write({
      artifacts: [repo],
      allow: ['logging.read', 'artifacts.read'],
    });
    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, 'work'), 0);
    assertStringIncludes(st.lines.join('\n'), 'services.gcloud.artifacts');
    const r = gcloudDeps(home, runningRunner());
    assertEquals(await up(r, folder), 0);
    assertEquals(r.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: services.gcloud hosts: logging.googleapis.com, us-central1-maven.pkg.dev',
      '  policy updated: services.gcloud now allows logging.read, artifacts.read',
      `  policy updated: services.gcloud artifact: ${repo}`,
    ]);
    await write({});
    const back = gcloudDeps(home, runningRunner());
    assertEquals(await up(back, folder), 0);
    assertStringIncludes(
      back.lines.join('\n'),
      '  policy updated: services.gcloud artifact: none',
    );
    const { servicesSummary } = await import('../commands.ts');
    const { validateConfig } = await import('../config.ts');
    assertEquals(
      servicesSummary(validateConfig({
        services: {
          gcloud: { artifacts: [repo], allow: ['artifacts.read'] },
        },
      })),
      'github (no repos), gcloud (1 artifact repo, artifacts.read)',
    );
  });
});

Deno.test('status prints gcloud: minted bearer, the env names, the projects and groups', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, gcloudConfig());
    await up(gcloudDeps(home, healthyRunner()), folder);
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await status(deps, 'work'), 0);
    assertStringIncludes(
      deps.lines.join('\n'),
      [
        '  services:',
        '    gcloud:',
        '      hosts:    logging.googleapis.com',
        '      auth:     Authorization: Bearer (minted from your Google login)',
        '      env:      CLOUDSDK_AUTH_ACCESS_TOKEN_FILE, CLOUDSDK_CORE_PROJECT, CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE, CLOUDSDK_CORE_DISABLE_USAGE_REPORTING',
        '      projects: acme-web, acme-web-prod',
        '      allow:    logging.read',
        '',
      ].join('\n'),
    );
    assertEquals(deps.lines.join('\n').includes(GCLOUD_REFRESH), false);
  });
});

// services.cloudflare

const CF_TOKEN = 'cfREALcloudflareTOKEN0123456789';
const CF_ACCOUNT = '0123456789abcdef0123456789abcdef';

function cloudflareConfig(cf: Record<string, unknown> = {}): string {
  return JSON.stringify({
    agents: [],
    workspace: { target: 'host' },
    services: {
      github: { repos: { 'o/r': {} } },
      cloudflare: {
        credential: { source: { env: 'CF_SBX_TOKEN' } },
        account: CF_ACCOUNT,
        workers: { dash: ['worker.deploy'] },
        kv: { 'dash-*': ['kv.read'], other: [] },
        ...cf,
      },
    },
  });
}

function cloudflareDeps(home: string, runner: FakeRunner) {
  const deps = fakeDeps(home, runner);
  deps.envVars.CF_SBX_TOKEN = CF_TOKEN;
  return deps;
}

Deno.test('up with services.cloudflare: the token only in secrets/, wrangler gets the stand-in and the account', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, cloudflareConfig());
    const deps = cloudflareDeps(home, healthyRunner());
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, 'work');
    const secret = `${paths.serviceSecretsDir}/cloudflare`;
    assertEquals(await Deno.readTextFile(secret), CF_TOKEN + '\n');
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policyProblems(policy), []);
    const ph = policy.credentials[0].placeholder as string;
    assertEquals(policy.credentials, [{
      service: 'cloudflare',
      placeholder: ph,
      hosts: ['api.cloudflare.com'],
      auth: 'bearer',
      cloudflare: {
        account: CF_ACCOUNT,
        allow: [],
        resources: {
          workers: { dash: ['worker.deploy'] },
          kv: { 'dash-*': ['kv.read'], other: [] },
          d1: {},
          r2: {},
          queues: {},
          pages: {},
        },
      },
    }]);
    const devcontainer = JSON.parse(
      await Deno.readTextFile(`${paths.devcontainerDir}/devcontainer.json`),
    );
    assertEquals(devcontainer.remoteEnv.CLOUDFLARE_API_TOKEN, ph);
    assertEquals(devcontainer.remoteEnv.CLOUDFLARE_ACCOUNT_ID, CF_ACCOUNT);
    assertEquals(devcontainer.remoteEnv.WRANGLER_SEND_METRICS, 'false');
    for (const file of await filesUnder(paths.dir)) {
      if (file === secret) continue;
      const text = await Deno.readTextFile(file);
      assertEquals(text.includes(CF_TOKEN), false, file);
    }
    assertEquals(
      deps.lines[4],
      '  services: github (1 repo), cloudflare (1 worker, 2 kv)',
    );
  });
});

Deno.test('up on a running sandbox with services.cloudflare: resources are live; the account needs build', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, cloudflareConfig());
    await up(cloudflareDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const write = (cf: Record<string, unknown>) =>
      Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        cloudflareConfig(cf),
      );
    await write({ workers: { dash: ['worker.deploy', 'worker.delete'] } });
    const st = fakeDeps(home, runningRunner());
    await status(st, 'work');
    assertStringIncludes(
      st.lines.join('\n'),
      'services.cloudflare.workers."dash"',
    );
    const r = cloudflareDeps(home, runningRunner());
    assertEquals(await up(r, folder), 0);
    assertEquals(r.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: services.cloudflare.workers."dash" now allows worker.deploy, worker.delete',
    ]);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));

    await write({ account: 'f'.repeat(32) });
    const b = cloudflareDeps(home, runningRunner());
    assertEquals(await up(b, folder), 0);
    assertStringIncludes(
      b.lines.join('\n'),
      `    services.cloudflare.account is ${
        'f'.repeat(32)
      } in config.jsonc; the sandbox has ${CF_ACCOUNT}`,
    );
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.policy)).credentials,
      second.credentials,
    );
  });
});

// Custom services

const SENTRY_TOKEN = 'sntrys_REALsentryTOKEN0123456789';

function sentryConfig(sentry: Record<string, unknown> | null = {}): string {
  return JSON.stringify({
    agents: [],
    workspace: { target: 'host' },
    services: {
      github: { repos: { 'o/r': {} } },
      ...(sentry === null ? {} : {
        sentry: {
          credential: {
            source: { env: 'SENTRY_SBX_TOKEN' },
            target: { env: 'SENTRY_AUTH_TOKEN' },
          },
          hosts: ['sentry.io'],
          allow: [{ methods: ['GET'], paths: ['/api/0/**'] }],
          ...sentry,
        },
      }),
    },
  });
}

function sentryDeps(home: string, runner: FakeRunner, token = SENTRY_TOKEN) {
  const deps = fakeDeps(home, runner);
  deps.envVars.SENTRY_SBX_TOKEN = token;
  return deps;
}

Deno.test('up with a custom service: its entry, secret and placeholder files; the placeholder in its env name', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, sentryConfig());
    const runner = healthyRunner();
    const deps = sentryDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    const paths = statePaths(home, 'work');
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(policyProblems(policy), []);
    const ph = policy.credentials[0].placeholder as string;
    assertMatch(ph, /^DEVCSBX_[0-9A-Za-z]{40}$/);
    assertNotEquals(ph, policy.placeholder);
    assertEquals(policy.credentials, [{
      service: 'sentry',
      placeholder: ph,
      hosts: ['sentry.io'],
      auth: 'bearer',
      rules: [{ methods: ['GET'], paths: ['/api/0/**'] }],
    }]);
    assertEquals(
      await Deno.readTextFile(`${paths.serviceSecretsDir}/sentry`),
      SENTRY_TOKEN + '\n',
    );
    assertEquals(
      await Deno.readTextFile(`${paths.servicePlaceholdersDir}/sentry`),
      ph + '\n',
    );
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(merged.remoteEnv.SENTRY_AUTH_TOKEN, ph);
    assert(
      (merged.mounts as string[]).includes(
        `type=bind,source=${paths.servicePlaceholdersDir},target=/run/devc-sbx/services,readonly`,
      ),
    );
    assertEquals(deps.lines[4], '  services: github (1 repo), sentry (1 rule)');
    for (const file of await filesUnder(paths.dir)) {
      if (file === `${paths.serviceSecretsDir}/sentry`) continue;
      assertEquals(
        (await Deno.readTextFile(file)).includes('REALsentry'),
        false,
        file,
      );
    }
    for (const c of runner.calls) {
      assertEquals(c.args.join(' ').includes('REALsentry'), false);
    }

    // Status: hosts, auth form, env names and the rules in full.
    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, 'work'), 0);
    assertStringIncludes(
      st.lines.join('\n'),
      [
        '  services:',
        '    sentry:',
        '      hosts: sentry.io',
        '      auth:  Authorization: Bearer',
        '      env:   SENTRY_AUTH_TOKEN',
        '      allow: GET /api/0/**',
        '',
      ].join('\n'),
    );

    // No allow: no access.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      sentryConfig({ allow: undefined }),
    );
    const none = sentryDeps(home, healthyRunner());
    assertEquals(await build(none, folder), 0);
    assertEquals(
      none.lines[4],
      '  services: github (1 repo), sentry (no access)',
    );
  });
});

Deno.test('up on a running sandbox with a custom service: hosts, allow and source live; target, add and remove need build', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, sentryConfig());
    await up(sentryDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const first = JSON.parse(await Deno.readTextFile(paths.policy));
    const ph = first.credentials[0].placeholder;
    const writeConfig = (sentry: Record<string, unknown> | null) =>
      Deno.writeTextFile(
        `${home}/.config/devc-sbx/config.jsonc`,
        sentryConfig(sentry),
      );

    // Hosts, rules and the token: live, the placeholder kept.
    await writeConfig({
      hosts: ['sentry.io', 'us.sentry.io'],
      allow: [
        { methods: ['GET'], paths: ['/api/0/**'] },
        { methods: ['POST'], paths: ['/api/0/projects/*/events/'] },
      ],
    });
    const rr = runningRunner();
    const r = sentryDeps(home, rr, 'sntrys_ROTATED');
    assertEquals(await up(r, folder), 0);
    assertEquals(r.lines, [
      'Already up: work',
      workHome(t),
      '  policy updated: services.sentry hosts: sentry.io, us.sentry.io',
      '  policy updated: services.sentry now allows 2 rules',
      '  credential updated: sentry',
    ]);
    const second = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(second.credentials[0].placeholder, ph);
    assertEquals(
      await Deno.readTextFile(`${paths.serviceSecretsDir}/sentry`),
      'sntrys_ROTATED\n',
    );
    assertEquals(argsOf(rr.find('docker', 'kill')).at(-1), 'p1');

    // A target change: needs build; the running entry and secret kept.
    await writeConfig({
      credential: {
        source: { env: 'SENTRY_SBX_TOKEN' },
        target: { env: 'SENTRY_TOKEN', auth: { header: 'X-Sentry-Token' } },
      },
    });
    const tr = runningRunner();
    const tt = sentryDeps(home, tr, 'sntrys_OTHER');
    assertEquals(await up(tt, folder), 0);
    assertEquals(tt.lines.slice(0, 4), [
      'Already up: work',
      workHome(t),
      '  needs build:',
      '    services.sentry.credential.target changed',
    ]);
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.policy)).credentials,
      second.credentials,
    );
    assertEquals(
      await Deno.readTextFile(`${paths.serviceSecretsDir}/sentry`),
      'sntrys_ROTATED\n',
    );
    assertEquals(tr.find('docker', 'kill').length, 0);

    // Built: the new auth form, a new placeholder.
    const b = sentryDeps(home, healthyRunner());
    assertEquals(await build(b, folder), 0);
    const built = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(built.credentials[0].auth, { header: 'X-Sentry-Token' });

    // Removed: needs build, the entry kept until then.
    await writeConfig(null);
    const xr = runningRunner();
    const x = sentryDeps(home, xr);
    assertEquals(await up(x, folder), 0);
    assertEquals(x.lines.slice(0, 4), [
      'Already up: work',
      workHome(t),
      '  needs build:',
      '    services.sentry was removed from config.jsonc',
    ]);
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.policy)).credentials,
      built.credentials,
    );
    // Built without it: the entry and both files go.
    assertEquals(await build(fakeDeps(home, healthyRunner()), folder), 0);
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.policy)).credentials,
      [],
    );
    await assertRejects(() => Deno.stat(`${paths.serviceSecretsDir}/sentry`));
    await assertRejects(() =>
      Deno.stat(`${paths.servicePlaceholdersDir}/sentry`)
    );
  });
});

Deno.test('up: a custom service whose credential cannot be read starts nothing', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, sentryConfig());
    const runner = healthyRunner();
    const err = await assertRejects(
      () => up(fakeDeps(home, runner), folder),
      SandboxError,
    );
    assertEquals(err.code, 3);
    assertStringIncludes(err.message, 'services.sentry.credential.source');
    assertEquals(runner.find('docker', 'run').length, 0);
  });
});

// Names: which sandbox up, build and the [NAME] commands are about.

Deno.test("up: the home's sandbox, named after the home; its record written once", async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const dc = new FakeDevcontainer();
    assertEquals(await up(fakeDeps(home, healthyRunner(), dc), folder), 0);
    const paths = statePaths(home, 'work');
    assertEquals(
      JSON.parse(await Deno.readTextFile(paths.record)),
      hostRecord('work', folder),
    );
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', `${t}/work`]);
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assert(merged.runArgs.includes('--hostname=work'));
    assert(merged.runArgs.includes('--label=devc-sbx.mode=host'));
    assert(merged.runArgs.includes(`--label=devc-sbx.folder=${folder}`));
    assert(merged.runArgs.includes(`--label=devc-sbx.home=${t}/work`));
    // A second up (and a build) never rewrites it.
    const marked = JSON.stringify({
      ...hostRecord('work', folder),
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

Deno.test('up --name acme-2 beside acme from one home; a volume home; two from one home need a NAME', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(
      await up(fakeDeps(home, healthyRunner()), folder, { name: 'acme' }),
      0,
    );
    const deps = fakeDeps(home, healthyRunner());
    deps.cwd = folder;
    assertEquals(await up(deps, undefined, { name: 'acme-2' }), 0);
    assertEquals(
      JSON.parse(await Deno.readTextFile(statePaths(home, 'acme-2').record)),
      hostRecord('acme-2', folder),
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
      {
        name: 'scratch',
        mode: 'volume',
        home: `${t}/default`,
        folder: `${t}/default/mount`,
      },
    );
    assertEquals(scratch.ups[0].slice(1, 3), [
      '--workspace-folder',
      `${t}/default`,
    ]);
    // Two sandboxes from the current folder's home: a NAME is needed.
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
    await writeSandboxRecord(home, hostRecord('work', folder));
    // A sandbox "default" from another home.
    await writeSandboxRecord(home, volRecord('default'));
    const gone = `${t}/gone/mount`;
    await writeSandboxRecord(home, hostRecord('gone', gone));
    await makeHome(`${t}/___`, 'host');
    await Deno.mkdir(`${t}/bare/.devc-sbx`, { recursive: true });
    await Deno.mkdir(`${t}/nomode/.devc-sbx`, { recursive: true });
    await Deno.writeTextFile(`${t}/nomode/.devc-sbx/config.jsonc`, '{}');
    await makeHome(`${t}/nomount`, 'host');
    await Deno.remove(`${t}/nomount/mount`);
    await writeSandboxRecord(home, hostRecord('old', folder));
    await Deno.writeTextFile(
      statePaths(home, 'old').record,
      JSON.stringify({ name: 'old', mode: 'bind', folder }),
    );
    const cases: Array<[() => Promise<number>, string]> = [
      [
        () => up(fakeDeps(home, runner), other),
        `${other} is not in a sandbox home; run "devc-sbx init --host" or "--volume" there to make one`,
      ],
      [
        () => up(fakeDeps(home, runner), other, { name: 'new' }),
        `${other} is not in a sandbox home; run "devc-sbx init --host" or "--volume" there to make one`,
      ],
      [
        () => up(fakeDeps(home, runner), undefined),
        `sandbox "default" is not this home's (from the home /sbx/default); use --name for a sandbox from ${t}/default`,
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
        `sandbox "gone" comes from the home ${t}/gone, which is gone; "devc-sbx rm gone" removes the sandbox`,
      ],
      [
        () => up(fakeDeps(home, runner), undefined, { name: 'old' }),
        'sandbox "old" was made by an older devc-sbx; "devc-sbx rm old" removes it',
      ],
      [
        () => up(fakeDeps(home, runner), `${t}/missing`),
        `no such folder: ${t}/missing`,
      ],
      [
        () => up(fakeDeps(home, runner), `${t}/___`),
        'cannot name a sandbox after the folder "___"; pass --name NAME',
      ],
      [
        () => up(fakeDeps(home, runner), `${t}/bare`),
        `${t}/bare/.devc-sbx/ is not a complete sandbox home (no config.jsonc); run "devc-sbx init --host" or "--volume" there`,
      ],
      [
        () => up(fakeDeps(home, runner), `${t}/nomode`),
        `${t}/nomode/.devc-sbx/config.jsonc does not set workspace.mode; add "workspace": { "mode": "host" } or "volume"`,
      ],
      [
        () => up(fakeDeps(home, runner), `${t}/nomount`),
        `${t}/nomount/mount/ is missing; create it (it is mounted at its own path)`,
      ],
    ];
    const runner = healthyRunner();
    for (const [fn, message] of cases) {
      const err = await assertRejects(fn, SandboxError);
      assertEquals(err.code, 2, message);
      assertEquals(err.message, message);
    }
    // "host" is for host mode only.
    await Deno.remove(statePaths(home, 'default').dir, { recursive: true });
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
      'config.jsonc: workspace.target: "host" is for a host-mode sandbox (mount/ at its own path); a volume sandbox needs a path such as /workspaces',
    );
    assertEquals(runner.calls, []);
  });
});

Deno.test('up: a later workspace.mode is reported, not applied', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    await Deno.writeTextFile(
      `${t}/work/.devc-sbx/config.jsonc`,
      JSON.stringify({ workspace: { mode: 'volume' } }),
    );
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await up(deps, folder), 0);
    assertEquals(deps.lines.slice(0, 3), [
      'Already up: work',
      `  home: ${t}/work (host; config: config.jsonc + .devc-sbx/config.jsonc)`,
      '  workspace.mode: "volume" is not applied; the sandbox is host (fixed when created; devc-sbx rm then up)',
    ]);
    const st = fakeDeps(home, runningRunner());
    assertEquals(await status(st, 'work'), 0);
    assertStringIncludes(
      st.lines.join('\n'),
      '  workspace.mode: "volume" is not applied; the sandbox is host',
    );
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
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', `${t}/work`]);
    // PATH equal to the record's folder: the same.
    const same = new FakeDevcontainer();
    assertEquals(
      await up(fakeDeps(home, healthyRunner(), same), `${folder}/.`, {
        name: 'acme',
      }),
      0,
    );
    assertEquals(same.ups[0].slice(1, 3), ['--workspace-folder', `${t}/work`]);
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
    await writeSandboxRecord(home, volRecord('default'));
    await Deno.writeTextFile(statePaths(home, 'default').record, 'nope');
    const damaged = await assertRejects(
      () => up(fakeDeps(home, healthyRunner()), undefined),
      SandboxError,
    );
    assertEquals(damaged.code, 1);

    assertEquals(await build(fakeDeps(home, runningRunner()), folder), 0);
    assertEquals(
      JSON.parse(await Deno.readTextFile(statePaths(home, 'work').record)),
      hostRecord('work', folder),
    );
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      wsConfig(),
    );
    assertEquals(await build(fakeDeps(home, healthyRunner()), undefined), 0);
    assertEquals(
      JSON.parse(await Deno.readTextFile(statePaths(home, 'default').record)),
      {
        name: 'default',
        mode: 'volume',
        home: `${t}/default`,
        folder: `${t}/default/mount`,
      },
    );
  });
});

Deno.test('a devc.jsonc mount of ${localWorkspaceFolder} (the home) is refused: it holds .devc-sbx/', async () => {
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
    assertStringIncludes(
      err.message,
      `the source ${t}/default reaches ${t}/default/.devc-sbx`,
    );
    assertEquals(runner.calls, []);
  });
});

Deno.test('down, status, rm and exec resolve the name; an unknown one is exit 2', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    // From inside the home, no NAME: the sandbox from it.
    const inside = fakeDeps(home, runningRunner());
    inside.cwd = `${folder}/app`;
    assertEquals(await status(inside, undefined), 0);
    assertEquals(inside.lines[0], 'Status: work');
    assertEquals(
      argsOf(
        (inside.runner as FakeRunner).find('docker', 'ps'),
      ).includes('label=devc-sbx.name=work'),
      true,
    );
    const ex = fakeDeps(home, runningRunner());
    ex.cwd = folder;
    assertEquals(await exec(ex, undefined, ['true']), 0);
    // In a home with no sandbox yet, no NAME: exit 2.
    const absent = () =>
      new FakeRunner().on(starts('docker', 'network', 'inspect'), { code: 1 });
    const noName = await assertRejects(
      () => down(fakeDeps(home, absent()), undefined),
      SandboxError,
    );
    assertEquals(noName.code, 2);
    assertEquals(
      noName.message,
      `no sandbox for the current folder (it is not in a sandbox home, or that home's sandbox is not created yet); name one ("devc-sbx ls" lists them)`,
    );
    const unknown: Array<[string, (r: FakeRunner) => Promise<number>]> = [
      ['nope', (r) => down(fakeDeps(home, r), 'nope')],
      ['nope', (r) => status(fakeDeps(home, r), 'nope')],
      ['nope', (r) => rm(fakeDeps(home, r), 'nope', { yes: true })],
      ['nope', (r) => exec(fakeDeps(home, r), 'nope', [])],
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
        '  devc-sbx init --host  make a sandbox home here (or --volume)',
        '  devc-sbx up           then start its sandbox',
        '',
      ].join('\n'),
    );

    await writeSandboxRecord(home, volRecord('scratch'));
    await writeSandboxRecord(home, hostRecord('acme', '/Users/ana/code/acme'));
    await writeSandboxRecord(home, volRecord('default'));
    // A record from before every sandbox came from a home.
    await writeSandboxRecord(home, volRecord('old'));
    await Deno.writeTextFile(
      statePaths(home, 'old').record,
      JSON.stringify({ name: 'old', mode: 'volume' }),
    );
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
        'NAME      MODE    STATE     HOME',
        'acme      host    running   /Users/ana/code',
        'default   volume  running   /sbx/default',
        'old       ?       running   (older devc-sbx; rm it)',
        'scratch   volume  stopped   /sbx/scratch',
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

const FULL_ID = (c: string) => c.repeat(64);

Deno.test('ls --json: one document on stdout, no hints; running, stopped and older records', async () => {
  await withTemp(async (home) => {
    const empty = fakeDeps(home, new FakeRunner());
    assertEquals(await ls(empty, { json: true }), 0);
    assertEquals(empty.lines, ['{"version":1,"sandboxes":[]}']);

    await writeSandboxRecord(
      home,
      hostRecord('acme', '/Users/ana/code/acme/mount'),
    );
    await writeSandboxRecord(home, volRecord('scratch'));
    await writeSandboxRecord(home, volRecord('gone'));
    await writeSandboxRecord(home, volRecord('old'));
    await Deno.writeTextFile(
      statePaths(home, 'old').record,
      JSON.stringify({ name: 'old', mode: 'volume' }),
    );
    const runner = new FakeRunner().on(starts('docker', 'ps'), (c) => {
      const name = c.args[3].slice('label=devc-sbx.name='.length);
      if (name === 'gone') return { stdout: '' };
      const state = name === 'scratch' ? 'exited' : 'running';
      return {
        stdout:
          `${
            FULL_ID('p')
          }\tdevc-sbx-${name}-proxy\tproxy\t${state}\tdefault\n` +
          `${
            FULL_ID('s')
          }\tdevc-sbx-${name}-sandbox\tsandbox\t${state}\tdefault\n`,
      };
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await ls(deps, { json: true }), 0);
    assertEquals(deps.lines.length, 1);
    assertEquals(deps.errs, []);
    assertEquals(JSON.parse(deps.lines[0]), {
      version: 1,
      sandboxes: [
        {
          name: 'acme',
          mode: 'host',
          home: '/Users/ana/code/acme',
          folder: '/Users/ana/code/acme/mount',
          state: 'running',
          containerId: FULL_ID('s'),
        },
        {
          name: 'gone',
          mode: 'volume',
          home: '/sbx/gone',
          folder: '/sbx/gone/mount',
          state: 'stopped',
          containerId: null,
        },
        { name: 'old', older: true },
        {
          name: 'scratch',
          mode: 'volume',
          home: '/sbx/scratch',
          folder: '/sbx/scratch/mount',
          state: 'stopped',
          containerId: FULL_ID('s'),
        },
      ],
    });
    // Full ids: docker ps is asked not to truncate them.
    assert(
      runner.find('docker', 'ps').every((c) => c.args.includes('--no-trunc')),
    );
  });
});

/** A runner whose `docker ps` reports both containers running, with full ids. */
function runningFullIds(): FakeRunner {
  return new FakeRunner().on(starts('docker', 'ps'), {
    stdout: `${FULL_ID('p')}\tdevc-sbx-work-proxy\tproxy\trunning\tdefault\n` +
      `${FULL_ID('s')}\tdevc-sbx-work-sandbox\tsandbox\trunning\tdefault\n`,
  });
}

Deno.test('connection: the saved connection, the record and the applied repo keys as JSON', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    const paths = statePaths(home, 'work');
    // The proxy's repo keys: an exact one and a pattern, as written.
    const applied = (await readApplied(paths.applied))!;
    applied.config.services.github.repos = {
      'emeraldwalk/devc-tools': {},
      'acme/*': {},
      'Zed/Repo': {},
    } as typeof applied.config.services.github.repos;
    await Deno.writeTextFile(paths.applied, JSON.stringify(applied));
    const saved = JSON.parse(await Deno.readTextFile(paths.connection));

    const runner = runningFullIds();
    const deps = fakeDeps(home, runner);
    // Saved for another container (its `up` has not finished): refused, though exec runs.
    const err = await assertRejects(
      () => connection(deps, 'work'),
      SandboxError,
      'work is still starting',
    );
    assert(err.message.includes('devc-sbx up'));
    assertEquals(deps.lines, []);
    assertEquals(await exec(fakeDeps(home, runningFullIds()), 'work', []), 0);
    saved.containerId = FULL_ID('s');
    await Deno.writeTextFile(paths.connection, JSON.stringify(saved));
    assertEquals(await connection(deps, 'work'), 0);
    assertEquals(deps.lines.length, 1);
    assertEquals(JSON.parse(deps.lines[0]), {
      version: 1,
      name: 'work',
      mode: 'host',
      home: `${t}/work`,
      folder,
      containerId: FULL_ID('s'),
      remoteUser: saved.remoteUser,
      remoteWorkspaceFolder: saved.remoteWorkspaceFolder,
      remoteEnv: saved.remoteEnv,
      githubRepos: ['Zed/Repo', 'acme/*', 'emeraldwalk/devc-tools'],
    });
    assertEquals(saved.remoteUser, 'vscode');
    // It runs nothing in the sandbox.
    assertEquals(runner.find('docker', 'exec'), []);

    // From inside the home, no NAME: the sandbox from it, as exec.
    const inside = fakeDeps(home, runningFullIds());
    inside.cwd = `${folder}/app`;
    assertEquals(await connection(inside, undefined), 0);
    assertEquals(JSON.parse(inside.lines[0]).name, 'work');

    // No applied.json: no repo keys.
    await Deno.remove(paths.applied);
    const none = fakeDeps(home, runningFullIds());
    assertEquals(await connection(none, 'work'), 0);
    assertEquals(JSON.parse(none.lines[0]).githubRepos, []);
  });
});

Deno.test("connection: failures are exec's, with nothing on stdout", async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    await workRecord(home, folder);
    const cases: Array<[string | undefined, string | null, () => FakeRunner]> =
      [
        // Stopped.
        ['work', null, () => new FakeRunner()],
        // Unknown.
        [
          'nope',
          null,
          () =>
            new FakeRunner().on(starts('docker', 'network', 'inspect'), {
              code: 1,
            }),
        ],
        // No NAME, outside every home.
        [undefined, t, () => new FakeRunner()],
      ];
    for (const [name, cwd, runner] of cases) {
      const viaExec = fakeDeps(home, runner());
      const viaConnection = fakeDeps(home, runner());
      if (cwd !== null) viaExec.cwd = viaConnection.cwd = cwd;
      const want = await assertRejects(
        () => exec(viaExec, name, []),
        SandboxError,
      );
      const got = await assertRejects(
        () => connection(viaConnection, name),
        SandboxError,
      );
      assertEquals([got.code, got.message], [want.code, want.message]);
      assertEquals(viaConnection.lines, []);
    }
  });
});

// The CLI surface doc's examples.

/** `docker volume inspect` failing: the workspace volume does not exist before this up. */
function freshVolumeRunner(): FakeRunner {
  const runner = healthyRunner();
  runner.rules.unshift({
    match: starts('docker', 'volume', 'inspect'),
    answer: { code: 1 },
  });
  return runner;
}

Deno.test('up (volume, new): results on stdout, progress and warnings on stderr; (empty) and the clone hint', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(
      t,
      JSON.stringify({
        services: { github: { repos: { 'acme/web': {}, 'acme/api': {} } } },
      }),
    );
    // No git identity anywhere: the warning.
    const runner = freshVolumeRunner();
    runner.rules.unshift({
      match: (c) => c.cmd === 'git' && c.args.includes('--get'),
      answer: { code: 1 },
    });
    const deps = fakeDeps(home, runner);
    await Deno.mkdir(deps.proxySource);
    await Deno.writeTextFile(`${deps.proxySource}/Dockerfile`, 'FROM x\n');
    runner.rules.unshift({
      match: starts('docker', 'image', 'inspect'),
      answer: { code: 1 },
    });
    assertEquals(await up(deps, undefined), 0);
    assertEquals(deps.lines, [
      'Up: default',
      defaultHome(t),
      defaultMount(t),
      '  volume devc-sbx-default-workspace at /workspaces (empty)',
      `  mount ${t}/default/mount at /host · no repos`,
      '  services: github (2 repos)',
      '',
      '  devc-sbx exec         open a shell',
      '  devc-sbx exec -- git clone https://github.com/acme/api /workspaces/api',
      '                        clone a repo into it',
    ]);
    assertEquals(deps.errs, [
      'Building the proxy image (first run only)…',
      'devc-sbx: warning: no git user.name/email in config.jsonc or your git config; set "git" in config.jsonc to commit in the sandbox',
      'Starting the sandbox…',
    ]);
    // applied.json: what the sandbox was built with; no secrets.
    const paths = statePaths(home, 'default');
    const applied = JSON.parse(await Deno.readTextFile(paths.applied));
    assertEquals(applied.devc, null);
    assertEquals(applied.checkouts, []);
    assertEquals(applied.claudeKind, null);
    assertEquals(applied.config.services.github.repos, {
      'acme/web': {},
      'acme/api': {},
    });
    assertEquals((await Deno.stat(paths.applied)).mode! & 0o777, 0o644);

    // No repo listed: OWNER/REPO.
    await Deno.writeTextFile(`${home}/.config/devc-sbx/config.jsonc`, '{}');
    const none = fakeDeps(home, freshVolumeRunner());
    assertEquals(await up(none, undefined, { name: 'scratch' }), 0);
    assertEquals(none.lines.slice(5), [
      '  services: github (no repos)',
      '',
      '  devc-sbx exec scratch',
      '                        open a shell',
      '  devc-sbx exec scratch -- git clone https://github.com/OWNER/REPO /workspaces/REPO',
      '                        clone a repo into it',
    ]);
  });
});

/** `~/code/acme` holding the repos api and web and one worktree of api, under `home`. */
async function acmeSetup(t: string, config: unknown) {
  const home = `${t}/home`;
  await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${home}/.config/devc-sbx/config.jsonc`,
    JSON.stringify(config),
  );
  const folder = await makeHome(`${home}/code/acme`, 'host');
  await makeRepo(`${folder}/api`);
  await makeRepo(`${folder}/web`);
  await gitIn(
    `${folder}/api`,
    'worktree',
    'add',
    '-q',
    '--relative-paths',
    `${folder}/api-login`,
    '-b',
    'login',
  );
  return { home, folder };
}

const ACME_CONFIG = {
  agents: ['claude'],
  git: { email: 'cfg@example.com' },
  services: {
    github: {
      repos: {
        'acme/api': { push: [{ branch: 'feature/*' }] },
        'acme/web': {},
      },
    },
    claude: { credential: { source: { env: 'CLAUDE_SBX_TOKEN' } } },
    jira: JIRA,
  },
};

function acmeDeps(home: string, runner: FakeRunner) {
  const deps = jiraDeps(home, runner);
  deps.envVars.CLAUDE_SBX_TOKEN = CLAUDE_TOKEN;
  return deps;
}

Deno.test('up (host): ~ path, repo and worktree counts, every service; exec and status hints name the sandbox', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await acmeSetup(t, ACME_CONFIG);
    const deps = acmeDeps(home, healthyRunner());
    assertEquals(await up(deps, '~/code/acme'.replace('~', home)), 0);
    assertEquals(deps.lines, [
      'Up: acme',
      '  home: ~/code/acme (host; config: config.jsonc + .devc-sbx/config.jsonc)',
      '  home: ~/code/acme at /sbx-home (read-only; .devc-sbx and mount hidden)',
      '  mount ~/code/acme/mount at /workspaces · 2 repos, 1 worktree frozen',
      '  services: github (2 repos), claude, jira (issue.read)',
      '',
      '  devc-sbx exec acme    open a shell',
      '  devc-sbx status acme  rules, mounts and services in full',
    ]);
    const applied = JSON.parse(
      await Deno.readTextFile(statePaths(home, 'acme').applied),
    );
    assertEquals(applied.checkouts, [
      `${folder}/api`,
      `${folder}/api-login`,
      `${folder}/web`,
    ]);
    assertEquals(applied.frozen, { repos: 2, worktrees: 1 });
    assertEquals(applied.claudeKind, 'oauth');

    // From inside the folder the hints need no name; "host": at its own path.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({ ...ACME_CONFIG, workspace: { target: 'host' } }),
    );
    const inside = acmeDeps(home, healthyRunner());
    inside.cwd = `${folder}/web`;
    assertEquals(await build(inside, folder), 0);
    assertEquals(inside.lines, [
      'Up: acme',
      '  home: ~/code/acme (host; config: config.jsonc + .devc-sbx/config.jsonc)',
      '  home: ~/code/acme at /sbx-home (read-only; .devc-sbx and mount hidden)',
      '  mount ~/code/acme/mount at its own path · 2 repos, 1 worktree frozen',
      '  services: github (2 repos), claude, jira (issue.read)',
      '',
      '  devc-sbx exec         open a shell',
      '  devc-sbx status       rules, mounts and services in full',
    ]);
  });
});

Deno.test('up on a running sandbox: a push rule changed, a new repo in the folder', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await acmeSetup(t, ACME_CONFIG);
    assertEquals(await up(acmeDeps(home, healthyRunner()), folder), 0);
    const paths = statePaths(home, 'acme');
    const before = JSON.parse(await Deno.readTextFile(paths.policy));
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        ...ACME_CONFIG,
        services: {
          ...ACME_CONFIG.services,
          github: {
            repos: {
              'acme/api': {
                push: [{ branch: 'feature/*' }, { branch: 'release/*' }],
              },
              'acme/web': {},
            },
          },
        },
      }),
    );
    await makeRepo(`${folder}/docs`);
    const runner = runningRunner();
    const deps = acmeDeps(home, runner);
    assertEquals(await up(deps, undefined, { name: 'acme' }), 0);
    assertEquals(deps.lines, [
      'Already up: acme',
      '  home: ~/code/acme (host; config: config.jsonc + .devc-sbx/config.jsonc)',
      '  policy updated: acme/api now pushes feature/*, release/*',
      '  needs build:',
      '    ~/code/acme/mount now holds 3 repos, 1 worktree; the sandbox froze 2 repos, 1 worktree',
      '',
      '  devc-sbx build --name acme',
      '                        rebuild with these changes',
    ]);
    const after = JSON.parse(await Deno.readTextFile(paths.policy));
    // Placeholders kept; one SIGHUP; Jira's site unchanged: no login.
    assertEquals(after.placeholder, before.placeholder);
    assertEquals(after.anthropic, before.anthropic);
    assertEquals(after.jira, before.jira);
    assertEquals(runner.find('docker', 'kill').length, 1);
    assertEquals(logins(runner), []);
    // applied.json: the live keys updated, the build keys (the frozen checkouts) kept.
    const applied = JSON.parse(await Deno.readTextFile(paths.applied));
    assertEquals(
      applied.config.services.github.repos['acme/api'].push.length,
      2,
    );
    assertEquals(applied.frozen, { repos: 2, worktrees: 1 });

    // A folder over workspace.maxRepos: an item; the live changes still apply.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        ...ACME_CONFIG,
        egress: { public: ['registry.npmjs.org'] },
        workspace: { maxRepos: 2 },
      }),
    );
    const over = acmeDeps(home, runningRunner());
    assertEquals(await up(over, folder), 0);
    assertEquals(over.lines.slice(0, 6), [
      'Already up: acme',
      '  home: ~/code/acme (host; config: config.jsonc + .devc-sbx/config.jsonc)',
      '  policy updated: acme/api now pushes feature/*',
      '  policy updated: other GitHub repos: refused',
      '  policy updated: other sites: only registry.npmjs.org, yourcompany.atlassian.net',
      '  needs build:',
    ]);
    assertMatch(
      over.lines[6],
      /^ {4}~\/code\/acme\/mount: .*workspace\.maxRepos/,
    );
  });
});

Deno.test('policyChanges: added, removed, tags, private hosts and the deny list', async () => {
  const { policyChanges } = await import('../commands.ts');
  const { resolvePolicy } = await import('../policy.ts');
  const { validateConfig } = await import('../config.ts');
  const p = (raw: unknown) => resolvePolicy(validateConfig(raw), 'x');
  assertEquals(
    policyChanges(
      p({
        services: {
          github: { repos: { 'a/x': { push: [{ branch: 'main' }] } } },
        },
      }),
      p({
        egress: {
          public: ['*'],
          private: ['db.test:5432'],
          deny: ['bad.example'],
        },
        services: {
          github: {
            repos: {
              'a/x': { tags: [{ tag: 'v*' }] },
              'a/y': { push: [{ branch: 'f/*' }] },
            },
          },
        },
      }),
    ),
    [
      'a/x: fetch; tags v*',
      'a/y added (fetch; push f/*)',
      'this machine and local network: only db.test:5432',
      'always refused: bad.example',
    ],
  );
  assertEquals(
    policyChanges(
      p({
        services: { github: { repos: { 'a/x': { push: [{ branch: 'm' }] } } } },
      }),
      p({ services: { github: { repos: { 'a/x': {} } } } }),
    ),
    ['a/x now pushes nothing'],
  );
  assertEquals(
    policyChanges(
      p({ services: { github: { repos: { 'a/x': {} } } } }),
      p({
        services: {
          github: {
            allow: ['user.read'],
            repos: { 'a/x': { allow: ['repo.read', 'pr.comment'] } },
          },
        },
      }),
    ),
    [
      'a/x: fetch only; api repo.read, pr.comment',
      'GitHub API, no repo: user.read',
    ],
  );
});

Deno.test('servicesSummary: github counts its API groups, left out when none', async () => {
  const { servicesSummary } = await import('../commands.ts');
  const { validateConfig } = await import('../config.ts');
  assertEquals(
    servicesSummary(validateConfig({
      services: { github: { repos: { 'a/x': {}, 'a/y': {} } } },
    })),
    'github (2 repos)',
  );
  assertEquals(
    servicesSummary(validateConfig({
      services: {
        github: {
          allow: ['user.read'],
          repos: { 'a/x': { allow: ['repo.read', 'pr.comment'] }, 'a/y': {} },
        },
      },
    })),
    'github (2 repos, 3 groups)',
  );
});

Deno.test('liveChanges: GitHub API groups apply live', async () => {
  const { liveChanges } = await import('../config_diff.ts');
  const { validateConfig } = await import('../config.ts');
  const was = validateConfig({
    services: { github: { repos: { 'a/x': {} } } },
  });
  const now = validateConfig({
    services: {
      github: {
        allow: ['user.read'],
        repos: { 'a/x': { allow: ['repo.read'] } },
      },
    },
  });
  assertEquals(
    liveChanges({
      config: was,
      devc: null,
      checkouts: [],
      frozen: { repos: 0, worktrees: 0 },
      claudeKind: null,
    }, now),
    ['services.github.allow', 'services.github.repos."a/x".allow'],
  );
});

Deno.test('build: Up when nothing was running, Rebuilt when it replaced containers', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, wsConfig());
    const deps = fakeDeps(home, healthyRunner());
    assertEquals(await build(deps, undefined), 0);
    assertEquals(deps.lines[0], 'Up: default');
    const again = fakeDeps(home, runningRunner());
    assertEquals(await build(again, undefined), 0);
    assertEquals(again.lines.slice(0, 6), [
      'Rebuilt: default',
      defaultHome(t),
      defaultMount(t),
      '  volume devc-sbx-default-workspace at /workspaces',
      `  mount ${t}/default/mount at /host · no repos`,
      '  services: github (1 repo)',
    ]);
  });
});

Deno.test('down: from inside a home; nothing to stop is "Not running"', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await acmeSetup(t, ACME_CONFIG);
    assertEquals(await up(acmeDeps(home, healthyRunner()), folder), 0);
    const deps = fakeDeps(home, runningRunner());
    deps.cwd = `${folder}/api`;
    assertEquals(await down(deps, undefined), 0);
    assertEquals(deps.lines, [
      'Down: acme (volumes and state kept)',
      '',
      '  devc-sbx up           start it again',
    ]);
    const idle = fakeDeps(
      home,
      new FakeRunner().on(starts('docker', 'network', 'inspect'), { code: 1 }),
    );
    assertEquals(await down(idle, 'acme'), 0);
    assertEquals(idle.lines, ['Not running: acme']);
  });
});

Deno.test("status: the doc's bind sandbox, running, with its Claude line and Herdr machine", async () => {
  await withTemp(async (t) => {
    const config = { ...ACME_CONFIG, services: { ...ACME_CONFIG.services } };
    delete (config.services as Record<string, unknown>).jira;
    const { home, folder } = await acmeSetup(t, config);
    await writeUser(home, '{}');
    assertEquals(await up(acmeDeps(home, healthyRunner()), folder), 0);
    const runner = new FakeRunner()
      .on(starts('docker', 'ps'), {
        stdout: 'p1\tdevc-sbx-acme-proxy\tproxy\trunning\tdefault\n' +
          's1\tdevc-sbx-acme-sandbox\tsandbox\trunning\tdefault\n',
      })
      .on(starts('hc', 'machine', 'ls'), hcListing('acme'));
    const deps = fakeDeps(home, runner);
    assertEquals(await status(deps, 'acme'), 0);
    assertEquals(deps.lines, [
      'Status: acme',
      '  sandbox: running (devc-sbx-acme-sandbox)',
      '  proxy: running (devc-sbx-acme-proxy)',
      '  home: ~/code/acme (host; config: config.jsonc + .devc-sbx/config.jsonc)',
      '  home: ~/code/acme at /sbx-home (read-only; .devc-sbx and mount hidden)',
      `  workspace: ${folder} mounted at /workspaces (files agents write land on this machine)`,
      '  repos: 2 repos, 1 worktree (git settings read-only)',
      `  devc.jsonc: ${home}/.config/devc-sbx/devc.jsonc`,
      '  services:',
      '    claude (a "claude setup-token" token):',
      '      hosts: api.anthropic.com',
      '      auth:  Authorization: Bearer',
      '      env:   CLAUDE_CODE_OAUTH_TOKEN',
      '      allow: * /**',
      '  herdr: devc-sbx-acme',
      '  policy:',
      '    acme/api: fetch; push feature/*',
      '    acme/web: fetch only',
      '    other GitHub repos: public ones, without your credential',
      '    other sites: open',
      '    this machine and local network: refused',
    ]);
    // status reads no credential and runs no hc machine add.
    assertEquals(runner.find('gh'), []);
    assertEquals(runner.find('hc', 'machine', 'add'), []);
  });
});

Deno.test("status: the doc's volume sandbox, running, with config changed, needs build and both hints", async () => {
  await withTemp(async (t) => {
    const config = {
      services: {
        github: { repos: { 'acme/api': { push: [{ branch: 'feature/*' }] } } },
      },
    };
    const { home } = await setup(t, JSON.stringify(config));
    assertEquals(await up(fakeDeps(home, healthyRunner()), undefined), 0);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({
        workspace: { target: '/work' },
        services: {
          github: {
            repos: {
              'acme/api': { pushDefaultBranch: { branch: 'main' } },
            },
          },
        },
      }),
    );
    const runner = runningRunner()
      .on(starts('docker', 'exec'), {
        stdout:
          'repo\t/workspaces/api\nbranch\tfeature/login\trefs/remotes/origin/feature/login\tahead 2\ndirty\t4\n',
      });
    runner.rules.unshift({
      match: starts('hc', 'machine', 'ls'),
      answer: { stdout: '{"machines":[]}' },
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await status(deps, undefined), 0);
    assertEquals(deps.lines, [
      'Status: default',
      '  sandbox: running (devc-sbx-x-sandbox)',
      '  proxy: running (devc-sbx-x-proxy)',
      defaultHome(t),
      defaultMount(t),
      '  workspace: volume devc-sbx-default-workspace at /workspaces (nothing written to this machine)',
      '    not pushed:',
      '      /workspaces/api: 2 commits on feature/login; 4 uncommitted files',
      `  /host: ${t}/default/mount (files agents write there land on this machine)`,
      '  repos: none',
      '  devc.jsonc: none',
      '  herdr: not added',
      '  policy:',
      '    acme/api: fetch; push feature/*',
      '    other GitHub repos: public ones, without your credential',
      '    other sites: open',
      '    this machine and local network: refused',
      '  config changed:',
      '    services.github.repos."acme/api".push',
      '    services.github.repos."acme/api".pushDefaultBranch',
      '  needs build:',
      '    workspace.target is /work in config.jsonc; the sandbox has /workspaces',
      '',
      '  devc-sbx up           apply the policy changes and add it to Herdr',
      '  devc-sbx build        rebuild with all changes',
    ]);
    assertEquals(runner.find('gh'), []);
  });
});

Deno.test("status: the doc's stopped sandbox with a config that does not parse", async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, wsConfig());
    assertEquals(
      await up(fakeDeps(home, healthyRunner()), undefined, { name: 'scratch' }),
      0,
    );
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      '{\n  "image": "x"\n}\n}\n',
    );
    const deps = fakeDeps(home, new FakeRunner());
    assertEquals(await status(deps, 'scratch'), 0);
    assertEquals(deps.lines.slice(0, 10), [
      'Status: scratch',
      '  sandbox: stopped',
      '  proxy: stopped',
      `  home: ${t}/default`,
      '  workspace: volume devc-sbx-scratch-workspace at /workspaces (nothing written to this machine)',
      '    not pushed: unknown (the sandbox is not running)',
      `  /host: ${t}/default/mount (files agents write there land on this machine)`,
      '  repos: none',
      '  config: config.jsonc line 4: unexpected "}"',
      '  policy: (from the last up)',
    ]);
    assertEquals(deps.lines.slice(-3), [
      '',
      '  devc-sbx up --name scratch',
      '                        start it',
    ]);
  });
});

Deno.test('messages: the home folder and / are refused with the doc texts', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, wsConfig());
    const deps = fakeDeps(home, new FakeRunner());
    const homeErr = await assertRejects(
      () => initHome(deps, 'host', home),
      SandboxError,
    );
    assertEquals(homeErr.code, 2);
    assertEquals(
      homeErr.message,
      `a sandbox home cannot be your home folder ${home}; put it in a project folder`,
    );
    const root = await assertRejects(
      () => initHome(deps, 'volume', '/'),
      SandboxError,
    );
    assertEquals(
      root.message,
      'a sandbox home cannot be / (the whole disk); put it in a project folder',
    );
    const docker = await assertRejects(
      () =>
        up(
          fakeDeps(
            home,
            new FakeRunner().on(starts('docker', 'version'), { code: 1 }),
          ),
          undefined,
        ),
      SandboxError,
    );
    assertEquals(
      docker.message,
      'Docker is installed but not running. Start Docker Desktop and try again.',
    );
    const ghOut = await assertRejects(
      () =>
        up(
          fakeDeps(
            home,
            new FakeRunner().on(starts('docker', 'network', 'inspect'), {
              code: 1,
            }).on(starts('gh'), { code: 1 }),
          ),
          undefined,
        ),
      SandboxError,
    );
    assertEquals(ghOut.code, 3);
    assertEquals(
      ghOut.message,
      'gh is not logged in. Run "gh auth login" and try again.',
    );
  });
});

Deno.test('up: the risky-settings warning, then the git identity warning, then progress', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, wsConfig());
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({ services: { github: { repos: {} } } }),
    );
    await writeUser(home, '{ "runArgs": ["--pid=host"] }');
    const runner = healthyRunner();
    runner.rules.unshift({
      match: (c) => c.cmd === 'git' && c.args.includes('--get'),
      answer: { code: 1 },
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, undefined), 0);
    assertEquals(deps.errs, [
      "devc-sbx: warning: devc.jsonc weakens the sandbox: --pid=host (the sandbox sees and can signal this machine's processes)",
      'devc-sbx: warning: no git user.name/email in config.jsonc or your git config; set "git" in config.jsonc to commit in the sandbox',
      'Starting the sandbox…',
    ]);
    assertEquals(deps.lines[0], 'Up: default');
  });
});

// The GitHub API capture pass (devc-sbx-gh-api step 0): DEVC_SBX_CAPTURE_GITHUB_API=1 only.

/** The `docker run -d` that starts the proxy. */
function proxyRun(runner: FakeRunner): string[] {
  return argsOf(
    runner.find('docker', 'run', '-d').filter((c) =>
      c.args.includes('devc-sbx-proxy:dev')
    ),
  );
}

Deno.test('capture: off by default; DEVC_SBX_CAPTURE_GITHUB_API=1 starts the proxy with the flag, a label and warnings', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, folder), 0);
    const off = proxyRun(runner);
    assert(!off.includes('--capture-github-api'));
    assert(!off.some((a) => a.startsWith('devc-sbx.capture')));
    assert(!deps.errs.some((l) => l.includes('CAPTURE')));
    assert(!deps.lines.some((l) => l.includes('capture')));
    await down(fakeDeps(home, new FakeRunner()), 'work');

    const runner2 = healthyRunner();
    const deps2 = fakeDeps(home, runner2);
    deps2.envVars.DEVC_SBX_CAPTURE_GITHUB_API = '1';
    assertEquals(await up(deps2, folder), 0);
    const on = proxyRun(runner2);
    assertEquals(on.at(-1), '--capture-github-api');
    assertStringIncludes(on.join(' '), '--label devc-sbx.capture=github-api');
    assert(
      deps2.errs.some((l) => l.includes('GITHUB API CAPTURE IS ON for work')),
      deps2.errs.join('\n'),
    );
    assert(
      deps2.lines.includes(
        '  capture: GitHub API, log-only (every API request forwarded with your token)',
      ),
    );
  });
});

Deno.test('capture: any other value is exit 2; a running sandbox is never switched; status and up warn while it is on', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t);
    const badRunner = healthyRunner();
    const bad = fakeDeps(home, badRunner);
    bad.envVars.DEVC_SBX_CAPTURE_GITHUB_API = 'yes';
    const err = await assertRejects(() => up(bad, folder), SandboxError);
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, 'must be 1 or unset');
    assertEquals(badRunner.calls.length, 0);

    assertEquals(await up(fakeDeps(home, healthyRunner()), folder), 0);
    const running = fakeDeps(home, runningRunner());
    running.envVars.DEVC_SBX_CAPTURE_GITHUB_API = '1';
    const err2 = await assertRejects(() => up(running, folder), SandboxError);
    assertEquals(err2.code, 2);
    assertStringIncludes(err2.message, 'applies when a sandbox starts');

    // A running proxy labelled for the capture: up and status say so every time.
    const labelled = () =>
      runningRunner().on(
        (c) =>
          c.cmd === 'docker' && c.args[0] === 'container' &&
          c.args.includes('{{index .Config.Labels "devc-sbx.capture"}}'),
        { stdout: 'github-api\n' },
      );
    const again = fakeDeps(home, labelled());
    assertEquals(await up(again, folder), 0);
    assert(again.errs.some((l) => l.includes('GITHUB API CAPTURE IS ON')));
    const st = fakeDeps(home, labelled());
    assertEquals(await status(st, 'work'), 0);
    assert(st.lines.includes(
      '  capture: GitHub API, log-only (every API request forwarded with your token)',
    ));
    assert(st.errs.some((l) => l.includes('GITHUB API CAPTURE IS ON')));
  });
});

// policy: the proxy prints the rules (devc-sbx-proxy rules); these answer with its output for
// proxy/internal/ruleset/testdata/policy*.json (kept current by that package's TestCLIFixtures).

const RULESET = Deno.readTextFileSync(
  new URL('./testdata/ruleset.json', import.meta.url),
);
const RULESET_MIN = Deno.readTextFileSync(
  new URL('./testdata/ruleset-min.json', import.meta.url),
);

/** A runner for a sandbox `work` whose proxy is `state`, `rules` answering `ruleset`. */
function policyRunner(
  state: 'running' | 'stopped',
  ruleset = RULESET,
): FakeRunner {
  return new FakeRunner()
    .on(starts('docker', 'ps'), {
      stdout: state === 'running'
        ? 'p1\tdevc-sbx-work-proxy\tproxy\trunning\tdefault\n'
        : '',
    })
    .on((c) => c.cmd === 'docker' && c.args.includes('rules'), {
      stdout: ruleset,
    });
}

/** A temp home with sandbox `work`'s record and an applied policy. */
async function policySandbox(t: string): Promise<string> {
  const { home, folder } = await setup(t);
  await workRecord(home, folder);
  const paths = statePaths(home, 'work');
  await Deno.mkdir(paths.dir, { recursive: true });
  await Deno.writeTextFile(paths.policy, '{"version":1}\n');
  return home;
}

Deno.test('policy: a running proxy prints its own rules (docker exec); every configured service, applied groups only', async () => {
  await withTemp(async (t) => {
    const home = await policySandbox(t);
    const runner = policyRunner('running');
    const deps = fakeDeps(home, runner);
    assertEquals(await policyCmd(deps, undefined, { name: 'work' }), 0);
    assertEquals(argsOf(runner.find('docker', 'exec')), [
      'exec',
      'p1',
      'devc-sbx-proxy',
      'rules',
      '--policy',
      '/etc/devc-sbx/policy.json',
    ]);
    assertEquals(runner.find('docker', 'run'), []);
    // Reads no credential.
    assertEquals(runner.find('gh'), []);
    const text = deps.lines.join('\n');
    assert(deps.lines[0].startsWith('sandbox: work · applied '), deps.lines[0]);
    assertStringIncludes(
      text,
      [
        '  repo.read  acme/api, acme/web',
        '      ⚠ every GET under the repo, incl. Actions logs',
        '      GET,HEAD  /repos/{repo}/**',
        '      QUERY     repository  node  nodes',
        '      QUERY     search  (repo: qualifiers within listed repos)',
      ].join('\n'),
    );
    assertStringIncludes(
      text,
      [
        'github · github.com (git) · token: command gh auth token',
        '  acme/api     fetch · push main (default branch), feature/* (force) · tags v* · workflows refused',
        '  acme/web     fetch · no push',
        '  web pages    the listed repos, without the token',
        '  other repos  refused',
      ].join('\n'),
    );
    assertStringIncludes(
      text,
      [
        '  issue.read',
        '      ⚠ every Jira read your token can, all projects',
        '      GET,HEAD,OPTIONS  /ex/jira/{cloudId}/**',
      ].join('\n'),
    );
    assertStringIncludes(
      text,
      [
        'egress   pypi.org (without a token)',
        'denied   evil.example',
        'private  db.local:5432 (without a token); the rest of this machine and the local network refused',
      ].join('\n'),
    );
    // Unapplied groups are not in the summary.
    assertEquals(text.includes('issue.create'), false);
    assertEquals(text.includes('pr.edit'), false);
  });
});

Deno.test('policy SERVICE: every group, the applied ones marked, each with its rules', async () => {
  await withTemp(async (t) => {
    const home = await policySandbox(t);
    const deps = fakeDeps(home, policyRunner('running'));
    assertEquals(await policyCmd(deps, 'jira', { name: 'work' }), 0);
    const text = deps.lines.join('\n');
    assertStringIncludes(
      text,
      [
        '    (public)  (no token)',
        '      GET  /acli/api/v1/version',
        '  ✓ issue.read  view and search issues, comments, boards, filters, dashboards',
      ].join('\n'),
    );
    assertStringIncludes(
      text,
      [
        '    issue.create  create issues and sub-tasks (also create-bulk, clone)',
        '      POST  /cli/{cloudId}/api/v1/jira/issue',
        '      POST  /cli/{cloudId}/api/v1/jira/issue/bulk-create',
        '      POST  /cli/{cloudId}/api/v1/jira/issue/clone',
        '      POST  /ex/jira/{cloudId}/rest/api/3/issue  (fields and update only; no comment, worklog,',
        '            issuelinks or attachment)',
      ].join('\n'),
    );
    assertStringIncludes(
      text,
      [
        '    issue.edit  edit issues (summary, description, labels, any field) and assign them',
        '      ⚠ custom fields: REST PUT only, not acli edit',
        '      PUT  /cli/{cloudId}/api/v1/jira/issue',
        '      PUT  /cli/{cloudId}/api/v1/jira/issue/assign',
        '      PUT  /ex/jira/{cloudId}/rest/api/3/issue/*  (fields and update only; no comment, worklog,',
        '           issuelinks or attachment; issue key or id)',
      ].join('\n'),
    );
    assertEquals(
      deps.lines.at(-1),
      '✓ = in services.jira.allow · changes apply at "devc-sbx up"',
    );

    const gh = fakeDeps(home, policyRunner('running'));
    assertEquals(await policyCmd(gh, 'github', { name: 'work' }), 0);
    const ghText = gh.lines.join('\n');
    assertStringIncludes(
      ghText,
      'acme/api (services.github.repos."acme/api".allow)',
    );
    assertStringIncludes(
      ghText,
      [
        '    pr.edit  edit pull requests (title, body, base, labels), mark them ready',
        '      MUTATION  addLabelsToLabelable  convertPullRequestToDraft  markPullRequestReadyForReview',
        '                removeLabelsFromLabelable  updatePullRequest  (on PullRequest)',
      ].join('\n'),
    );
    assertStringIncludes(
      ghText,
      'checks (decisions that are not a method and path)',
    );

    const eg = fakeDeps(home, policyRunner('running'));
    assertEquals(await policyCmd(eg, 'egress', { name: 'work' }), 0);
    assertEquals(eg.lines.slice(1), [
      '',
      'egress   pypi.org (without a token)',
      'denied   evil.example',
      'private  db.local:5432 (without a token); the rest of this machine and the local network refused',
    ]);
  });
});

Deno.test('policy gcloud: logging.read marked, a path per listed project, the check line after entries:list', async () => {
  await withTemp(async (t) => {
    const home = await policySandbox(t);
    const deps = fakeDeps(home, policyRunner('running'));
    assertEquals(await policyCmd(deps, 'gcloud', { name: 'work' }), 0);
    assertEquals(deps.lines.slice(1), [
      '',
      'gcloud · logging.googleapis.com, us-central1-maven.pkg.dev · token: held by the proxy · artifact us-central1-maven.pkg.dev/acme-web/libs-release · project acme-web, acme-web-prod',
      '',
      "  ✓ logging.read  read the listed projects' log entries and log names (logging read)",
      '      GET   logging.googleapis.com/v2/projects/acme-web/logs',
      '      GET   logging.googleapis.com/v2/projects/acme-web-prod/logs',
      '      POST  logging.googleapis.com/v2/entries:list  (only the listed projects; no organizations,',
      '            folders or billing accounts)',
      '  ✓ artifacts.read  read packages from the listed Maven repositories',
      '      GET,HEAD  us-central1-maven.pkg.dev/acme-web/libs-release/**  (the listed repositories only;',
      '                no publishing)',
      '',
      'The token is minted from your Google login, an hour at a time; the login never enters the sandbox.',
      '',
      '✓ = in services.gcloud.allow · changes apply at "devc-sbx up"',
    ]);
  });
});

Deno.test('policy: a stopped sandbox runs the proxy image on the policy last applied; not configured services', async () => {
  await withTemp(async (t) => {
    const home = await policySandbox(t);
    const runner = policyRunner('stopped', RULESET_MIN);
    const deps = fakeDeps(home, runner);
    assertEquals(await policyCmd(deps, 'jira', { name: 'work' }), 0);
    assertEquals(runner.find('docker', 'exec'), []);
    assertEquals(argsOf(runner.find('docker', 'run')), [
      'run',
      '--rm',
      'devc-sbx-proxy:dev',
      'rules',
      '--policy-json',
      '{"version":1}\n',
    ]);
    assert(deps.lines[0].startsWith('sandbox: work · not running · applied '));
    assertEquals(deps.lines[2], 'jira · not configured');
    assertEquals(
      deps.lines.at(-1),
      'Add "services.jira" to config.jsonc (site, email, credential, allow); see the README\'s "Jira".',
    );
    const summary = fakeDeps(home, policyRunner('stopped', RULESET_MIN));
    assertEquals(await policyCmd(summary, undefined, { name: 'work' }), 0);
    assertEquals(summary.lines.some((l) => l.startsWith('jira')), false);
    assertEquals(summary.lines.some((l) => l.startsWith('claude')), false);
  });
});

Deno.test('policy: a running proxy without "rules" falls back to the current image, with a note', async () => {
  await withTemp(async (t) => {
    const home = await policySandbox(t);
    const runner = new FakeRunner()
      .on(starts('docker', 'ps'), {
        stdout: 'p1\tdevc-sbx-work-proxy\tproxy\trunning\tdefault\n',
      })
      .on(starts('docker', 'exec'), {
        code: 2,
        stderr: 'usage: devc-sbx-proxy --policy <file> --state-dir <dir> …\n',
      })
      .on(starts('docker', 'run'), { stdout: RULESET });
    const deps = fakeDeps(home, runner);
    assertEquals(await policyCmd(deps, undefined, { name: 'work' }), 0);
    assertEquals(runner.find('docker', 'run').length, 1);
    assertStringIncludes(
      deps.errs.join('\n'),
      'the running proxy predates "devc-sbx policy"',
    );
    assert(deps.lines[0].startsWith('sandbox: work · applied '));

    const failing = new FakeRunner()
      .on(starts('docker', 'ps'), {
        stdout: 'p1\tdevc-sbx-work-proxy\tproxy\trunning\tdefault\n',
      })
      .on(starts('docker', 'exec'), {
        code: 2,
        stderr: 'devc-sbx-proxy: policy: bad\n',
      });
    const err = await assertRejects(
      () => policyCmd(fakeDeps(home, failing), undefined, { name: 'work' }),
      SandboxError,
    );
    assertEquals(
      err.message,
      'the proxy could not list its rules: devc-sbx-proxy: policy: bad',
    );
  });
});

Deno.test('policy --json: the ruleset with the sandbox, its source, credential sources and config keys', async () => {
  await withTemp(async (t) => {
    const home = await policySandbox(t);
    const deps = fakeDeps(home, policyRunner('running'));
    assertEquals(
      await policyCmd(deps, undefined, { name: 'work', json: true }),
      0,
    );
    const rs = JSON.parse(deps.lines.join('\n'));
    assertEquals(rs.sandbox, 'work');
    assertEquals(rs.source, 'running');
    assert(typeof rs.applied_at === 'string');
    const gh = rs.services[0];
    assertEquals(gh.credential, {
      kind: 'command',
      argv: ['gh', 'auth', 'token'],
    });
    assertEquals(gh.account.groups[0].config, 'services.github.allow');
    assertEquals(
      gh.repos[0].groups[0].config,
      'services.github.repos."acme/api".allow',
    );
    const jira = rs.services.find((s: { name: string }) => s.name === 'jira');
    assertEquals(jira.groups[0].name, '(public)');
    assertEquals(jira.groups[0].config, undefined);
    assertEquals(jira.groups[1].config, 'services.jira.allow');
    // Every group, applied or not.
    assert(jira.groups.some((g: { applied: boolean }) => !g.applied));
  });
});

Deno.test('policy --config: the policy config.jsonc would give, no sandbox, no credential read, no cloud id', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t, jiraConfig());
    const runner = new FakeRunner().on(starts('docker', 'run'), {
      stdout: RULESET,
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await policyCmd(deps, undefined, { config: true }), 0);
    const args = argsOf(runner.find('docker', 'run'));
    assertEquals(args.slice(0, 6), [
      'run',
      '--rm',
      'devc-sbx-proxy:dev',
      'rules',
      '--allow-missing-params',
      '--policy-json',
    ]);
    const doc = JSON.parse(args[6]);
    assertEquals(policyProblems({ ...doc, credentials: [] }), []);
    const jira = doc.credentials.find((c: { service: string }) =>
      c.service === 'jira'
    );
    assertEquals(jira.params, undefined);
    assertEquals(jira.groups, ['issue.read']);
    assertEquals(runner.find('gh'), []);
    assertEquals(runner.find('docker', 'ps'), []);
    assertEquals(deps.fetches.urls, []);
    assertEquals(deps.lines[0], 'config.jsonc (not applied yet)');
  });
});

Deno.test('policy --config: Jira email (and site) from ${localEnv:…} are resolved; no ${ reaches the proxy', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(
      t,
      jiraConfig({
        site: '${localEnv:JIRA_SITE}',
        email: '${localEnv:JIRA_EMAIL}',
      }),
    );
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/.env`,
      'JIRA_SITE=resolved.atlassian.net\nJIRA_EMAIL=me@example.com\n',
    );
    const runner = new FakeRunner().on(starts('docker', 'run'), {
      stdout: RULESET,
    });
    const deps = fakeDeps(home, runner);
    assertEquals(await policyCmd(deps, undefined, { config: true }), 0);
    const policyJson = argsOf(runner.find('docker', 'run'))[6];
    assert(!policyJson.includes('${'), policyJson);
    // The site only gives the cloud id (not read by --config); the email is the basic user.
    const jira = JSON.parse(policyJson).credentials.find((
      c: { service: string },
    ) => c.service === 'jira');
    assertEquals(jira.auth, { basic: 'me@example.com' });
  });
});

Deno.test('policy: an unknown SERVICE is exit 2 naming the services; a sandbox with no policy says how to get one', async () => {
  await withTemp(async (t) => {
    const home = await policySandbox(t);
    const err = await assertRejects(
      () =>
        policyCmd(fakeDeps(home, policyRunner('running')), 'nope', {
          name: 'work',
        }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      [
        'no service "nope" in this policy (services: github, claude, cloudflare, gcloud, jira, sentry, egress)',
        'Usage: devc-sbx policy [SERVICE] [--name NAME] [--config] [--json]',
        'Run "devc-sbx policy --help" for details.',
      ].join('\n'),
    );
    await Deno.remove(statePaths(home, 'work').policy);
    const none = await assertRejects(
      () =>
        policyCmd(fakeDeps(home, policyRunner('stopped')), undefined, {
          name: 'work',
        }),
      SandboxError,
    );
    assertStringIncludes(
      none.message,
      'work has no policy yet; run "devc-sbx up',
    );
  });
});

// The services' details files (/etc/devc-sbx/services/<name>.txt)

/** The proxy's rules fixture, with each Jira group applied as `allow` lists. */
async function rulesetWith(allow: string[]): Promise<string> {
  const rs = JSON.parse(
    await Deno.readTextFile(
      new URL('./testdata/ruleset.json', import.meta.url),
    ),
  );
  for (const s of rs.services) {
    if (s.name !== 'jira') continue;
    for (const g of s.groups) {
      if (!g.name.startsWith('(')) g.applied = allow.includes(g.name);
    }
  }
  return JSON.stringify(rs) + '\n';
}

/** `runner` with the details rules call answered by `answer`, ahead of healthyRunner's. */
function withDetailsRules(
  runner: FakeRunner,
  answer: { stdout?: string; stderr?: string; code?: number },
): FakeRunner {
  runner.rules.unshift({ match: isDetailsRules, answer });
  return runner;
}

Deno.test("up writes each service's details file from the running proxy's rules; policy.txt lists them", async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    const paths = statePaths(home, 'work');
    // A file of a service no longer in the policy (from an earlier build) goes.
    await Deno.mkdir(paths.serviceDetailsDir, { recursive: true });
    await Deno.writeTextFile(`${paths.serviceDetailsDir}/old.txt`, 'x\n');
    const runner = withDetailsRules(healthyRunner(), {
      stdout: await rulesetWith(['issue.read']),
    });
    assertEquals(await up(jiraDeps(home, runner), folder), 0);

    // The new policy, from the proxy just started (named: no lookup).
    const calls = runner.calls.filter(isDetailsRules);
    assertEquals(calls.length, 1);
    assertEquals(calls[0].args.slice(0, 5), [
      'exec',
      'devc-sbx-work-proxy',
      'devc-sbx-proxy',
      'rules',
      '--policy-json',
    ]);
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(JSON.parse(calls[0].args[5]), policy);

    const names = [];
    for await (const f of Deno.readDir(paths.serviceDetailsDir)) {
      names.push(f.name);
    }
    assertEquals(names.sort(), ['github.txt', 'jira.txt']);
    const jira = await Deno.readTextFile(`${paths.serviceDetailsDir}/jira.txt`);
    assertStringIncludes(jira, '  site:  yourcompany.atlassian.net\n');
    assertStringIncludes(
      jira,
      '  auth:  Authorization: Bearer <token>\n',
    );
    assertStringIncludes(
      jira,
      `  base:  https://api.atlassian.com/ex/jira/${FAKE_CLOUD_ID}/rest/api/3\n`,
    );
    assertStringIncludes(jira, '  ✓ issue.read');
    assertEquals(
      (await Deno.stat(`${paths.serviceDetailsDir}/jira.txt`)).mode! & 0o777,
      0o644,
    );
    const github = await Deno.readTextFile(
      `${paths.serviceDetailsDir}/github.txt`,
    );
    assertStringIncludes(github, 'https://api.github.com/repos/o/r\n');
    for (const text of [jira, github]) {
      assertEquals(text.toLowerCase().includes('devcsbx_'), false);
      assertEquals(text.includes(JIRA_TOKEN), false);
      assertEquals(text.includes('secrets/'), false);
    }

    const txt = await Deno.readTextFile(paths.policyText);
    assertStringIncludes(
      txt,
      '    auth:  Authorization: Bearer\n    token: /run/devc-sbx/services/jira\n',
    );
    assertEquals(txt.includes('you@example.com'), false);
    assert(
      txt.endsWith(
        '\ndetails (how to call each service, its exact rules, an example):\n' +
          '  github  /etc/devc-sbx/services/github.txt\n' +
          '  jira    /etc/devc-sbx/services/jira.txt\n',
      ),
      txt,
    );
    // GitHub's placeholder is a file too.
    assertEquals(
      await Deno.readTextFile(`${paths.servicePlaceholdersDir}/github`),
      policy.placeholder + '\n',
    );
    assertEquals((await readApplied(paths.applied))!.serviceDetails, true);
  });
});

Deno.test('up on a running sandbox: a policy change rewrites the details in place; a failed rules call warns and keeps them', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(
      t,
      jiraConfig({ allow: ['issue.read', 'issue.edit'] }),
    );
    const paths = statePaths(home, 'work');
    await up(
      jiraDeps(
        home,
        withDetailsRules(healthyRunner(), {
          stdout: await rulesetWith(['issue.read', 'issue.edit']),
        }),
      ),
      folder,
    );
    const file = `${paths.serviceDetailsDir}/jira.txt`;
    const before = await Deno.readTextFile(file);
    assertStringIncludes(before, '  ✓ issue.edit');
    const inode = (await Deno.stat(file)).ino;

    // issue.edit removed: rewritten, same inode (the directory bind follows it either way).
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      jiraConfig({ allow: ['issue.read'] }),
    );
    const rr = withDetailsRules(runningRunner(), {
      stdout: await rulesetWith(['issue.read']),
    });
    const r = jiraDeps(home, rr);
    assertEquals(await up(r, folder), 0);
    const after = await Deno.readTextFile(file);
    assertEquals(after.includes('  ✓ issue.edit'), false);
    assertStringIncludes(after, '    issue.edit');
    assertEquals((await Deno.stat(file)).ino, inode);
    assertEquals(rr.calls.filter(isDetailsRules)[0].args[1], 'p1');

    // The proxy cannot list its rules: up still succeeds, says so, and leaves the files.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      jiraConfig({ allow: ['issue.read', 'comment.add'] }),
    );
    const fr = withDetailsRules(runningRunner(), {
      code: 1,
      stderr: 'usage: devc-sbx-proxy --policy FILE\n',
    });
    const f = jiraDeps(home, fr);
    assertEquals(await up(f, folder), 0);
    assert(
      f.lines.includes(
        '  service details not updated: usage: devc-sbx-proxy --policy FILE',
      ),
      f.lines.join('\n'),
    );
    assertEquals(await Deno.readTextFile(file), after);

    // Nothing changed: no rules call at all.
    const nr = withDetailsRules(runningRunner(), {
      stdout: await rulesetWith(['issue.read']),
    });
    assertEquals(await up(jiraDeps(home, nr), folder), 0);
    assertEquals(nr.calls.filter(isDetailsRules), []);
  });
});

Deno.test('status: applied.json without serviceDetails: needs build: service details at /etc/devc-sbx/services; no token rows', async () => {
  await withTemp(async (t) => {
    const { home, folder } = await setup(t, jiraConfig());
    await up(jiraDeps(home, healthyRunner()), folder);
    const paths = statePaths(home, 'work');
    const ok = fakeDeps(home, runningRunner());
    assertEquals(await status(ok, 'work'), 0);
    assertEquals(
      ok.lines.includes('  needs build:'),
      false,
      ok.lines.join('\n'),
    );
    assertEquals(
      ok.lines.some((l) => l.includes('/run/devc-sbx/services')),
      false,
      ok.lines.join('\n'),
    );
    const applied = (await readApplied(paths.applied))!;
    delete applied.serviceDetails;
    await writeApplied(paths.applied, applied);
    const deps = fakeDeps(home, runningRunner());
    assertEquals(await status(deps, 'work'), 0);
    const at = deps.lines.indexOf('  needs build:');
    assert(at >= 0, deps.lines.join('\n'));
    assert(
      deps.lines.slice(at + 1).includes(
        '    service details at /etc/devc-sbx/services',
      ),
      deps.lines.join('\n'),
    );
  });
});
