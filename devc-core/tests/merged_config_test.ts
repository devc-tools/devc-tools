import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from 'jsr:@std/assert@^1';
import {
  ensureMergedConfig,
  mergedConfigPath,
  projectKey,
} from '../merged_config.ts';
import { containerNameForLocalFolder } from '../container.ts';
import { withMountSourceCheck } from '../mount_check.ts';
import { bridgeMount, DEVC_CONFIG_FEATURE } from '../overlay.ts';
import { repoOverlayDir } from '../repo.ts';
import { HC_STATE_TARGET, LOGIN_ENV_TARGET } from '../login_env.ts';
import { withTemp } from './helpers.ts';

/** Write `text` to `path`, creating parent directories. */
async function write(path: string, text: string): Promise<void> {
  await Deno.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  await Deno.writeTextFile(path, text);
}

interface Dirs {
  project: string;
  cacheRoot: string;
  configDir: string;
  home: string;
}

/** A project dir, a cache root, a config dir and a home dir under one temp dir. */
async function withProject<T>(
  fn: (dirs: Dirs) => Promise<T>,
): Promise<T> {
  return await withTemp(async (dir) => {
    const project = `${dir}/proj`;
    await Deno.mkdir(project, { recursive: true });
    return await fn({
      project,
      cacheRoot: `${dir}/cache`,
      configDir: `${dir}/config`,
      home: `${dir}/home`,
    });
  });
}

/** `mounts` without the two devc adds to every container for herdr-core (`login_env.ts`). */
function ownMounts(mounts: unknown): unknown {
  return Array.isArray(mounts)
    ? mounts.filter((m) =>
      !(typeof m === 'string' &&
        (m.includes(`target=${LOGIN_ENV_TARGET}`) ||
          m.includes(`target=${HC_STATE_TARGET}`)))
    )
    : mounts;
}

/** `ensureMergedConfig` with every real path redirected into the temp dirs. */
function merge(dirs: Dirs) {
  return ensureMergedConfig(dirs.project, {
    cacheRoot: dirs.cacheRoot,
    templatesDir: `${dirs.cacheRoot}/no-templates`,
    configDir: dirs.configDir,
    home: dirs.home,
  });
}

// ── the cache path ──────────────────────────────────────────────────────────────────────────

// Container identity is keyed on the config path, and the CLI strands (never removes) a
// container whose config_file label no longer matches — so this path moving is a bug with a
// permanent cost, not a cosmetic one.
Deno.test('the merged config path is stable across calls for one project', async () => {
  await withProject(async (dirs) => {
    const first = await mergedConfigPath(dirs.project, dirs.cacheRoot);
    await write(`${dirs.project}/.devc/devc.json`, '{"name":"changed"}');
    assertEquals(await mergedConfigPath(dirs.project, dirs.cacheRoot), first);
  });
});

Deno.test('two projects sharing a basename get different cache directories', async () => {
  await withTemp(async (dir) => {
    const a = await mergedConfigPath(`${dir}/one/proj`, `${dir}/cache`);
    const b = await mergedConfigPath(`${dir}/two/proj`, `${dir}/cache`);
    assert(a !== b, 'want distinct paths');
  });
});

// The container and its config directory are meant to be recognizably about the same project.
Deno.test('the container name is the project key with devc- in front', async () => {
  assertEquals(
    await containerNameForLocalFolder('/home/me/src/myproject'),
    `devc-${await projectKey('/home/me/src/myproject')}`,
  );
});

Deno.test('the merged file is written 0600', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    const merged = await merge(dirs);
    const mode = (await Deno.stat(merged.path)).mode;
    if (mode !== null) assertEquals(mode & 0o777, 0o600);
  });
});

Deno.test('concurrent calls leave one complete file', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    const results = await Promise.all([merge(dirs), merge(dirs), merge(dirs)]);
    assertEquals(new Set(results.map((r) => r.path)).size, 1);
    const text = await Deno.readTextFile(results[0].path);
    assertEquals(JSON.parse(text).image, 'x');
    // No staging file left behind.
    const dir = results[0].path.slice(0, results[0].path.lastIndexOf('/'));
    const left: string[] = [];
    for await (const e of Deno.readDir(dir)) left.push(e.name);
    assertEquals(left.sort(), ['devcontainer.json', 'login-env.sh']);
  });
});

// ── modes ───────────────────────────────────────────────────────────────────────────────────

Deno.test('a project with its own config is project mode, and the base is that config', async () => {
  await withProject(async (dirs) => {
    const base = `${dirs.project}/.devcontainer/devcontainer.json`;
    await write(base, '{"image":"ubuntu"}');
    const merged = await merge(dirs);
    assertEquals(merged.mode, 'project');
    assertEquals(merged.baseConfigPath, base);
    assertEquals(merged.config.image, 'ubuntu');
  });
});

Deno.test('a project with a root .devcontainer.json is project mode too', async () => {
  await withProject(async (dirs) => {
    await write(`${dirs.project}/.devcontainer.json`, '{"image":"ubuntu"}');
    const merged = await merge(dirs);
    assertEquals(merged.mode, 'project');
  });
});

Deno.test('a project with no config is zero-config, on the bundled default', async () => {
  await withProject(async (dirs) => {
    const merged = await merge(dirs);
    assertEquals(merged.mode, 'zero-config');
    assert(
      merged.baseConfigPath.startsWith(`${dirs.cacheRoot}/default-`),
      merged.baseConfigPath,
    );
    assertEquals(merged.config.name, 'Default');
  });
});

// In project mode the CLI still records the project's own config path, so a relative value
// already resolves where the project meant — rewriting it there would be wrong.
Deno.test('project mode leaves relative build paths untouched', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      JSON.stringify({ build: { dockerfile: 'Dockerfile', context: '..' } }),
    );
    const merged = await merge(dirs);
    assertEquals(merged.config.build, {
      dockerfile: 'Dockerfile',
      context: '..',
    });
  });
});

// In zero-config the merged file *is* the config path, so a relative value would resolve into
// the per-project cache dir beside it instead of the materialized default tree.
Deno.test('zero-config resolves build.dockerfile and context into the default tree', async () => {
  await withProject(async (dirs) => {
    const merged = await merge(dirs);
    const build = merged.config.build as Record<string, string>;
    const baseDir = merged.baseConfigPath.slice(
      0,
      merged.baseConfigPath.lastIndexOf('/'),
    );
    assertEquals(build.dockerfile, `${baseDir}/Dockerfile`);
    assertEquals(build.context, baseDir);
    // And the file it points at is really there.
    assert((await Deno.stat(build.dockerfile)).isFile);
  });
});

// ── the layers ──────────────────────────────────────────────────────────────────────────────

Deno.test('project overlay beats user overlay beats base config', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      JSON.stringify({ image: 'x', remoteEnv: { A: 'base', B: 'base' } }),
    );
    await write(
      `${dirs.configDir}/devc.json`,
      JSON.stringify({ remoteEnv: { A: 'user', C: 'user' } }),
    );
    await write(
      `${dirs.project}/.devc/devc.json`,
      JSON.stringify({ remoteEnv: { A: 'project' } }),
    );
    const merged = await merge(dirs);
    assertEquals(merged.config.remoteEnv, {
      A: 'project',
      B: 'base',
      C: 'user',
    });
  });
});

Deno.test('overlay mounts append to the base config, user first', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      JSON.stringify({
        image: 'x',
        mounts: ['type=bind,source=/base,target=/base'],
      }),
    );
    await write(
      `${dirs.configDir}/devc.json`,
      JSON.stringify({ mounts: ['type=bind,source=/user,target=/user'] }),
    );
    await write(
      `${dirs.project}/.devc/devc.json`,
      JSON.stringify({ mounts: ['type=bind,source=/proj,target=/proj'] }),
    );
    assertEquals(ownMounts((await merge(dirs)).config.mounts), [
      'type=bind,source=/base,target=/base',
      'type=bind,source=/user,target=/user',
      'type=bind,source=/proj,target=/proj',
    ]);
  });
});

// What the flag-era overlay could not do at all: replace something the base config declares.
Deno.test('an overlay mount on a base mount target replaces it, read-only and all', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      JSON.stringify({
        image: 'x',
        mounts: ['type=bind,source=/base,target=/shared'],
      }),
    );
    await write(
      `${dirs.project}/.devc/devc.json`,
      JSON.stringify({
        mounts: ['type=bind,source=/mine,target=/shared,readonly'],
      }),
    );
    assertEquals(ownMounts((await merge(dirs)).config.mounts), [
      'type=bind,source=/mine,target=/shared,readonly',
    ]);
  });
});

Deno.test('an overlay can delete a base config key outright', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      JSON.stringify({ image: 'x', initializeCommand: 'setup.sh' }),
    );
    await write(
      `${dirs.project}/.devc/devc.json`,
      '{"initializeCommand":null}',
    );
    const merged = await merge(dirs);
    assertEquals('initializeCommand' in merged.config, false);
  });
});

// The project's own command runs first, then devc's source check. Only the merged file carries it.
Deno.test('an overlay bind mount appends a source check to initializeCommand', async () => {
  await withProject(async (dirs) => {
    const own = JSON.stringify({ image: 'x', initializeCommand: 'setup.sh' });
    await write(`${dirs.project}/.devcontainer/devcontainer.json`, own);
    await write(
      `${dirs.project}/.devc/devc.json`,
      JSON.stringify({ mounts: ['type=bind,source=/host/x,target=/x'] }),
    );
    const merged = await merge(dirs);
    const want = withMountSourceCheck('setup.sh', [{
      source: '/host/x',
      target: '/x',
    }]);
    assert(typeof want === 'string' && want.startsWith('(\nsetup.sh\n)'));
    assertEquals(merged.config.initializeCommand, want);
    assertEquals(
      JSON.parse(await Deno.readTextFile(merged.path)).initializeCommand,
      want,
    );
    assertEquals(
      await Deno.readTextFile(
        `${dirs.project}/.devcontainer/devcontainer.json`,
      ),
      own,
    );
  });
});

Deno.test('no bind mount, initializeCommand exactly as merged', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      JSON.stringify({
        image: 'x',
        initializeCommand: 'setup.sh',
        mounts: ['type=volume,source=v,target=/v'],
      }),
    );
    const merged = await merge(dirs);
    assertEquals(merged.config.initializeCommand, 'setup.sh');
  });
});

// ── devc's own layer ────────────────────────────────────────────────────────────────────────

Deno.test('the baseline Feature is merged in under everything else', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      JSON.stringify({ image: 'x', features: { 'ghcr.io/x/rust:1': {} } }),
    );
    const features = (await merge(dirs)).config.features as Record<
      string,
      unknown
    >;
    assertEquals(features[DEVC_CONFIG_FEATURE], {});
    assertEquals(features['ghcr.io/x/rust:1'], {});
  });
});

Deno.test('a config declaring devc-config itself suppresses the injected one', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      JSON.stringify({
        image: 'x',
        features: { 'ghcr.io/devc-tools/features/devc-config:0': {} },
      }),
    );
    assertEquals(
      Object.keys((await merge(dirs)).config.features as object),
      ['ghcr.io/devc-tools/features/devc-config:0'],
    );
  });
});

Deno.test('baselineFeatures:false leaves the config without devc-config', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    await write(
      `${dirs.project}/.devc/devc.json`,
      '{"baselineFeatures":false}',
    );
    const merged = await merge(dirs);
    assertEquals(merged.config.features, undefined);
    // And the devc-only key never reaches the config.
    assertEquals('baselineFeatures' in merged.config, false);
  });
});

// The bridge mount used to reach zero-config containers only, because injecting it meant writing
// into the materialized cache config and devc will not write into a project's .devcontainer/.
Deno.test('a devc-bridge opt-in gets the token mount in project mode', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    await write(
      `${dirs.project}/.devc/devc.json`,
      JSON.stringify({
        features: { 'ghcr.io/devc-tools/features/devc-bridge:0': {} },
      }),
    );
    const merged = await merge(dirs);
    const mounts = merged.config.mounts as string[];
    const bridge = mounts.filter((m) => m.includes('/run/devc-bridge'));
    assertEquals(bridge.length, 1);
    assertEquals(bridge[0].split(',').includes('readonly'), true);
    // Keyed on the workspace folder, and carried on the result so the CLI can create the dir.
    const key = await projectKey(dirs.project);
    assertEquals(merged.bridgeKey, key);
    assertEquals(
      bridge[0].includes(`/.config/devc-bridge/keys/${key},`),
      true,
      bridge[0],
    );
  });
});

Deno.test('no bridge opt-in, no token mount', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    const merged = await merge(dirs);
    const mounts = (merged.config.mounts ?? []) as string[];
    assertEquals(mounts.filter((m) => m.includes('/run/devc-bridge')), []);
    assertEquals(merged.bridgeKey, null);
  });
});

// ── the devc-bridge client mount ────────────────────────────────────────────────────────────

const BRIDGE_FEATURE = 'ghcr.io/devc-tools/features/devc-bridge:0';
const CLIENT_TARGET = '/usr/local/share/devc-bridge/client';
const CLIENT_MOUNT =
  'type=bind,source=${localEnv:HOME}/.config/devc-bridge/client,target=/usr/local/share/devc-bridge/client,readonly';

/** ELF `e_machine` for this host, and one for a host it is not. */
const HOST_MACHINE = Deno.build.arch === 'aarch64' ? 0xb7 : 0x3e;
const OTHER_MACHINE = HOST_MACHINE === 0xb7 ? 0x3e : 0xb7;
const HOST_ARCH = Deno.build.arch === 'aarch64' ? 'aarch64' : 'x86_64';
const OTHER_ARCH = HOST_ARCH === 'aarch64' ? 'x86_64' : 'aarch64';

/** The first bytes of an ELF executable for `machine` — all the check ever reads. */
function elf(machine: number): Uint8Array {
  const bytes = new Uint8Array(64);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  bytes[18] = machine & 0xff;
  bytes[19] = machine >> 8;
  return bytes;
}

/** Install `bytes` as the host client under `dirs.home`. */
async function installClient(dirs: Dirs, bytes: Uint8Array): Promise<void> {
  const dir = `${dirs.home}/.config/devc-bridge/client`;
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeFile(`${dir}/devc-bridge`, bytes);
}

/** A project-mode config opting into the bridge, plus `extra` on the base. */
async function bridgeProject(
  dirs: Dirs,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await write(
    `${dirs.project}/.devcontainer/devcontainer.json`,
    JSON.stringify({
      image: 'x',
      features: { [BRIDGE_FEATURE]: {} },
      ...extra,
    }),
  );
}

function clientMounts(config: Record<string, unknown>): unknown[] {
  return ((config.mounts ?? []) as unknown[]).filter((m) =>
    (typeof m === 'string' ? m : JSON.stringify(m)).includes(
      `target=${CLIENT_TARGET}`,
    ) ||
    (typeof m === 'object' && m !== null &&
      (m as Record<string, unknown>).target === CLIENT_TARGET)
  );
}

Deno.test('a host-arch ELF client is mounted read-only, once, after the token mount', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs);
    await installClient(dirs, elf(HOST_MACHINE));
    const merged = await merge(dirs);
    const mounts = merged.config.mounts as string[];
    assertEquals(mounts.filter((m) => m === CLIENT_MOUNT).length, 1);
    const token = bridgeMount(await projectKey(dirs.project));
    assert(mounts.includes(token), mounts.join('\n'));
    assert(mounts.indexOf(token) < mounts.indexOf(CLIENT_MOUNT));
    assertEquals(merged.bridgeClient, 'mounted');
  });
});

Deno.test('zero-config gets the client mount too, source still ${localEnv:HOME}', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devc/devc.json`,
      JSON.stringify({ features: { [BRIDGE_FEATURE]: {} } }),
    );
    await installClient(dirs, elf(HOST_MACHINE));
    const merged = await merge(dirs);
    assertEquals(merged.mode, 'zero-config');
    assertEquals(clientMounts(merged.config), [CLIENT_MOUNT]);
    assertEquals(merged.bridgeClient, 'mounted');
    const written = JSON.parse(await Deno.readTextFile(merged.path));
    assertEquals(clientMounts(written), [CLIENT_MOUNT]);
  });
});

Deno.test('condition 2: bridgeClientMount false skips the mount', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs);
    await installClient(dirs, elf(HOST_MACHINE));
    await write(
      `${dirs.project}/.devc/devc.json`,
      '{"bridgeClientMount":false}',
    );
    const merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), []);
    assertEquals(merged.bridgeClient, 'bridgeClientMount is false');
  });
});

Deno.test('bridgeClientMount: the highest layer wins, it is not a veto', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs);
    await installClient(dirs, elf(HOST_MACHINE));
    await write(`${dirs.configDir}/devc.json`, '{"bridgeClientMount":false}');
    await write(
      `${dirs.project}/.devc/devc.json`,
      '{"bridgeClientMount":true}',
    );
    const merged = await merge(dirs);
    assertEquals(merged.bridgeClient, 'mounted');
    assertEquals(clientMounts(merged.config), [CLIENT_MOUNT]);
  });
});

Deno.test('condition 3: a Docker Compose project never gets the mount', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs, {
      image: undefined,
      dockerComposeFile: 'docker-compose.yml',
      service: 'app',
      workspaceFolder: '/src',
    });
    await installClient(dirs, elf(HOST_MACHINE));
    await write(`${dirs.project}/.devc/devc.json`, '{"gitProtect":false}');
    const merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), []);
    assertEquals(
      merged.bridgeClient,
      'Docker Compose project — readonly would be dropped',
    );
  });
});

Deno.test('condition 4: no host client (missing, or a directory) skips the mount', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs);
    const reason = 'no host client at ~/.config/devc-bridge/client/devc-bridge';
    let merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), []);
    assertEquals(merged.bridgeClient, reason);

    await Deno.mkdir(`${dirs.home}/.config/devc-bridge/client/devc-bridge`, {
      recursive: true,
    });
    merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), []);
    assertEquals(merged.bridgeClient, reason);
  });
});

Deno.test('condition 5: a placeholder that is not an ELF skips the mount', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs);
    await installClient(
      dirs,
      new TextEncoder().encode('#!/bin/sh\necho placeholder\n'),
    );
    const merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), []);
    assertEquals(merged.bridgeClient, 'host client is not a Linux binary');
  });
});

Deno.test('condition 6: an ELF for another arch skips the mount', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs);
    await installClient(dirs, elf(OTHER_MACHINE));
    let merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), []);
    assertEquals(
      merged.bridgeClient,
      `host client is ${OTHER_ARCH}, host is ${HOST_ARCH}`,
    );

    await installClient(dirs, elf(40)); // EM_ARM
    merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), []);
    assertEquals(
      merged.bridgeClient,
      `host client is unknown(40), host is ${HOST_ARCH}`,
    );
  });
});

Deno.test('no bridge Feature, no client mount, and bridgeClient is null', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    await installClient(dirs, elf(HOST_MACHINE));
    const merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), []);
    assertEquals(merged.bridgeClient, null);
  });
});

Deno.test("a user mount on the client target wins over devc's", async () => {
  await withProject(async (dirs) => {
    const own =
      'type=bind,source=/opt/my-client,target=/usr/local/share/devc-bridge/client,readonly';
    await bridgeProject(dirs);
    await write(
      `${dirs.project}/.devc/devc.json`,
      JSON.stringify({ mounts: [own] }),
    );
    await installClient(dirs, elf(HOST_MACHINE));
    const merged = await merge(dirs);
    assertEquals(clientMounts(merged.config), [own]);
  });
});

Deno.test('a non-boolean bridgeClientMount fails the merge, naming the file', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs);
    const overlay = `${dirs.project}/.devc/devc.json`;
    await write(overlay, '{"bridgeClientMount":"no"}');
    await assertRejects(
      () => merge(dirs),
      Error,
      `bridgeClientMount in ${overlay} must be true or false`,
    );
  });
});

Deno.test('bridgeClientMount never reaches the written config', async () => {
  await withProject(async (dirs) => {
    await bridgeProject(dirs);
    await write(
      `${dirs.project}/.devc/devc.json`,
      '{"bridgeClientMount":false}',
    );
    const merged = await merge(dirs);
    assertEquals('bridgeClientMount' in merged.config, false);
    const written = JSON.parse(await Deno.readTextFile(merged.path));
    assertEquals('bridgeClientMount' in written, false);
  });
});

// ── failure ─────────────────────────────────────────────────────────────────────────────────

Deno.test('an unparseable base config fails, naming the file', async () => {
  await withProject(async (dirs) => {
    const base = `${dirs.project}/.devcontainer/devcontainer.json`;
    await write(base, '{ not json at all');
    const err = await assertRejects(() => merge(dirs), Error);
    assertStringIncludes(err.message, base);
  });
});

Deno.test('an unparseable overlay fails, naming the overlay', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    const overlay = `${dirs.project}/.devc/devc.json`;
    await write(overlay, '{ nope');
    const err = await assertRejects(() => merge(dirs), Error);
    assertStringIncludes(err.message, overlay);
  });
});

// ── the standalone invariant ────────────────────────────────────────────────────────────────

Deno.test('merging writes nothing into the project', async () => {
  await withProject(async (dirs) => {
    const base = `${dirs.project}/.devcontainer/devcontainer.json`;
    const original = '{\n  // hand-written\n  "image": "x",\n}\n';
    await write(base, original);
    await write(
      `${dirs.project}/.devc/devc.json`,
      '{"mounts":["type=bind,source=/a,target=/b"]}',
    );

    const before = await Deno.stat(base);
    const merged = await merge(dirs);

    assertEquals(await Deno.readTextFile(base), original);
    assertEquals((await Deno.stat(base)).mtime, before.mtime);
    // The merged file is in the cache, not in the project.
    assert(merged.path.startsWith(dirs.cacheRoot), merged.path);

    const entries: string[] = [];
    for await (const e of Deno.readDir(dirs.project)) entries.push(e.name);
    assertEquals(entries.sort(), ['.devc', '.devcontainer']);
  });
});

// ── the Feature lockfile ────────────────────────────────────────────────────────────────────

// A `devcontainer-lock.json` left in devc's own cache directory pins every floating Feature
// reference forever — which is how `agents` and `node-nvmrc` kept resolving 0.1.0 long after
// they had declared their volumes. `buildUpArgs` passes `--no-lockfile` so no new one is ever
// written; this clears the ones an older devc already left behind.
Deno.test('a stale lockfile in the cache directory is removed', async () => {
  await withProject(async (dirs) => {
    const first = await merge(dirs);
    const lock = `${
      first.path.slice(0, first.path.lastIndexOf('/'))
    }/devcontainer-lock.json`;
    await Deno.writeTextFile(lock, '{"features":{"x:0":{"version":"0.1.0"}}}');

    await merge(dirs);

    await assertRejects(() => Deno.stat(lock), Deno.errors.NotFound);
  });
});

Deno.test('no lockfile to remove is not an error', async () => {
  await withProject(async (dirs) => {
    const merged = await merge(dirs);
    assert(merged.path.endsWith('/devcontainer.json'), merged.path);
  });
});

// devc removes its own; a project's lockfile is the project's, exactly as devc never writes one
// there in the first place.
Deno.test('a lockfile in the project is left alone', async () => {
  await withProject(async (dirs) => {
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    const projectLock = `${dirs.project}/.devcontainer/devcontainer-lock.json`;
    await Deno.writeTextFile(projectLock, '{"features":{}}');

    await merge(dirs);

    assertEquals(await Deno.readTextFile(projectLock), '{"features":{}}');
  });
});

// ── the repo overlay layer ──────────────────────────────────────────────────────────────────

const REPO_MOUNT = 'type=bind,source=/src/shared,target=/workspaces/shared';

/** Make `dirs.project` a primary checkout with a worktree beside it; write a repo overlay. */
async function withRepoOverlay(dirs: Dirs): Promise<string> {
  await Deno.mkdir(`${dirs.project}/.git/worktrees/wt`, { recursive: true });
  await Deno.writeTextFile(
    `${dirs.project}/.git/worktrees/wt/commondir`,
    '../..',
  );
  const worktree = `${dirs.project}-wt`;
  await write(
    `${worktree}/.git`,
    `gitdir: ${dirs.project}/.git/worktrees/wt\n`,
  );
  const repoDir = await repoOverlayDir(`${dirs.project}/.git`, dirs.configDir);
  await write(`${repoDir}/devc.jsonc`, `{"mounts":["${REPO_MOUNT}"]}`);
  return worktree;
}

Deno.test('a repo overlay mount reaches the merged config in zero-config mode', async () => {
  await withProject(async (dirs) => {
    await withRepoOverlay(dirs);
    const merged = await merge(dirs);
    assertEquals(merged.mode, 'zero-config');
    assert((merged.config.mounts as string[]).includes(REPO_MOUNT));
    assertEquals(
      merged.repoOverlay !== null && 'exists' in merged.repoOverlay &&
        merged.repoOverlay.exists,
      true,
    );
  });
});

Deno.test('a repo overlay mount reaches the merged config in project mode', async () => {
  await withProject(async (dirs) => {
    await withRepoOverlay(dirs);
    await write(
      `${dirs.project}/.devcontainer/devcontainer.json`,
      '{"image":"x"}',
    );
    const merged = await merge(dirs);
    assertEquals(merged.mode, 'project');
    assert((merged.config.mounts as string[]).includes(REPO_MOUNT));
  });
});

Deno.test('two checkouts of one repo share the repo layer but not the merged config path', async () => {
  await withProject(async (dirs) => {
    const worktree = await withRepoOverlay(dirs);
    const primary = await merge(dirs);
    const linked = await merge({ ...dirs, project: worktree });
    assert(primary.path !== linked.path);
    assert((linked.config.mounts as string[]).includes(REPO_MOUNT));
    assertEquals(primary.repoOverlay, linked.repoOverlay);
  });
});
