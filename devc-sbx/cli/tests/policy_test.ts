import {
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertThrows,
} from '@std/assert';
import { SandboxError } from '../errors.ts';
import { validateConfig } from '../config.ts';
import {
  generatePlaceholder,
  PLACEHOLDER_RE,
  policyProblems,
  policySummary,
  repoText,
  resolvePolicy,
} from '../policy.ts';
import { jiraEntry } from '../jira.ts';
import { policyFileText } from '../commands.ts';

const SCHEMA_DIR = new URL('../../schema/', import.meta.url);

async function jsonFiles(dir: URL): Promise<[string, unknown][]> {
  const out: [string, unknown][] = [];
  for await (const e of Deno.readDir(dir)) {
    const url = e.isDirectory
      ? new URL(`${e.name}/policy.json`, dir)
      : new URL(e.name, dir);
    if (!e.isDirectory && !e.name.endsWith('.json')) continue;
    out.push([e.name, JSON.parse(await Deno.readTextFile(url))]);
  }
  return out.sort(([a], [b]) => a < b ? -1 : 1);
}

Deno.test('every shared fixture policy validates against the schema', async () => {
  const fixtures = await jsonFiles(new URL('fixtures/', SCHEMA_DIR));
  assertNotEquals(fixtures.length, 0);
  for (const [name, policy] of fixtures) {
    assertEquals(policyProblems(policy), [], name);
  }
});

Deno.test('every shared invalid policy is refused (duplicate case by hand)', async () => {
  const invalid = await jsonFiles(new URL('invalid/', SCHEMA_DIR));
  assertNotEquals(invalid.length, 0);
  for (const [name, policy] of invalid) {
    assertNotEquals(policyProblems(policy), [], name);
  }
});

Deno.test('placeholders are DEVCSBX_ + 40 base62 and fresh each time; devcsbx_ still valid', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const p = generatePlaceholder();
    assertMatch(p, /^DEVCSBX_[0-9A-Za-z]{40}$/);
    assertMatch(p, PLACEHOLDER_RE);
    seen.add(p);
  }
  assertEquals(seen.size, 200);
  // A sandbox started before the change still reloads.
  assertMatch('devcsbx_' + 'a'.repeat(40), PLACEHOLDER_RE);
  assertEquals(PLACEHOLDER_RE.test('DevcSbx_' + 'a'.repeat(40)), false);
});

Deno.test('resolution fills every default and validates', () => {
  const config = validateConfig({
    services: {
      github: {
        allow: ['user.read'],
        repos: {
          'o/r': {
            push: [{ branch: '*', force: true }],
            pushDefaultBranch: { branch: 'main' },
            tags: [{ tag: 'v*' }],
            workflows: true,
            allow: ['repo.read', 'pr.merge'],
          },
          'o/ro': {},
        },
      },
    },
    egress: { public: ['example.com'] },
  });
  const placeholder = generatePlaceholder();
  const policy = resolvePolicy(config, placeholder);
  assertEquals(policy, {
    version: 1,
    placeholder,
    github: {
      allow: ['user.read'],
      repos: {
        'o/r': {
          read: true,
          push: [
            { branch: '*', default: false, force: true, delete: false },
            { branch: 'main', default: true, force: false, delete: false },
          ],
          tags: [{ tag: 'v*', force: false, delete: false }],
          workflows: true,
          allow: ['repo.read', 'pr.merge'],
        },
        'o/ro': {
          read: true,
          push: [],
          tags: [],
          workflows: false,
          allow: [],
        },
      },
      unlisted: 'refuse',
    },
    egress: {
      mode: 'allowlist',
      public: ['example.com'],
      private: [],
      deny: [],
    },
    credentials: [],
  });
  assertEquals(policyProblems(policy), []);
});

Deno.test('workflows passes through and a non-boolean is refused', () => {
  const placeholder = generatePlaceholder();
  const off = resolvePolicy(
    validateConfig({
      services: { github: { repos: { 'o/r': { workflows: false } } } },
    }),
    placeholder,
  );
  assertEquals(off.github.repos['o/r'].workflows, false);
  const on = resolvePolicy(
    validateConfig({
      services: { github: { repos: { 'o/r': { workflows: true } } } },
    }),
    placeholder,
  );
  assertEquals(on.github.repos['o/r'].workflows, true);
  assertEquals(policyProblems(on), []);
  assertNotEquals(
    policyProblems({
      ...on,
      github: { ...on.github, repos: { 'o/r': { workflows: 'yes' } } },
    }),
    [],
  );
  const err = assertThrows(() =>
    validateConfig({
      services: { github: { repos: { 'o/r': { workflows: 1 } } } },
    })
  );
  assertEquals((err as SandboxError).code, 2);
});

Deno.test('the schema check catches what a hand-built policy gets wrong', () => {
  const good = resolvePolicy(validateConfig({}), generatePlaceholder());
  assertEquals(policyProblems(good), []);
  assertNotEquals(policyProblems({ ...good, placeholder: 'x' }), []);
  assertNotEquals(policyProblems({ ...good, extra: 1 }), []);
  assertNotEquals(
    policyProblems({
      ...good,
      github: {
        repos: { 'o/r': { push: [{ branch: 'm*', default: true }] } },
      },
    }),
    [],
  );
});

Deno.test('egress keys resolve, with defaults, and validate', () => {
  const placeholder = generatePlaceholder();
  const def = resolvePolicy(validateConfig({}), placeholder);
  // public: ["*"] (the default) is the proxy's open mode.
  assertEquals(def.egress, {
    mode: 'open',
    public: [],
    private: [],
    deny: [],
  });
  assertEquals(policyProblems(def), []);
  const open = resolvePolicy(
    validateConfig({
      egress: {
        public: ['*', 'a.b'],
        private: ['host.docker.internal:5432', '*.corp.example'],
      },
    }),
    placeholder,
  );
  assertEquals(open.egress, {
    mode: 'open',
    public: ['a.b'],
    private: ['host.docker.internal:5432', '*.corp.example'],
    deny: [],
  });
  const full = resolvePolicy(
    validateConfig({
      egress: {
        public: ['*.x.org:1'],
        private: ['host.docker.internal:5432', '[fd00::5]:80'],
        deny: ['*.example.net', 'm.example.org:443'],
      },
    }),
    placeholder,
  );
  assertEquals(full.egress.mode, 'allowlist');
  assertEquals(full.egress.private, [
    'host.docker.internal:5432',
    '[fd00::5]:80',
  ]);
  assertEquals(full.egress.deny, ['*.example.net', 'm.example.org:443']);
  assertEquals(policyProblems(full), []);
  const none = resolvePolicy(
    validateConfig({ egress: { public: [] } }),
    placeholder,
  );
  assertEquals(none.egress.mode, 'allowlist');
  assertEquals(none.egress.public, []);
  assertNotEquals(
    policyProblems({ ...def, egress: { ...def.egress, private: ['A.b'] } }),
    [],
  );
  assertNotEquals(
    policyProblems({ ...def, egress: { ...def.egress, deny: ['github.com'] } }),
    [],
  );
  assertNotEquals(
    policyProblems({ ...def, egress: { ...def.egress, public: ['a.b:0'] } }),
    [],
  );
});

Deno.test('repos not listed follow egress: open lets public ones through, an allowlist refuses', () => {
  const placeholder = generatePlaceholder();
  const resolve = (egress: unknown) =>
    resolvePolicy(validateConfig({ egress }), placeholder);
  for (
    const egress of [undefined, { public: ['*'] }, {
      public: ['*'],
      private: ['h.test:5432'],
    }]
  ) {
    const p = resolve(egress);
    assertEquals(p.github.unlisted, 'anonymous');
    assertEquals(policyProblems(p), []);
    assertEquals(
      policySummary(p).includes(
        'other GitHub repos: public ones, without your credential',
      ),
      true,
    );
  }
  for (const egress of [{ public: [] }, { public: ['registry.npmjs.org'] }]) {
    const p = resolve(egress);
    assertEquals(p.github.unlisted, 'refuse');
    assertEquals(policyProblems(p), []);
    assertEquals(
      policySummary(p).includes(
        'other GitHub repos: refused',
      ),
      true,
    );
  }
});

Deno.test('policySummary: local network, private hosts and the deny list', () => {
  const summary = (egress: unknown) =>
    policySummary(
      resolvePolicy(
        validateConfig({ egress }),
        generatePlaceholder(),
      ),
    );
  const def = summary(undefined);
  assertEquals(def.slice(-2), [
    'other sites: open',
    'this machine and local network: refused',
  ]);
  assertEquals(
    summary({
      public: ['registry.npmjs.org', '*.x.org:8443'],
      private: ['host.docker.internal:5432', '[fd00::5]:80'],
      deny: ['*.example.net', 'm.example.org:443'],
    }).slice(-3),
    [
      'other sites: only registry.npmjs.org, *.x.org:8443',
      'this machine and local network: only host.docker.internal:5432, [fd00::5]:80',
      'always refused: *.example.net, m.example.org:443',
    ],
  );
  assertEquals(summary({ public: ['registry.npmjs.org'] }).slice(-2), [
    'other sites: only registry.npmjs.org',
    'this machine and local network: refused',
  ]);
  assertEquals(
    summary({ public: ['*'], private: ['*.corp.example'] }).slice(-2),
    [
      'other sites: open',
      'this machine and local network: only *.corp.example',
    ],
  );
});

Deno.test('policySummary: repos fetch only or with their rules; none listed', () => {
  const summary = (repos: unknown) =>
    policySummary(
      resolvePolicy(
        validateConfig({ services: { github: { repos } } }),
        generatePlaceholder(),
      ),
    );
  assertEquals(summary({}).slice(0, 2), [
    'GitHub repos: none listed',
    'other GitHub repos: public ones, without your credential',
  ]);
  assertEquals(
    summary({
      'acme/web': {},
      'acme/api': {
        push: [{ branch: 'feature/*' }, { branch: 'release/*' }],
        tags: [{ tag: 'v*' }],
        workflows: true,
      },
      'acme/docs': { workflows: true },
    }).slice(0, 3),
    [
      'acme/api: fetch; push feature/*, release/*; tags v*; workflow changes allowed',
      'acme/docs: fetch only',
      'acme/web: fetch only',
    ],
  );
});

Deno.test('pushDefaultBranch becomes the proxy\'s "default": true rule; false and absent add none', () => {
  const policy = resolvePolicy(
    validateConfig({
      services: {
        github: {
          repos: {
            'o/main': {
              push: [{ branch: '*' }],
              pushDefaultBranch: { branch: 'main', force: true },
            },
            'o/none': { push: [{ branch: '*' }], pushDefaultBranch: false },
            'o/absent': { push: [{ branch: '*' }] },
          },
        },
      },
    }),
    generatePlaceholder(),
  );
  const repos = policy.github.repos;
  assertEquals(repos['o/main'].push, [
    { branch: '*', default: false, force: false, delete: false },
    { branch: 'main', default: true, force: true, delete: false },
  ]);
  assertEquals(repos['o/none'].push, repos['o/absent'].push);
  assertEquals(repos['o/none'].push, [
    { branch: '*', default: false, force: false, delete: false },
  ]);
  assertEquals(policyProblems(policy), []);
  assertEquals(
    repoText(repos['o/main']),
    'fetch; push *; push default branch main (force)',
  );
  assertEquals(repoText(repos['o/none']), 'fetch; push *');
});

// ---- /etc/devc-sbx/policy.txt ----

function accessConfig(jira: boolean) {
  return validateConfig({
    egress: { public: ['registry.npmjs.org'] },
    services: {
      github: {
        allow: ['user.read'],
        repos: {
          'acme/api': {
            pushDefaultBranch: { branch: 'main' },
            allow: ['repo.read', 'pr.comment'],
          },
          'acme/docs': {},
        },
      },
      ...(jira
        ? {
          jira: {
            credential: { source: { env: 'JIRA_SBX_TOKEN' } },
            site: 'acme.atlassian.net',
            email: 'me@example.org',
            allow: ['issue.read'],
          },
        }
        : {}),
    },
  });
}

const WHEN = new Date(Date.UTC(2026, 11, 16, 15, 4, 5, 123));

const FILE_HEAD = [
  "# What this sandbox may do. Written by devc-sbx on the user's computer from the user's",
  '# rules, and rewritten when they change: read it again rather than remembering it.',
  '# Anything not listed is refused; a refusal\'s message starts with "devc-sbx:".',
  'updated: 2026-12-16T15:04:05Z',
  '',
  'policy:',
  '  GitHub API, no repo: user.read',
  '  acme/api: fetch; push default branch main; api repo.read, pr.comment',
  '  acme/docs: fetch only',
  '  other GitHub repos: refused',
];

Deno.test('policy.txt: the status lines under policy: and services:, two spaces less indented', () => {
  const config = accessConfig(true);
  const jiraPh = generatePlaceholder();
  const policy = resolvePolicy(config, generatePlaceholder(), [
    jiraEntry(jiraPh, config.services.jira!, '0123'),
  ]);
  assertEquals(
    policyFileText(policy, config, WHEN),
    [
      ...FILE_HEAD,
      '  other sites: only registry.npmjs.org, acme.atlassian.net',
      '  this machine and local network: refused',
      '',
      'services:',
      '  jira (acme.atlassian.net):',
      '    hosts: api.atlassian.com',
      '    auth:  Authorization: Basic (user me@example.org)',
      '    token: /run/devc-sbx/services/jira',
      '    allow: issue.read',
      '',
    ].join('\n'),
  );
  // The details files that exist are listed last, names padded to the widest + 2.
  assertEquals(
    policyFileText(policy, config, WHEN, ['github', 'jira']).split('\n')
      .slice(-5).join('\n'),
    [
      '',
      'details (how to call each service, its exact rules, an example):',
      '  github  /etc/devc-sbx/services/github.txt',
      '  jira    /etc/devc-sbx/services/jira.txt',
      '',
    ].join('\n'),
  );
  // No services: no services: block.
  const bare = accessConfig(false);
  assertEquals(
    policyFileText(resolvePolicy(bare, generatePlaceholder()), bare, WHEN),
    [
      ...FILE_HEAD,
      '  other sites: only registry.npmjs.org',
      '  this machine and local network: refused',
      '',
    ].join('\n'),
  );
});

Deno.test('policy.txt holds no placeholder, credential or secret path', () => {
  const config = accessConfig(true);
  const ph = generatePlaceholder();
  const jiraPh = generatePlaceholder();
  const policy = resolvePolicy(config, ph, [
    jiraEntry(jiraPh, config.services.jira!, '0123'),
  ]);
  const text = policyFileText(policy, config, WHEN);
  for (const bad of [ph, jiraPh, 'devcsbx_', 'JIRA_SBX_TOKEN', 'secrets/']) {
    assertEquals(text.toLowerCase().includes(bad.toLowerCase()), false, bad);
  }
});
