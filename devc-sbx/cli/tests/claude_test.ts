import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
  assertThrows,
} from '@std/assert';
import {
  CLAUDE_PLACEHOLDER_RE,
  claudeEntry,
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
        'services.claude.credential.source: not a Claude token or API key',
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
      services: { claude: { credential: { source: { env: 'K' } } } },
    });
    const entry = claudeEntry(ph);
    const policy = resolvePolicy(config, generatePlaceholder(), [entry]);
    assertEquals(policy.version, 1);
    assertEquals(policy.credentials, [{
      service: 'claude',
      placeholder: ph,
      hosts: ['api.anthropic.com'],
      auth: kind === 'oauth' ? 'bearer' : { header: 'x-api-key' },
      rules: [{ methods: ['*'], paths: ['/**'] }],
    }]);
    assertEquals(policyProblems(policy), []);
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
  assert(
    unset.message.includes('services.claude.credential.source'),
    unset.message,
  );
});
