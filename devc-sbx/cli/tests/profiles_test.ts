// services.github.profiles: named repo rule sets, expanded in the CLI (never in policy.json).

import { assertEquals, assertThrows } from '@std/assert';
import { validateConfig } from '../config.ts';
import { liveChanges } from '../config_diff.ts';
import { resolvePolicy } from '../policy.ts';
import {
  annotate,
  type Ruleset,
  type RulesetGroup,
  serviceLines,
} from '../policy_view.ts';
import { SandboxError } from '../errors.ts';

const PLACEHOLDER = 'devcsbx_' + 'A'.repeat(40);

const WORK = {
  push: [{ branch: '*', force: true }],
  pushDefaultBranch: { branch: 'main' },
  allow: ['repo.read', 'pr.create', 'pr.comment'],
};

function github(gh: Record<string, unknown>): unknown {
  return { services: { github: gh } };
}

function usage(raw: unknown, opts: { resolveProfiles?: boolean } = {}) {
  const err = assertThrows(
    () => validateConfig(raw, opts),
    SandboxError,
  );
  assertEquals(err.code, 2);
  return err.message;
}

Deno.test('a repo entry: a profile name, an object with use and overrides, or a plain object', () => {
  const c = validateConfig(github({
    profiles: { work: WORK, readonly: { allow: ['repo.read'] } },
    repos: {
      'acme/api': 'work',
      'acme/infra': { use: 'work', workflows: true },
      'acme/docs': { use: 'work', allow: ['repo.read'] },
      'me/scratch': { push: [{ branch: '*' }] },
      'me/other': {},
    },
  }));
  const repos = c.services.github.repos;
  assertEquals(repos['acme/api'], {
    ...WORK,
    profile: 'work',
    allowFrom: 'profile',
  });
  assertEquals(repos['acme/infra'], {
    ...WORK,
    workflows: true,
    profile: 'work',
    allowFrom: 'profile',
  });
  // An override replaces the profile's key; lists are never concatenated.
  assertEquals(repos['acme/docs'], {
    push: WORK.push,
    pushDefaultBranch: WORK.pushDefaultBranch,
    allow: ['repo.read'],
    profile: 'work',
    allowFrom: 'repo',
  });
  assertEquals(repos['me/scratch'], { push: [{ branch: '*' }] });
  assertEquals(repos['me/other'], {});
  assertEquals(Object.keys(c.services.github.profiles), ['work', 'readonly']);
  // An entry gets its own copy: the profile is not shared.
  repos['acme/api'].push!.push({ branch: 'x' });
  assertEquals(c.services.github.profiles.work.push!.length, 1);
  // A profile no repo uses is valid.
  validateConfig(github({ profiles: { spare: {} } }));
});

Deno.test('profile errors name the key', () => {
  assertEquals(
    usage(github({
      profiles: { work: WORK, readonly: {} },
      repos: { 'acme/api': 'wrok' },
    })),
    'config.jsonc: services.github.repos."acme/api": no profile "wrok" (profiles: readonly, work)',
  );
  assertEquals(
    usage(github({ repos: { 'acme/api': { use: 'x' } } })),
    'config.jsonc: services.github.repos."acme/api".use: no profile "x" (no profiles defined)',
  );
  assertEquals(
    usage(github({ profiles: { Work: {} } })),
    'config.jsonc: services.github.profiles."Work": a profile name is lower-case letters, digits and -',
  );
  assertEquals(
    usage(github({ profiles: { work: { use: 'other' } } })),
    'config.jsonc: services.github.profiles.work.use: unknown key',
  );
  assertEquals(
    usage(github({ profiles: { work: { allow: ['nope.read'] } } })).startsWith(
      'config.jsonc: services.github.profiles.work.allow',
    ),
    true,
  );
  assertEquals(
    usage(github({ repos: { 'acme/api': { use: 'work', extra: 1 } } })),
    'config.jsonc: services.github.repos."acme/api".extra: unknown key',
  );
  assertEquals(
    usage(github({ repos: { 'acme/api': { use: 3 } } })),
    'config.jsonc: services.github.repos."acme/api".use: must be a non-empty string',
  );
  // Not resolving (a home's file alone): the syntax only.
  validateConfig(github({ repos: { 'acme/api': 'work' } }), {
    resolveProfiles: false,
  });
  assertEquals(
    usage(github({ repos: { 'acme/api': 'Work!' } }), {
      resolveProfiles: false,
    }),
    'config.jsonc: services.github.repos."acme/api": "Work!" is not a profile name (lower-case letters, digits and -)',
  );
});

Deno.test('resolvePolicy: a profile-based config gives the policy of the same config written out', () => {
  const viaProfile = validateConfig(github({
    allow: ['user.read'],
    profiles: { work: WORK },
    repos: {
      'acme/api': 'work',
      'acme/infra': { use: 'work', workflows: true, allow: ['repo.read'] },
    },
  }));
  const inFull = validateConfig(github({
    allow: ['user.read'],
    repos: {
      'acme/api': WORK,
      'acme/infra': { ...WORK, workflows: true, allow: ['repo.read'] },
    },
  }));
  const a = resolvePolicy(viaProfile, PLACEHOLDER);
  assertEquals(a, resolvePolicy(inFull, PLACEHOLDER));
  assertEquals(JSON.stringify(a).includes('profile'), false);
});

Deno.test('liveChanges: an older applied.json (no profiles, no profile) is not a change; editing a profile changes each repo using it', () => {
  const older = validateConfig(github({ repos: { 'acme/api': WORK } }));
  delete (older.services.github as { profiles?: unknown }).profiles;
  const applied = {
    config: older,
    devc: null,
    checkouts: [],
    frozen: { repos: 0, worktrees: 0 },
    claudeKind: null,
  };
  const now = validateConfig(github({
    profiles: { work: WORK },
    repos: { 'acme/api': 'work' },
  }));
  assertEquals(liveChanges(applied, now), []);
  const edited = validateConfig(github({
    profiles: { work: { ...WORK, allow: ['repo.read'] } },
    repos: { 'acme/api': 'work', 'acme/web': { use: 'work' } },
  }));
  assertEquals(liveChanges({ ...applied, config: now }, edited), [
    'services.github.repos."acme/api".allow',
    'services.github.repos."acme/web"',
  ]);
  // A pushDefaultBranch change alone is a live change too.
  const locked = validateConfig(github({
    profiles: { work: WORK },
    repos: { 'acme/api': { use: 'work', pushDefaultBranch: false } },
  }));
  assertEquals(liveChanges({ ...applied, config: now }, locked), [
    'services.github.repos."acme/api".pushDefaultBranch',
  ]);
});

function group(name: string): RulesetGroup {
  return { name, applied: true, rules: [] };
}

function ruleset(): Ruleset {
  const git = {
    fetch: true,
    push: [],
    tags: [],
    workflows: false,
    web: true,
  };
  return {
    services: [{
      name: 'github',
      configured: true,
      unlisted: 'refuse',
      account: { groups: [] },
      repos: [
        {
          repo: 'acme/api',
          git,
          groups: [group('repo.read'), group('(public)')],
        },
        { repo: 'acme/docs', git, groups: [group('repo.read')] },
        { repo: 'me/other', git, groups: [group('repo.read')] },
      ],
      checks: [],
    }],
    egress: { any: true, hosts: [], deny: [], private_exceptions: [] },
    private: 'refused',
  };
}

Deno.test('the policy view: each repo its profile, each group the key that turns it on', () => {
  const config = validateConfig(github({
    profiles: { work: WORK },
    repos: {
      'acme/api': 'work',
      'acme/docs': { use: 'work', allow: ['repo.read'] },
      'me/other': { allow: ['repo.read'] },
    },
  }));
  const rs = annotate(ruleset(), config, { source: 'config' });
  const [api, docs, other] = rs.services[0].repos!;
  assertEquals(api.profile, 'work');
  assertEquals(api.groups.map((g) => g.config), [
    'services.github.profiles.work.allow',
    undefined,
  ]);
  assertEquals(docs.profile, 'work');
  assertEquals(
    docs.groups[0].config,
    'services.github.repos."acme/docs".allow',
  );
  assertEquals('profile' in other, false);
  assertEquals(
    other.groups[0].config,
    'services.github.repos."me/other".allow',
  );
  const text = serviceLines(rs, 'github', null)!;
  assertEquals(text.includes('acme/api (profile work)'), true, text.join('\n'));
  assertEquals(text.includes('acme/docs (profile work)'), true);
  assertEquals(
    text.includes('me/other (services.github.repos."me/other".allow)'),
    true,
  );
  // An applied config from before profiles (no profile on entries), or none: no profile.
  const plain = annotate(ruleset(), null, { source: 'config' });
  assertEquals(plain.services[0].repos!.some((r) => 'profile' in r), false);
  assertEquals(
    plain.services[0].repos![0].groups[0].config,
    'services.github.repos."acme/api".allow',
  );
});

Deno.test('pushDefaultBranch in a profile: a repo entry replaces it, with another branch or false', () => {
  const repos = validateConfig(github({
    profiles: { work: WORK },
    repos: {
      'acme/api': 'work',
      'acme/legacy': { use: 'work', pushDefaultBranch: { branch: 'master' } },
      'acme/locked': { use: 'work', pushDefaultBranch: false },
    },
  })).services.github.repos;
  assertEquals(repos['acme/api'].pushDefaultBranch, { branch: 'main' });
  assertEquals(repos['acme/legacy'].pushDefaultBranch, { branch: 'master' });
  assertEquals(repos['acme/locked'].pushDefaultBranch, false);
  assertEquals(repos['acme/locked'].push, WORK.push);
});
