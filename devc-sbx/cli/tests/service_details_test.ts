import { assertEquals, assertStringIncludes } from '@std/assert';
import {
  authForm,
  type DetailsInput,
  serviceDetailsText,
} from '../service_details.ts';
import { type Ruleset, serviceRuleLines } from '../policy_view.ts';
import type { PolicyCredential } from '../services.ts';

const RULESET = JSON.parse(
  await Deno.readTextFile(new URL('./testdata/ruleset.json', import.meta.url)),
) as Ruleset;

const WHEN = new Date(Date.UTC(2026, 11, 21, 15, 4, 5, 123));
const CLOUD = '3f2a0000-0000-0000-0000-000000000000';
const PH = 'jira-DEVCSBX_' + 'a'.repeat(40);

const HEAD = (svc: string) => [
  `# services.${svc} in this sandbox: how to call it and what it may do. Written by devc-sbx on`,
  "# the user's computer from the user's rules, and rewritten when they change: read it again",
  '# rather than remembering it. A refusal\'s message starts with "devc-sbx:".',
  'updated: 2026-12-21T15:04:05Z',
  '',
  'how to call it:',
];

const NOTE = [
  '',
  'Only the placeholder is accepted on these hosts; any other credential is refused. A request',
  'without one is forwarded with no credential. Every response from these hosts carries',
  'Devc-Sbx-Credential: injected (the proxy sent the real token) or none (it did not).',
  '',
  'example:',
];

function entry(
  service: string,
  over: Partial<PolicyCredential> = {},
): PolicyCredential {
  return {
    service,
    placeholder: `${service}-DEVCSBX_${'b'.repeat(40)}`,
    hosts: [`${service}.example.com`],
    auth: 'bearer',
    ...over,
  };
}

Deno.test('jira details: site, email, cloud id filled in, the example, every rule path', () => {
  const rules = serviceRuleLines(RULESET, 'jira')!;
  const text = serviceDetailsText({
    service: 'jira',
    credential: entry('jira', {
      placeholder: PH,
      hosts: ['api.atlassian.com'],
      auth: { basic: 'you@example.com' },
      catalog: 'jira',
      params: { cloudId: CLOUD },
      groups: ['issue.read', 'issue.edit'],
    }),
    env: [],
    site: 'yourco.atlassian.net',
    rules,
    now: WHEN,
  });
  assertEquals(
    text,
    [
      ...HEAD('jira'),
      '  site:  yourco.atlassian.net',
      '  hosts: api.atlassian.com',
      '  token: /run/devc-sbx/services/jira',
      '  auth:  Authorization: Bearer <token>',
      `  base:  https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3`,
      '  cli:   acli jira … (already logged in)',
      '  not:   https://yourco.atlassian.net/rest/… (never gets the token)',
      ...NOTE,
      `  curl -H "Authorization: Bearer $(cat /run/devc-sbx/services/jira)" \\`,
      `    https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3/myself`,
      '',
      'custom fields (customfield_N), paths under base:',
      '  ids:        GET /field, GET /issue/<key>/editmeta (types, allowed values), JQL cf[N]',
      '  read:       GET /issue/<key>?fields=customfield_N, POST /search/jql (acli --fields refuses them)',
      '  set:        PUT /issue/<key> {"fields":{…}} (issue.edit; acli edit can\'t; values not checked)',
      '  create:     POST /issue {"fields":{…}}, or acli jira workitem create --from-json, under additionalAttributes',
      '  transition: set required fields with PUT first (a transition sets only resolution)',
      '',
      'REST writes, paths under base (each needs its group; text bodies are ADF JSON, not plain text):',
      '  comment:    POST /issue/<key>/comment {"body":{"type":"doc","version":1,"content":[…]}}',
      '  transition: GET /issue/<key>/transitions for ids, then POST {"transition":{"id":"31"},"fields":{"resolution":{"name":"Done"}}}',
      '  assign:     PUT /issue/<key>/assignee {"accountId":"…"}',
      '  link:       POST /issueLink {"type":{"name":"Blocks"},"inwardIssue":{"key":"…"},"outwardIssue":{"key":"…"}}',
      '',
      'rules:',
      ...rules,
      '',
    ].join('\n'),
  );
  // Paths carry the cloud id, never {cloudId}; a group's note and the marks are there.
  assertEquals(text.includes('{cloudId}'), false);
  assertStringIncludes(text, `      GET,HEAD,OPTIONS  /ex/jira/${CLOUD}/**`);
  assertStringIncludes(
    text,
    '⚠ by REST: a transition id and resolution only',
  );
  assertStringIncludes(text, '✓ = in services.jira.allow');
  // The rules start below the service's head (which names the credential's source).
  assertEquals(rules[0].startsWith('jira ·'), false);
  assertEquals(text.includes('token: held by the proxy'), false);
});

Deno.test('github details: the first exact repo in the example, else OWNER/REPO', () => {
  const rules = serviceRuleLines(RULESET, 'github')!;
  const text = serviceDetailsText({
    service: 'github',
    repos: ['acme/*', 'acme/api', 'acme/web'],
    rules,
    now: WHEN,
  });
  assertEquals(
    text.split('\n').slice(6, 18),
    [
      '  hosts: github.com, api.github.com, uploads.github.com',
      '  token: $GH_TOKEN (also /run/devc-sbx/services/github)',
      '  auth:  Authorization: Bearer <token> (API); git is already set up',
      '  base:  https://api.github.com',
      '  cli:   gh, git',
      ...NOTE,
      '  curl -H "Authorization: Bearer $GH_TOKEN" https://api.github.com/repos/acme/api',
    ],
  );
  assertStringIncludes(text, '\nrules:\naccount (services.github.allow)\n');
  const none = serviceDetailsText({
    service: 'github',
    repos: ['acme/*'],
    rules: [],
    now: WHEN,
  });
  assertStringIncludes(none, 'https://api.github.com/repos/OWNER/REPO\n');
});

Deno.test('gcloud details: the projects, the first the default', () => {
  const text = serviceDetailsText({
    service: 'gcloud',
    credential: entry('gcloud', {
      hosts: ['logging.googleapis.com'],
      mint: 'google-authorized-user',
      params: { project: ['acme-web', 'acme-web-prod'] },
    }),
    env: ['CLOUDSDK_AUTH_ACCESS_TOKEN_FILE'],
    rules: serviceRuleLines(RULESET, 'gcloud')!,
    now: WHEN,
  });
  assertEquals(
    text.split('\n').slice(6, 22),
    [
      '  projects: acme-web, acme-web-prod (the first is the default)',
      '  hosts:    logging.googleapis.com',
      '  token:    /run/devc-sbx/services/gcloud (CLOUDSDK_AUTH_ACCESS_TOKEN_FILE)',
      '  auth:     Authorization: Bearer <token>',
      '  base:     https://logging.googleapis.com/v2',
      '  cli:      gcloud (project acme-web)',
      ...NOTE,
      '  curl -H "Authorization: Bearer $(cat /run/devc-sbx/services/gcloud)" \\',
      '    https://logging.googleapis.com/v2/projects/acme-web/logs',
      '',
      'rules:',
    ],
  );
  assertStringIncludes(text, '/v2/projects/acme-web/logs');
  assertStringIncludes(text, '/v2/projects/acme-web-prod/logs');
});

Deno.test('custom details: basic and header forms; claude has no example', () => {
  const basic = serviceDetailsText({
    service: 'wiki',
    credential: entry('wiki', {
      hosts: ['wiki.example.org', 'cdn.example.org'],
      auth: { basic: 'bot' },
    }),
    env: ['WIKI_TOKEN', 'WIKI_KEY'],
    rules: [],
    now: WHEN,
  });
  assertEquals(
    basic.split('\n').slice(6, 17),
    [
      '  hosts: wiki.example.org, cdn.example.org',
      '  token: /run/devc-sbx/services/wiki (env: WIKI_TOKEN, WIKI_KEY)',
      '  auth:  Authorization: Basic base64(bot:<token>)',
      '  base:  https://wiki.example.org',
      ...NOTE,
      '  curl -u "bot:$(cat /run/devc-sbx/services/wiki)" https://wiki.example.org/',
    ],
  );
  const header = serviceDetailsText({
    service: 'registry',
    credential: entry('registry', { auth: { header: 'x-registry-token' } }),
    env: [],
    rules: [],
    now: WHEN,
  });
  assertStringIncludes(
    header,
    '  token: /run/devc-sbx/services/registry\n  auth:  X-Registry-Token: <token>\n',
  );
  assertStringIncludes(
    header,
    '  curl -H "X-Registry-Token: $(cat /run/devc-sbx/services/registry)" https://registry.example.com/\n',
  );
  const bearer = serviceDetailsText({
    service: 'sentry',
    credential: entry('sentry', { hosts: ['sentry.io'] }),
    env: [],
    rules: serviceRuleLines(RULESET, 'sentry')!,
    now: WHEN,
  });
  assertStringIncludes(
    bearer,
    '  curl -H "Authorization: Bearer $(cat /run/devc-sbx/services/sentry)" https://sentry.io/\n',
  );
  const claude = serviceDetailsText({
    service: 'claude',
    credential: entry('claude', { hosts: ['api.anthropic.com'] }),
    env: ['CLAUDE_CODE_OAUTH_TOKEN'],
    rules: serviceRuleLines(RULESET, 'claude')!,
    now: WHEN,
  });
  assertStringIncludes(
    claude,
    '  token: /run/devc-sbx/services/claude (env: CLAUDE_CODE_OAUTH_TOKEN)\n  auth:  Authorization: Bearer <token>\n  cli:   claude\n',
  );
  assertStringIncludes(
    claude,
    'example:\n  none: Claude Code uses it already\n',
  );
});

Deno.test('details hold no placeholder, credential or secret path', () => {
  const inputs: DetailsInput[] = [
    {
      service: 'jira',
      credential: entry('jira', {
        placeholder: PH,
        auth: { basic: 'you@example.com' },
        params: { cloudId: CLOUD },
      }),
      env: [],
      site: 'yourco.atlassian.net',
      rules: serviceRuleLines(RULESET, 'jira')!,
      now: WHEN,
    },
    {
      service: 'github',
      repos: ['acme/api'],
      rules: serviceRuleLines(RULESET, 'github')!,
      now: WHEN,
    },
    {
      service: 'sentry',
      credential: entry('sentry'),
      env: ['SENTRY_AUTH_TOKEN'],
      rules: serviceRuleLines(RULESET, 'sentry')!,
      now: WHEN,
    },
  ];
  for (const i of inputs) {
    const text = serviceDetailsText(i).toLowerCase();
    for (const bad of ['devcsbx_', 'secrets/', 'held by the proxy']) {
      assertEquals(text.includes(bad), false, `${i.service}: ${bad}`);
    }
  }
});

Deno.test('authForm: the proxy forms with <token>', () => {
  assertEquals(authForm('bearer'), 'Authorization: Bearer <token>');
  assertEquals(authForm({ header: 'x-api-key' }), 'X-Api-Key: <token>');
  assertEquals(
    authForm({ basic: 'me@x.org' }),
    'Authorization: Basic base64(me@x.org:<token>)',
  );
});

Deno.test('gcloud details with Maven repos: the Basic form and an example; no logging rows without projects', () => {
  const text = serviceDetailsText({
    service: 'gcloud',
    credential: entry('gcloud', {
      hosts: ['logging.googleapis.com', 'us-central1-maven.pkg.dev'],
      mint: 'google-authorized-user',
      params: { artifact: ['us-central1-maven.pkg.dev/acme-web/libs-release'] },
    }),
    env: ['CLOUDSDK_AUTH_ACCESS_TOKEN_FILE'],
    rules: [],
    now: WHEN,
  });
  assertEquals(text.split('\n').slice(6, 19), [
    '  artifacts: us-central1-maven.pkg.dev/acme-web/libs-release (Maven repos, read only)',
    '  hosts:     logging.googleapis.com, us-central1-maven.pkg.dev',
    '  token:     /run/devc-sbx/services/gcloud (CLOUDSDK_AUTH_ACCESS_TOKEN_FILE)',
    '  auth:      Authorization: Bearer <token>; on Maven hosts Authorization: Basic base64(oauth2accesstoken:<token>)',
    '  cli:       gcloud',
    ...NOTE,
    '  curl -u "oauth2accesstoken:$(cat /run/devc-sbx/services/gcloud)" \\',
    '    https://us-central1-maven.pkg.dev/acme-web/libs-release/<group path>/<artifact>/maven-metadata.xml',
  ]);
});
