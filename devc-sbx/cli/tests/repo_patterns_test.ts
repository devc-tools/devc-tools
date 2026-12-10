// `owner/<prefix>*` repo keys: the config syntax, the CLI's matcher (the shared cases the proxy's
// Policy.Repo also runs), and what lists every repo.

import { assertEquals, assertThrows } from '@std/assert';
import { matchRepo, type RepoEntry, validateConfig } from '../config.ts';
import { policyChanges, servicesSummary } from '../commands.ts';
import { policyProblems, resolvePolicy } from '../policy.ts';
import { SandboxError } from '../errors.ts';

const FIXTURE = new URL('../../schema/fixtures/repo-keys/', import.meta.url);
const PLACEHOLDER = 'devcsbx_' + 'A'.repeat(40);

function repos(r: Record<string, unknown>) {
  return { services: { github: { repos: r } } };
}

Deno.test('matchRepo: the shared repo-key cases (exact, then the longest prefix; case-insensitive)', async () => {
  const policy = JSON.parse(
    await Deno.readTextFile(new URL('policy.json', FIXTURE)),
  );
  const cases: Array<{ name: string; repo: string; key: string | null }> = JSON
    .parse(await Deno.readTextFile(new URL('cases.json', FIXTURE)));
  const entries = policy.github.repos as Record<string, RepoEntry>;
  // The fixture's keys are valid config keys too.
  validateConfig(repos(Object.fromEntries(
    Object.keys(entries).map((k) => [k, {}]),
  )));
  for (const c of cases) {
    const got = matchRepo(entries, c.repo);
    assertEquals(got?.key ?? null, c.key, c.name);
    if (got !== null) assertEquals(got.entry, entries[got.key], c.name);
  }
});

Deno.test('pattern keys in config: owner/<prefix>*, one * at the end; the duplicate check covers them', () => {
  const c = validateConfig({
    services: {
      github: {
        profiles: { readonly: { allow: ['repo.read'] } },
        repos: {
          'acme/*': 'readonly',
          'acme/svc-*': { push: [{ branch: 'agent/*' }] },
          'acme/api': {},
        },
      },
    },
  });
  assertEquals(Object.keys(c.services.github.repos), [
    'acme/*',
    'acme/svc-*',
    'acme/api',
  ]);
  // policy.json carries them as written, and validates.
  const policy = resolvePolicy(c, PLACEHOLDER);
  assertEquals(Object.keys(policy.github.repos), [
    'acme/*',
    'acme/svc-*',
    'acme/api',
  ]);
  assertEquals(policyProblems(policy), []);
  for (
    const bad of ['*/*', '*/x', 'acme/*-svc', 'acme/a*b', 'acme/**', 'acme/']
  ) {
    const err = assertThrows(
      () => validateConfig(repos({ [bad]: {} })),
      SandboxError,
    );
    assertEquals(
      err.message,
      `config.jsonc: services.github.repos.${
        JSON.stringify(bad)
      }: not owner/repo or owner/<prefix>*`,
    );
  }
  const err = assertThrows(
    () => validateConfig(repos({ 'acme/*': {}, 'ACME/*': {} })),
    SandboxError,
  );
  assertEquals(
    err.message,
    'config.jsonc: services.github.repos."ACME/*": listed twice (also as "acme/*"); repo names ignore case',
  );
});

Deno.test('servicesSummary counts pattern keys apart; policyChanges names them like any key', () => {
  assertEquals(
    servicesSummary(validateConfig(repos({
      'acme/*': { allow: ['repo.read'] },
      'acme/api': {},
      'me/x': {},
    }))),
    'github (2 repos, 1 pattern, 1 group)',
  );
  assertEquals(
    servicesSummary(validateConfig(repos({ 'acme/*': {}, 'o/*': {} }))),
    'github (no repos, 2 patterns)',
  );
  assertEquals(
    servicesSummary(validateConfig(repos({ 'acme/api': {} }))),
    'github (1 repo)',
  );
  const old = resolvePolicy(
    validateConfig(repos({ 'acme/api': {} })),
    PLACEHOLDER,
  );
  const now = resolvePolicy(
    validateConfig(repos({ 'acme/api': {}, 'acme/*': {} })),
    PLACEHOLDER,
  );
  assertEquals(policyChanges(old, now)[0].startsWith('acme/* added ('), true);
  assertEquals(policyChanges(now, old)[0], 'acme/* removed');
});
