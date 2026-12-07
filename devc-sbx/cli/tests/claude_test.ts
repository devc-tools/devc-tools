import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
  assertThrows,
} from '@std/assert';
import {
  anthropicPolicy,
  CLAUDE_PLACEHOLDER_RE,
  claudeKind,
  generateClaudePlaceholder,
  placeholderKind,
  readClaudeCredential,
} from '../claude.ts';
import { validateConfig } from '../config.ts';
import { SandboxError } from '../errors.ts';
import {
  generatePlaceholder,
  policyProblems,
  policySummary,
  resolvePolicy,
} from '../policy.ts';
import { FakeRunner } from './helpers.ts';

Deno.test('the kind comes from the prefix; anything else is refused without echoing it', () => {
  assertEquals(claudeKind('sk-ant-oat01-abc'), 'oauth');
  assertEquals(claudeKind('sk-ant-api03-abc'), 'api-key');
  for (const v of ['sk-ant-ort01-SECRETabc', 'ghp_SECRETabc', 'SECRETabc']) {
    const err = assertThrows(() => claudeKind(v), SandboxError);
    assertEquals(err.code, 2);
    assert(
      err.message.startsWith(
        'services.claude.credential: not a Claude token or API key',
      ),
    );
    assert(!err.message.includes('SECRET'), err.message);
  }
});

Deno.test('the Claude placeholder carries the kind prefix and is valid in the policy', () => {
  for (const kind of ['oauth', 'api-key'] as const) {
    const ph = generateClaudePlaceholder(kind);
    assertMatch(ph, CLAUDE_PLACEHOLDER_RE);
    assertEquals(placeholderKind(ph), kind);
    assertEquals(claudeKind(ph), kind);
    const config = validateConfig({
      services: { claude: { credential: { env: 'K' } } },
    });
    const policy = resolvePolicy(
      config,
      generatePlaceholder(),
      anthropicPolicy(ph),
    );
    assertEquals(policy.version, 2);
    assertEquals(policy.anthropic, {
      placeholder: ph,
      header: kind === 'oauth' ? 'authorization-bearer' : 'x-api-key',
      hosts: ['api.anthropic.com'],
    });
    assertEquals(policyProblems(policy), []);
    assertEquals(
      policySummary(policy).at(-1),
      `  claude: ${
        kind === 'oauth' ? 'setup token' : 'API key'
      } held by the proxy, used on api.anthropic.com`,
    );
    // A denied host is caught by hand (the schema cannot say it).
    assertEquals(
      policyProblems({
        ...policy,
        egress: { ...policy.egress, deny: ['*.anthropic.com'] },
      }).length,
      1,
    );
  }
});

Deno.test('readClaudeCredential: the value and its kind; a setup token needs claude or pi', async () => {
  const host = (v: string) => ({
    runner: new FakeRunner(),
    home: '/h',
    env: (n: string) => (n === 'K' ? v : undefined),
  });
  assertEquals(
    await readClaudeCredential(
      { env: 'K' },
      ['claude'],
      host('sk-ant-oat01-x'),
    ),
    { value: 'sk-ant-oat01-x', kind: 'oauth' },
  );
  assertEquals(
    await readClaudeCredential(
      { env: 'K' },
      ['opencode'],
      host('sk-ant-api03-x'),
    ),
    { value: 'sk-ant-api03-x', kind: 'api-key' },
  );
  const err = await assertRejects(
    () =>
      readClaudeCredential({ env: 'K' }, ['opencode'], host('sk-ant-oat01-x')),
    SandboxError,
  );
  assertEquals(err.code, 2);
  assert(err.message.includes('"claude" and "pi"'), err.message);
  // The module's own errors name the Claude key.
  const unset = await assertRejects(
    () => readClaudeCredential({ env: 'NOPE' }, ['claude'], host('')),
    SandboxError,
  );
  assertEquals(unset.code, 3);
  assert(unset.message.includes('services.claude.credential'), unset.message);
});
