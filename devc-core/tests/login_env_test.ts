// The login environment file and the herdr-core state volume (`login_env.ts`), and their place
// in devc's own merge layer.

import { assert, assertEquals } from 'jsr:@std/assert@^1';
import {
  ensureLoginEnvFile,
  hcStateVolumeMount,
  loginEnvMount,
  loginEnvPath,
  loginEnvText,
  writeLoginEnvFile,
} from '../login_env.ts';
import { bridgeMount, devcContributions } from '../overlay.ts';
import { ensureMergedConfig } from '../merged_config.ts';
import { withTemp } from './helpers.ts';

Deno.test('loginEnvText: Config.Env overlaid with remoteEnv, quoted, filtered', () => {
  assertEquals(
    loginEnvText(
      [
        'PATH=/usr/bin',
        'CLAUDE_CONFIG_DIR=/home/vscode/.claude',
        'HOME=/root',
        'TERM=xterm',
        'NOEQUALS',
        "A=it's",
        'BAD-NAME=x',
        'EMPTY=',
      ],
      { CLAUDE_CONFIG_DIR: '/c', HOSTNAME: 'h', X: 'a=b c' },
    ),
    [
      "# Written by devc: this container's environment, for login shells.",
      "export PATH='/usr/bin'",
      "export CLAUDE_CONFIG_DIR='/c'",
      "export A='it'\\''s'",
      "export EMPTY=''",
      "export X='a=b c'",
      '',
    ].join('\n'),
  );
});

Deno.test('the mounts: a read-only file bind and a per-project volume', () => {
  assertEquals(
    loginEnvMount('/h/.cache/devc/projects/p-1/login-env.sh'),
    'type=bind,source=/h/.cache/devc/projects/p-1/login-env.sh,target=/etc/profile.d/devc-env.sh,readonly',
  );
  assertEquals(
    hcStateVolumeMount('p-1'),
    'type=volume,source=devc-p-1-hc,target=/var/lib/devc/herdr-core',
  );
  assertEquals(
    loginEnvPath('/h/.cache/devc/', 'p-1'),
    '/h/.cache/devc/projects/p-1/login-env.sh',
  );
});

Deno.test('devcContributions: herdr-core mounts after the bridge ones; the volume needs baseline Features', () => {
  const hc = { loginEnvSource: '/src' };
  const bridged = {
    features: { 'ghcr.io/devc-tools/features/devc-bridge:0': {} },
  };
  assertEquals(devcContributions(bridged, true, 'k', false, hc).mounts, [
    bridgeMount('k'),
    loginEnvMount('/src'),
    hcStateVolumeMount('k'),
  ]);
  assertEquals(devcContributions({}, false, 'k', false, hc).mounts, [
    loginEnvMount('/src'),
  ]);
  assertEquals(devcContributions({}, false, 'k').mounts, undefined);
});

Deno.test('the file is created empty, then rewritten in place (same inode)', async () => {
  await withTemp(async (dir) => {
    const path = `${dir}/projects/k/login-env.sh`;
    await ensureLoginEnvFile(path);
    assertEquals(await Deno.readTextFile(path), '');
    const ino = (await Deno.stat(path)).ino;
    await writeLoginEnvFile(path, "export A='1'\nexport B='22'\n");
    await writeLoginEnvFile(path, "export A='1'\n");
    assertEquals(await Deno.readTextFile(path), "export A='1'\n");
    assertEquals((await Deno.stat(path)).ino, ino);
    // Existing content is kept by ensure.
    await ensureLoginEnvFile(path);
    assertEquals(await Deno.readTextFile(path), "export A='1'\n");
  });
});

Deno.test('ensureMergedConfig makes the file and mounts it, with no source check of it', async () => {
  await withTemp(async (dir) => {
    const project = `${dir}/proj`;
    await Deno.mkdir(`${project}/.devcontainer`, { recursive: true });
    await Deno.writeTextFile(
      `${project}/.devcontainer/devcontainer.json`,
      JSON.stringify({ image: 'x', initializeCommand: 'setup.sh' }),
    );
    const merged = await ensureMergedConfig(project, {
      cacheRoot: `${dir}/cache`,
      templatesDir: `${dir}/cache/no-templates`,
      configDir: `${dir}/config`,
      home: `${dir}/home`,
    });
    const source = merged.path.replace(/devcontainer\.json$/, 'login-env.sh');
    assert((await Deno.stat(source)).isFile);
    const mounts = merged.config.mounts as string[];
    assert(mounts.includes(loginEnvMount(source)), JSON.stringify(mounts));
    assert(mounts.some((m) => m.includes('target=/var/lib/devc/herdr-core')));
    assertEquals(merged.config.initializeCommand, 'setup.sh');
  });
});
