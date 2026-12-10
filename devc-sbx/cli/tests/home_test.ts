// Sandbox homes: discovery, the layered config, `up`'s target, and the trust checks.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from '@std/assert';
import { status, up } from '../commands.ts';
import {
  loadSandboxConfig,
  mergeConfigRaw,
  validateConfig,
} from '../config.ts';
import { SandboxError } from '../errors.ts';
import { findSandboxHome } from '../home.ts';
import {
  readSandboxRecord,
  resolveName,
  writeSandboxRecord,
} from '../names.ts';
import { statePaths } from '../paths.ts';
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
  egress: { allow: ['*'] },
  services: { github: { repos: { 'o/global': { push: [{ branch: '*' }] } } } },
});

const HOME_CONFIG = JSON.stringify({
  services: { github: { repos: { 'o/proj': { push: [{ branch: 'x' }] } } } },
});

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
    egress: { allow: ['a.com'], deny: ['b.com'] },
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
    egress: { allow: ['c.com'] },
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
    egress: { allow: ['c.com'], deny: ['b.com'] },
    services: {
      github: {
        credential: { source: { env: 'T' } },
        repos: { 'o/a': { allow: ['pr.create'] }, 'o/b': {}, 'o/c': {} },
      },
      jira: { credential: { source: { env: 'J' } }, site: 's' },
    },
  });
});

Deno.test('workspace.source: only in a home config; a plain relative path; default "mount"', () => {
  assertEquals(validateConfig({}).workspace.source, 'mount');
  const err = (() => {
    try {
      validateConfig({ workspace: { source: 'x' } });
    } catch (e) {
      return e as SandboxError;
    }
  })();
  assertEquals(
    err?.message,
    "config.jsonc: workspace.source: only a sandbox home's .devc-sbx/config.jsonc may set it",
  );
  const ok = (v: string) =>
    validateConfig({ workspace: { source: v } }, { homeConfig: true })
      .workspace.source;
  assertEquals(ok('work'), 'work');
  assertEquals(ok('a/b/'), 'a/b');
  for (const bad of ['/abs', '../up', 'a//b', './x', '.devc-sbx', 'a,b']) {
    let threw = false;
    try {
      ok(bad);
    } catch (e) {
      threw = e instanceof SandboxError;
    }
    assert(threw, bad);
  }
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
    assertEquals(files, [
      `${home}/.config/devc-sbx/config.jsonc`,
      `${proj}/.devc-sbx/config.jsonc`,
    ]);
    // No home: the global file alone.
    assertEquals(
      Object.keys(
        (await loadSandboxConfig(home, null)).config.services.github.repos,
      ),
      ['o/global'],
    );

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
    // workspace.source in the global file is refused, home or not.
    await Deno.writeTextFile(`${proj}/.devc-sbx/config.jsonc`, '{}');
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/config.jsonc`,
      '{ "workspace": { "source": "x" } }',
    );
    assertStringIncludes(
      await usageMessage(loadSandboxConfig(home, proj)),
      'config.jsonc: workspace.source: only a sandbox home',
    );
  });
});

Deno.test('loadSandboxConfig: a rule only the merge breaks names both files; one the global file satisfies passes', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, {
      global: JSON.stringify({
        services: { claude: { credential: { source: { env: 'C' } } } },
      }),
      homeConfig: JSON.stringify({ agents: ['copilot'] }),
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
        services: { claude: { credential: { source: { env: 'C' } } } },
      }),
    );
    const { config } = await loadSandboxConfig(home, proj);
    assertEquals(config.agents, ['pi']);
  });
});

Deno.test('loadSandboxConfig: no global file with a home config is the defaults under it; neither is the init error', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, { global: null });
    const { config, files } = await loadSandboxConfig(home, proj);
    assertEquals(Object.keys(config.services.github.repos), ['o/proj']);
    assertEquals(files, [`${proj}/.devc-sbx/config.jsonc`]);
    await Deno.remove(`${proj}/.devc-sbx/config.jsonc`);
    assertStringIncludes(
      await usageMessage(loadSandboxConfig(home, proj)),
      'run "devc-sbx init"',
    );
    assertEquals(
      (await loadSandboxConfig(home, proj, { missing: 'defaults' })).files,
      [],
    );
  });
});

// ---- records and names ----

Deno.test('records keep the home; resolveName finds a home sandbox from anywhere in the home', async () => {
  await withTemp(async (home) => {
    await writeSandboxRecord(home, {
      name: 'proj',
      mode: 'bind',
      folder: '/p/mount',
      home: '/p',
    });
    await writeSandboxRecord(home, { name: 'vol', mode: 'volume', home: '/v' });
    assertEquals(await readSandboxRecord(home, 'proj'), {
      name: 'proj',
      mode: 'bind',
      folder: '/p/mount',
      home: '/p',
    });
    assertEquals(await readSandboxRecord(home, 'vol'), {
      name: 'vol',
      mode: 'volume',
      home: '/v',
    });
    assertEquals(await resolveName(home, '/p'), 'proj');
    assertEquals(await resolveName(home, '/p/mount/app'), 'proj');
    assertEquals(await resolveName(home, '/v/x'), 'vol');
    assertEquals(await resolveName(home, '/elsewhere'), 'default');
    // Two sandboxes from one home: name one.
    await writeSandboxRecord(home, {
      name: 'proj2',
      mode: 'bind',
      folder: '/p/mount',
      home: '/p',
    });
    assertStringIncludes(
      await usageMessage(resolveName(home, '/p/mount')),
      'proj and proj2',
    );
  });
});

// ---- up ----

Deno.test('up in a home: a bind sandbox named after it on mount/, the layered config, the home line and label', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    const runner = healthyRunner();
    const dc = new FakeDevcontainer();
    const deps = fakeDeps(home, runner, dc);
    deps.cwd = `${proj}/mount/app`;
    assertEquals(await up(deps, undefined), 0);
    assertEquals(await readSandboxRecord(home, 'proj'), {
      name: 'proj',
      mode: 'bind',
      folder: `${proj}/mount`,
      home: proj,
    });
    const paths = statePaths(home, 'proj');
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    assertEquals(
      merged.workspaceMount,
      `type=bind,source=${proj}/mount,target=/workspaces`,
    );
    assert(merged.runArgs.includes(`--label=devc-sbx.home=${proj}`));
    const policy = JSON.parse(await Deno.readTextFile(paths.policy));
    assertEquals(Object.keys(policy.github.repos).sort(), [
      'o/global',
      'o/proj',
    ]);
    assertEquals(deps.lines.slice(0, 3), [
      'Up: proj',
      `  home: ${proj} (config: config.jsonc + .devc-sbx/config.jsonc)`,
      `  bind ${proj}/mount at /workspaces · 1 repo frozen`,
    ]);
    // Nothing of the home but mount/ is mounted.
    for (const m of merged.mounts as string[]) {
      assert(!m.includes('.devc-sbx'), m);
    }
  });
});

Deno.test('up in a home without mount/: a volume sandbox from the home', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t, { mount: false });
    const deps = fakeDeps(home, healthyRunner());
    deps.cwd = proj;
    assertEquals(await up(deps, undefined), 0);
    assertEquals(await readSandboxRecord(home, 'proj'), {
      name: 'proj',
      mode: 'volume',
      home: proj,
    });
    // workspace.source names another folder: used when it exists.
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      JSON.stringify({ workspace: { source: 'src' } }),
    );
    await makeRepo(`${proj}/src/app`);
    const deps2 = fakeDeps(home, healthyRunner());
    deps2.cwd = proj;
    assertEquals(await up(deps2, undefined, { name: 'proj-src' }), 0);
    assertEquals(
      (await readSandboxRecord(home, 'proj-src'))?.folder,
      `${proj}/src`,
    );
  });
});

Deno.test('up PATH at or inside a home is exit 2 before Docker', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    assertEquals(
      await usageMessage(up(deps, proj)),
      `${proj} is a sandbox home (.devc-sbx/); run "devc-sbx up" there, which mounts ${proj}/mount`,
    );
    for (const p of [`${proj}/mount/app`, `${proj}/.devc-sbx`]) {
      assertEquals(
        await usageMessage(up(deps, p)),
        `${p} is inside the sandbox home ${proj}; run "devc-sbx up" there (or "devc-sbx up --name NAME" for another sandbox from that home)`,
      );
    }
    await Deno.remove(`${proj}/mount`, { recursive: true });
    assertStringIncludes(
      await usageMessage(up(deps, proj)),
      `which uses a volume (no ${proj}/mount)`,
    );
    assertEquals(runner.find('docker').length, 0);
  });
});

Deno.test('up in a home: a name taken by another sandbox is exit 2; --name makes a second one, an existing --name is used as it is', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await writeSandboxRecord(home, { name: 'proj', mode: 'volume' });
    await writeSandboxRecord(home, { name: 'other', mode: 'volume' });
    const runner = healthyRunner();
    const deps = fakeDeps(home, runner);
    deps.cwd = proj;
    assertEquals(
      await usageMessage(up(deps, undefined)),
      `sandbox "proj" is not this home's (a volume sandbox); use --name for a sandbox from ${proj}`,
    );
    assertEquals(runner.find('docker').length, 0);
    assertEquals(await up(deps, undefined, { name: 'proj2' }), 0);
    assertEquals((await readSandboxRecord(home, 'proj2'))?.home, proj);
    // An existing name: its own record, not this home.
    assertEquals(
      await up(fakeDepsAt(home, proj), undefined, { name: 'other' }),
      0,
    );
    assertEquals(await readSandboxRecord(home, 'other'), {
      name: 'other',
      mode: 'volume',
    });
  });
});

function fakeDepsAt(home: string, cwd: string) {
  const deps = fakeDeps(home, healthyRunner());
  deps.cwd = cwd;
  return deps;
}

Deno.test('up: a recorded home that is gone is exit 2', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await writeSandboxRecord(home, {
      name: 'gone',
      mode: 'volume',
      home: `${t}/gone`,
    });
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
    const work = `${t}/work`;
    await makeRepo(`${work}/app`);
    // The agent made work/x/.devc-sbx in the sandbox on work.
    await Deno.mkdir(`${work}/x/.devc-sbx`, { recursive: true });
    await Deno.writeTextFile(`${work}/x/.devc-sbx/config.jsonc`, '{}');
    await writeSandboxRecord(home, {
      name: 'work',
      mode: 'bind',
      folder: work,
    });
    const runner = healthyRunner();
    assertEquals(
      await usageMessage(up(fakeDepsAt(home, `${work}/x`), undefined)),
      `refusing the sandbox home ${work}/x: it is inside ${work}, which the sandbox work mounts; a sandbox could have written ${work}/x/.devc-sbx`,
    );
    // The folder itself still starts: an unrecorded .devc-sbx inside it is not a home.
    const deps = fakeDeps(home, runner);
    assertEquals(await up(deps, work), 0);
  });
});

Deno.test('trust: a home inside a recorded user bind is refused', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await writeSandboxRecord(home, { name: 'vol', mode: 'volume' });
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

Deno.test("trust: no sandbox may mount a known home's .devc-sbx/ (bind folder or devc.jsonc mount)", async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    assertEquals(await up(fakeDepsAt(home, proj), undefined), 0);
    // A bind folder holding a recorded home.
    const outer = `${t}/outer`;
    await Deno.mkdir(`${outer}/p2/.devc-sbx`, { recursive: true });
    await makeRepo(`${outer}/app`);
    await writeSandboxRecord(home, {
      name: 'p2',
      mode: 'volume',
      home: `${outer}/p2`,
    });
    assertEquals(
      await usageMessage(up(fakeDeps(home, healthyRunner()), outer)),
      `refusing to mount ${outer}: it reaches ${outer}/p2/.devc-sbx, a sandbox home's config, which a sandbox must never reach`,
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
    await makeRepo(`${other}/app`);
    assertStringIncludes(
      await usageMessage(up(fakeDeps(home, healthyRunner()), other)),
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
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/devc.jsonc`,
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
      `${proj}/.devc-sbx/devc.jsonc`,
      JSON.stringify({ privileged: true }),
    );
    assertStringIncludes(
      await usageMessage(up(fakeDepsAt(home, proj), undefined, { name: 'p2' })),
      `${proj}/.devc-sbx/devc.jsonc`,
    );
  });
});

Deno.test('status: the home line, and a workspace.source that is not applied', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    assertEquals(await up(fakeDepsAt(home, proj), undefined), 0);
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/config.jsonc`,
      JSON.stringify({ workspace: { source: 'other' } }),
    );
    await Deno.mkdir(`${proj}/other`);
    const deps = fakeDepsAt(home, `${proj}/mount/app`);
    assertEquals(await status(deps, undefined), 0);
    assertEquals(deps.lines[0], 'Status: proj');
    assert(
      deps.lines.includes(
        `  home: ${proj} (config: config.jsonc + .devc-sbx/config.jsonc)`,
      ),
      deps.lines.join('\n'),
    );
    assert(
      deps.lines.includes(
        `  workspace.source: "other" is not applied; the sandbox mounts ${proj}/mount (fixed when created; devc-sbx rm then up)`,
      ),
      deps.lines.join('\n'),
    );
  });
});
