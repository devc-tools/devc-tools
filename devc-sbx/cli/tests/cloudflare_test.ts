import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from '@std/assert';
import {
  CLOUDFLARE_CATALOG,
  CLOUDFLARE_KINDS,
  cloudflareChanges,
  cloudflareEntry,
  cloudflareEnv,
  cloudflareKeyProblem,
} from '../cloudflare.ts';
import {
  mergeConfigRaw,
  parseConfig,
  STARTER_CONFIG,
  validateConfig,
} from '../config.ts';
import { SandboxError } from '../errors.ts';
import {
  credentialEntries,
  generatePlaceholder,
  policyProblems,
  resolvePolicy,
} from '../policy.ts';
import { type Ruleset, serviceLines, summaryLines } from '../policy_view.ts';
import { serviceDetailsText } from '../service_details.ts';
import { credentialEnv } from '../sandbox_config.ts';
import { reservedEnvReason } from '../services.ts';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const CF = {
  credential: { source: { env: 'CF' } },
  account: ACCOUNT,
};
const EMPTY = { workers: {}, kv: {}, d1: {}, r2: {}, queues: {}, pages: {} };
const RULESET = JSON.parse(
  await Deno.readTextFile(new URL('./testdata/ruleset.json', import.meta.url)),
) as Ruleset;

function read(cf: Record<string, unknown>, rest: Record<string, unknown> = {}) {
  return validateConfig({
    services: { cloudflare: { ...CF, ...cf } },
    ...rest,
  });
}

Deno.test('services.cloudflare: account, account groups, resources by kind; nothing by default', () => {
  assertEquals(read({}).services.cloudflare, {
    ...CF,
    allow: [],
    resources: EMPTY,
  });
  assertEquals(
    read({
      allow: ['account.read'],
      workers: { 'home-dash': ['worker.deploy'] },
      kv: { 'home-dash-*': ['kv.read'], 'My cache': [] },
    }).services.cloudflare,
    {
      ...CF,
      allow: ['account.read'],
      resources: {
        ...EMPTY,
        workers: { 'home-dash': ['worker.deploy'] },
        kv: { 'home-dash-*': ['kv.read'], 'My cache': [] },
      },
    },
  );
});

Deno.test('services.cloudflare: bad blocks are exit 2 naming the key', () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [
      { credential: undefined },
      'services.cloudflare.credential: missing source',
    ],
    [
      { credential: { source: { env: 'CF' }, target: {} } },
      'services.cloudflare.credential.target: devc-sbx sets how',
    ],
    [{ account: undefined }, 'services.cloudflare.account: missing'],
    [
      { account: 'ABC' },
      'services.cloudflare.account: "ABC" is not an account ID',
    ],
    [
      { zones: { 'x.com': [] } },
      'services.cloudflare.zones: DNS, routes and domains are not supported',
    ],
    [{ hyperdrive: {} }, 'services.cloudflare.hyperdrive'],
    [
      { allow: ['kv.read'] },
      'services.cloudflare.allow[0]: kv.read is a group of kv',
    ],
    [
      { workers: { a: ['kv.read'] } },
      'services.cloudflare.workers."a"[0]: kv.read is a group of kv',
    ],
    [
      { workers: { a: ['worker.list'] } },
      'worker.list is an account group: name it in services.cloudflare.allow',
    ],
    [
      { d1: { a: ['d1.drop'] } },
      'services.cloudflare.d1."a"[0]: unknown group d1.drop',
    ],
    [{ d1: { a: ['d1.query', 'd1.query'] } }, 'lists a group twice'],
    [{ kv: { 'a*b': [] } }, 'services.cloudflare.kv."a*b": is not a name'],
    [
      { workers: { Dash: [] } },
      'services.cloudflare.workers."Dash": is not a name',
    ],
    [{ workers: { [ACCOUNT]: [] } }, "is an ID; use the resource's name"],
    [{ kv: ['a'] }, 'services.cloudflare.kv'],
  ];
  for (const [cf, want] of cases) {
    const err = assertThrows(() => read(cf), SandboxError);
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, want);
  }
});

Deno.test('services.cloudflare: its host is never a custom service or egress.deny', () => {
  const custom = assertThrows(
    () =>
      validateConfig({
        services: {
          mine: {
            credential: { source: { env: 'X' }, target: {} },
            hosts: ['api.cloudflare.com'],
          },
        },
      }),
    SandboxError,
  );
  assertStringIncludes(
    custom.message,
    'api.cloudflare.com belongs to services.cloudflare',
  );
  const deny = assertThrows(
    () => read({}, { egress: { deny: ['*.cloudflare.com'] } }),
    SandboxError,
  );
  assertStringIncludes(deny.message, 'which carries the Cloudflare credential');
});

Deno.test('resource keys: names, a prefix with a final *, never an ID', () => {
  for (
    const [kind, key, ok] of [
      ['workers', 'dash', true],
      ['workers', 'dash-*', true],
      ['workers', '*', true],
      ['workers', '**', false],
      ['kv', 'worker-CACHE (prod)', true],
      ['kv', ' x', false],
      ['kv', '', false],
      ['r2', 'a_b', false],
      ['queues', 'Jobs_1', true],
      ['pages', 'site', true],
      ['workers', 'aaaaaaaa-0000-4000-8000-000000000001', false],
    ] as const
  ) {
    assertEquals(
      cloudflareKeyProblem(kind, key) === null,
      ok,
      `${kind} ${key}`,
    );
  }
});

Deno.test('services.cloudflare in a home config: maps merge by key, an entry, allow and credential whole', () => {
  const merged = mergeConfigRaw(
    {
      services: {
        cloudflare: {
          ...CF,
          allow: ['account.read'],
          kv: { a: ['kv.read'], b: ['kv.read'] },
        },
      },
    },
    {
      services: {
        cloudflare: {
          credential: { source: { file: '/t' } },
          allow: ['kv.list'],
          kv: { b: ['kv.write'], c: [] },
        },
      },
    },
  );
  const cf = validateConfig(merged).services.cloudflare!;
  assertEquals(cf.credential, { source: { file: '/t' } });
  assertEquals(cf.account, ACCOUNT);
  assertEquals(cf.allow, ['kv.list']);
  assertEquals(cf.resources.kv, { a: ['kv.read'], b: ['kv.write'], c: [] });
});

Deno.test('the cloudflare entry is valid; its hand checks refuse what the proxy would', () => {
  const config = read({ workers: { dash: ['worker.deploy'] } });
  const entry = cloudflareEntry(
    generatePlaceholder(),
    config.services.cloudflare!,
  );
  const problems = (over: Record<string, unknown>) =>
    policyProblems(
      resolvePolicy(config, generatePlaceholder(), [
        { ...entry, ...over },
      ]),
    );
  assertEquals(problems({}), []);
  for (
    const bad of [
      { service: 'other' },
      { hosts: ['x.example.com'] },
      { rules: [] },
      {
        cloudflare: {
          ...entry.cloudflare,
          resources: { workers: { dash: ['kv.read'] } },
        },
      },
      {
        cloudflare: {
          ...entry.cloudflare,
          resources: { workers: { Dash: [] } },
        },
      },
      { cloudflare: { ...entry.cloudflare, allow: ['worker.read'] } },
    ]
  ) assert(problems(bad).length > 0, JSON.stringify(bad));
});

Deno.test("under an allowlist, worker.tail adds wrangler tail's host; nothing else does", () => {
  const pub = (groups: string[], hosts: string[]) => {
    const config = read({ workers: { dash: groups } }, {
      egress: { public: hosts },
    });
    return resolvePolicy(config, generatePlaceholder(), [
      cloudflareEntry(generatePlaceholder(), config.services.cloudflare!),
    ]).egress.public;
  };
  assertEquals(pub(['worker.tail'], ['a.com']), [
    'a.com',
    'tail.developers.workers.dev',
  ]);
  assertEquals(pub(['worker.deploy'], ['a.com']), ['a.com']);
  assertEquals(pub(['worker.tail'], ['*']), []);
});

Deno.test('the sandbox env: the stand-in, the account, no metrics; all reserved', () => {
  const env = {
    CLOUDFLARE_API_TOKEN: 'PH',
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    WRANGLER_SEND_METRICS: 'false',
  };
  assertEquals(cloudflareEnv('PH', ACCOUNT), env);
  assertEquals(
    credentialEnv('GH', undefined, [], undefined, {
      placeholder: 'PH',
      account: ACCOUNT,
    }),
    { ...env, GH_TOKEN: 'GH', DEVC_SBX_TOKEN: 'GH' },
  );
  for (const n of Object.keys(env)) {
    assertEquals(reservedEnvReason(n), `${n} is set by devc-sbx`);
  }
});

Deno.test('status rows: the account, the account groups, each resource', () => {
  const rows = (cf: Record<string, unknown>) =>
    credentialEntries(
      cloudflareEntry('PH', read(cf).services.cloudflare!),
      ['CLOUDFLARE_API_TOKEN'],
    );
  assertEquals(
    rows({
      allow: ['account.read'],
      workers: { dash: ['worker.deploy', 'worker.tail'], other: [] },
      kv: { 'dash-*': ['kv.read'] },
    }),
    [
      ['hosts', 'api.cloudflare.com'],
      ['auth', 'Authorization: Bearer'],
      ['env', 'CLOUDFLARE_API_TOKEN'],
      ['account', ACCOUNT],
      ['allow', 'account.read'],
      ['workers', 'dash (worker.deploy, worker.tail)'],
      ['', 'other (only as a binding)'],
      ['kv', 'dash-* (kv.read)'],
    ],
  );
  assertEquals(rows({}).at(-1), ['allow', 'nothing (no access)']);
});

Deno.test('changes between two blocks, a line per resource', () => {
  const block = (cf: Record<string, unknown>) =>
    cloudflareEntry('PH', read(cf).services.cloudflare!).cloudflare!;
  assertEquals(
    cloudflareChanges(
      block({ kv: { a: ['kv.read'], b: [] } }),
      block({ allow: ['account.read'], kv: { a: ['kv.write'], c: [] } }),
    ),
    [
      'services.cloudflare now allows account.read',
      'services.cloudflare.kv."a" now allows kv.write',
      'services.cloudflare.kv."b" removed',
      'services.cloudflare.kv."c" added: only binding it',
    ],
  );
});

Deno.test('policy: the applied groups with their resources; policy cloudflare lists every group', () => {
  const summary = summaryLines(RULESET, null).join('\n');
  assertStringIncludes(
    summary,
    `cloudflare · api.cloudflare.com · token: held by the proxy · account ${ACCOUNT}`,
  );
  assertStringIncludes(summary, '\n  worker.deploy  dash\n');
  assertStringIncludes(summary, '\n  workers only as bindings: dash-*\n');
  assertEquals(summary.includes('worker.delete  '), false);

  const full = serviceLines(RULESET, 'cloudflare', null)!.join('\n');
  assertStringIncludes(full, '\n  ✓ worker.deploy  dash  create, deploy');
  assertStringIncludes(full, '\n  ✓ kv.read  dash-cache  read keys');
  assertStringIncludes(full, '\n    worker.delete  delete the worker');
  assertStringIncludes(
    full,
    'zones, DNS, routes and custom domains are always refused',
  );
  for (const g of Object.keys(CLOUDFLARE_CATALOG.groups)) {
    assertStringIncludes(full, ` ${g}  `);
  }

  const none = structuredClone(RULESET);
  const cf = none.services.find((s) => s.name === 'cloudflare')!;
  cf.configured = false;
  const off = serviceLines(none, 'cloudflare', null)!.join('\n');
  assertStringIncludes(off, 'cloudflare · not configured');
  assertStringIncludes(off, 'Add "services.cloudflare" to config.jsonc');
});

Deno.test('details: the account in the example, no DNS, no placeholder', () => {
  const placeholder = generatePlaceholder();
  const text = serviceDetailsText({
    service: 'cloudflare',
    credential: cloudflareEntry(
      placeholder,
      read({ workers: { dash: [] } }).services.cloudflare!,
    ),
    env: [],
    rules: ['  r'],
    now: new Date(0),
  });
  assertStringIncludes(text, `client/v4/accounts/${ACCOUNT}/workers/scripts/`);
  assertStringIncludes(
    text,
    '$CLOUDFLARE_API_TOKEN (also /run/devc-sbx/services/cloudflare)',
  );
  assertStringIncludes(text, 'the user adds domains in the dashboard');
  assertEquals(text.includes(placeholder), false);
});

Deno.test('the catalog: every group is described and of a known kind', () => {
  for (const [g, v] of Object.entries(CLOUDFLARE_CATALOG.groups)) {
    assert(CLOUDFLARE_CATALOG.descriptions[g], g);
    assert(
      v.kind === undefined ||
        (CLOUDFLARE_KINDS as readonly string[]).includes(v.kind),
      g,
    );
  }
});

Deno.test('the starter config commented cloudflare block validates when uncommented', () => {
  const start = STARTER_CONFIG.indexOf('    // "cloudflare": {');
  assert(start > 0);
  const block = STARTER_CONFIG.slice(start).split('\n');
  const end = block.findIndex((l) => l === '    // },');
  const text = block.slice(0, end + 1)
    .map((l) => l.replace(/^ {4}\/\/ /, ''))
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n').replace(/,$/, '');
  const cf = parseConfig(`{ "services": { ${text} } }`, 'starter').services
    .cloudflare!;
  assertEquals(cf.resources.d1, { 'my-app': ['d1.query'] });
});
