import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { loginEnvText } from '@devc-tools/core/login_env.ts';
import { validateConfig } from '../config.ts';
import { planFolder } from '../folder.ts';
import {
  ACLI_STEP,
  agentNoteText,
  AGENTS_FEATURE,
  buildDevcontainerConfig,
  dockerfileText,
  featuresFor,
  GCLOUD_STEP,
  GH_FEATURE,
  gitconfigText,
  hostWorkspace,
  NODE_FEATURE,
  type SandboxSpec,
  volumeWorkspace,
} from '../sandbox_config.ts';
import { makeRepo, withTemp } from './helpers.ts';

const PLACEHOLDER = 'devcsbx_' + 'A'.repeat(40);

async function spec(f: string, raw: unknown = {}): Promise<SandboxSpec> {
  return {
    config: validateConfig(raw),
    workspace: hostWorkspace(
      await planFolder(f, { home: '/nonexistent-home' }),
    ),
    placeholder: PLACEHOLDER,
    network: 'devc-sbx-abc-int',
    containerName: 'devc-sbx-abc-sandbox',
    hostname: 'abc',
    labels: { 'devc-sbx.folder': f, 'devc-sbx.profile': 'default' },
    caCertPath: '/h/.cache/devc-sbx/abc/ca.crt',
    gitconfigPath: '/h/.cache/devc-sbx/abc/gitconfig',
    agentNotePath: '/h/.cache/devc-sbx/abc/agent-note.md',
    loginEnvPath: '/h/.cache/devc-sbx/abc/login-env.sh',
    servicePlaceholdersPath: '/h/.cache/devc-sbx/abc/services',
    policyTextPath: '/h/.cache/devc-sbx/abc/policy.txt',
    serviceDetailsPath: '/h/.cache/devc-sbx/abc/service-details',
    herdrVolume: 'devc-sbx-abc-herdr-core',
  };
}

Deno.test('the merged config: env, mounts, network; no secrets in the sandbox', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const c = buildDevcontainerConfig(await spec(f));
    assertEquals(c.workspaceFolder, f);
    // Read-write although the folder is not a repo: agents add repos and worktrees at the top.
    assertEquals(c.workspaceMount, `type=bind,source=${f},target=${f}`);
    assertEquals(c.build, { dockerfile: 'Dockerfile', context: '.' });
    assertEquals(c.containerEnv, {
      HTTPS_PROXY: 'http://devc-sbx-proxy:3128',
      HTTP_PROXY: 'http://devc-sbx-proxy:3128',
      https_proxy: 'http://devc-sbx-proxy:3128',
      http_proxy: 'http://devc-sbx-proxy:3128',
      NO_PROXY: 'localhost,127.0.0.1',
      no_proxy: 'localhost,127.0.0.1',
      NODE_EXTRA_CA_CERTS: '/etc/devc-sbx/ca.crt',
      // The agents Feature's value, owned: no Claude placeholder without services.claude.
      CLAUDE_CONFIG_DIR: '/home/vscode/.claude',
    });
    // The placeholders: remoteEnv, never written into the image (containerEnv becomes ENV lines).
    assertEquals(c.remoteEnv, {
      GH_TOKEN: PLACEHOLDER,
      DEVC_SBX_TOKEN: PLACEHOLDER,
    });
    const env = c.containerEnv as Record<string, string>;
    // SSL_CERT_FILE would replace the trust store and break tunneled hosts.
    assertEquals('SSL_CERT_FILE' in env, false);
    assertEquals(c.runArgs, [
      '--network=devc-sbx-abc-int',
      '--name=devc-sbx-abc-sandbox',
      '--hostname=abc',
      `--label=devc-sbx.folder=${f}`,
      '--label=devc-sbx.profile=default',
    ]);
    assertEquals(c.name, 'devc-sbx abc');
    const mounts = c.mounts as string[];
    assertEquals(
      mounts.includes(`type=bind,source=${f}/a,target=${f}/a`),
      true,
    );
    assertEquals(mounts.some((m) => m.includes('clones')), false);
    assertEquals(
      mounts.includes(
        'type=bind,source=/h/.cache/devc-sbx/abc/ca.crt,target=/etc/devc-sbx/ca.crt,readonly',
      ),
      true,
    );
    assertEquals(
      mounts.includes(
        'type=bind,source=/h/.cache/devc-sbx/abc/gitconfig,target=/etc/gitconfig,readonly',
      ),
      true,
    );
    // What the sandbox may do, read-only.
    assertEquals(
      mounts.includes(
        'type=bind,source=/h/.cache/devc-sbx/abc/policy.txt,target=/etc/devc-sbx/policy.txt,readonly',
      ),
      true,
    );
    // How to call each service, read-only, as a directory (files change without a rebuild).
    assertEquals(
      mounts.includes(
        'type=bind,source=/h/.cache/devc-sbx/abc/service-details,target=/etc/devc-sbx/services,readonly',
      ),
      true,
    );
    for (const m of mounts) {
      assertEquals(m.includes('secrets'), false, m);
      assertEquals(m.includes('policy.json'), false, m);
    }
    assertEquals(JSON.stringify(c).includes('initializeCommand'), false);
  });
});

Deno.test("the folder's own .devcontainer/ is never read", async () => {
  await withTemp(async (f) => {
    await makeRepo(f);
    await Deno.mkdir(`${f}/.devcontainer`);
    await Deno.writeTextFile(
      `${f}/.devcontainer/devcontainer.json`,
      JSON.stringify({
        initializeCommand: 'touch /tmp/pwned',
        mounts: ['type=bind,source=/,target=/host'],
        runArgs: ['--privileged'],
        image: 'evil',
      }),
    );
    const text = JSON.stringify(buildDevcontainerConfig(await spec(f)));
    for (const s of ['pwned', '/host', 'privileged', 'evil']) {
      assertEquals(text.includes(s), false, s);
    }
  });
});

Deno.test('Features follow agents; nothing for Herdr', () => {
  assertEquals(featuresFor(validateConfig({})), {
    [GH_FEATURE]: {},
    [AGENTS_FEATURE]: {
      installClaudeCli: true,
      installCopilotCli: false,
      installPiCli: false,
      installOpencodeCli: false,
    },
  });
  const withPi = featuresFor(validateConfig({ agents: ['pi'] }));
  assertEquals(Object.keys(withPi), [GH_FEATURE, NODE_FEATURE, AGENTS_FEATURE]);
  assertEquals(featuresFor(validateConfig({ agents: [] })), {
    [GH_FEATURE]: {},
  });
});

Deno.test('the Claude note is mounted only when claude is an agent', async () => {
  await withTemp(async (f) => {
    const note = (raw: unknown) =>
      buildDevcontainerConfig({ ...(raw as SandboxSpec) }).mounts as string[];
    const s = await spec(f);
    assertEquals(note(s).some((m) => m.includes('CLAUDE.md')), true);
    const s2 = await spec(f, { agents: ['copilot'] });
    assertEquals(note(s2).some((m) => m.includes('CLAUDE.md')), false);
  });
});

Deno.test('the Dockerfile trusts the CA at build time; volume mode opens the target', () => {
  const text = dockerfileText('ubuntu:24.04');
  assertStringIncludes(text, 'FROM ubuntu:24.04\n');
  assertStringIncludes(
    text,
    'COPY ca.crt /usr/local/share/ca-certificates/devc-sbx-proxy.crt',
  );
  assertStringIncludes(text, 'update-ca-certificates');
  assertEquals(text.includes('mkdir -p'), false);
  assertEquals(text.includes('1777'), false);
  const vol = dockerfileText('ubuntu:24.04', '/workspaces');
  assertStringIncludes(
    vol,
    'exit 1; fi \\\n && mkdir -p /workspaces && chmod 1777 /workspaces \\\n',
  );
});

Deno.test('volume mode: the workspace volume at the target, no folder mounts', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const c = buildDevcontainerConfig({
      ...(await spec(f)),
      workspace: volumeWorkspace(
        'devc-sbx-abc-workspace',
        '/workspaces',
      ),
    });
    assertEquals(
      c.workspaceMount,
      'type=volume,source=devc-sbx-abc-workspace,target=/workspaces',
    );
    assertEquals(c.workspaceFolder, '/workspaces');
    const text = JSON.stringify(c);
    // Nothing of the folder is mounted; it only names the sandbox.
    for (const m of c.mounts as string[]) {
      assertEquals(m.includes(f), false, m);
    }
    assertEquals(text.includes('clones'), false);
    assertEquals(text.includes('DEVC_SBX_CLONES'), false);
  });
});

async function gitConfigGet(file: string, ...args: string[]): Promise<string> {
  const out = await new Deno.Command('git', {
    args: ['config', '--file', file, ...args],
    stdout: 'piped',
  }).output();
  return new TextDecoder().decode(out.stdout).replace(/\n$/, '');
}

Deno.test('the gitconfig parses: credential helper, SSH rewrites, safe.directory, identity', async () => {
  await withTemp(async (t) => {
    const file = `${t}/gitconfig`;
    await Deno.writeTextFile(
      file,
      gitconfigText({ name: 'A "Q" B\\', email: 'a@b.c' }),
    );
    assertEquals(await gitConfigGet(file, '--get', 'user.name'), 'A "Q" B\\');
    assertEquals(await gitConfigGet(file, '--get', 'user.email'), 'a@b.c');
    assertEquals(
      await gitConfigGet(
        file,
        '--get-all',
        'url.https://github.com/.insteadOf',
      ),
      'git@github.com:\nssh://git@github.com/',
    );
    assertEquals(
      await gitConfigGet(file, '--get', 'worktree.useRelativePaths'),
      'true',
    );
    // Bind mounts on Docker Desktop show the host user as owner: no "dubious ownership".
    assertEquals(
      await gitConfigGet(file, '--get-all', 'safe.directory'),
      '*',
    );
    const helpers = (await gitConfigGet(
      file,
      '--get-all',
      'credential.https://github.com.helper',
    )).split('\n');
    assertEquals(helpers[0], '');
    // The helper answers with the placeholder from the environment.
    const helper = helpers[1].slice(1);
    const out = await new Deno.Command('sh', {
      args: ['-c', `${helper} "$@"`, 'sh', 'get'],
      env: { DEVC_SBX_TOKEN: PLACEHOLDER },
      stdout: 'piped',
    }).output();
    assertEquals(
      new TextDecoder().decode(out.stdout),
      `username=x-access-token\npassword=${PLACEHOLDER}\n`,
    );
    const store = await new Deno.Command('sh', {
      args: ['-c', `${helper} "$@"`, 'sh', 'store'],
      stdout: 'piped',
    }).output();
    assertEquals(new TextDecoder().decode(store.stdout), '');

    await Deno.writeTextFile(file, gitconfigText({}));
    assertEquals(await gitConfigGet(file, '--get', 'user.name'), '');

    await Deno.writeTextFile(file, gitconfigText({}, false));
    assertEquals(
      await gitConfigGet(file, '--get', 'worktree.useRelativePaths'),
      '',
    );
  });
});

Deno.test('the agent note points at /etc/devc-sbx/policy.txt, not "refused for now"', () => {
  const bullet =
    '- What this sandbox may do (GitHub repos, pushes, `gh` API groups, other services, websites) is\n' +
    "  in `/etc/devc-sbx/policy.txt`, kept current by the user's devc-sbx. Read it before relying on\n" +
    '  some access, and again after a refusal: the user may have changed the rules since you last\n' +
    '  looked. Use `git clone https://github.com/<owner>/<repo>`, not `gh repo clone`, unless the\n' +
    '  file gives that repo `repo.read`.\n';
  for (const mode of ['host', 'volume'] as const) {
    const note = agentNoteText(mode, '/workspaces');
    assertStringIncludes(note, bullet);
    assertEquals(note.includes('refused for now'), false);
    assertEquals(note.includes('DEVC_SBX_CLONES'), false);
    assertEquals(note.includes('read-only, so new repos'), false);
  }
});

Deno.test("the agent note points at the services' details files, after the policy bullet", () => {
  const bullet =
    '- To call a service directly (curl, fetch, an SDK) rather than through its CLI, first read its\n' +
    '  file in `/etc/devc-sbx/services/` (`policy.txt` lists them). It gives the header form, where the\n' +
    '  placeholder is, the base URL and the exact rules. Only the placeholder is accepted on a\n' +
    "  service's hosts: any other credential is refused.\n";
  for (const mode of ['host', 'volume'] as const) {
    const note = agentNoteText(mode, '/workspaces');
    assertStringIncludes(
      note,
      '  file gives that repo `repo.read`.\n' + bullet,
    );
  }
});

Deno.test('the agent note per workspace mode', () => {
  const bind = agentNoteText('host', '/workspaces');
  assertStringIncludes(
    bind,
    '- The workspace is /workspaces. Clone other repos, add worktrees and create new repos\n  anywhere in it, e.g. `git clone https://github.com/<owner>/<repo> /workspaces/<repo>`.',
  );
  assertStringIncludes(bind, "also in the user's folder on their machine");
  assertStringIncludes(bind, '`.git/config` and `.git/hooks` are read-only');
  assertStringIncludes(bind, 'a repo you clone or create here is not');
  assertEquals(bind.includes('relativeWorktrees'), false);
  const vol = agentNoteText('volume', '/srv/ws');
  assertStringIncludes(
    vol,
    "- The workspace is /srv/ws, a Docker volume: nothing here is on the user's machine.",
  );
  assertStringIncludes(vol, '/srv/ws/<repo>');
  assertStringIncludes(vol, 'Work leaves only by `git push`');
  // The home's mount/ at /host: for handing files over; its repos frozen.
  assertStringIncludes(
    vol,
    "- /host is a folder on the user's machine for handing files to them; work in /srv/ws, not\n  in /host.",
  );
  assertStringIncludes(
    vol,
    'read-only on purpose in the repos that were in /host when\n  the sandbox started; a repo you clone or create in /srv/ws is not.',
  );

  // Relative worktrees: the agent is told why `git worktree add` can fail, and to tell the user.
  const rel = agentNoteText('host', '/workspaces', { relativeWorktrees: true });
  assertStringIncludes(rel, '`git worktree add` fails in such a repo');
  assertStringIncludes(rel, 'Tell the\n  user; do not try to work around it.');
  // A volume sandbox with frozen user mounts names them.
  const volMounts = agentNoteText('volume', '/srv/ws', {
    userMountsFrozen: true,
    relativeWorktrees: true,
  });
  assertStringIncludes(
    volMounts,
    "read-only on purpose in the repos that were in /host, and in the user's own mounts, when",
  );
  assertStringIncludes(volMounts, '`git worktree add` fails');
});

Deno.test('layering: defaults, then the user file, then the sandbox layer', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const claude =
      'type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude';
    const c = buildDevcontainerConfig({
      ...(await spec(f)),
      userLayer: {
        features: { 'ghcr.io/devc-tools/features/podman-as-docker:0': {} },
        postCreateCommand: 'echo user',
        containerEnv: { FOO: '1' },
        runArgs: ['--device=/dev/net/tun'],
        mounts: [claude],
      },
    });
    const features = c.features as Record<string, unknown>;
    assertEquals(
      'ghcr.io/devc-tools/features/podman-as-docker:0' in features,
      true,
    );
    assertEquals(AGENTS_FEATURE in features, true);
    assertEquals(c.postCreateCommand, 'echo user');
    const env = c.containerEnv as Record<string, string>;
    assertEquals(env.FOO, '1');
    assertEquals((c.remoteEnv as Record<string, string>).GH_TOKEN, PLACEHOLDER);
    // The sandbox layer's runArgs come after the user's.
    assertEquals((c.runArgs as string[])[0], '--device=/dev/net/tun');
    assertEquals(
      (c.runArgs as string[]).includes('--network=devc-sbx-abc-int'),
      true,
    );
    const mounts = c.mounts as string[];
    // The user's mount is the only one on ~/.claude (it replaces the agents Feature's volume in
    // the devcontainer CLI); the note is at the managed path, and nothing devc-sbx mounts is at
    // ~/.claude/CLAUDE.md.
    assertEquals(
      mounts.filter((m) => m.includes('target=/home/vscode/.claude')),
      [claude],
    );
    assertEquals(
      mounts.includes(
        'type=bind,source=/h/.cache/devc-sbx/abc/agent-note.md,target=/etc/claude-code/CLAUDE.md,readonly',
      ),
      true,
    );
    assertEquals(
      mounts.some((m) => m.includes('target=/home/vscode/.claude/CLAUDE.md')),
      false,
    );
  });
});

const OAUTH_PH = 'sk-ant-oat01-DEVCSBX_' + 'B'.repeat(40);
const KEY_PH = 'sk-ant-api03-DEVCSBX_' + 'C'.repeat(40);

Deno.test('the Claude placeholder: env names per kind and per agent', async () => {
  await withTemp(async (f) => {
    const claudeEnv = async (agents: string[], ph: string) => {
      const s = await spec(f, {
        agents,
        services: { claude: { credential: { source: { env: 'X' } } } },
      });
      const env = buildDevcontainerConfig({ ...s, claudePlaceholder: ph })
        .remoteEnv as Record<string, string>;
      return Object.fromEntries(
        Object.entries(env).filter(([k]) => /ANTHROPIC|CLAUDE_CODE/.test(k)),
      );
    };
    // A setup token: Claude Code's and pi's own names; opencode reads none.
    assertEquals(await claudeEnv(['claude'], OAUTH_PH), {
      CLAUDE_CODE_OAUTH_TOKEN: OAUTH_PH,
    });
    assertEquals(await claudeEnv(['claude', 'pi', 'opencode'], OAUTH_PH), {
      CLAUDE_CODE_OAUTH_TOKEN: OAUTH_PH,
      ANTHROPIC_OAUTH_TOKEN: OAUTH_PH,
    });
    // An API key: ANTHROPIC_API_KEY, read by all three.
    assertEquals(await claudeEnv(['opencode'], KEY_PH), {
      ANTHROPIC_API_KEY: KEY_PH,
    });
    assertEquals(await claudeEnv(['claude', 'copilot'], KEY_PH), {
      ANTHROPIC_API_KEY: KEY_PH,
    });
  });
});

Deno.test('a custom service: its placeholder in its target.env names; the services dir mounted read-only', async () => {
  await withTemp(async (f) => {
    const ph = 'DEVCSBX_' + 'S'.repeat(40);
    const s = await spec(f, {
      services: {
        sentry: {
          credential: {
            source: { env: 'X' },
            target: { env: ['SENTRY_AUTH_TOKEN', 'SENTRY_TOKEN'] },
          },
          hosts: ['sentry.io'],
        },
        other: {
          credential: { source: { env: 'Y' }, target: {} },
          hosts: ['other.example.com'],
        },
      },
    });
    const c = buildDevcontainerConfig({
      ...s,
      customPlaceholders: { sentry: ph, other: 'DEVCSBX_' + 'O'.repeat(40) },
    });
    const env = c.remoteEnv as Record<string, string>;
    assertEquals(env.SENTRY_AUTH_TOKEN, ph);
    assertEquals(env.SENTRY_TOKEN, ph);
    // No target.env: the placeholder only in its file.
    assertEquals(
      Object.values(env).includes('DEVCSBX_' + 'O'.repeat(40)),
      false,
    );
    assertEquals(env.GH_TOKEN, PLACEHOLDER);
    assertEquals(
      (c.mounts as string[]).includes(
        'type=bind,source=/h/.cache/devc-sbx/abc/services,target=/run/devc-sbx/services,readonly',
      ),
      true,
    );
  });
});

Deno.test('the herdr-core state volume is always mounted', async () => {
  await withTemp(async (f) => {
    const mounts = buildDevcontainerConfig(await spec(f, { agents: [] }))
      .mounts as string[];
    assertEquals(
      mounts.includes(
        'type=volume,source=devc-sbx-abc-herdr-core,target=/home/vscode/.local/state/herdr-core',
      ),
      true,
    );
  });
});

Deno.test('the Dockerfile always makes the herdr-core state directory, after the volume step', () => {
  const step =
    ' \\\n && if [ -d /home/vscode ]; then o=$(stat -c %u:%g /home/vscode); for d in /home/vscode/.local /home/vscode/.local/state /home/vscode/.local/state/herdr-core; do [ -d "$d" ] || { mkdir "$d" && chown "$o" "$d"; }; done; chmod 700 /home/vscode/.local/state/herdr-core; fi \\\n';
  assertStringIncludes(dockerfileText('ubuntu:24.04'), 'exit 1; fi' + step);
  assertStringIncludes(
    dockerfileText('ubuntu:24.04', '/workspaces'),
    'chmod 1777 /workspaces' + step,
  );
});

Deno.test('the login env file is mounted read-only into /etc/profile.d', async () => {
  await withTemp(async (f) => {
    const mounts = buildDevcontainerConfig(await spec(f)).mounts as string[];
    assertEquals(
      mounts.includes(
        'type=bind,source=/h/.cache/devc-sbx/abc/login-env.sh,target=/etc/profile.d/devc-sbx-env.sh,readonly',
      ),
      true,
    );
  });
});

Deno.test('loginEnvText: export lines sh reads back unchanged', async () => {
  const env = {
    HTTPS_PROXY: 'http://devc-sbx-proxy:3128',
    ODD: `it's "$HOME" \`x\` \\ ;`,
    EMPTY: '',
  };
  const text = loginEnvText([], env);
  assertStringIncludes(
    text,
    "\nexport HTTPS_PROXY='http://devc-sbx-proxy:3128'\n",
  );
  const out = await new Deno.Command('sh', {
    args: [
      '-c',
      `. "$0"; printf '%s\\0' "$HTTPS_PROXY" "$ODD" "$EMPTY"`,
      await Deno.makeTempFile({ prefix: 'login-env' }).then(async (p) => {
        await Deno.writeTextFile(p, text);
        return p;
      }),
    ],
    env: { PATH: Deno.env.get('PATH') ?? '' },
    clearEnv: true,
  }).output();
  assertEquals(out.code, 0);
  assertEquals(
    new TextDecoder().decode(out.stdout).split('\0').slice(0, -1),
    [env.HTTPS_PROXY, env.ODD, env.EMPTY],
  );
});

Deno.test('the Dockerfile hooks the login env file into zsh when zsh is installed', () => {
  assertStringIncludes(
    dockerfileText('ubuntu:24.04'),
    `chmod 700 /home/vscode/.local/state/herdr-core; fi \\\n && if command -v zsh >/dev/null 2>&1; then f=/etc/zshenv; [ -d /etc/zsh ] && f=/etc/zsh/zshenv; echo '[ -r /etc/profile.d/devc-sbx-env.sh ] && . /etc/profile.d/devc-sbx-env.sh' >> "$f"; fi\n`,
  );
});

Deno.test('services.jira adds the acli step after the CA step; unset, the Dockerfile is unchanged', () => {
  for (const vol of [null, '/workspaces']) {
    const plain = dockerfileText('ubuntu:24.04', vol);
    assertEquals(dockerfileText('ubuntu:24.04', vol, {}), plain);
    assertEquals(dockerfileText('ubuntu:24.04', vol, { acli: false }), plain);
    const withAcli = dockerfileText('ubuntu:24.04', vol, { acli: true });
    assertEquals(withAcli, plain + ACLI_STEP);
  }
  // The apt route of the capture pass, refused on an image without apt-get.
  assert(ACLI_STEP.startsWith('RUN if ! command -v apt-get'));
  assertStringIncludes(
    ACLI_STEP,
    'echo "devc-sbx: services.jira installs acli with apt-get; the image has none (use a Debian or Ubuntu image)" >&2; exit 1; fi',
  );
  for (
    const part of [
      'apt-get install -y --no-install-recommends ca-certificates curl gnupg',
      'curl -fsSL https://acli.atlassian.com/gpg/public-key.asc | gpg --dearmor -o /etc/apt/keyrings/acli-archive-keyring.gpg',
      'echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/acli-archive-keyring.gpg] https://acli.atlassian.com/linux/deb stable main" > /etc/apt/sources.list.d/acli.list',
      'apt-get install -y --no-install-recommends acli',
      '&& rm -rf /var/lib/apt/lists/*\n',
    ]
  ) {
    assertStringIncludes(ACLI_STEP, part);
  }
});

Deno.test('services.gcloud adds the Google Cloud CLI step after the CA step (and after acli)', () => {
  for (const vol of [null, '/workspaces']) {
    const plain = dockerfileText('ubuntu:24.04', vol);
    assertEquals(
      dockerfileText('ubuntu:24.04', vol, { gcloud: true }),
      plain + GCLOUD_STEP,
    );
    assertEquals(
      dockerfileText('ubuntu:24.04', vol, { acli: true, gcloud: true }),
      plain + ACLI_STEP + GCLOUD_STEP,
    );
  }
  assert(GCLOUD_STEP.startsWith('RUN if ! command -v apt-get'));
  for (
    const part of [
      'echo "devc-sbx: services.gcloud installs the Google Cloud CLI with apt-get; the image has none (use a Debian or Ubuntu image)" >&2; exit 1; fi',
      'apt-get install -y --no-install-recommends ca-certificates curl gnupg',
      'curl -fsSL https://packages.cloud.google.com/apt/doc/apt-key.gpg | gpg --dearmor -o /etc/apt/keyrings/cloud.google.gpg',
      'echo "deb [signed-by=/etc/apt/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" > /etc/apt/sources.list.d/google-cloud-sdk.list',
      'apt-get install -y --no-install-recommends google-cloud-cli \\\n',
      '&& rm -rf /var/lib/apt/lists/* \\\n',
      '&& chmod 755 /usr/local/bin/gcloud\n',
    ]
  ) {
    assertStringIncludes(GCLOUD_STEP, part);
  }
});

Deno.test('services.gcloud: the CLI settings in remoteEnv (and the login env), never containerEnv', async () => {
  await withTemp(async (f) => {
    const s = await spec(f, {
      services: { gcloud: { projects: ['acme-web', 'acme-web-prod'] } },
    });
    const cfg = buildDevcontainerConfig(s) as {
      containerEnv: Record<string, string>;
      remoteEnv: Record<string, string>;
    };
    const want = {
      CLOUDSDK_AUTH_ACCESS_TOKEN_FILE: '/run/devc-sbx/services/gcloud',
      CLOUDSDK_CORE_PROJECT: 'acme-web',
      CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE: '/etc/ssl/certs/ca-certificates.crt',
      CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true',
    };
    for (const [k, v] of Object.entries(want)) {
      assertEquals(cfg.remoteEnv[k], v, k);
      assertEquals(cfg.containerEnv[k], undefined, k);
    }
    const plain = buildDevcontainerConfig(await spec(f)) as {
      remoteEnv: Record<string, string>;
    };
    assertEquals(
      Object.keys(plain.remoteEnv).some((k) => k.startsWith('CLOUDSDK_')),
      false,
    );
  });
});
