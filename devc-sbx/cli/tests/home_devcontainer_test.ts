// A sandbox home's `.devcontainer/`: its user devcontainer file and the files it uses, the home as
// the devcontainer CLI's workspace folder, the home read-only at /sbx-home, and the checks that
// keep `.devcontainer/` out of every sandbox's reach for writing.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from '@std/assert';
import { relative } from '@std/path';
import { build, status, up } from '../commands.ts';
import { buildItems, readApplied, writeApplied } from '../config_diff.ts';
import { SandboxError } from '../errors.ts';
import { assertFolderClearOfHomes, assertHomeDevcontainer } from '../home.ts';
import { writeSandboxRecord } from '../names.ts';
import { homeDevcontainerPath, statePaths } from '../paths.ts';
import { planFolder } from '../folder.ts';
import {
  assertBindSourcesExist,
  type GuardContext,
  guardUserLayer,
  initializeCommandRisks,
  ownedTargetsFor,
  refuseGlobalLocalFeatures,
  rewriteHomeLocalFeatures,
} from '../user_devcontainer.ts';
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

function runningRunner(name: string): FakeRunner {
  return healthyRunner().on(starts('docker', 'ps'), {
    stdout: `p1\tdevc-sbx-${name}-proxy\tproxy\trunning\tdefault\n` +
      `s1\tdevc-sbx-${name}-sandbox\tsandbox\trunning\tdefault\n`,
  });
}

/** `t/home` (global config), and the sandbox home `t/proj` in `mode` with `mount/app`. */
async function setup(
  t: string,
  mode: 'host' | 'volume' = 'host',
): Promise<{ home: string; proj: string }> {
  const home = `${t}/home`;
  await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${home}/.config/devc-sbx/config.jsonc`,
    JSON.stringify({ egress: { public: ['*'] } }),
  );
  const proj = `${t}/proj`;
  await Deno.mkdir(`${proj}/.devc-sbx`, { recursive: true });
  await Deno.writeTextFile(
    `${proj}/.devc-sbx/config.jsonc`,
    JSON.stringify({ workspace: { mode } }),
  );
  await makeRepo(`${proj}/mount/app`);
  return { home, proj };
}

/** Writes the home's `.devcontainer/<name>`. */
async function writeHomeFile(
  proj: string,
  value: unknown,
  name = 'devc.jsonc',
): Promise<string> {
  await Deno.mkdir(`${proj}/.devcontainer`, { recursive: true });
  const path = `${proj}/.devcontainer/${name}`;
  await Deno.writeTextFile(
    path,
    typeof value === 'string' ? value : JSON.stringify(value),
  );
  return path;
}

function depsAt(home: string, cwd: string, dc = new FakeDevcontainer()) {
  const deps = fakeDeps(home, healthyRunner(), dc);
  deps.cwd = cwd;
  return deps;
}

async function usageMessage(p: Promise<unknown>): Promise<string> {
  const err = await assertRejects(() => p, SandboxError);
  assertEquals(err.code, 2, err.message);
  return err.message;
}

// ---- the file and its folder ----

Deno.test('a home with .devcontainer/devc.jsonc layers it over the global file', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/devc.jsonc`,
      JSON.stringify({ containerEnv: { A: 'global', B: 'global' } }),
    );
    await writeHomeFile(proj, { containerEnv: { B: 'home' } });
    const deps = depsAt(home, proj);
    assertEquals(await up(deps, undefined), 0);
    const merged = JSON.parse(
      await Deno.readTextFile(statePaths(home, 'proj').devcontainerJson),
    );
    assertEquals(merged.containerEnv.A, 'global');
    assertEquals(merged.containerEnv.B, 'home');
    assertEquals(
      (await readApplied(statePaths(home, 'proj').applied))!.devc!.path,
      `${home}/.config/devc-sbx/devc.jsonc + ${proj}/.devcontainer/devc.jsonc`,
    );
  });
});

Deno.test('homeDevcontainerPath: devc.jsonc or devc.json in .devcontainer/; both is exit 2', async () => {
  await withTemp(async (t) => {
    assertEquals(await homeDevcontainerPath(t), null);
    await writeHomeFile(t, '{}', 'devc.json');
    assertEquals(await homeDevcontainerPath(t), `${t}/.devcontainer/devc.json`);
    await writeHomeFile(t, '{}', 'devc.jsonc');
    const err = await assertRejects(
      () => homeDevcontainerPath(t),
      SandboxError,
    );
    assertStringIncludes(
      err.message,
      `more than one user devcontainer file in ${t}/.devcontainer: devc.jsonc, devc.json`,
    );
  });
});

Deno.test('migration: a devcontainer file left in .devc-sbx/ stops up and says how to move it', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await Deno.writeTextFile(`${proj}/.devc-sbx/devc.jsonc`, '{}');
    assertEquals(
      await usageMessage(up(depsAt(home, proj), undefined)),
      `${proj}/.devc-sbx/devc.jsonc: a sandbox home's devcontainer file now lives in ${proj}/.devcontainer/devc.jsonc; move it (mkdir -p ${proj}/.devcontainer && mv ${proj}/.devc-sbx/devc.jsonc ${proj}/.devcontainer/devc.jsonc)`,
    );
    // A .json keeps .json; ${localWorkspaceFolder} in it gets the note.
    await Deno.remove(`${proj}/.devc-sbx/devc.jsonc`);
    await Deno.writeTextFile(
      `${proj}/.devc-sbx/devcontainer.json`,
      JSON.stringify({ mounts: ['source=${localWorkspaceFolder}/x'] }),
    );
    assertEquals(
      await usageMessage(assertHomeDevcontainer(proj, home)),
      `${proj}/.devc-sbx/devcontainer.json: a sandbox home's devcontainer file now lives in ${proj}/.devcontainer/devc.jsonc; move it (mkdir -p ${proj}/.devcontainer && mv ${proj}/.devc-sbx/devcontainer.json ${proj}/.devcontainer/devc.json); it now means ${proj}, not ${proj}/mount`,
    );
    // .devcontainer/ already has one: merge by hand.
    await writeHomeFile(proj, '{}');
    assertEquals(
      await usageMessage(assertHomeDevcontainer(proj, home)),
      `${proj}/.devc-sbx/devcontainer.json: a sandbox home's devcontainer file now lives in ${proj}/.devcontainer/devc.jsonc; ${proj}/.devcontainer/devc.jsonc exists too: merge the two by hand and remove ${proj}/.devc-sbx/devcontainer.json; it now means ${proj}, not ${proj}/mount`,
    );
    // status says so too, and policy-reading commands stop.
    await Deno.remove(`${proj}/.devc-sbx/devcontainer.json`);
    assertEquals(await up(depsAt(home, proj), undefined), 0);
    await Deno.writeTextFile(`${proj}/.devc-sbx/devc.json`, '{}');
    const st = depsAt(home, proj);
    assertEquals(await status(st, undefined), 0);
    assert(
      st.lines.some((l) => l.includes('.devc-sbx/devc.json: a sandbox home')),
      st.lines.join('\n'),
    );
  });
});

Deno.test('a devcontainer.json in .devcontainer/ is refused: it would make the home a devcontainer project', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    for (const name of ['devcontainer.json', 'devcontainer.jsonc']) {
      await writeHomeFile(proj, '{}', name);
      assertEquals(
        await usageMessage(up(depsAt(home, proj), undefined)),
        `${proj}/.devcontainer/${name}: name it devc.jsonc; a devcontainer.json there makes VS Code and the devcontainer CLI treat the home as a project they can open without devc-sbx`,
      );
      await Deno.remove(`${proj}/.devcontainer/${name}`);
    }
  });
});

Deno.test('.devcontainer as a link, a file, holding a link or a hard-linked file: refused; empty is fine', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    const dir = `${proj}/.devcontainer`;
    // Empty: fine.
    await Deno.mkdir(dir);
    await assertHomeDevcontainer(proj, home);
    await Deno.remove(dir);
    // A link.
    await Deno.mkdir(`${t}/elsewhere`);
    await Deno.symlink(`${t}/elsewhere`, dir);
    assertEquals(
      await usageMessage(assertHomeDevcontainer(proj, home)),
      `${dir} must be a directory, not a link: devc-sbx reads it and your computer may run files from it`,
    );
    await Deno.remove(dir);
    // A file.
    await Deno.writeTextFile(dir, '');
    assertStringIncludes(
      await usageMessage(assertHomeDevcontainer(proj, home)),
      'must be a directory, not a link',
    );
    await Deno.remove(dir);
    // Holding a link, at any depth.
    await Deno.mkdir(`${dir}/feat`, { recursive: true });
    await Deno.symlink(`${proj}/mount/app`, `${dir}/feat/src`);
    assertEquals(
      await usageMessage(up(depsAt(home, proj), undefined)),
      `${dir}/feat/src is a link; .devcontainer/ may not hold links (one could lead reads into a folder the sandbox can write)`,
    );
    await Deno.remove(`${dir}/feat/src`);
    // A hard-linked file.
    await Deno.writeTextFile(`${proj}/mount/init.sh`, 'echo hi');
    await Deno.link(`${proj}/mount/init.sh`, `${dir}/init.sh`);
    assertEquals(
      await usageMessage(assertHomeDevcontainer(proj, home)),
      `${dir}/init.sh has another hard link; a copy elsewhere could be written by a sandbox`,
    );
  });
});

// ---- the workspace folder, the home mount ----

Deno.test('--workspace-folder and ${localWorkspaceFolder} are the home in both modes (up, build, status)', async () => {
  for (const mode of ['host', 'volume'] as const) {
    await withTemp(async (t) => {
      const { home, proj } = await setup(t, mode);
      await Deno.mkdir(`${proj}/extra`);
      await writeHomeFile(proj, {
        mounts: [
          'type=bind,source=${localWorkspaceFolder}/extra,target=/extra',
        ],
      });
      const dc = new FakeDevcontainer();
      assertEquals(await up(depsAt(home, proj, dc), undefined), 0);
      assertEquals(dc.calls[0].slice(1, 3), ['--workspace-folder', proj]);
      assertEquals(dc.ups[0].slice(1, 3), ['--workspace-folder', proj]);
      const paths = statePaths(home, 'proj');
      const ws = JSON.parse(await Deno.readTextFile(paths.workspace));
      assertEquals(ws.userBinds, [`${proj}/extra`], mode);

      const rebuilt = new FakeDevcontainer();
      assertEquals(await build(depsAt(home, proj, rebuilt), undefined), 0);
      assertEquals(rebuilt.ups[0].slice(1, 3), ['--workspace-folder', proj]);

      // status guards with the same ${localWorkspaceFolder}: a writable mount of the home's
      // .devcontainer/ through it is refused there.
      await writeHomeFile(proj, {
        mounts: [
          'type=bind,source=${localWorkspaceFolder}/.devcontainer,target=/x',
        ],
      });
      const st = fakeDeps(home, runningRunner('proj'));
      st.cwd = proj;
      assertEquals(await status(st, undefined), 0);
      assert(
        st.lines.some((l) =>
          l.includes(
            `the source ${proj}/.devcontainer reaches ${proj}/.devcontainer, a sandbox home's container settings`,
          )
        ),
        st.lines.join('\n'),
      );
      assert(
        st.lines.includes(
          `  home: ${proj} at /sbx-home (read-only; .devc-sbx and mount hidden)`,
        ),
        st.lines.join('\n'),
      );
    });
  }
});

Deno.test('a user mount onto /sbx-home or under it is refused', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await Deno.mkdir(`${t}/x`);
    for (const target of ['/sbx-home', '/sbx-home/.devc-sbx', '/sbx-home/a']) {
      await writeHomeFile(proj, {
        mounts: [`type=bind,source=${t}/x,target=${target},readonly`],
      });
      assertStringIncludes(
        await usageMessage(up(depsAt(home, proj), undefined)),
        `which devc-sbx owns in the sandbox`,
      );
    }
  });
});

Deno.test('applied.json without homeMount: needs build: home mounted at /sbx-home', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    assertEquals(await up(depsAt(home, proj), undefined), 0);
    const paths = statePaths(home, 'proj');
    const applied = (await readApplied(paths.applied))!;
    assertEquals(applied.homeMount, true);
    const now = { config: applied.config, devc: applied.devc, folder: null };
    assertEquals(buildItems(applied, now), []);
    delete applied.homeMount;
    assertEquals(buildItems(applied, now), ['home mounted at /sbx-home']);
    // From up on the running sandbox too.
    await writeApplied(paths.applied, applied);
    const again = fakeDeps(home, runningRunner('proj'));
    again.cwd = proj;
    assertEquals(await up(again, undefined), 0);
    assert(
      again.lines.includes('    home mounted at /sbx-home'),
      again.lines.join('\n'),
    );
  });
});

// ---- trust ----

/** A guard context for a folder `t/work`, with `proj`'s and `other`'s homes known. */
async function guardCtx(
  t: string,
  homes: string[],
): Promise<GuardContext> {
  const home = `${t}/home`;
  await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
  const folder = `${t}/work`;
  await Deno.mkdir(folder, { recursive: true });
  const plan = await planFolder(folder, { home });
  return {
    home,
    folder,
    containerFolder: plan.workspaceFolder,
    ...ownedTargetsFor(plan),
    homeConfigDirs: homes.map((h) => `${h}/.devc-sbx`),
    homeDevcontainerDirs: homes.map((h) => `${h}/.devcontainer`),
  };
}

Deno.test(".devcontainer/: read-only user mounts pass, writable ones are refused; the home is refused even read-only; another home's the same", async () => {
  await withTemp(async (t) => {
    const homes = [`${t}/proj`, `${t}/other`];
    for (const h of homes) {
      await Deno.mkdir(`${h}/.devc-sbx`, { recursive: true });
      await Deno.mkdir(`${h}/.devcontainer/feat`, { recursive: true });
      await Deno.writeTextFile(`${h}/.devcontainer/init.sh`, '');
    }
    const ctx = await guardCtx(t, homes);
    const guard = (mounts: string[]) =>
      guardUserLayer({ mounts }, '/u/devc.jsonc', ctx);
    for (const h of homes) {
      for (const src of [`${h}/.devcontainer`, `${h}/.devcontainer/init.sh`]) {
        await guard([`type=bind,source=${src},target=/x,readonly`]);
        const err = await assertRejects(
          () => guard([`type=bind,source=${src},target=/x`]),
          SandboxError,
        );
        assertStringIncludes(
          err.message,
          `the source ${src} reaches ${h}/.devcontainer, a sandbox home's container settings, which a sandbox may mount only read-only`,
        );
      }
      // The whole home reaches .devc-sbx/: refused, read-only too.
      const err = await assertRejects(
        () => guard([`type=bind,source=${h},target=/x,readonly`]),
        SandboxError,
      );
      assertStringIncludes(err.message, `reaches ${h}/.devc-sbx`);
    }
  });
});

Deno.test('the workspace folder may not reach a home .devcontainer/', () => {
  assertThrows(
    () =>
      assertFolderClearOfHomes('/p/.devcontainer/x', ['/p/.devc-sbx'], [
        '/p/.devcontainer',
      ]),
    SandboxError,
    "reaches /p/.devcontainer, a sandbox home's container settings",
  );
  assertFolderClearOfHomes('/p/mount', ['/p/.devc-sbx'], ['/p/.devcontainer']);
});

// ---- local Features ----

Deno.test('local Features: ./f in the home file rewritten from the state dir; escapes and the global file refused', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await Deno.mkdir(`${proj}/.devcontainer/my-feature`, { recursive: true });
    await writeHomeFile(proj, {
      features: { './my-feature': { greeting: 'hi' }, 'ghcr.io/x/y:1': {} },
    });
    assertEquals(await up(depsAt(home, proj), undefined), 0);
    const paths = statePaths(home, 'proj');
    const merged = JSON.parse(await Deno.readTextFile(paths.devcontainerJson));
    const rel = relative(
      paths.devcontainerDir,
      `${proj}/.devcontainer/my-feature`,
    );
    assert(rel.startsWith('../'), rel);
    assertEquals(merged.features[rel], { greeting: 'hi' });
    assertEquals(merged.features['ghcr.io/x/y:1'], {});
    assertEquals('./my-feature' in merged.features, false);

    // Unit: the rewrite and its refusals.
    const where = `${proj}/.devcontainer/devc.jsonc`;
    assertEquals(
      rewriteHomeLocalFeatures(
        { features: { './a/b': { x: 1 } } },
        where,
        '/h',
        '/c/.cache/devc-sbx/n/devcontainer',
      ),
      { features: { '../../../../../h/.devcontainer/a/b': { x: 1 } } },
    );
    assertThrows(
      () =>
        rewriteHomeLocalFeatures(
          { features: { './../x': {} } },
          where,
          '/h',
          '/c',
        ),
      SandboxError,
      'features."./../x": a local Feature must be inside /h/.devcontainer/',
    );
    for (const key of ['../x', '/x']) {
      assertThrows(
        () =>
          rewriteHomeLocalFeatures(
            { features: { [key]: {} } },
            where,
            '/h',
            '/c',
          ),
        SandboxError,
        `features."${key}": write a local Feature as ./<folder> inside a sandbox home's .devcontainer/`,
      );
      assertThrows(
        () => refuseGlobalLocalFeatures({ features: { [key]: {} } }, '/g'),
        SandboxError,
        `features."${key}": write a local Feature`,
      );
    }
    assertThrows(
      () =>
        refuseGlobalLocalFeatures({ features: { './f': {} } }, '/g/devc.jsonc'),
      SandboxError,
      `/g/devc.jsonc: features."./f": a local Feature can only be in a sandbox home's .devcontainer/, not in /g/devc.jsonc`,
    );
    // Through up: a global ./f stops it.
    await Deno.writeTextFile(
      `${home}/.config/devc-sbx/devc.jsonc`,
      JSON.stringify({ features: { './f': {} } }),
    );
    assertStringIncludes(
      await usageMessage(up(depsAt(home, proj), undefined, { name: 'p2' })),
      'a local Feature can only be in a sandbox home',
    );
  });
});

// ---- the missing-source hint, the initializeCommand warning ----

Deno.test('a missing source in the home that exists under mount/: the ${localWorkspaceFolder} hint', async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    await Deno.mkdir(`${proj}/mount/x`);
    const binds = [{ setting: 'mount', path: `${proj}/x` }];
    const err = await assertRejects(
      () => assertBindSourcesExist('/u', binds, proj),
      SandboxError,
    );
    assertEquals(
      err.message,
      `/u: the mount source ${proj}/x does not exist; create it (mkdir -p ${proj}/x) (\${localWorkspaceFolder} is now the home; write \${localWorkspaceFolder}/mount/x)`,
    );
    // Not under mount/ either: no hint.
    const none = await assertRejects(
      () =>
        assertBindSourcesExist(
          '/u',
          [{ setting: 'm', path: `${proj}/y` }],
          proj,
        ),
      SandboxError,
    );
    assertEquals(none.message.includes('is now the home'), false);
    // Through up.
    await writeHomeFile(proj, {
      mounts: ['type=bind,source=${localWorkspaceFolder}/x,target=/x'],
    });
    assertStringIncludes(
      await usageMessage(up(depsAt(home, proj), undefined)),
      'write ${localWorkspaceFolder}/mount/x',
    );
  });
});

Deno.test('initializeCommand naming something in mount/ is warned in host mode; .devcontainer/ and volume mode are not', async () => {
  const meaning = (what: string) =>
    `runs on your computer, and ${what} is in mount/, which the sandbox can write; keep scripts it runs in .devcontainer/`;
  for (
    const [cmd, what] of [
      ['./mount/x.sh', './mount/x.sh'],
      ['mount/x.sh --flag', 'mount/x.sh'],
      ['sh ${localWorkspaceFolder}/mount/x', '${localWorkspaceFolder}/mount/x'],
      ['/h/mount/a/b.sh', '/h/mount/a/b.sh'],
    ]
  ) {
    assertEquals(initializeCommandRisks({ initializeCommand: cmd }, '/h'), [
      { setting: 'initializeCommand', meaning: meaning(what) },
    ]);
  }
  assertEquals(
    initializeCommandRisks(
      { initializeCommand: { a: ['bash', './mount/x.sh'], b: 'true' } },
      '/h',
    ).length,
    1,
  );
  for (
    const cmd of [
      '.devcontainer/init.sh',
      '${localWorkspaceFolder}/.devcontainer/init.sh',
      './mountain.sh',
      '/h/mountx/a',
    ]
  ) {
    assertEquals(initializeCommandRisks({ initializeCommand: cmd }, '/h'), []);
  }

  for (const mode of ['host', 'volume'] as const) {
    await withTemp(async (t) => {
      const { home, proj } = await setup(t, mode);
      await writeHomeFile(proj, { initializeCommand: './mount/x.sh' });
      const deps = depsAt(home, proj);
      assertEquals(await up(deps, undefined), 0);
      const warned = deps.errs.some((e) => e.includes(meaning('./mount/x.sh')));
      assertEquals(warned, mode === 'host', mode);
    });
  }
});

// ---- a second home's .devcontainer, recorded ----

Deno.test("up refuses a writable user mount of another recorded home's .devcontainer/", async () => {
  await withTemp(async (t) => {
    const { home, proj } = await setup(t);
    const other = `${t}/other`;
    await Deno.mkdir(`${other}/.devc-sbx`, { recursive: true });
    await Deno.mkdir(`${other}/.devcontainer`, { recursive: true });
    await Deno.mkdir(`${other}/mount`, { recursive: true });
    await writeSandboxRecord(home, {
      name: 'other',
      mode: 'host',
      home: other,
      folder: `${other}/mount`,
    });
    await writeHomeFile(proj, {
      mounts: [`type=bind,source=${other}/.devcontainer,target=/o`],
    });
    assertStringIncludes(
      await usageMessage(up(depsAt(home, proj), undefined)),
      `reaches ${other}/.devcontainer, a sandbox home's container settings`,
    );
    await writeHomeFile(proj, {
      mounts: [`type=bind,source=${other}/.devcontainer,target=/o,readonly`],
    });
    assertEquals(await up(depsAt(home, proj), undefined), 0);
  });
});
