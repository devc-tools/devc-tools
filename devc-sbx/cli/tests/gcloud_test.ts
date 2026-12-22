import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from '@std/assert';
import {
  checkGoogleLogin,
  GCLOUD_WRAPPER,
  gcloudEntry,
  gcloudEnv,
  type GoogleLogin,
  parseGoogleLogin,
  readGcloudCredential,
} from '../gcloud.ts';
import { claudeEntry, generateClaudePlaceholder } from '../claude.ts';
import { parseConfig, STARTER_CONFIG, validateConfig } from '../config.ts';
import { SandboxError } from '../errors.ts';
import { GCLOUD_STEP } from '../sandbox_config.ts';
import {
  credentialEntries,
  generatePlaceholder,
  policyProblems,
  resolvePolicy,
} from '../policy.ts';
import { jiraEntry } from '../jira.ts';
import { reservedEnvReason } from '../services.ts';
import { FAKE_CLOUD_ID, FakeRunner, withTemp } from './helpers.ts';

const SECRET = 'GOCSPX-SECRETsecret';
const REFRESH = '1//REFRESHrefresh';
const LOGIN = {
  account: '',
  client_id: '123-abc.apps.googleusercontent.com',
  client_secret: SECRET,
  quota_project_id: 'acme-web',
  refresh_token: REFRESH,
  type: 'authorized_user',
  universe_domain: 'googleapis.com',
};
const REPO = 'us-central1-maven.pkg.dev/acme-web/libs-release';
const SERVICE = { projects: ['acme-web', 'acme-web-prod'] };

function hostWith(v: string | undefined, home = '/h') {
  return {
    runner: new FakeRunner(),
    home,
    env: (n: string) => (n === 'K' ? v : undefined),
  };
}

Deno.test('services.gcloud: the ADC file by default, projects required and checked, allow from the catalog', () => {
  const config = validateConfig({ services: { gcloud: SERVICE } });
  assertEquals(config.services.gcloud, {
    credential: {
      source: {
        file: '~/.config/gcloud/application_default_credentials.json',
      },
    },
    projects: ['acme-web', 'acme-web-prod'],
    artifacts: [],
    allow: [],
  });
  assertEquals(
    validateConfig({
      services: {
        gcloud: {
          credential: { source: { env: 'K' } },
          projects: ['acme-web'],
          allow: ['logging.read'],
        },
      },
    }).services.gcloud,
    {
      credential: { source: { env: 'K' } },
      projects: ['acme-web'],
      artifacts: [],
      allow: ['logging.read'],
    },
  );
  const bad: Array<[unknown, string]> = [
    [
      { allow: ['logging.read'] },
      'config.jsonc: services.gcloud.projects: missing; logging.read needs',
    ],
    [
      { projects: ['acme-web'], allow: ['artifacts.read'] },
      'config.jsonc: services.gcloud.artifacts: missing; artifacts.read needs',
    ],
    [{ artifacts: [] }, 'services.gcloud.artifacts: must list at least one'],
    [
      { artifacts: [REPO, REPO] },
      'services.gcloud.artifacts: lists a repo twice',
    ],
    ...[
      `https://${REPO}`,
      `${REPO}/`,
      `${REPO}/com`,
      'us-central1-maven.pkg.dev/acme-web/*',
      'us-central1-maven.pkg.dev/acme-web',
      'us-central1-npm.pkg.dev/acme-web/libs',
      'maven.example.com/acme-web/libs',
      'us-central1-maven.pkg.dev/example.com:proj/libs',
    ].map((a): [unknown, string] => [
      { artifacts: [REPO, a] },
      `services.gcloud.artifacts[1]: "${a}" is not an Artifact Registry Maven repo`,
    ]),
    [{ projects: [] }, 'services.gcloud.projects: must list at least one'],
    [{ projects: 'acme-web' }, 'services.gcloud.projects:'],
    [
      { projects: ['acme-web', '123456789012'] },
      'services.gcloud.projects[1]: "123456789012" is not a project ID',
    ],
    [
      { projects: ['example.com:proj'] },
      'services.gcloud.projects[0]: "example.com:proj" is not a project ID',
    ],
    [{ projects: ['Acme-Web'] }, 'services.gcloud.projects[0]'],
    [{ projects: ['short'] }, 'services.gcloud.projects[0]'],
    [
      { projects: ['acme-web', 'acme-web'] },
      'services.gcloud.projects: lists a project twice',
    ],
    [
      { projects: ['acme-web'], allow: ['logging.write'] },
      'services.gcloud.allow[0]: unknown group logging.write (groups: artifacts.read, logging.read)',
    ],
    [
      { projects: ['acme-web'], allow: ['logging.read', 'logging.read'] },
      'lists a group twice',
    ],
    [
      {
        projects: ['acme-web'],
        credential: { source: { env: 'K' }, target: {} },
      },
      'services.gcloud.credential.target: devc-sbx sets how the gcloud credential is sent',
    ],
    [{ projects: ['acme-web'], project: 'x' }, 'services.gcloud.project'],
  ];
  for (const [gcloud, want] of bad) {
    const err = assertThrows(
      () => validateConfig({ services: { gcloud } }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, want, JSON.stringify(gcloud));
  }
});

Deno.test('services.gcloud: its host is never a custom service or egress.deny', () => {
  const claim = assertThrows(
    () =>
      validateConfig({
        services: {
          logs: {
            credential: { source: { env: 'K' }, target: {} },
            hosts: ['logging.googleapis.com'],
          },
        },
      }),
    SandboxError,
  );
  assertStringIncludes(
    claim.message,
    'services.logs.hosts[0]: logging.googleapis.com belongs to services.gcloud',
  );
  const deny = assertThrows(
    () =>
      validateConfig({
        egress: { deny: ['*.googleapis.com'] },
        services: { gcloud: SERVICE },
      }),
    SandboxError,
  );
  assertStringIncludes(
    deny.message,
    'egress.deny[0]: "*.googleapis.com" covers logging.googleapis.com, which carries the Google Cloud credential (services.gcloud)',
  );
  // Without services.gcloud, the deny is fine.
  validateConfig({ egress: { deny: ['*.googleapis.com'] } });
});

Deno.test('services.gcloud in a home config: keys replace the global ones, lists whole', async () => {
  await withTemp(async (dir) => {
    const { mergeConfigRaw } = await import('../config.ts');
    const merged = mergeConfigRaw(
      {
        services: {
          gcloud: {
            credential: { source: { env: 'K' } },
            projects: ['acme-web', 'acme-web-prod'],
            allow: ['logging.read'],
          },
        },
      },
      { services: { gcloud: { projects: ['acme-other'] } } },
    );
    const config = validateConfig(merged);
    assertEquals(config.services.gcloud, {
      credential: { source: { env: 'K' } },
      projects: ['acme-other'],
      artifacts: [],
      allow: ['logging.read'],
    });
    assert(dir !== '');
  });
});

Deno.test('the login: an authorized_user object, only its four keys kept; anything else is exit 3, never shown', async () => {
  assertEquals(parseGoogleLogin(JSON.stringify(LOGIN)), {
    type: 'authorized_user',
    client_id: LOGIN.client_id,
    client_secret: SECRET,
    refresh_token: REFRESH,
  });
  // As the proxy is given it: one line, four keys.
  const line = await readGcloudCredential(
    { env: 'K' },
    hostWith(JSON.stringify(LOGIN, null, 2) + '\n'),
  );
  assertEquals(
    line,
    `{"type":"authorized_user","client_id":"${LOGIN.client_id}","client_secret":"${SECRET}","refresh_token":"${REFRESH}"}`,
  );
  const want =
    'services.gcloud.credential.source: not a user login; run "gcloud auth application-default login" on this computer';
  const bad = [
    JSON.stringify({
      type: 'service_account',
      private_key: '-----BEGIN PRIVATE KEY-----SECRET',
      client_email: 'x@acme-web.iam.gserviceaccount.com',
    }),
    JSON.stringify({ ...LOGIN, refresh_token: undefined }),
    JSON.stringify({ ...LOGIN, refresh_token: '' }),
    JSON.stringify({ ...LOGIN, client_secret: 7 }),
    JSON.stringify({ ...LOGIN, type: 'external_account' }),
    JSON.stringify([LOGIN]),
    `SECRET${REFRESH}`,
  ];
  for (const v of bad) {
    const err = await assertRejects(
      () => readGcloudCredential({ env: 'K' }, hostWith(v)),
      SandboxError,
    );
    assertEquals(err.code, 3);
    assertEquals(err.message, want);
  }
  // Read failures are the shared module's, naming the key.
  const empty = await assertRejects(
    () => readGcloudCredential({ env: 'K' }, hostWith('  ')),
    SandboxError,
  );
  assertStringIncludes(empty.message, 'services.gcloud.credential.source:');
  // A file: the default path, chmod 600 required.
  await withTemp(async (home) => {
    const dir = `${home}/.config/gcloud`;
    await Deno.mkdir(dir, { recursive: true });
    const path = `${dir}/application_default_credentials.json`;
    await Deno.writeTextFile(path, JSON.stringify(LOGIN), { mode: 0o600 });
    await Deno.chmod(path, 0o600);
    const source = validateConfig({ services: { gcloud: SERVICE } }).services
      .gcloud!.credential.source;
    assertStringIncludes(
      await readGcloudCredential(source, hostWith(undefined, home)),
      REFRESH,
    );
    await Deno.chmod(path, 0o644);
    const err = await assertRejects(
      () => readGcloudCredential(source, hostWith(undefined, home)),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, `chmod 600 ${path}`);
  });
});

/** A fetch that records each request's URL, method, headers and body. */
function tokenFetch(answer: () => Response | Error) {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init: init ?? {} });
    const a = answer();
    return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
  };
  return { fetch: fetch as typeof globalThis.fetch, seen };
}

Deno.test('the login is checked once at the token endpoint; invalid_grant says to log in again; nothing secret in a message', async () => {
  const login: GoogleLogin = parseGoogleLogin(JSON.stringify(LOGIN));
  const ok = tokenFetch(() =>
    Response.json({ access_token: 'ya29.MINTED', expires_in: 3599 })
  );
  await checkGoogleLogin(ok.fetch, login);
  assertEquals(ok.seen.length, 1);
  assertEquals(ok.seen[0].url, 'https://oauth2.googleapis.com/token');
  assertEquals(ok.seen[0].init.method, 'POST');
  assertEquals(
    (ok.seen[0].init.headers as Record<string, string>)['Content-Type'],
    'application/x-www-form-urlencoded',
  );
  const form = new URLSearchParams(String(ok.seen[0].init.body));
  assertEquals(Object.fromEntries(form), {
    grant_type: 'refresh_token',
    client_id: LOGIN.client_id,
    client_secret: SECRET,
    refresh_token: REFRESH,
  });

  const expired = tokenFetch(() =>
    Response.json({
      error: 'invalid_grant',
      error_description: 'Token has been expired or revoked.',
    }, { status: 400 })
  );
  const err = await assertRejects(
    () => checkGoogleLogin(expired.fetch, login),
    SandboxError,
  );
  assertEquals(err.code, 1);
  assertEquals(
    err.message,
    'services.gcloud: your Google login has expired; run "gcloud auth application-default login", then devc-sbx up',
  );

  const fails: Array<[string, () => Response | Error, string]> = [
    [
      '500',
      () => new Response('oops', { status: 500 }),
      'HTTP 500',
    ],
    [
      'invalid_client',
      () => Response.json({ error: 'invalid_client' }, { status: 401 }),
      'HTTP 401 (invalid_client)',
    ],
    [
      'no token',
      () => Response.json({ token_type: 'Bearer' }),
      'the answer has no access token',
    ],
    ['a network error', () => new TypeError('dns error'), 'dns error'],
    [
      'a timeout',
      () => new DOMException('signal timed out', 'TimeoutError'),
      'no answer in 10 s',
    ],
  ];
  for (const [name, answer, why] of fails) {
    const f = tokenFetch(answer);
    const e = await assertRejects(
      () => checkGoogleLogin(f.fetch, login),
      SandboxError,
    );
    assertEquals(e.code, 1, name);
    assertEquals(
      e.message,
      `services.gcloud: could not check your Google login at https://oauth2.googleapis.com/token: ${why}`,
      name,
    );
    for (const s of [SECRET, REFRESH, 'ya29']) {
      assertEquals(e.message.includes(s), false, e.message);
    }
  }
});

Deno.test('the gcloud entry: minted bearer, the projects as a list param, valid against the schema', () => {
  const gh = generatePlaceholder();
  const ph = generatePlaceholder();
  for (const allow of [[], ['logging.read']]) {
    const config = validateConfig({
      services: { gcloud: { ...SERVICE, allow } },
    });
    const entry = gcloudEntry(ph, config.services.gcloud!);
    assertEquals(entry, {
      service: 'gcloud',
      placeholder: ph,
      hosts: ['logging.googleapis.com'],
      auth: 'bearer',
      mint: 'google-authorized-user',
      catalog: 'gcloud',
      params: { project: ['acme-web', 'acme-web-prod'] },
      groups: allow,
    });
    assertEquals(policyProblems(resolvePolicy(config, gh, [entry])), []);
  }
  // Beside Claude and Jira.
  const config = validateConfig({
    services: {
      claude: { credential: { source: { env: 'K' } } },
      gcloud: { ...SERVICE, allow: ['logging.read'] },
      jira: {
        credential: { source: { env: 'J' } },
        site: 'yourcompany.atlassian.net',
        email: 'you@example.com',
      },
    },
  });
  const policy = resolvePolicy(config, gh, [
    claudeEntry(generateClaudePlaceholder('oauth')),
    gcloudEntry(generatePlaceholder(), config.services.gcloud!),
    jiraEntry(generatePlaceholder(), config.services.jira!, FAKE_CLOUD_ID),
  ]);
  assertEquals(policyProblems(policy), []);
  // The hand checks: mint only on gcloud with bearer; list values match the pattern.
  const entry = gcloudEntry(ph, config.services.gcloud!);
  const problems = (e: Record<string, unknown>) =>
    policyProblems({ ...resolvePolicy(config, gh), credentials: [e] });
  assertStringIncludes(
    problems({ ...entry, auth: { header: 'X-Token' } }).join('\n'),
    'mint: needs "auth": "bearer"',
  );
  assertStringIncludes(
    problems({ ...entry, params: { project: ['acme-web', 'Bad'] } }).join(
      '\n',
    ),
    'params.project: does not match',
  );
  assertStringIncludes(
    problems({ ...entry, params: { project: ['acme-web', 'acme-web'] } }).join(
      '\n',
    ),
    'params.project:',
  );
});

Deno.test('the sandbox env: the stand-in file, the first project, the system CA bundle, no usage reports; all reserved', () => {
  const config = validateConfig({ services: { gcloud: SERVICE } });
  const env = gcloudEnv(config.services.gcloud!);
  assertEquals(env, {
    CLOUDSDK_AUTH_ACCESS_TOKEN_FILE: '/run/devc-sbx/services/gcloud',
    CLOUDSDK_CORE_PROJECT: 'acme-web',
    CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE: '/etc/ssl/certs/ca-certificates.crt',
    CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true',
  });
  for (const n of Object.keys(env)) {
    assertEquals(reservedEnvReason(n), `${n} is set by devc-sbx`);
  }
});

Deno.test('status rows: minted bearer, the env names, the projects and groups', () => {
  const config = validateConfig({
    services: { gcloud: { ...SERVICE, allow: ['logging.read'] } },
  });
  const entry = gcloudEntry(generatePlaceholder(), config.services.gcloud!);
  assertEquals(
    credentialEntries(entry, Object.keys(gcloudEnv(config.services.gcloud!))),
    [
      ['hosts', 'logging.googleapis.com'],
      ['auth', 'Authorization: Bearer (minted from your Google login)'],
      [
        'env',
        'CLOUDSDK_AUTH_ACCESS_TOKEN_FILE, CLOUDSDK_CORE_PROJECT, CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE, CLOUDSDK_CORE_DISABLE_USAGE_REPORTING',
      ],
      ['projects', 'acme-web, acme-web-prod'],
      ['allow', 'logging.read'],
    ],
  );
});

Deno.test('the starter config commented gcloud block validates when uncommented', () => {
  const start = STARTER_CONFIG.indexOf('    // "gcloud": {');
  assert(start > 0);
  const block = STARTER_CONFIG.slice(start).split('\n');
  const end = block.findIndex((l) => l === '    // },');
  const text = block.slice(0, end + 1)
    .map((l) => l.replace(/^ {4}\/\/ /, ''))
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n')
    .replace(/,$/, '');
  const config = parseConfig(`{ "services": { ${text} } }`, 'starter gcloud');
  assertEquals(config.services.gcloud, {
    credential: {
      source: {
        file: '~/.config/gcloud/application_default_credentials.json',
      },
    },
    projects: ['my-project'],
    artifacts: [],
    allow: ['logging.read'],
  });
});

Deno.test('services.gcloud.artifacts: alone, its hosts, entry and env; a home list replaces it whole', async () => {
  const other = 'europe-maven.pkg.dev/acme-other/libs';
  const config = validateConfig({
    services: {
      gcloud: {
        artifacts: [REPO, other, REPO.replace('release', 'snapshot')],
        allow: ['artifacts.read'],
      },
    },
  });
  const svc = config.services.gcloud!;
  assertEquals(svc.projects, []);
  const entry = gcloudEntry(generatePlaceholder(), svc);
  assertEquals(entry.hosts, [
    'logging.googleapis.com',
    'europe-maven.pkg.dev',
    'us-central1-maven.pkg.dev',
  ]);
  assertEquals(entry.params, { artifact: svc.artifacts });
  const gh = generatePlaceholder();
  assertEquals(policyProblems(resolvePolicy(config, gh, [entry])), []);
  assertEquals('CLOUDSDK_CORE_PROJECT' in gcloudEnv(svc), false);
  assertEquals(credentialEntries(entry, []), [
    ['hosts', entry.hosts.join(', ')],
    [
      'auth',
      'Authorization: Bearer; on Maven hosts Authorization: Basic (user oauth2accesstoken) (minted from your Google login)',
    ],
    ['artifacts', svc.artifacts.join(', ')],
    ['allow', 'artifacts.read'],
  ]);
  const problems = (e: Record<string, unknown>) =>
    policyProblems({ ...resolvePolicy(config, gh), credentials: [e] }).join(
      '\n',
    );
  assertStringIncludes(
    problems({ ...entry, hosts: ['logging.googleapis.com'] }),
    "is not on one of the entry's hosts",
  );
  assertStringIncludes(
    problems({ ...entry, params: {} }),
    'params: missing "artifact"',
  );

  const { mergeConfigRaw } = await import('../config.ts');
  const merged = mergeConfigRaw(
    { services: { gcloud: { ...SERVICE, artifacts: [REPO] } } },
    { services: { gcloud: { artifacts: [other] } } },
  );
  assertEquals(validateConfig(merged).services.gcloud!.artifacts, [other]);
});

Deno.test('services.gcloud.artifacts: a listed host is never a custom service or egress.deny', () => {
  const gcloud = { artifacts: [REPO], allow: ['artifacts.read'] };
  const claim = assertThrows(
    () =>
      validateConfig({
        services: {
          gcloud,
          pkgs: {
            credential: { source: { env: 'K' }, target: {} },
            hosts: ['us-central1-maven.pkg.dev'],
          },
        },
      }),
    SandboxError,
  );
  assertStringIncludes(
    claim.message,
    'services.pkgs.hosts[0]: us-central1-maven.pkg.dev belongs to services.gcloud',
  );
  const deny = assertThrows(
    () =>
      validateConfig({
        egress: { deny: ['*.pkg.dev'] },
        services: { gcloud },
      }),
    SandboxError,
  );
  assertStringIncludes(deny.message, 'covers us-central1-maven.pkg.dev');
});

Deno.test("the gcloud wrapper: only config-helper's null expiry changes; arguments, stderr and exit codes are kept", async () => {
  await withTemp(async (dir) => {
    const run = async (body: string, ...args: string[]) => {
      await Deno.writeTextFile(`${dir}/real`, `#!/bin/sh\n${body}\n`);
      await Deno.chmod(`${dir}/real`, 0o755);
      // The image step's own printf writes it, so its quoting is tested too.
      const print = /printf '%s\\n' [\s\S]*?(?= > \/usr\/local\/bin\/gcloud)/
        .exec(GCLOUD_STEP)![0];
      const made = await new Deno.Command('sh', { args: ['-c', print] })
        .output();
      const text = new TextDecoder().decode(made.stdout);
      assertEquals(text, GCLOUD_WRAPPER);
      await Deno.writeTextFile(
        `${dir}/gcloud`,
        text.replaceAll('/usr/bin/gcloud', `${dir}/real`),
      );
      const o = await new Deno.Command('sh', {
        args: [`${dir}/gcloud`, ...args],
      }).output();
      const d = new TextDecoder();
      return [o.code, d.decode(o.stdout), d.decode(o.stderr)];
    };
    const json = (expiry: string) =>
      `{\n  "credential": {\n    "access_token": "DEVCSBX_x",\n    "id_token": null,\n    "token_expiry": ${expiry}\n  }\n}\n`;
    const helper = ['config', 'config-helper', '--format=json(credential)'];
    const say = (s: string) => `cat <<'E'\n${s}E`;
    assertEquals(await run(say(json('null')), ...helper), [
      0,
      json('"2099-12-31T23:59:59Z"'),
      '',
    ]);
    const real = json('"2026-12-22T10:00:00Z"');
    assertEquals(await run(say(real), ...helper), [0, real, '']);
    assertEquals(await run('echo out; echo no >&2; exit 3', ...helper), [
      3,
      'out\n',
      'no\n',
    ]);
    // Any other command passes through, untouched.
    assertEquals(
      await run(
        `printf '[%s]' "$@"; echo '"token_expiry": null'; exit 4`,
        'logging',
        'read',
        'a b',
        '',
      ),
      [4, '[logging][read][a b][]"token_expiry": null\n', ''],
    );
  });
});
