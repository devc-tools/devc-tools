import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertStringIncludes,
} from '@std/assert';
import {
  jiraEntry,
  jiraLoginCommand,
  jiraLoginError,
  lastLine,
  readJiraCredential,
  resolveCloudId,
} from '../jira.ts';
import { claudeEntry, generateClaudePlaceholder } from '../claude.ts';
import { parseConfig, STARTER_CONFIG, validateConfig } from '../config.ts';
import { SandboxError } from '../errors.ts';
import {
  generatePlaceholder,
  policyProblems,
  policySummary,
  resolvePolicy,
} from '../policy.ts';
import { FAKE_CLOUD_ID, FakeRunner, stubFetch } from './helpers.ts';

const SERVICE = {
  credential: { source: { env: 'JIRA_SBX_TOKEN' } },
  site: 'yourcompany.atlassian.net',
  email: 'you@example.com',
};

Deno.test('the jira entry: catalog groups, the cloud id as a param, Basic auth; valid against the schema', () => {
  const gh = generatePlaceholder();
  const ph = generatePlaceholder();
  for (const allow of [[], ['issue.read']]) {
    const config = validateConfig({
      services: { jira: { ...SERVICE, allow } },
    });
    const entry = jiraEntry(ph, config.services.jira!, FAKE_CLOUD_ID);
    assertEquals(entry, {
      service: 'jira',
      placeholder: ph,
      hosts: ['api.atlassian.com'],
      auth: { basic: 'you@example.com' },
      catalog: 'jira',
      params: { cloudId: FAKE_CLOUD_ID },
      groups: allow,
    });
    const policy = resolvePolicy(config, gh, [entry]);
    assertEquals(policy.version, 1);
    assertEquals(policyProblems(policy), []);
    // With the Claude entry too.
    const both = resolvePolicy(
      validateConfig({
        services: {
          claude: { credential: { source: { env: 'K' } } },
          jira: { ...SERVICE, allow },
        },
      }),
      gh,
      [claudeEntry(generateClaudePlaceholder('oauth')), entry],
    );
    assertEquals(policyProblems(both), []);
  }
  // Unset: no entries, no jira line.
  const none = resolvePolicy(validateConfig({}), gh);
  assertEquals(none.credentials, []);
  assertEquals(policySummary(none).some((l) => l.includes('jira')), false);
});

Deno.test('the jira site joins an egress allowlist (acli reads the cloud id there), not an open one', () => {
  const gh = generatePlaceholder();
  const allowlist = resolvePolicy(
    validateConfig({
      egress: { public: ['registry.npmjs.org'] },
      services: { jira: SERVICE },
    }),
    gh,
  );
  assertEquals(allowlist.egress.public, [
    'registry.npmjs.org',
    'yourcompany.atlassian.net',
  ]);
  const listed = resolvePolicy(
    validateConfig({
      egress: { public: ['yourcompany.atlassian.net'] },
      services: { jira: SERVICE },
    }),
    gh,
  );
  assertEquals(listed.egress.public, ['yourcompany.atlassian.net']);
  const open = resolvePolicy(
    validateConfig({ services: { jira: SERVICE } }),
    gh,
  );
  assertEquals(open.egress.public, []);
});

Deno.test('the jira entry: the rules the schema cannot state are checked by hand', () => {
  const gh = generatePlaceholder();
  const config = validateConfig({
    services: { jira: { ...SERVICE, allow: ['issue.read'] } },
  });
  const policy = resolvePolicy(config, gh, [
    jiraEntry(gh, config.services.jira!, FAKE_CLOUD_ID),
  ]);
  assertEquals(policyProblems(policy), [
    '$.credentials[0].placeholder: must differ from the other placeholders',
  ]);
  const entry = jiraEntry(
    generatePlaceholder(),
    config.services.jira!,
    FAKE_CLOUD_ID,
  );
  const ok = resolvePolicy(config, gh, [entry]);
  assertEquals(
    policyProblems({
      ...ok,
      egress: { ...ok.egress, deny: ['*.atlassian.com'] },
    })
      .length,
    1,
  );
  // An unknown group, a bad or missing param: the catalog's, checked by hand.
  for (
    const bad of [
      { ...entry, groups: ['issue.write'] },
      { ...entry, params: { cloudId: 'x' } },
      { ...entry, params: {} },
      { ...entry, params: { cloudId: FAKE_CLOUD_ID, other: 'x' } },
      { ...entry, catalog: 'nope' },
    ]
  ) {
    assertNotEquals(
      policyProblems({ ...ok, credentials: [bad] }),
      [],
      JSON.stringify(bad),
    );
  }
  // Version 2 or 3 is refused by the schema.
  assertNotEquals(policyProblems({ ...ok, version: 3 }), []);
});

Deno.test('the cloud id comes from the site tenant_info; every failure is exit 1 naming services.jira.site', async () => {
  const f = stubFetch();
  assertEquals(
    await resolveCloudId(f.fetch, 'yourcompany.atlassian.net'),
    FAKE_CLOUD_ID,
  );
  assertEquals(f.urls, ['https://yourcompany.atlassian.net/_edge/tenant_info']);
  // Upper case is lower-cased; other keys are ignored.
  f.answer = () =>
    Response.json({ cloudId: FAKE_CLOUD_ID.toUpperCase(), other: 1 });
  assertEquals(await resolveCloudId(f.fetch, 'x.atlassian.net'), FAKE_CLOUD_ID);

  const fails: Array<[string, () => Response | Error, string]> = [
    ['404', () => new Response('nope', { status: 404 }), 'HTTP 404'],
    ['302', () => new Response('', { status: 302 }), 'HTTP 302'],
    ['not JSON', () => new Response('<html>'), 'not JSON'],
    ['an array', () => Response.json([FAKE_CLOUD_ID]), 'no "cloudId"'],
    [
      'no cloudId',
      () => Response.json({ cloudid: FAKE_CLOUD_ID }),
      'no "cloudId"',
    ],
    ['a number', () => Response.json({ cloudId: 7 }), 'no "cloudId"'],
    ['a bad id', () => Response.json({ cloudId: 'abc' }), 'not a UUID'],
    ['a network error', () => new TypeError('dns error'), 'dns error'],
    [
      'a timeout',
      () => new DOMException('signal timed out', 'TimeoutError'),
      'no answer in 10 s',
    ],
  ];
  for (const [name, answer, why] of fails) {
    f.answer = answer;
    const err = await assertRejects(
      () => resolveCloudId(f.fetch, 'yourcompany.atlassian.net'),
      SandboxError,
    );
    assertEquals(err.code, 1, name);
    assert(
      err.message.startsWith(
        'services.jira.site: could not read the cloud id of yourcompany.atlassian.net from https://yourcompany.atlassian.net/_edge/tenant_info: ',
      ),
      err.message,
    );
    assertStringIncludes(err.message, why, name);
  }
});

Deno.test('readJiraCredential: the value, never echoed; errors name services.jira.credential.source', async () => {
  const host = (v: string | undefined) => ({
    runner: new FakeRunner(),
    home: '/h',
    env: (n: string) => (n === 'K' ? v : undefined),
  });
  assertEquals(
    await readJiraCredential({ env: 'K' }, host('ATATT3xSECRET\n')),
    'ATATT3xSECRET',
  );
  for (const v of [undefined, '', 'ATATT3x SECRET']) {
    const err = await assertRejects(
      () => readJiraCredential({ env: 'K' }, host(v)),
      SandboxError,
    );
    assertStringIncludes(err.message, 'services.jira.credential.source');
    assertEquals(err.message.includes('SECRET'), false, err.message);
  }
});

Deno.test('the login: the placeholder on stdin through printf; a failure names acli last line', () => {
  assertEquals(jiraLoginCommand('DEVCSBX_x', 's.atlassian.net', 'a@b.c'), [
    'sh',
    '-c',
    'printf %s "$1" | acli jira auth login --site "$2" --email "$3" --token',
    'sh',
    'DEVCSBX_x',
    's.atlassian.net',
    'a@b.c',
  ]);
  assertEquals(
    lastLine('\x1b[31m✗ Error: authentication failed\x1b[0m\n\n', ''),
    '✗ Error: authentication failed',
  );
  assertEquals(lastLine('one\n', '  two  \n\n'), 'two');
  assertEquals(lastLine('', ''), '(no output)');
  const err = jiraLoginError('', '\x1b[1m✗ Error: Unauthorized\x1b[0m\n');
  assertEquals(err.code, 1);
  assertEquals(
    err.message,
    'services.jira: acli login failed: ✗ Error: Unauthorized',
  );
});

Deno.test('the starter config commented jira block validates when uncommented', () => {
  const start = STARTER_CONFIG.indexOf('    // "jira": {');
  assert(start > 0);
  const block = STARTER_CONFIG.slice(start).split('\n');
  const end = block.findIndex((l) => l === '    // },');
  const text = block.slice(0, end + 1)
    .map((l) => l.replace(/^ {4}\/\/ /, ''))
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n')
    .replace(/,$/, '');
  const config = parseConfig(`{ "services": { ${text} } }`, 'starter jira');
  assertEquals(config.services.jira, {
    credential: { source: { file: '~/.config/devc-sbx/jira-token' } },
    site: 'yourcompany.atlassian.net',
    email: 'you@example.com',
    allow: ['issue.read'],
  });
});

Deno.test('the starter config commented custom service validates when uncommented', () => {
  const start = STARTER_CONFIG.indexOf('    // "sentry": {');
  assert(start > 0);
  const block = STARTER_CONFIG.slice(start).split('\n');
  const end = block.findIndex((l) => l === '    // }');
  const text = block.slice(0, end + 1)
    .map((l) => l.replace(/^ {4}\/\/ /, ''))
    .join('\n');
  const config = parseConfig(`{ "services": { ${text} } }`, 'starter sentry');
  assertEquals(config.services.custom, {
    sentry: {
      credential: {
        source: { env: 'SENTRY_AUTH_TOKEN' },
        target: { env: ['SENTRY_AUTH_TOKEN'], auth: 'bearer' },
      },
      hosts: ['sentry.io'],
      allow: [{ methods: ['GET'], paths: ['/api/0/**'] }],
    },
  });
});
