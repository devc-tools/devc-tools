// Sandbox homes: `init`, discovery, the layered config, `up`'s target, and the trust checks.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from '@std/assert';
import { initHome, status, up } from '../commands.ts';
import {
  loadSandboxConfig,
  mergeConfigRaw,
  parseConfigText,
} from '../config.ts';
import { SandboxError } from '../errors.ts';
import { findSandboxHome } from '../home.ts';
import {
  NO_SANDBOX_HERE,
  readSandboxRecord,
  resolveName,
  type SandboxRecord,
  writeSandboxRecord,
} from '../names.ts';
import { statePaths } from '../paths.ts';
import { STARTER_HOME_DEVCONTAINER } from '../user_devcontainer.ts';
import {
  FAKE_PEM,
  fakeDeps,
  FakeDevcontainer,
  FakeRunner,
  makeRepo,
  starts,
  withTemp,
} from './helpers.ts';

const TOKEN = 'ghp_REALTOKENrealtoken0123456789';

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

const GLOBAL = JSON.stringify({
  git: { email: 'cfg@example.com' },
  egress: { public: ['*'] },
  services: { github: { repos: { 'o/global': { push: [{ branch: '*' }] } } } },
});

/** A home config in `mode` (default host) with the repo `o/proj`, plus `extra` keys. */
function homeConfig(
  mode: 'host' | 'volume' = 'host',
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    workspace: { mode },
    services: { github: { repos: { 'o/proj': { push: [{ branch: 'x' }] } } } },
    ...extra,
  });
}

const HOME_CONFIG = homeConfig();

/**
 * `t/home` (the user's home, global config), and the sandbox home `t/proj` with its config and,
 * unless `mount` is false, `mount/app` (a repo).
 */
async function setup(
  t: string,
  opts: { mount?: boolean; homeConfig?: string; global?: string | null } = {},
): Promise<{ home: string; proj: string }> {
  const home = `${t}/home`;
  await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
  if (opts.global !== null) {
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      opts.global ?? GLOBAL,
    );
  }
  const proj = `${t}/proj`;
  await Deno.mkdir(`${proj}/.devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${proj}/.devc-sbx/config.jsonc`,
    opts.homeConfig ?? HOME_CONFIG,
  );
  if (opts.mount !== false) await makeRepo(`${proj}/mount/app`);
  return { home, proj };
}

/** Makes `dir` a complete sandbox home in `mode` with an empty `mount/`. */
async function makeHome(dir: string, mode: 'host' | 'volume' = 'host') {
  await Deno.mkdir(`${dir}/.devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${dir}/.devc-sbx/config.jsonc`,
    JSON.stringify({ workspace: { mode } }),
  );
  await Deno.mkdir(`${dir}/mount`, { recursive: true });
}

/** A record of a sandbox from the home `h`. */
function rec(
  name: string,
  h: string,
  mode: 'host' | 'volume' = 'host',
): SandboxRecord {
  return { name, mode, home: h, folder: `${h}/mount` };
}

function fakeDepsAt(home: string, cwd: string) {
  const deps = fakeDeps(home, healthyRunner());
  deps.cwd = cwd;
  return deps;
}

async function usageMessage(p: Promise<unknown>): Promise<string> {
  const err = await assertRejects(() => p, SandboxError);
  assertEquals(err.code, 2, err.message);
  return err.message;
}

// ---- discovery ----

Deno.test('findSandboxHome: the nearest folder holding .devc-sbx/, walking up; none; a link refused', async () => {
  await withTemp(async (t) => {
    await Deno.mkdir(`${t}/a/.devc-sbx`, { recursive: true });
    await Deno.mkdir(`${t}/a/mount/b/.devc-sbx`, { recursive: true });
    await Deno.mkdir(`${t}/a/mount/b/c`, { recursive: true });
    assertEquals(await findSandboxHome(`${t}/a`), `${t}/a`);
    assertEquals(await findSandboxHome(`${t}/a/mount`), `${t}/a`);
    assertEquals(await findSandboxHome(`${t}/a/mount/b/c`), `${t}/a/mount/b`);
    await Deno.mkdir(`${t}/plain`);
    assertEquals(await findSandboxHome(`${t}/plain`), null);
    // A .devc-sbx file is not a home.
    await Deno.mkdir(`${t}/f`);
    await Deno.writeTextFile(`${t}/f/.devc-sbx`, '');
    assertEquals(await findSandboxHome(`${t}/f`), null);
    await Deno.mkdir(`${t}/l`);
    await Deno.symlink(`${t}/a/.devc-sbx`, `${t}/l/.devc-sbx`);
    assertStringIncludes(
      await usageMessage(findSandboxHome(`${t}/l`)),
      'is a link',
    );
  });
});

// ---- config ----

Deno.test('mergeConfigRaw: objects merge, arrays and scalars replace, a repo entry and a credential replaced whole', () => {
  const base = {
    agents: ['claude'],
    git: { name: 'G', email: 'g@x' },
    egress: { public: ['a.com'], deny: ['b.com'] },
    services: {
      github: {
        credential: { source: { command: ['gh', 'auth', 'token'] } },
        repos: {
          'o/a': { push: [{ branch: '*' }], allow: ['repo.read'] },
          'o/b': {},
        },
      },
      jira: { credential: { source: { file: '/x' } }, site: 's' },
    },
  };
  const over = {
    agents: ['pi'],
    git: { email: 'h@x' },
    egress: { public: ['c.com'] },
    services: {
      github: {
        credential: { source: { env: 'T' } },
        repos: { 'o/a': { allow: ['pr.create'] }, 'o/c': {} },
      },
      jira: { credential: { source: { env: 'J' } } },
    },
  };
  assertEquals(mergeConfigRaw(base, over), {
    agents: ['pi'],
    git: { name: 'G', email: 'h@x' },
    egress: { public: ['c.com'], deny: ['b.com'] },
    services: {
      github: {
        credential: { source: { env: 'T' } },
        repos: { 'o/a': { allow: ['pr.create'] }, 'o/b': {}, 'o/c': {} },
      },
      jira: { credential: { source: { env: 'J' } }, site: 's' },
    },
  });
});

Deno.test('loadSandboxConfig: the home layered over the global file; errors name their file', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    const { config, files } = await loadSandboxConfig(home, proj);
    assertEquals(Object.keys(config.services.github.repos).sort(), [
      'o/global',
      'o/proj',
    ]);
    assertEquals(config.git.email, 'cfg@example.com');
    assertEquals(config.workspace.mode, 'host');
    assertEquals(files, [
      `${home}/.config/devc-sbx/config.jsonc`,
      `${proj}/.devc-sbx/config.jsonc`,
    ]);
    // No home: the global file alone, no mode.
    const global = (await loadSandboxConfig(home, null)).config;
    assertEquals(Object.keys(global.services.github.repos), ['o/global']);
    assertEquals(global.workspace.mode, null);

    // An error in the home file names it.
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      '{ "herdr": "never" }',
    );
    assertEquals(
      await usageMessage(loadSandboxConfig(home, proj)),
      `${proj}/.devc-sbx/config.jsonc: herdr: must be "prompt", "auto" or "off"`,
    );
    await Deno.writeTextFile(`${proj}/.devc-sbx/config.jsonc`, '{ "a": 1,, }');
    assertStringIncludes(
      await usageMessage(loadSandboxConfig(home, proj)),
      `${proj}/.devc-sbx/config.jsonc line 1:`,
    );
    // A home config without workspace.mode: incomplete.
    await Deno.writeTextFile(`${proj}/.devc-sbx/config.jsonc`, '{}');
    assertEquals(
      await usageMessage(loadSandboxConfig(home, proj)),
      `${proj}/.devc-sbx/config.jsonc does not set workspace.mode; add "workspace": { "mode": "host" } or "volume"`,
    );
    // workspace.mode in the global file is refused, home or not.
    await Deno.writeTextFile(`${proj}/.devc-sbx/config.jsonc`, HOME_CONFIG);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      '{ "workspace": { "mode": "host" } }',
    );
    assertStringIncludes(
      await usageMessage(loadSandboxConfig(home, proj)),
      'config.jsonc: workspace.mode: only a sandbox home',
    );
  });
});

Deno.test('loadSandboxConfig: a rule only the merge breaks names both files; one the global file satisfies passes', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, {
      global: JSON.stringify({
        services: { claude: { credential: { source: { env: 'C' } } } },
      }),
      homeConfig: JSON.stringify({
        workspace: { mode: 'host' },
        agents: ['copilot'],
      }),
    });
    assertStringIncludes(
      await usageMessage(loadSandboxConfig(home, proj)),
      `config.jsonc + ${proj}/.devc-sbx/config.jsonc: `,
    );
    // The home alone would fail (no agent for claude), the merge passes.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      JSON.stringify({ agents: ['pi'] }),
    );
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      JSON.stringify({
        workspace: { mode: 'volume' },
        services: { claude: { credential: { source: { env: 'C' } } } },
      }),
    );
    const { config } = await loadSandboxConfig(home, proj);
    assertEquals(config.agents, ['pi']);
  });
});

Deno.test('loadSandboxConfig: no global file with a home config is the defaults under it; no home config is incomplete', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, { global: null });
    const { config, files } = await loadSandboxConfig(home, proj);
    assertEquals(Object.keys(config.services.github.repos), ['o/proj']);
    assertEquals(files, [`${proj}/.devc-sbx/config.jsonc`]);
    await Deno.remove(`${proj}/.devc-sbx/config.jsonc`);
    for (const missing of ['error', 'defaults'] as const) {
      assertEquals(
        await usageMessage(loadSandboxConfig(home, proj, { missing })),
        `${proj}/.devc-sbx/ is not a complete sandbox home (no config.jsonc); run "devc-sbx init --host" or "--volume" there`,
      );
    }
    assertStringIncludes(
      await usageMessage(loadSandboxConfig(home, null)),
      'run "devc-sbx init --global"',
    );
    assertEquals(
      (await loadSandboxConfig(home, null, { missing: 'defaults' })).files,
      [],
    );
  });
});

Deno.test('profiles: a home uses a global profile; a profile is replaced whole; a name missing only after the merge names both files', async () => {
  const work = {
    push: [{ branch: '*' }],
    pushDefaultBranch: { branch: 'main' },
    allow: ['repo.read'],
  };
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, {
      global: JSON.stringify({
        services: {
          github: {
            profiles: { work, readonly: { allow: ['repo.read'] } },
            repos: { 'o/global': 'readonly' },
          },
        },
      }),
      homeConfig: JSON.stringify({
        workspace: { mode: 'host' },
        services: { github: { repos: { 'o/proj': 'work' } } },
      }),
    });
    const loaded = await loadSandboxConfig(home, proj);
    assertEquals(loaded.config.services.github.repos['o/proj'], {
      ...work,
      profile: 'work',
      allowFrom: 'profile',
    });
    assertEquals(loaded.redefinedProfiles, []);

    // A home's profile replaces the global one whole (its keys are not merged).
    assertEquals(
      mergeConfigRaw(
        { services: { github: { profiles: { work, b: {} } } } },
        { services: { github: { profiles: { work: { workflows: true } } } } },
      ),
      {
        services: {
          github: { profiles: { work: { workflows: true }, b: {} } },
        },
      },
    );
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      JSON.stringify({
        workspace: { mode: 'host' },
        services: {
          github: {
            profiles: { work: { allow: ['pr.create'] } },
            repos: { 'o/proj': 'work' },
          },
        },
      }),
    );
    const redefined = await loadSandboxConfig(home, proj);
    assertEquals(redefined.config.services.github.repos['o/proj'], {
      allow: ['pr.create'],
      profile: 'work',
      allowFrom: 'profile',
    });
    assertEquals(redefined.redefinedProfiles, ['work']);

    // A name neither file defines: only the merge can tell, so it names both.
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      JSON.stringify({
        workspace: { mode: 'host' },
        services: { github: { repos: { 'o/proj': 'wrok' } } },
      }),
    );
    assertEquals(
      await usageMessage(loadSandboxConfig(home, proj)),
      `config.jsonc + ${proj}/.devc-sbx/config.jsonc: services.github.repos."o/proj": no profile "wrok" (profiles: readonly, work)`,
    );

    // The home uses a global profile while the merge fails for another reason: that reason is
    // reported (the home file alone does not fail on the profile name).
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      JSON.stringify({
        workspace: { mode: 'host' },
        agents: ['copilot'],
        services: {
          claude: { credential: { source: { env: 'C' } } },
          github: { repos: { 'o/proj': 'work' } },
        },
      }),
    );
    const msg = await usageMessage(loadSandboxConfig(home, proj));
    assertStringIncludes(msg, 'services.claude: no agent uses it');
    assertEquals(msg.includes('profile'), false, msg);
  });
});

// ---- init ----

Deno.test('init --host: makes a missing folder a home: config.jsonc with the mode, devc.jsonc, mount/; never overwrites', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t);
    const deps = fakeDepsAt(home, t);
    assertEquals(await initHome(deps, 'host', 'acme'), 0);
    const h = `${t}/acme`;
    assertEquals(deps.lines, [
      `Wrote ${h}/.devc-sbx/config.jsonc`,
      `Wrote ${h}/.devcontainer/devc.jsonc`,
      `Made  ${h}/mount/`,
      `home: ${h} · sandbox acme · workspace: mount/ at /workspaces`,
      '',
      '  clone repos into mount/',
      '                        the workspace',
      '  edit .devc-sbx/config.jsonc',
      '                        settings for this home only',
      '  edit .devcontainer/devc.jsonc',
      '                        container settings for this home only',
      `  devc-sbx up --path ${h}`,
      '                        start its sandbox',
    ]);
    assertEquals(
      parseConfigText(
        await Deno.readTextFile(`${h}/.devc-sbx/config.jsonc`),
        'c',
      ),
      { workspace: { mode: 'host' } },
    );
    assert((await Deno.stat(`${h}/mount`)).isDirectory);
    // The starter is in .devcontainer/, never in .devc-sbx/.
    assertEquals(
      await Deno.readTextFile(`${h}/.devcontainer/devc.jsonc`),
      STARTER_HOME_DEVCONTAINER,
    );
    assertEquals(
      await Deno.lstat(`${h}/.devc-sbx/devc.jsonc`).then(
        () => true,
        () => false,
      ),
      false,
    );
    // It is a home up can start.
    await makeRepo(`${h}/mount/app`);
    const up1 = fakeDepsAt(home, `${h}/mount/app`);
    assertEquals(await up(up1, undefined), 0);
    assertEquals(await readSandboxRecord(home, 'acme'), rec('acme', h));

    // Again: nothing new, exit 2 after the Kept lines.
    const again = fakeDepsAt(home, h);
    assertEquals(
      await usageMessage(initHome(again, 'host', undefined)),
      `${h} is already a sandbox home; edit ${h}/.devc-sbx/ instead`,
    );
    assertEquals(again.lines, [
      `Kept  ${h}/.devc-sbx/config.jsonc (exists)`,
      `Kept  ${h}/.devcontainer/devc.jsonc (exists)`,
      `Kept  ${h}/mount/ (exists)`,
    ]);
    // Another mode than the file's: said, not applied.
    const other = fakeDepsAt(home, h);
    await usageMessage(initHome(other, 'volume', undefined));
    assertEquals(
      other.lines[1],
      '  config.jsonc sets workspace.mode "host"; --volume was not applied',
    );
  });
});

Deno.test('init --volume: completes a partial .devc-sbx/; the volume summary; a name another home has is warned', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t);
    await writeSandboxRecord(home, rec('box', `${t}/elsewhere`));
    const h = `${t}/box`;
    await Deno.mkdir(`${h}/.devcontainer`, { recursive: true });
    await Deno.writeTextFile(`${h}/.devcontainer/devc.json`, '{}');
    const deps = fakeDepsAt(home, h);
    assertEquals(await initHome(deps, 'volume', undefined), 0);
    assertEquals(deps.lines.slice(0, 6), [
      `Wrote ${h}/.devc-sbx/config.jsonc`,
      `Kept  ${h}/.devcontainer/devc.json (exists)`,
      `Made  ${h}/mount/`,
      `home: ${h} · sandbox box · workspace: a volume at /workspaces; mount/ at /host`,
      `  a sandbox named box already exists (from ${t}/elsewhere); start this one with up --name NAME`,
      '',
    ]);
    assertEquals(
      deps.lines.at(-1),
      '  devc-sbx up           start its sandbox',
    );
    // A config without the mode: said.
    const h2 = `${t}/nomode`;
    await Deno.mkdir(`${h2}/.devc-sbx`, { recursive: true });
    await Deno.writeTextFile(`${h2}/.devc-sbx/config.jsonc`, '{}');
    const d2 = fakeDepsAt(home, h2);
    assertEquals(await initHome(d2, 'volume', undefined), 0);
    assertEquals(
      d2.lines[1],
      '  config.jsonc does not set workspace.mode; add "workspace": { "mode": "volume" }',
    );
  });
});

Deno.test('init refuses, before writing anything: nested homes, a folder a sandbox mounts, a .devc-sbx or mount/ that is a file', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    const deps = fakeDepsAt(home, t);
    // Inside another home (mount/ included).
    for (const p of [`${proj}/mount/sub`, `${proj}/x`]) {
      assertEquals(
        await usageMessage(initHome(deps, 'host', p)),
        `${p} is inside the sandbox home ${proj}; a home cannot be inside another`,
      );
      await assertRejects(() => Deno.stat(p));
    }
    // Holding a recorded home.
    await writeSandboxRecord(home, rec('inner', `${t}/outer/inner`));
    assertEquals(
      await usageMessage(initHome(deps, 'host', `${t}/outer`)),
      `${t}/outer holds the sandbox home ${t}/outer/inner; a home cannot hold another`,
    );
    // Inside a folder a sandbox mounts (a home's mount/, or a recorded user bind).
    await writeSandboxRecord(home, rec('w', `${t}/w`));
    await Deno.mkdir(`${t}/w/mount`, { recursive: true });
    assertEquals(
      await usageMessage(initHome(deps, 'host', `${t}/w/mount/x`)),
      `refusing the sandbox home ${t}/w/mount/x: it is inside ${t}/w/mount, which the sandbox w mounts; a sandbox could have written ${t}/w/mount/x/.devc-sbx`,
    );
    await assertRejects(() => Deno.stat(`${t}/w/mount/x`));
    // A .devc-sbx or mount/ that is not a folder.
    await Deno.mkdir(`${t}/f`);
    await Deno.writeTextFile(`${t}/f/.devc-sbx`, '');
    assertEquals(
      await usageMessage(initHome(deps, 'host', `${t}/f`)),
      `${t}/f/.devc-sbx is not a folder; a sandbox home needs it to be a folder`,
    );
    await Deno.mkdir(`${t}/g`);
    await Deno.writeTextFile(`${t}/g/mount`, '');
    assertEquals(
      await usageMessage(initHome(deps, 'host', `${t}/g`)),
      `${t}/g/mount is not a folder; a sandbox home needs it to be a folder`,
    );
    await assertRejects(() => Deno.stat(`${t}/g/.devc-sbx`));
  });
});

// ---- records and names ----

Deno.test('resolveName finds a home sandbox from anywhere in the home; outside every home: exit 2', async () => {
  await withTemp(async (home) => {
    await writeSandboxRecord(home, rec('proj', '/p'));
    await writeSandboxRecord(home, rec('vol', '/v', 'volume'));
    assertEquals(await resolveName(home, '/p'), 'proj');
    assertEquals(await resolveName(home, '/p/mount/app'), 'proj');
    assertEquals(await resolveName(home, '/v/x'), 'vol');
    assertEquals(
      await usageMessage(resolveName(home, '/elsewhere')),
      NO_SANDBOX_HERE,
    );
    // Two sandboxes from one home: name one.
    await writeSandboxRecord(home, rec('proj2', '/p'));
    assertStringIncludes(
      await usageMessage(resolveName(home, '/p/mount')),
      'proj and proj2',
    );
  });
});

// ---- up ----

Deno.test('up in a host home: named after it on mount/, the layered config, the home line and labels', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    const runner = healthyRunner();
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    deps.cwd = `${proj}/mount/app`;
    assertEquals(await up(deps, undefined), 0);
    assertEquals(await readSandboxRecord(home, 'proj'), rec('proj', proj));
    const paths = statePaths(home, 'proj');
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(
      merged.workspaceMount,
      `type=bind,source=${proj}/mount,target=/workspaces`,
    );
    assert(merged.runArgs.includes(`--label=devc-sbx.home=${proj}`));
    assert(merged.runArgs.includes('--label=devc-sbx.mode=host'));
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(Object.keys(policy.github.repos).sort(), [
      'o/global',
      'o/proj',
    ]);
    assertEquals(deps.lines.slice(0, 4), [
      'Up: proj',
      `  home: ${proj} (host; config: config.jsonc + .devc-sbx/config.jsonc)`,
      `  home: ${proj} at /sbx-home (read-only; .devc-sbx and mount hidden)`,
      `  mount ${proj}/mount at /workspaces · 1 repo frozen`,
    ]);
    // The home read-only at /sbx-home, its .devc-sbx/ and mount/ hidden, in that order; nothing
    // else of the home but mount/ is mounted.
    assertHomeMounts(merged.mounts, proj, paths.empty);
    assertEquals((await Deno.stat(paths.empty)).mode! & 0o777, 0o555);
    for (const m of merged.mounts as string[]) {
      if (m.includes('/sbx-home')) continue;
      assert(!m.includes('.devc-sbx'), m);
    }
    // The devcontainer CLI's workspace folder is the home.
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', proj]);
    // Host mode: no /host.
    for (const m of merged.mounts as string[]) {
      assert(!m.includes('target=/host'), m);
    }
    // --path anywhere in the home: the same sandbox.
    const viaPath = fakeDeps(home, runningRunnerFor('proj'));
    assertEquals(await up(viaPath, `${proj}/mount/app`), 0);
    assertEquals(viaPath.lines[0], 'Already up: proj');
  });
});

/** The home's mount at /sbx-home and its two masks, in order, in `mounts`. */
function assertHomeMounts(mounts: string[], proj: string, empty: string) {
  const i = mounts.indexOf(
    `type=bind,source=${proj},target=/sbx-home,readonly`,
  );
  assert(i >= 0, mounts.join('\n'));
  assertEquals(mounts.slice(i, i + 3), [
    `type=bind,source=${proj},target=/sbx-home,readonly`,
    `type=bind,source=${empty},target=/sbx-home/.devc-sbx,readonly`,
    `type=bind,source=${empty},target=/sbx-home/mount,readonly`,
  ]);
}

/** A runner whose `docker ps` shows `name`'s proxy and sandbox running. */
function runningRunnerFor(name: string): FakeRunner {
  return healthyRunner().on(starts('docker', 'ps'), {
    stdout: `p1\tdevc-sbx-${name}-proxy\tproxy\trunning\tdefault\n` +
      `s1\tdevc-sbx-${name}-sandbox\tsandbox\trunning\tdefault\n`,
  });
}

Deno.test('up in a volume home: a volume workspace, mount/ at /host', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, { homeConfig: homeConfig('volume') });
    const deps = fakeDepsAt(home, proj);
    const dc = new FakeDevcontainer();
    deps.devcontainer = dc;
    assertEquals(await up(deps, undefined), 0);
    assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', proj]);
    assertEquals(
      await readSandboxRecord(home, 'proj'),
      rec('proj', proj, 'volume'),
    );
    const merged = JSON.parse(
      await Deno.readTextFile(statePaths(home, 'proj').devcontainerJson),
    );
    assertEquals(
      merged.workspaceMount,
      'type=volume,source=devc-sbx-proj-workspace,target=/workspaces',
    );
    assert(
      (merged.mounts as string[]).includes(
        `type=bind,source=${proj}/mount,target=/host`,
      ),
    );
    assertHomeMounts(merged.mounts, proj, statePaths(home, 'proj').empty);
    assertEquals(deps.lines.slice(0, 5), [
      'Up: proj',
      `  home: ${proj} (volume; config: config.jsonc + .devc-sbx/config.jsonc)`,
      `  home: ${proj} at /sbx-home (read-only; .devc-sbx and mount hidden)`,
      '  volume devc-sbx-proj-workspace at /workspaces',
      `  mount ${proj}/mount at /host · 1 repo frozen`,
    ]);
  });
});

Deno.test('up in a home: a name taken by another home is exit 2; --name makes a second one, an existing --name is used as it is', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await writeSandboxRecord(home, rec('proj', '/elsewhere', 'volume'));
    await makeHome(`${t}/other`, 'volume');
    await writeSandboxRecord(home, rec('other', `${t}/other`, 'volume'));
    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    deps.cwd = proj;
    assertEquals(
      await usageMessage(up(deps, undefined)),
      `sandbox "proj" is not this home's (from the home /elsewhere); use --name for a sandbox from ${proj}`,
    );
    assertEquals(runner.find('docker').length, 0);
    assertEquals(await up(deps, undefined, { name: 'proj2' }), 0);
    assertEquals((await readSandboxRecord(home, 'proj2'))?.home, proj);
    // An existing name: its own record, not this home.
    assertEquals(
      await up(fakeDepsAt(home, proj), undefined, { name: 'other' }),
      0,
    );
    assertEquals(
      await readSandboxRecord(home, 'other'),
      rec('other', `${t}/other`, 'volume'),
    );
  });
});

Deno.test('up: a recorded home that is gone is exit 2', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await writeSandboxRecord(home, rec('gone', `${t}/gone`, 'volume'));
    assertStringIncludes(
      await usageMessage(
        up(fakeDepsAt(home, proj), undefined, { name: 'gone' }),
      ),
      `sandbox "gone" comes from the home ${t}/gone, which is gone`,
    );
  });
});

// ---- trust ----

Deno.test('trust: a home inside a folder a sandbox mounts is refused; an unrecorded .devc-sbx/ there is ignored', async () => {
  await withTemp(async (t) => {
    const { home } = await setup(t);
    const wh = `${t}/wh`;
    await makeHome(wh);
    await makeRepo(`${wh}/mount/app`);
    // The agent made mount/x/.devc-sbx in the sandbox from wh (volume mode mounts it too).
    await Deno.mkdir(`${wh}/mount/x/.devc-sbx`, { recursive: true });
    await Deno.writeTextFile(
      `${wh}/mount/x/.devc-sbx/config.jsonc`,
      JSON.stringify({ workspace: { mode: 'host' } }),
    );
    await writeSandboxRecord(home, rec('wh', wh, 'volume'));
    assertEquals(
      await usageMessage(up(fakeDepsAt(home, `${wh}/mount/x`), undefined)),
      `refusing the sandbox home ${wh}/mount/x: it is inside ${wh}/mount, which the sandbox wh mounts; a sandbox could have written ${wh}/mount/x/.devc-sbx`,
    );
    // The home itself still starts: an unrecorded .devc-sbx inside its mount/ is not a home.
    await Deno.remove(statePaths(home, 'wh').dir, { recursive: true });
    assertEquals(await up(fakeDepsAt(home, wh), undefined), 0);
  });
});

Deno.test('trust: a home inside a recorded user bind is refused', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await writeSandboxRecord(home, rec('vol', '/v', 'volume'));
    const paths = statePaths(home, 'vol');
    await Deno.writeTextFile(
      paths.workspace,
      JSON.stringify({ target: '/workspaces', userBinds: [t] }),
    );
    assertStringIncludes(
      await usageMessage(up(fakeDepsAt(home, proj), undefined)),
      `it is inside ${t}, which the sandbox vol mounts`,
    );
  });
});

Deno.test("trust: no sandbox may mount a known home's .devc-sbx/ (a home's mount/ or a devc.jsonc mount)", async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    assertEquals(await up(fakeDepsAt(home, proj), undefined), 0);
    // A home whose mount/ holds a recorded home.
    const outer = `${t}/outer`;
    await makeHome(outer);
    await Deno.mkdir(`${outer}/mount/p2/.devc-sbx`, { recursive: true });
    await makeRepo(`${outer}/mount/app`);
    await writeSandboxRecord(home, rec('p2', `${outer}/mount/p2`, 'volume'));
    assertEquals(
      await usageMessage(up(fakeDepsAt(home, outer), undefined)),
      `refusing to mount ${outer}/mount: it reaches ${outer}/mount/p2/.devc-sbx, a sandbox home's config, which a sandbox must never reach`,
    );
    // A user mount reaching it, read-only too.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/devc.jsonc`,
      JSON.stringify({
        mounts: [
          `type=bind,source=${proj}/.devc-sbx,target=/cfg,readonly`,
        ],
      }),
    );
    const other = `${t}/other`;
    await makeHome(other);
    await makeRepo(`${other}/mount/app`);
    assertStringIncludes(
      await usageMessage(up(fakeDepsAt(home, other), undefined)),
      `reaches ${proj}/.devc-sbx, a sandbox home's config`,
    );
  });
});

// ---- devc.jsonc, drift, status ----

Deno.test('up in a home: the home devc.jsonc is layered over the global one; userBinds recorded', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    const shared = `${t}/shared`;
    await Deno.mkdir(shared);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/devc.jsonc`,
      JSON.stringify({ containerEnv: { A: 'global', B: 'global' } }),
    );
    await Deno.mkdir(`${proj}/.devcontainer`);
    await Deno.writeTextFile(
      `${proj}/.devcontainer/devc.jsonc`,
      JSON.stringify({
        containerEnv: { B: 'home' },
        mounts: [`type=bind,source=${shared},target=/shared`],
      }),
    );
    const deps = fakeDepsAt(home, proj);
    assertEquals(await up(deps, undefined), 0);
    const paths = statePaths(home, 'proj');
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(merged.containerEnv.A, 'global');
    assertEquals(merged.containerEnv.B, 'home');
    assert(
      (merged.mounts as string[]).includes(
        `type=bind,source=${shared},target=/shared`,
      ),
    );
    const ws = JSON.parse(await Deno.readTextFile(paths.workspace));
    assertEquals(ws.userBinds, [shared]);
    // A refusal in the home file names it.
    await Deno.writeTextFile(
      `${proj}/.devcontainer/devc.jsonc`,
      JSON.stringify({ privileged: true }),
    );
    assertStringIncludes(
      await usageMessage(up(fakeDepsAt(home, proj), undefined, { name: 'p2' })),
      `${proj}/.devcontainer/devc.jsonc`,
    );
  });
});

Deno.test('up and status: a profile the home redefines over the global one is noted', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, {
      global: JSON.stringify({
        services: {
          github: { profiles: { work: {}, zed: {}, only: {} } },
        },
      }),
      homeConfig: JSON.stringify({
        workspace: { mode: 'host' },
        services: {
          github: {
            profiles: { zed: { allow: ['repo.read'] }, work: {}, mine: {} },
            repos: { 'o/proj': 'work' },
          },
        },
      }),
    });
    const deps = fakeDepsAt(home, `${proj}/mount/app`);
    assertEquals(await up(deps, undefined), 0);
    const services = deps.lines.findIndex((l) => l.startsWith('  services:'));
    assertEquals(deps.lines.slice(services + 1, services + 3), [
      `  profile "work" redefined by ${proj}/.devc-sbx/config.jsonc`,
      `  profile "zed" redefined by ${proj}/.devc-sbx/config.jsonc`,
    ]);
    const st = fakeDepsAt(home, `${proj}/mount/app`);
    assertEquals(await status(st, undefined), 0);
    const homeAt = st.lines.findIndex((l) => l.startsWith('  home:'));
    assertEquals(st.lines.slice(homeAt + 1, homeAt + 3), [
      `  profile "work" redefined by ${proj}/.devc-sbx/config.jsonc`,
      `  profile "zed" redefined by ${proj}/.devc-sbx/config.jsonc`,
    ]);
  });
});

Deno.test('status: the home line, and a workspace.mode that is not applied', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    assertEquals(await up(fakeDepsAt(home, proj), undefined), 0);
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      homeConfig('volume'),
    );
    const deps = fakeDepsAt(home, `${proj}/mount/app`);
    assertEquals(await status(deps, undefined), 0);
    assertEquals(deps.lines[0], 'Status: proj');
    assert(
      deps.lines.includes(
        `  home: ${proj} (host; config: config.jsonc + .devc-sbx/config.jsonc)`,
      ),
      deps.lines.join('\n'),
    );
    assert(
      deps.lines.includes(
        '  workspace.mode: "volume" is not applied; the sandbox is host (fixed when created; devc-sbx rm then up)',
      ),
      deps.lines.join('\n'),
    );
  });
});

// ---- ${localEnv:NAME} in repo keys, from the four .env files ----

Deno.test('${localEnv:NAME}: the four .env files in order, a later one winning; each alone works', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, {
      global: JSON.stringify({
        services: { github: { repos: { '${localEnv:U}/global': {} } } },
      }),
      homeConfig: JSON.stringify({
        workspace: { mode: 'host' },
        services: { github: { repos: { '${localEnv:U}/proj': {} } } },
      }),
    });
    const files = [
      `${home}/.config/devc-sbx/.env`,
      `${home}/.config/devc-sbx/.env.local`,
      `${proj}/.devc-sbx/.env`,
      `${proj}/.devc-sbx/.env.local`,
    ];
    const repos = async (sandboxHome: string | null) =>
      Object.keys(
        (await loadSandboxConfig(home, sandboxHome)).config.services.github
          .repos,
      );
    // In all four: the home's .env.local; without a home, the global .env.local.
    for (const [i, f] of files.entries()) {
      await Deno.writeTextFile(f, `U=u${i}\n`);
    }
    assertEquals(await repos(proj), ['u3/global', 'u3/proj']);
    assertEquals(await repos(null), ['u1/global']);
    // Each alone.
    for (const [i, f] of files.entries()) {
      for (const g of files) await Deno.remove(g).catch(() => {});
      await Deno.writeTextFile(f, `U=u${i}\n`);
      assertEquals(await repos(proj), [`u${i}/global`, `u${i}/proj`]);
    }
    // None: undefined, every file that applies listed (the home's in full: it is not under ~).
    for (const g of files) await Deno.remove(g).catch(() => {});
    assertEquals(
      await usageMessage(loadSandboxConfig(home, proj)),
      `config.jsonc: services.github.repos."\${localEnv:U}/global": \${localEnv:U} is not defined; set U in one of ~/.config/devc-sbx/.env, ~/.config/devc-sbx/.env.local, ${proj}/.devc-sbx/.env, ${proj}/.devc-sbx/.env.local`,
    );
    // The home file's own error is named by its path.
    await Deno.writeTextFile(files[0], 'U=me\n');
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      JSON.stringify({
        workspace: { mode: 'host' },
        services: { github: { repos: { '${localEnv:V}/proj': {} } } },
      }),
    );
    assertStringIncludes(
      await usageMessage(loadSandboxConfig(home, proj)),
      `${proj}/.devc-sbx/config.jsonc: services.github.repos."\${localEnv:V}/proj": \${localEnv:V} is not defined`,
    );
    // A home key resolving to a global repo replaces it whole, as a written one does.
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      JSON.stringify({
        workspace: { mode: 'host' },
        services: {
          github: { repos: { 'me/global': { allow: ['repo.read'] } } },
        },
      }),
    );
    const merged = (await loadSandboxConfig(home, proj)).config.services
      .github.repos;
    assertEquals(Object.keys(merged), ['me/global']);
  });
});

Deno.test('${localEnv:NAME} in services values: a home value replaces a global literal; a home credential from a variable replaces the global one whole', async () => {
  await withTemp(async (t) => {
    const jira = {
      credential: { source: { file: '~/.config/devc-sbx/jira-token' } },
      site: 'global.atlassian.net',
      email: 'global@example.com',
      allow: ['issue.read'],
    };
    const { home, proj } = await setup(t, {
      global: JSON.stringify({ services: { jira } }),
      homeConfig: JSON.stringify({
        workspace: { mode: 'host' },
        services: {
          jira: {
            site: '${localEnv:JIRA_SITE}',
            credential: { source: { env: '${localEnv:TOKEN_VAR}' } },
          },
        },
      }),
    });
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/.env.local`,
      'JIRA_SITE=home.atlassian.net\nTOKEN_VAR=JIRA_HOME_TOKEN\n',
    );
    const { config } = await loadSandboxConfig(home, proj);
    assertEquals(config.services.jira, {
      credential: { source: { env: 'JIRA_HOME_TOKEN' } },
      site: 'home.atlassian.net',
      email: 'global@example.com',
      allow: ['issue.read'],
    });
  });
});

Deno.test('${localEnv:NAME}: up and status show the resolved repo; policy.json and applied.json hold no ${', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, {
      homeConfig: JSON.stringify({
        workspace: { mode: 'host' },
        services: {
          github: {
            repos: {
              '${localEnv:GITHUB_USER}/deephaven-core': {
                push: [{ branch: '*' }],
              },
            },
          },
        },
      }),
    });
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/.env`,
      'GITHUB_USER=bmingles\n',
    );
    const deps = fakeDepsAt(home, `${proj}/mount/app`);
    assertEquals(await up(deps, undefined), 0);
    const paths = statePaths(home, 'proj');
    const policyText = await Deno.readTextFile(paths.policy);
    assert(!policyText.includes('${'), policyText);
    assertEquals(Object.keys(JSON.parse(policyText).github.repos).sort(), [
      'bmingles/deephaven-core',
      'o/global',
    ]);
    const applied = await Deno.readTextFile(paths.applied);
    assert(!applied.includes('${'), applied);
    assertStringIncludes(applied, 'bmingles/deephaven-core');
    const st = fakeDepsAt(home, `${proj}/mount/app`);
    assertEquals(await status(st, undefined), 0);
    const out = st.lines.join('\n');
    assert(!out.includes('${'), out);
    assertStringIncludes(out, 'bmingles/deephaven-core');
  });
});
