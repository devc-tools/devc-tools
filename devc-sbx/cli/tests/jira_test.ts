import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertRejects,
  assertStringIncludes,
} from '@std/assert';
import {
  generateJiraPlaceholder,
  JIRA_PLACEHOLDER_RE,
  jiraLoginCommand,
  jiraLoginError,
  jiraPolicy,
  lastLine,
  readJiraCredential,
  resolveCloudId,
} from '../jira.ts';
import { anthropicPolicy, generateClaudePlaceholder } from '../claude.ts';
import { parseConfig, STARTER_CONFIG, validateConfig } from '../config.ts';
import { SandboxError } from '../errors.ts';
import {
  generatePlaceholder,
  jiraText,
  policyProblems,
  policySummary,
  resolvePolicy,
} from '../policy.ts';
import { FAKE_CLOUD_ID, FakeRunner, stubFetch } from './helpers.ts';

const SERVICE = {
  credential: { env: 'JIRA_SBX_TOKEN' },
  site: 'yourcompany.atlassian.net',
  email: 'you@example.com',
};

Deno.test('the Jira placeholder is DEVCSBX_ + 40 base62 and never the GitHub one', () => {
  const gh = generatePlaceholder();
  for (let i = 0; i < 50; i++) {
    const ph = generateJiraPlaceholder(gh);
    assertMatch(ph, JIRA_PLACEHOLDER_RE);
    assertNotEquals(ph, gh);
  }
});

Deno.test('the jira block: version 3, with or without anthropic, valid against the schema; the summary line', () => {
  const gh = generatePlaceholder();
  const ph = generateJiraPlaceholder(gh);
  for (const write of [false, true]) {
    const config = validateConfig({
      services: { jira: { ...SERVICE, write } },
    });
    const block = jiraPolicy(ph, config.services.jira!, FAKE_CLOUD_ID);
    assertEquals(block, {
      placeholder: ph,
      email: 'you@example.com',
      site: 'yourcompany.atlassian.net',
      cloudId: FAKE_CLOUD_ID,
      hosts: ['api.atlassian.com'],
      write,
    });
    const policy = resolvePolicy(config, gh, undefined, block);
    assertEquals(policy.version, 3);
    assertEquals(policyProblems(policy), []);
    assertEquals(
      jiraText(policy),
      `API token held by the proxy for yourcompany.atlassian.net; ${
        write ? 'writes allowed' : 'read-only'
      }`,
    );
    // With the Claude block too: still version 3.
    const both = resolvePolicy(
      validateConfig({
        services: {
          claude: { credential: { env: 'K' } },
          jira: { ...SERVICE, write },
        },
      }),
      gh,
      anthropicPolicy(generateClaudePlaceholder('oauth')),
      block,
    );
    assertEquals(both.version, 3);
    assertEquals(policyProblems(both), []);
  }
  // Unset: version 1, no jira line.
  const none = resolvePolicy(validateConfig({}), gh);
  assertEquals(none.version, 1);
  assertEquals(jiraText(none), null);
  assertEquals(policySummary(none).some((l) => l.includes('jira')), false);
});

Deno.test('the jira block: the rules the schema cannot state are checked by hand', () => {
  const gh = generatePlaceholder();
  const config = validateConfig({ services: { jira: SERVICE } });
  const policy = resolvePolicy(
    config,
    gh,
    undefined,
    jiraPolicy(gh, config.services.jira!, FAKE_CLOUD_ID),
  );
  assertEquals(policyProblems(policy), [
    '$.jira.placeholder: must differ from the other placeholders',
  ]);
  const ok = resolvePolicy(
    config,
    gh,
    undefined,
    jiraPolicy(
      generateJiraPlaceholder(gh),
      config.services.jira!,
      FAKE_CLOUD_ID,
    ),
  );
  for (const deny of ['*.atlassian.com', 'yourcompany.atlassian.net']) {
    assertEquals(
      policyProblems({ ...ok, egress: { ...ok.egress, deny: [deny] } }).length,
      1,
      deny,
    );
  }
  // Version 2 with a jira block, or 3 without one, is refused by the schema.
  assertNotEquals(policyProblems({ ...ok, version: 2 }), []);
  const { jira: _, ...noJira } = ok;
  assertNotEquals(policyProblems({ ...noJira, version: 3 }), []);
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

Deno.test('readJiraCredential: the value, never echoed; errors name services.jira.credential', async () => {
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
    assertStringIncludes(err.message, 'services.jira.credential');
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
  const end = block.findIndex((l) => l === '    // }');
  const text = block.slice(0, end + 1)
    .map((l) => l.replace(/^ {4}\/\/ /, ''))
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const config = parseConfig(`{ "services": { ${text} } }`, 'starter jira');
  assertEquals(config.services.jira, {
    credential: { file: '~/.config/devc-sbx/jira-token' },
    site: 'yourcompany.atlassian.net',
    email: 'you@example.com',
    write: false,
  });
});
