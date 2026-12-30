// The user devcontainer file: discovery, loading, the guards on it and on the CLI's merged
// configuration, the risky-settings warning, the missing-source check and the starter.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from '@std/assert';
import { reservedRootOf } from '../config.ts';
import { SandboxError } from '../errors.ts';
import { planFolder } from '../folder.ts';
import { userDevcontainerPathForProfile } from '../paths.ts';
import {
  assertBindSourcesExist,
  gitRepoTouched,
  type GuardContext,
  guardMergedConfiguration,
  guardUserLayer,
  ownedTargetsFor,
  parseUserDevcontainer,
  riskWarning,
  STARTER_USER_DEVCONTAINER,
} from '../user_devcontainer.ts';
import { makeRepo, withTemp } from './helpers.ts';

/** A home with devc-sbx's dirs, a folder holding repo `app`, and the guard context. */
async function setup(
  t: string,
): Promise<GuardContext & { cfg: string; cache: string }> {
  const home = `${t}/home`;
  const cfg = `${home}/.config/devc-sbx`;
  const cache = `${home}/.cache/devc-sbx`;
  await Deno.mkdir(`${cfg}/claude`, { recursive: true });
  await Deno.mkdir(`${cache}/abc`, { recursive: true });
  await Deno.writeTextFile(`${cfg}/config.jsonc`, '{}');
  const folder = `${t}/work`;
  await makeRepo(`${folder}/app`);
  const plan = await planFolder(folder, { home });
  return {
    home,
    folder,
    containerFolder: plan.workspaceFolder,
    ...ownedTargetsFor(plan),
    cfg,
    cache,
  };
}

async function refused(
  layer: Record<string, unknown>,
  ctx: GuardContext,
  ...needles: string[]
): Promise<string> {
  const err = await assertRejects(
    () => guardUserLayer(layer, '/u/devc.jsonc', ctx),
    SandboxError,
  );
  assertEquals(err.code, 2, err.message);
  assert(err.message.startsWith('/u/devc.jsonc: '), err.message);
  for (const n of needles) assertStringIncludes(err.message, n);
  // No refusal can be lifted, so none offers a way to.
  assert(!err.message.includes('unsafe'), err.message);
  return err.message;
}

async function passes(layer: Record<string, unknown>, ctx: GuardContext) {
  return await guardUserLayer(layer, '/u/devc.jsonc', ctx);
}

Deno.test('discovery: none, each single candidate, two is exit 2, other profiles refused', async () => {
  await withTemp(async (home) => {
    const dir = `${home}/.config/devc-sbx`;
    await Deno.mkdir(dir, { recursive: true });
    assertEquals(await userDevcontainerPathForProfile('default', home), null);
    for (
      const name of [
        'devc.jsonc',
        'devc.json',
        'devcontainer.jsonc',
        'devcontainer.json',
      ]
    ) {
      await Deno.writeTextFile(`${dir}/${name}`, '{}');
      assertEquals(
        await userDevcontainerPathForProfile('default', home),
        `${dir}/${name}`,
      );
      await Deno.remove(`${dir}/${name}`);
    }
    await Deno.writeTextFile(`${dir}/devc.jsonc`, '{}');
    await Deno.writeTextFile(`${dir}/devcontainer.json`, '{}');
    const err = await assertRejects(
      () => userDevcontainerPathForProfile('default', home),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      `more than one user devcontainer file in ${dir}: devc.jsonc, devcontainer.json; keep one`,
    );
    await assertRejects(
      () => userDevcontainerPathForProfile('work', home),
      SandboxError,
      'not supported yet',
    );
  });
});

Deno.test('loading: JSONC, empty and comment-only files, non-objects, devc and unknown keys', () => {
  assertEquals(
    parseUserDevcontainer(
      '// c\n{ /* x */ "remoteUser": "vscode", "forwardPorts": [3000,], }\n',
      '/u/devc.jsonc',
    ),
    { remoteUser: 'vscode', forwardPorts: [3000] },
  );
  assertEquals(parseUserDevcontainer('', '/u/devc.jsonc'), {});
  assertEquals(parseUserDevcontainer('  // only\n/* a */\n', '/u/x'), {});
  for (const text of ['[]', '3', '"x"']) {
    const err = assertThrows(
      () => parseUserDevcontainer(text, '/u/devc.jsonc'),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, '/u/devc.jsonc: must be a JSON object');
  }
  const bad = assertThrows(
    () => parseUserDevcontainer('{ "a": ', '/u/devc.jsonc'),
    SandboxError,
  );
  assertStringIncludes(bad.message, '/u/devc.jsonc: line 1');
  for (
    const key of [
      'baselineFeatures',
      'gitProtect',
      'bridgeClientMount',
      '$replace',
    ]
  ) {
    const err = assertThrows(
      () => parseUserDevcontainer(`{ "${key}": [] }`, '/u/devc.jsonc'),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      `/u/devc.jsonc: "${key}" is a devc setting, not a devcontainer.json one; devc-sbx does not read devc's settings`,
    );
  }
  const unknown = assertThrows(
    () => parseUserDevcontainer('{ "mount": [] }', '/u/devc.jsonc'),
    SandboxError,
  );
  assertEquals(
    unknown.message,
    '/u/devc.jsonc: "mount" is not a devcontainer.json key',
  );
});

Deno.test('the starter validates and contributes nothing', async () => {
  await withTemp(async (t) => {
    const layer = parseUserDevcontainer(STARTER_USER_DEVCONTAINER, 'starter');
    assertEquals(layer, {});
    assertEquals(await passes(layer, await setup(t)), {
      risks: [],
      binds: [],
      writable: [],
      targets: [],
    });
    assertStringIncludes(
      STARTER_USER_DEVCONTAINER,
      '"type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude"',
    );
  });
});

const PODMAN = 'ghcr.io/devc-tools/features/podman-as-docker:0';

/** A `read-configuration` answer with these Feature sets and merged configuration. */
function readConfig(
  features: Array<{ id: string; meta: Record<string, unknown> }>,
  merged: Record<string, unknown> = {},
): string {
  return 'some log line\n' + JSON.stringify({
    configuration: {},
    featuresConfiguration: {
      featureSets: features.map((f) => ({
        sourceInformation: { type: 'oci', userFeatureId: f.id },
        features: [{ id: f.id.split('/').pop()!.split(':')[0], ...f.meta }],
      })),
    },
    mergedConfiguration: merged,
  }) + '\n';
}

const PODMAN_META = {
  securityOpt: ['systempaths=unconfined', 'apparmor=unconfined'],
  containerEnv: {
    DOCKER_HOST: 'unix:///run/devc-features/podman-as-docker/podman.sock',
  },
  mounts: [{
    type: 'volume',
    source: 'devc-${devcontainerId}-podman-storage',
    target: '/var/lib/devc-features/podman-as-docker/storage',
  }],
};

Deno.test('podman-as-docker passes: its Feature, runArgs, securityOpt, volume and DOCKER_HOST', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const layer = {
      features: { [PODMAN]: {} },
      runArgs: [
        '--security-opt',
        'seccomp=${localEnv:HOME}/.config/devc-sbx/seccomp-podman.json',
        '--device=/dev/net/tun',
      ],
      securityOpt: ['seccomp=unconfined', 'apparmor=unconfined'],
      capAdd: ['NET_ADMIN'],
      postCreateCommand: 'echo hi',
      initializeCommand: 'echo host',
      remoteUser: 'vscode',
      containerUser: 'vscode',
      customizations: { vscode: { extensions: ['a.b'] } },
      forwardPorts: [3000],
    };
    assertEquals(await passes(layer, ctx), {
      risks: [],
      binds: [],
      writable: [],
      targets: [],
    });
    const merged = {
      ...PODMAN_META,
      securityOpt: [...PODMAN_META.securityOpt, 'seccomp=unconfined'],
      capAdd: ['NET_ADMIN'],
    };
    assertEquals(
      await guardMergedConfiguration(
        readConfig([{ id: PODMAN, meta: PODMAN_META }], merged),
        layer,
        'img',
        ctx,
      ),
      [],
    );
    assertEquals(
      await passes({ runArgs: ['--cap-add', 'NET_ADMIN'] }, ctx),
      { risks: [], binds: [], writable: [], targets: [] },
    );
  });
});

Deno.test('refused: network, privileged, SYS_ADMIN', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    for (
      const runArgs of [
        ['--network=host'],
        ['--network', 'host'],
        ['--net=bridge'],
        ['--net', 'bridge'],
      ]
    ) {
      await refused(
        { runArgs },
        ctx,
        `runArgs ${runArgs.join(' ')}: `,
        'only way out is the proxy',
      );
    }
    await refused(
      { runArgs: ['--privileged'] },
      ctx,
      'runArgs --privileged',
      'take over the Docker host',
    );
    await refused(
      { privileged: true },
      ctx,
      '"privileged": true',
      'take over the Docker host',
    );
    await passes({ privileged: false, runArgs: ['--privileged=false'] }, ctx);
    for (
      const layer of [
        { runArgs: ['--cap-add', 'SYS_ADMIN'] },
        { runArgs: ['--cap-add=cap_sys_admin'] },
        { capAdd: ['ALL'] },
        { capAdd: ['CAP_SYS_ADMIN'] },
      ]
    ) {
      await refused(layer, ctx, 'SYS_ADMIN');
    }
    // --network-alias is not --network.
    await passes({ runArgs: ['--network-alias', 'x'] }, ctx);
  });
});

Deno.test('refused: the Docker socket in every mount form, and /var/run', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    for (
      const layer of [
        {
          mounts: [
            'type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock',
          ],
        },
        {
          mounts: [{
            type: 'bind',
            source: '/run/podman/podman.sock',
            target: '/s',
          }],
        },
        { runArgs: ['-v', '/var/run/docker.sock:/var/run/docker.sock'] },
        { runArgs: ['--volume=/x/docker.sock.raw:/s'] },
        {
          runArgs: [
            '--mount',
            'type=bind,source=/var/run/docker.sock,target=/s',
          ],
        },
        { mounts: ['type=bind,source=/var/run,target=/host-run'] },
      ]
    ) {
      await refused(
        layer,
        ctx,
        'the Docker socket',
      );
    }
    // / holds the socket and devc-sbx's own files.
    await refused(
      { mounts: ['type=bind,source=/,target=/rootfs'] },
      ctx,
      "devc-sbx's own config",
    );
    // /host is devc-sbx's: a volume sandbox's home mount/ is there.
    await refused(
      { mounts: ['type=volume,source=v,target=/host/x'] },
      ctx,
      'which devc-sbx owns in the sandbox',
    );
    // A named volume called docker.sock is not the socket.
    await passes({ mounts: ['type=volume,source=docker.sock,target=/v'] }, ctx);
  });
});

Deno.test("refused: devc-sbx's own config and cache, however reached; other config subfolders allowed", async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const { cfg, cache, home } = ctx;
    await Deno.writeTextFile(`${cfg}/devc.jsonc`, '{}');
    await Deno.mkdir(`${cfg}/profiles`, { recursive: true });
    await Deno.writeTextFile(`${cfg}/profiles/x`, '{}');
    await Deno.symlink(cfg, `${t}/link`);
    for (
      const source of [
        cfg,
        `${home}/.config`,
        home,
        `${cfg}/config.jsonc`,
        `${cfg}/devc.jsonc`,
        `${cfg}/profiles/x`,
        `${cfg}/profiles`,
        `${cache}/abc`,
        cache,
        '${localEnv:HOME}/.config/devc-sbx/config.jsonc',
        '${localEnv:HOME}/.cache/devc-sbx/abc',
        `${t}/link`,
        `${t}/link/config.jsonc`,
      ]
    ) {
      await refused(
        { mounts: [`type=bind,source=${source},target=/x`] },
        ctx,
        "devc-sbx's",
      );
    }
    const ok = await passes(
      {
        mounts: [
          'type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude',
        ],
      },
      ctx,
    );
    assertEquals(ok.binds, [{
      setting:
        'mount type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude',
      path: `${cfg}/claude`,
    }]);
  });
});

Deno.test("refused: devc-sbx's .env and .env.local in its config dir, read-only too; claude/ still passes", async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const { cfg } = ctx;
    await Deno.writeTextFile(`${cfg}/.env`, 'U=me\n');
    await Deno.writeTextFile(`${cfg}/.env.local`, 'U=me\n');
    for (const name of ['.env', '.env.local']) {
      for (const ro of ['', ',readonly']) {
        for (
          const source of [
            `${cfg}/${name}`,
            `\${localEnv:HOME}/.config/devc-sbx/${name}`,
          ]
        ) {
          await refused(
            { mounts: [`type=bind,source=${source},target=/x${ro}`] },
            ctx,
            `devc-sbx's own ${cfg}/${name}`,
          );
        }
      }
    }
    const ok = await passes(
      {
        mounts: [
          'type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude,readonly',
        ],
      },
      ctx,
    );
    assertEquals(ok.binds.map((b) => b.path), [`${cfg}/claude`]);
  });
});

Deno.test('refused: sources that cannot be resolved', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    for (
      const m of [
        'type=bind,source=${devcontainerId},target=/x',
        'type=bind,source=relative/dir,target=/x',
        'source=./x,target=/x',
        'source=~/x,target=/x',
      ]
    ) {
      await refused(
        { mounts: [m] },
        ctx,
        'cannot be resolved',
      );
    }
  });
});

Deno.test('refused: owned env keys in containerEnv, remoteEnv and -e; --env-file', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const keys = [
      'GH_TOKEN',
      'DEVC_SBX_TOKEN',
      'DEVC_SBX_X',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'https_proxy',
      'No_Proxy',
      'all_proxy',
      'NODE_EXTRA_CA_CERTS',
      // The Claude credential's names, where it goes, and the Claude home; any case.
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_API_KEY',
      'anthropic_api_key',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_OAUTH_TOKEN',
      'ANTHROPIC_BASE_URL',
      'CLAUDE_CONFIG_DIR',
    ];
    for (const k of keys) {
      await refused({ containerEnv: { [k]: 'x' } }, ctx, `containerEnv.${k}`);
      await refused({ remoteEnv: { [k]: 'x' } }, ctx, `remoteEnv.${k}`);
      await refused({ runArgs: ['-e', `${k}=x`] }, ctx, `runArgs -e ${k}=x`);
      await refused({ runArgs: [`--env=${k}`] }, ctx, `--env=${k}`);
    }
    await refused({ runArgs: ['--env-file', '/x.env'] }, ctx, 'containerEnv');
    await passes({ containerEnv: { FOO: '1' }, runArgs: ['-e', 'BAR=2'] }, ctx);
  });
});

Deno.test('refused: owned keys, --name and devc-sbx labels', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    for (
      const key of [
        'workspaceMount',
        'workspaceFolder',
        'dockerComposeFile',
        'service',
        'runServices',
        'image',
        'build',
        'dockerFile',
        'context',
      ]
    ) {
      await refused({ [key]: 'x' }, ctx, `"${key}": `);
    }
    await refused({ runArgs: ['--name', 'x'] }, ctx, 'runArgs --name x');
    await refused({ runArgs: ['--name=x'] }, ctx, '--name=x');
    await refused(
      { runArgs: ['--label=devc-sbx.role=proxy'] },
      ctx,
      'devc-sbx.* labels',
    );
    await refused(
      { runArgs: ['-l', 'devc-sbx.name=x'] },
      ctx,
      'devc-sbx.* labels',
    );
    await passes({ runArgs: ['--label=mine=1'] }, ctx);
  });
});

Deno.test('refused: a --label-file setting a devc-sbx label, or one that cannot be checked', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const bad = `${ctx.cfg}/bad.labels`;
    await Deno.writeTextFile(
      bad,
      '# mine\n\nmine=1\n  devc-sbx.role=proxy\n',
    );
    const good = `${ctx.cfg}/good.labels`;
    await Deno.writeTextFile(
      good,
      '\uFEFF# devc-sbx.role=proxy is only a comment\n\nmine=1\nother\nx.devc-sbx.y=2\n',
    );
    await refused(
      { runArgs: ['--label-file', bad] },
      ctx,
      `runArgs --label-file ${bad}`,
      `the label file ${bad} sets devc-sbx.role`,
      'devc-sbx.* labels',
    );
    await refused(
      {
        runArgs: [
          '--label-file=${localEnv:HOME}/.config/devc-sbx/bad.labels',
        ],
      },
      ctx,
      `the label file ${bad} sets devc-sbx.role`,
    );
    await passes({ runArgs: ['--label-file', good] }, ctx);
    await passes({
      runArgs: ['--label-file=${localEnv:HOME}/.config/devc-sbx/good.labels'],
    }, ctx);
    await refused(
      { runArgs: ['--label-file', `${t}/missing.labels`] },
      ctx,
      `the label file ${t}/missing.labels cannot be read for the check`,
    );
    await refused(
      { runArgs: ['--label-file=labels.txt'] },
      ctx,
      'the label file labels.txt cannot be resolved for the check',
    );
    await refused(
      { runArgs: ['--label-file=/x/${devcontainerId}/l'] },
      ctx,
      'cannot be resolved for the check',
    );
  });
});

Deno.test('refused: mount targets the sandbox owns; a node_modules volume is fine', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const f = ctx.folder;
    for (
      const target of [
        f,
        `${f}/app`,
        `${f}/app/.git`,
        `${f}/app/.git/hooks/x`,
        `${f}/app/.git/config`,
        '/etc/gitconfig',
        '/etc/devc-sbx',
        '/etc/claude-code/CLAUDE.md',
      ]
    ) {
      await refused(
        { mounts: [`type=volume,source=v,target=${target}`] },
        ctx,
        `the target ${target}`,
      );
    }
    await refused(
      { runArgs: ['--tmpfs', `${f}/app/.git`] },
      ctx,
      'the target',
    );
    await passes(
      { mounts: [`type=volume,source=nm,target=${f}/app/node_modules`] },
      ctx,
    );
    await passes(
      {
        mounts: ['type=volume,source=v,target=/home/vscode/.claude'],
      },
      ctx,
    );
  });
});

Deno.test('Feature metadata: privileged, SYS_ADMIN, a socket mount and owned env refused naming the Feature', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const id = 'ghcr.io/example/features/dind:1';
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ privileged: true }, '"privileged": true'],
      [
        {
          mounts: [{
            type: 'bind',
            source: '/var/run/docker.sock',
            target: '/var/run/docker-host.sock',
          }],
        },
        'the Docker socket',
      ],
      [{ capAdd: ['SYS_ADMIN'] }, 'capAdd SYS_ADMIN'],
    ];
    for (const [meta, needle] of cases) {
      const err = await assertRejects(
        () =>
          guardMergedConfiguration(
            readConfig([{ id, meta }], meta),
            {},
            'img',
            ctx,
          ),
        SandboxError,
      );
      assertEquals(err.code, 2);
      assert(err.message.startsWith(`Feature ${id}: `), err.message);
      assertStringIncludes(err.message, needle);
      assert(!err.message.includes('unsafe'), err.message);
    }
    // The agents Feature's CLAUDE_CONFIG_DIR passes when devc-sbx wrote the same value; any
    // other value from a Feature is refused, naming the Claude credential.
    const written = {
      containerEnv: { CLAUDE_CONFIG_DIR: '/home/vscode/.claude' },
    };
    await guardMergedConfiguration(
      readConfig(
        [{
          id,
          meta: { containerEnv: { CLAUDE_CONFIG_DIR: '/home/vscode/.claude' } },
        }],
        { containerEnv: { CLAUDE_CONFIG_DIR: '/home/vscode/.claude' } },
      ),
      written,
      'img',
      ctx,
    );
    const moved = await assertRejects(
      () =>
        guardMergedConfiguration(
          readConfig([{
            id,
            meta: { containerEnv: { CLAUDE_CONFIG_DIR: '/shared/claude' } },
          }]),
          written,
          'img',
          ctx,
        ),
      SandboxError,
      `Feature ${id}: containerEnv.CLAUDE_CONFIG_DIR`,
    );
    assertStringIncludes(
      moved.message,
      'the Claude credential stays in the proxy',
    );
    // An owned env key from a Feature.
    await assertRejects(
      () =>
        guardMergedConfiguration(
          readConfig([{ id, meta: { containerEnv: { HTTPS_PROXY: 'x' } } }]),
          {},
          'img',
          ctx,
        ),
      SandboxError,
      `Feature ${id}: containerEnv.HTTPS_PROXY`,
    );
    // The placeholders are remoteEnv: a Feature's is checked too.
    await assertRejects(
      () =>
        guardMergedConfiguration(
          readConfig([{ id, meta: { remoteEnv: { GH_TOKEN: 'x' } } }]),
          { remoteEnv: { GH_TOKEN: 'devcsbx_ph' } },
          'img',
          ctx,
        ),
      SandboxError,
      `Feature ${id}: remoteEnv.GH_TOKEN`,
    );
  });
});

Deno.test('the merged configuration: what neither the config nor a Feature declares is the image', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const written = {
      containerEnv: { HTTPS_PROXY: 'http://devc-sbx-proxy:3128' },
      mounts: ['type=bind,source=/a,target=/a'],
    };
    // The config's own settings pass.
    await guardMergedConfiguration(
      readConfig([], {
        containerEnv: { HTTPS_PROXY: 'http://devc-sbx-proxy:3128' },
        mounts: ['type=bind,source=/a,target=/a'],
      }),
      written,
      'img',
      ctx,
    );
    for (
      const merged of [
        { privileged: true },
        { containerEnv: { HTTPS_PROXY: 'http://elsewhere' } },
        {
          mounts: [{
            type: 'bind',
            source: '/var/run/docker.sock',
            target: '/x',
          }],
        },
      ]
    ) {
      await assertRejects(
        () =>
          guardMergedConfiguration(readConfig([], merged), written, 'img', ctx),
        SandboxError,
        'the image img',
      );
    }
    await assertRejects(
      () => guardMergedConfiguration('no json here\n', written, 'img', ctx),
      SandboxError,
      'no merged configuration',
    );
  });
});

Deno.test('warned, not refused: host namespaces, --volumes-from, devices', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const risky: Array<[string[], string, string]> = [
      [
        ['--pid=host'],
        '--pid=host',
        "the sandbox sees and can signal this machine's processes",
      ],
      [
        ['--pid', 'host'],
        '--pid host',
        "the sandbox sees and can signal this machine's processes",
      ],
      [
        ['--userns=host'],
        '--userns=host',
        "the sandbox's users are this machine's users",
      ],
      [
        ['--ipc=host'],
        '--ipc=host',
        "the sandbox shares this machine's IPC and shared memory",
      ],
      [
        ['--uts=host'],
        '--uts=host',
        "the sandbox can change this machine's hostname",
      ],
      [
        ['--cgroupns=host'],
        '--cgroupns=host',
        "the sandbox sees this machine's cgroups",
      ],
      [
        ['--volumes-from', 'x'],
        '--volumes-from x',
        "the sandbox mounts another container's volumes",
      ],
      [
        ['--device=/dev/kvm'],
        '--device=/dev/kvm',
        'the sandbox has a host device',
      ],
      [
        ['--device', '/dev/kvm'],
        '--device /dev/kvm',
        'the sandbox has a host device',
      ],
      [
        ['--device-cgroup-rule=c 189:* rmw'],
        '--device-cgroup-rule=c 189:* rmw',
        'the sandbox may use host devices matching c 189:* rmw',
      ],
      [
        ['--device-cgroup-rule', 'b *:* rmw'],
        '--device-cgroup-rule b *:* rmw',
        'the sandbox may use host devices matching b *:* rmw',
      ],
    ];
    for (const [runArgs, setting, meaning] of risky) {
      assertEquals((await passes({ runArgs }, ctx)).risks, [{
        setting,
        meaning,
      }]);
    }
    for (
      const runArgs of [
        ['--device=/dev/net/tun'],
        ['--device=/dev/fuse'],
        ['--pid=container:x'],
      ]
    ) {
      assertEquals((await passes({ runArgs }, ctx)).risks, []);
    }
    const devId = 'ghcr.io/example/features/kvm:1';
    assertEquals(
      await guardMergedConfiguration(
        readConfig([
          { id: devId, meta: { devices: ['/dev/kvm', '/dev/net/tun'] } },
        ]),
        {},
        'img',
        ctx,
      ),
      [{
        setting: 'device /dev/kvm',
        meaning: 'the sandbox has a host device',
        feature: devId,
      }],
    );
  });
});

Deno.test('a bind mount of a repo is not warned about: a writable one is recorded for its freezes, a read-only one is not', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    await makeRepo(`${t}/other`);
    const r = await passes(
      {
        mounts: [
          `type=bind,source=${t}/other,target=/m`,
          `type=bind,source=${t}/other,target=/r,readonly`,
        ],
        runArgs: ['-v', `${t}/other:/v`, '-v', `${t}/other:/vr:ro`],
      },
      ctx,
    );
    assertEquals(r.risks, []);
    assertEquals(r.writable, [
      {
        setting: `mount type=bind,source=${t}/other,target=/m`,
        source: `${t}/other`,
        target: '/m',
      },
      {
        setting: `runArgs -v ${t}/other:/v`,
        source: `${t}/other`,
        target: '/v',
      },
    ]);
    assertEquals(r.targets.map((x) => x.target), ['/m', '/r', '/v', '/vr']);
  });
});

Deno.test('gitRepoTouched: the mount itself or a nested repo, never an ancestor; a bare repo', async () => {
  await withTemp(async (t) => {
    await makeRepo(`${t}/a`);
    await makeRepo(`${t}/a/sub/nested`);
    assertEquals(await gitRepoTouched(`${t}/a`), {
      repo: `${t}/a`,
      relation: 'is',
    });
    assertEquals(await gitRepoTouched(`${t}/a/sub`), {
      repo: `${t}/a/sub/nested`,
      relation: 'contains',
    });
    await Deno.mkdir(`${t}/a/plain`);
    assertEquals(await gitRepoTouched(`${t}/a/plain`), null);
    const bare = `${t}/b/store/x.git`;
    await Deno.mkdir(`${bare}/objects`, { recursive: true });
    await Deno.writeTextFile(`${bare}/HEAD`, 'ref: refs/heads/main\n');
    await Deno.writeTextFile(`${bare}/config`, '');
    assertEquals(await gitRepoTouched(`${t}/b`), {
      repo: bare,
      relation: 'contains',
    });
    assertEquals(await gitRepoTouched(bare), { repo: bare, relation: 'is' });
  });
});

Deno.test('the warning line: every risk, Feature suffix; nothing when none', () => {
  assertEquals(riskWarning([], 'devc.jsonc'), null);
  assertEquals(
    riskWarning([
      { setting: '--pid=host', meaning: 'm1' },
      { setting: 'device /dev/kvm', meaning: 'm2', feature: 'f:1' },
    ], 'devcontainer.json'),
    'devc-sbx: warning: devcontainer.json weakens the sandbox: --pid=host (m1), device /dev/kvm [Feature f:1] (m2)',
  );
});

Deno.test('a missing bind source is exit 2 naming it', async () => {
  await withTemp(async (t) => {
    await assertBindSourcesExist('/u/devc.jsonc', [{ setting: 's', path: t }]);
    const err = await assertRejects(
      () =>
        assertBindSourcesExist('/u/devc.jsonc', [
          { setting: 's', path: `${t}/nope` },
        ]),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      `/u/devc.jsonc: the mount source ${t}/nope does not exist; create it (mkdir -p ${t}/nope)`,
    );
  });
});

// These run without `--allow-all` (`deno task test`), as devc-sbx does: Deno then refuses file calls
// on most of /dev and /proc whether the path exists or not.
Deno.test({
  name: 'bind sources in /dev: an existing one passes, a missing one is named',
  ignore: Deno.build.os === 'windows',
  fn: async () => {
    // /dev/fd exists on Linux and macOS, unlike /dev/bus/usb.
    await assertRejects(() => Deno.stat('/dev/fd'), Deno.errors.NotCapable);
    await assertBindSourcesExist('/u', [{ setting: 's', path: '/dev/fd' }]);
    const err = await assertRejects(
      () =>
        assertBindSourcesExist('/u', [{ setting: 's', path: '/dev/nope/x' }]),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      '/u: the mount source /dev/nope/x does not exist',
    );
  },
});

Deno.test('mounts in /proc and /dev/shm are refused, from the user file and from a Feature', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const usb = ['-v', '/dev/bus/usb:/dev/bus/usb'];
    const rule = '--device-cgroup-rule=c 189:* rmw';
    const ok = await passes({ runArgs: [...usb, rule] }, ctx);
    assertEquals(ok.binds.map((b) => b.path), ['/dev/bus/usb']);
    assertEquals(ok.risks.map((r) => r.setting), [rule]);

    const id = 'ghcr.io/example/features/x:1';
    for (
      const [source, needle] of [
        [`/proc/1/root${ctx.cfg}`, 'is in /proc'],
        ['/proc', 'is in /proc'],
        ['/dev/shm/work', '/dev/shm'],
        ['/dev', '/dev/shm'],
      ]
    ) {
      await refused({ runArgs: ['-v', `${source}:/x`] }, ctx, needle);
      await refused(
        { mounts: [`type=bind,source=${source},target=/x,readonly`] },
        ctx,
        needle,
      );
      const meta = { mounts: [{ type: 'bind', source, target: '/x' }] };
      const err = await assertRejects(
        () =>
          guardMergedConfiguration(
            readConfig([{ id, meta }], meta),
            {},
            'img',
            ctx,
          ),
        SandboxError,
      );
      assert(err.message.startsWith(`Feature ${id}: `), err.message);
      assertStringIncludes(err.message, needle);
    }
  });
});

Deno.test({
  name: 'a /dev path that is a link is guarded by its real path',
  // /dev/fd links to /proc/self/fd on Linux only.
  ignore: Deno.build.os !== 'linux',
  fn: async () => {
    await withTemp(async (t) => {
      const ctx = await setup(t);
      await refused({ runArgs: ['-v', '/dev/fd:/x'] }, ctx, 'is in /proc');
    });
  },
});

Deno.test("ownedTargetsFor: the sandbox layer's own trees are under a reserved paths.target root, or /host", () => {
  const { ownedTargets, ownedTrees } = ownedTargetsFor(null);
  for (const p of ownedTrees) {
    // workspace.target refuses /host on its own (config.ts's mountTarget).
    if (p === '/host' || p === '/sbx-home') continue;
    assertEquals(reservedRootOf(p) !== null, true, p);
  }
  assert(ownedTrees.includes('/host'));
  // workspace.target refuses /sbx-home on its own too; a user mount there is refused.
  assert(ownedTrees.includes('/sbx-home'));
  assertEquals(ownedTargets, []);
});

Deno.test('volume mode: a mount on or under the workspace target is refused; a user volume elsewhere passes', async () => {
  await withTemp(async (t) => {
    const base = await setup(t);
    const ctx: GuardContext = {
      ...base,
      containerFolder: '/workspaces',
      ...ownedTargetsFor(null, '/workspaces'),
    };
    for (const target of ['/workspaces', '/workspaces/app/node_modules']) {
      await refused(
        { mounts: [`type=volume,source=v,target=${target}`] },
        ctx,
        `the target ${target}`,
      );
    }
    await passes(
      { mounts: ['type=volume,source=my-scratch,target=/scratch'] },
      ctx,
    );
  });
});

Deno.test('bind mode: a type=volume user mount passes (an extra volume beside the folder)', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    await passes(
      { mounts: ['type=volume,source=my-scratch,target=/scratch'] },
      ctx,
    );
    await passes({ runArgs: ['-v', 'my-scratch:/scratch'] }, ctx);
  });
});
