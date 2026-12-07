// The resolved policy (`policy.json`) the proxy reads: the config's `github` and `egress` with
// every default filled, plus this sandbox's placeholder. The config's `egress` maps onto the
// policy's: `"*"` in `allow` is mode `open` (else `allowlist`), and `private` is always `deny`
// (an exact host:port in `allow` is the only private exception). Shape and rules:
// `devc-sbx/schema/policy.schema.json`, shared with the proxy.

import policySchema from '../schema/policy.schema.json' with { type: 'json' };
import { denyCovers, EGRESS_ANY, type SandboxConfig } from './config.ts';
import { validateSchema } from './schema.ts';
import { SandboxError } from './errors.ts';

export interface PolicyBranchRule {
  branch: string;
  default: boolean;
  force: boolean;
  delete: boolean;
}

export interface PolicyTagRule {
  tag: string;
  force: boolean;
  delete: boolean;
}

export interface PolicyRepo {
  /** Always true: a listed repo can always be fetched (the config's `read` was removed). */
  read: true;
  push: PolicyBranchRule[];
  tags: PolicyTagRule[];
  workflows: boolean;
}

/** The Claude credential's block (policy version 2): its placeholder, header and hosts. */
export interface PolicyAnthropic {
  placeholder: string;
  header: 'authorization-bearer' | 'x-api-key';
  hosts: string[];
}

export interface Policy {
  /** 2 with `anthropic`, else 1 (so a proxy from before version 2 still reloads it). */
  version: 1 | 2;
  placeholder: string;
  github: {
    repos: Record<string, PolicyRepo>;
    unlisted: 'refuse' | 'anonymous';
  };
  egress: {
    mode: 'open' | 'allowlist';
    /** Always `deny`: the CLI never writes the proxy's `allow`. */
    private: 'deny';
    allow: string[];
    deny: string[];
  };
  /** Present when `services.claude` is configured. */
  anthropic?: PolicyAnthropic;
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * `DEVCSBX_` + 40 base62 characters from the system CSPRNG (rejection-sampled, unbiased). Upper
 * case so a stand-in is easy to tell from a real token at a glance.
 */
export function generatePlaceholder(): string {
  let out = 'DEVCSBX_';
  while (out.length < 48) {
    const bytes = crypto.getRandomValues(new Uint8Array(64));
    for (const b of bytes) {
      if (b < 248 && out.length < 48) out += BASE62[b % 62];
    }
  }
  return out;
}

/** A placeholder: `DEVCSBX_`, or `devcsbx_` (made before 2026-12-07; still running sandboxes). */
export const PLACEHOLDER_RE = /^(?:DEVCSBX|devcsbx)_[0-9A-Za-z]{40}$/;

/**
 * The policy for `config`, with `placeholder`, and the Claude credential's block when one is
 * configured. Pure.
 */
export function resolvePolicy(
  config: SandboxConfig,
  placeholder: string,
  anthropic?: PolicyAnthropic,
): Policy {
  const repos: Record<string, PolicyRepo> = {};
  for (const [name, entry] of Object.entries(config.services.github.repos)) {
    repos[name] = {
      read: true,
      push: (entry.push ?? []).map((r) => ({
        branch: r.branch,
        default: r.default ?? false,
        force: r.force ?? false,
        delete: r.delete ?? false,
      })),
      tags: (entry.tags ?? []).map((r) => ({
        tag: r.tag,
        force: r.force ?? false,
        delete: r.delete ?? false,
      })),
      workflows: entry.workflows ?? false,
    };
  }
  const open = config.egress.allow.includes(EGRESS_ANY);
  return {
    version: anthropic === undefined ? 1 : 2,
    placeholder,
    // Repos not listed follow egress: open lets public ones through without the credential (as
    // their archives on codeload.github.com already are); an allowlist refuses them.
    github: { repos, unlisted: open ? 'anonymous' : 'refuse' },
    egress: {
      mode: open ? 'open' : 'allowlist',
      private: 'deny',
      allow: config.egress.allow.filter((h) => h !== EGRESS_ANY),
      deny: [...config.egress.deny],
    },
    ...(anthropic === undefined ? {} : { anthropic }),
  };
}

/**
 * The problems with a policy: the schema's, plus the one rule the schema cannot state — a repo
 * listed twice under names that differ only in case. Empty when valid.
 */
export function policyProblems(policy: unknown): string[] {
  const problems = validateSchema(
    policySchema as Record<string, unknown>,
    policy,
  );
  problems.push(...anthropicDenied(policy));
  const repos = (policy as { github?: { repos?: unknown } })?.github?.repos;
  if (typeof repos === 'object' && repos !== null) {
    const seen = new Map<string, string>();
    for (const name of Object.keys(repos)) {
      const other = seen.get(name.toLowerCase());
      if (other !== undefined) {
        problems.push(
          `$.github.repos: "${name}" and "${other}" are the same repo (names ignore case)`,
        );
      }
      seen.set(name.toLowerCase(), name);
    }
  }
  return problems;
}

/** The Claude credential's hosts that `egress.deny` also names: a rule the schema cannot state. */
function anthropicDenied(policy: unknown): string[] {
  const p = policy as {
    anthropic?: { hosts?: unknown };
    egress?: { deny?: unknown };
  };
  const hosts = p?.anthropic?.hosts;
  const deny = p?.egress?.deny;
  if (!Array.isArray(hosts) || !Array.isArray(deny)) return [];
  const out: string[] = [];
  for (const h of hosts) {
    for (const d of deny) {
      if (typeof h === 'string' && typeof d === 'string' && denyCovers(d, h)) {
        out.push(`$.anthropic.hosts: "${h}" is also in egress.deny ("${d}")`);
      }
    }
  }
  return out;
}

/** Throws (exit 2) when `policy` is not valid. */
export function assertValidPolicy(policy: Policy): void {
  const problems = policyProblems(policy);
  if (problems.length > 0) {
    throw new SandboxError(
      `the resolved policy is not valid:\n  ${problems.join('\n  ')}`,
      2,
    );
  }
}

/** The policy as written to disk: 2-space JSON and a trailing newline. */
export function policyText(policy: Policy): string {
  return JSON.stringify(policy, null, 2) + '\n';
}

/** One line per repo, for `status` and `up`. */
export function policySummary(policy: Policy): string[] {
  const lines: string[] = [];
  const names = Object.keys(policy.github.repos).sort();
  if (names.length === 0) lines.push('  repos: none listed');
  for (const name of names) {
    const r = policy.github.repos[name];
    const parts = ['fetch'];
    parts.push(
      r.push.length === 0
        ? 'no pushes'
        : `push ${r.push.map((p) => p.branch).join(', ')}`,
    );
    if (r.tags.length > 0) {
      parts.push(`tags ${r.tags.map((t) => t.tag).join(', ')}`);
    }
    if (r.workflows && (r.push.length > 0 || r.tags.length > 0)) {
      parts.push('workflow changes allowed');
    }
    lines.push(`  ${name}: ${parts.join('; ')}`);
  }
  lines.push(
    policy.github.unlisted === 'anonymous'
      ? '  repos not listed: public ones without your credential (egress open)'
      : '  repos not listed: refused (egress allowlist)',
  );
  lines.push(
    policy.egress.mode === 'open'
      ? '  other sites: open'
      : `  other sites: only ${policy.egress.allow.join(', ') || '(none)'}`,
  );
  lines.push('  this machine and local network: refused');
  const exceptions = policy.egress.allow.filter(isException);
  if (exceptions.length > 0) {
    lines.push(`  exceptions: ${exceptions.join(', ')}`);
  }
  if (policy.egress.deny.length > 0) {
    lines.push(`  always refused: ${policy.egress.deny.join(', ')}`);
  }
  if (policy.anthropic !== undefined) {
    lines.push(
      `  claude: ${
        policy.anthropic.header === 'x-api-key' ? 'API key' : 'setup token'
      } held by the proxy, used on ${policy.anthropic.hosts.join(', ')}`,
    );
  }
  return lines;
}

/**
 * An `egress.allow` entry that is also a private-address exception: an exact host (no `*.`)
 * with a port.
 */
export function isException(entry: string): boolean {
  return !entry.startsWith('*.') && /:[0-9]+$/.test(entry) &&
    (!entry.startsWith('[') || /\]:[0-9]+$/.test(entry));
}
