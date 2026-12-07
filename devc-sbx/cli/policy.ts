// The resolved policy (`policy.json`) the proxy reads: the config's `github` and `egress` with
// every default filled, plus this sandbox's placeholder. Shape and rules:
// `devc-sbx/schema/policy.schema.json`, shared with the proxy.

import policySchema from '../schema/policy.schema.json' with { type: 'json' };
import type { SandboxConfig } from './config.ts';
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
  read: boolean;
  push: PolicyBranchRule[];
  tags: PolicyTagRule[];
  workflows: boolean;
}

export interface Policy {
  version: 1;
  placeholder: string;
  github: {
    repos: Record<string, PolicyRepo>;
    unlisted: 'refuse' | 'anonymous';
  };
  egress: {
    mode: 'open' | 'allowlist';
    private: 'deny' | 'allow';
    allow: string[];
    deny: string[];
  };
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** `devcsbx_` + 40 base62 characters from the system CSPRNG (rejection-sampled, unbiased). */
export function generatePlaceholder(): string {
  let out = 'devcsbx_';
  while (out.length < 48) {
    const bytes = crypto.getRandomValues(new Uint8Array(64));
    for (const b of bytes) {
      if (b < 248 && out.length < 48) out += BASE62[b % 62];
    }
  }
  return out;
}

export const PLACEHOLDER_RE = /^devcsbx_[0-9A-Za-z]{40}$/;

/** The policy for `config`, with `placeholder`. Pure. */
export function resolvePolicy(
  config: SandboxConfig,
  placeholder: string,
): Policy {
  const repos: Record<string, PolicyRepo> = {};
  for (const [name, entry] of Object.entries(config.services.github.repos)) {
    repos[name] = {
      read: entry.read ?? true,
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
  return {
    version: 1,
    placeholder,
    github: { repos, unlisted: config.services.github.unlisted },
    egress: {
      mode: config.egress.mode,
      private: config.egress.private,
      allow: [...config.egress.allow],
      deny: [...config.egress.deny],
    },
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
    const parts = [r.read ? 'fetch' : 'no fetch'];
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
  lines.push(`  unlisted repos: ${policy.github.unlisted}`);
  lines.push(
    policy.egress.mode === 'open'
      ? '  other sites: open'
      : `  other sites: only ${policy.egress.allow.join(', ') || '(none)'}`,
  );
  lines.push(
    policy.egress.private === 'deny'
      ? '  this machine and local network: refused'
      : '  this machine and local network: allowed (egress.private is "allow")',
  );
  const exceptions = policy.egress.private === 'deny'
    ? policy.egress.allow.filter(isException)
    : [];
  if (exceptions.length > 0) {
    lines.push(`  exceptions: ${exceptions.join(', ')}`);
  }
  if (policy.egress.deny.length > 0) {
    lines.push(`  always refused: ${policy.egress.deny.join(', ')}`);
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
