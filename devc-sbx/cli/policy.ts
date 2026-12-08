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

/**
 * The Jira credential's block (policy version 3): its placeholder, the Basic user part, the site
 * and its cloud id, the one host the token is swapped on, and whether writes pass.
 */
export interface PolicyJira {
  placeholder: string;
  email: string;
  site: string;
  cloudId: string;
  hosts: string[];
  write: boolean;
}

export interface Policy {
  /**
   * 3 with `jira`, else 2 with `anthropic`, else 1 (so an older proxy still reloads what it
   * knows).
   */
  version: 1 | 2 | 3;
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
  /** Present when `services.jira` is configured. */
  jira?: PolicyJira;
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
 * The policy for `config`, with `placeholder`, and the Claude and Jira credentials' blocks when
 * they are configured. Pure.
 */
export function resolvePolicy(
  config: SandboxConfig,
  placeholder: string,
  anthropic?: PolicyAnthropic,
  jira?: PolicyJira,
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
    version: jira !== undefined ? 3 : anthropic !== undefined ? 2 : 1,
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
    ...(jira === undefined ? {} : { jira }),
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
  problems.push(...anthropicDenied(policy), ...jiraHandChecks(policy));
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

/**
 * The Jira block's rules the schema cannot state: its placeholder is neither the GitHub nor the
 * Claude one, and neither its host nor the site is in `egress.deny`.
 */
function jiraHandChecks(policy: unknown): string[] {
  const p = policy as {
    placeholder?: unknown;
    anthropic?: { placeholder?: unknown };
    jira?: { placeholder?: unknown; hosts?: unknown; site?: unknown };
    egress?: { deny?: unknown };
  };
  const j = p?.jira;
  if (typeof j !== 'object' || j === null) return [];
  const out: string[] = [];
  if (
    typeof j.placeholder === 'string' &&
    (j.placeholder === p.placeholder ||
      j.placeholder === p.anthropic?.placeholder)
  ) {
    out.push('$.jira.placeholder: must differ from the other placeholders');
  }
  const deny = p.egress?.deny;
  const hosts = [
    ...(Array.isArray(j.hosts) ? j.hosts : []),
    ...(typeof j.site === 'string' ? [j.site] : []),
  ];
  if (Array.isArray(deny)) {
    for (const h of hosts) {
      for (const d of deny) {
        if (
          typeof h === 'string' && typeof d === 'string' && denyCovers(d, h)
        ) {
          out.push(`$.jira: "${h}" is also in egress.deny ("${d}")`);
        }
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

/** A listed repo's rules as `status` shows them: `fetch only`, or `fetch; push …; tags …`. */
export function repoText(r: PolicyRepo): string {
  if (r.push.length === 0 && r.tags.length === 0) return 'fetch only';
  const parts = ['fetch'];
  if (r.push.length > 0) {
    parts.push(`push ${r.push.map((p) => p.branch).join(', ')}`);
  }
  if (r.tags.length > 0) {
    parts.push(`tags ${r.tags.map((t) => t.tag).join(', ')}`);
  }
  if (r.workflows) parts.push('workflow changes allowed');
  return parts.join('; ');
}

/**
 * `status`'s policy lines, unindented, as `[label, text]`: one per listed repo (sorted), then
 * repos not listed, other sites, this machine, exceptions and always refused.
 */
export function policyEntries(policy: Policy): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  const names = Object.keys(policy.github.repos).sort();
  if (names.length === 0) entries.push(['GitHub repos', 'none listed']);
  for (const name of names) {
    entries.push([name, repoText(policy.github.repos[name])]);
  }
  entries.push([
    'other GitHub repos',
    policy.github.unlisted === 'anonymous'
      ? 'public ones, without your credential'
      : 'refused',
  ]);
  entries.push([
    'other sites',
    policy.egress.mode === 'open'
      ? 'open'
      : `only ${policy.egress.allow.join(', ') || '(none)'}`,
  ]);
  entries.push(['this machine and local network', 'refused']);
  const exceptions = policy.egress.allow.filter(isException);
  if (exceptions.length > 0) {
    entries.push(['exceptions', exceptions.join(', ')]);
  }
  if (policy.egress.deny.length > 0) {
    entries.push(['always refused', policy.egress.deny.join(', ')]);
  }
  return entries;
}

/** `status`'s policy lines, unindented: `<label>: <text>`. */
export function policySummary(policy: Policy): string[] {
  return policyEntries(policy).map(([label, text]) => `${label}: ${text}`);
}

/** `status`'s `claude:` text, or null when the proxy holds no Claude credential. */
export function claudeText(policy: Policy): string | null {
  if (policy.anthropic === undefined) return null;
  return `${
    policy.anthropic.header === 'x-api-key' ? 'API key' : 'setup token'
  } held by the proxy`;
}

/** `status`'s `jira:` text, or null when the proxy holds no Jira token. */
export function jiraText(policy: Policy): string | null {
  if (policy.jira === undefined) return null;
  return `API token held by the proxy for ${policy.jira.site}; ${
    policy.jira.write ? 'writes allowed' : 'read-only'
  }`;
}

/**
 * An `egress.allow` entry that is also a private-address exception: an exact host (no `*.`)
 * with a port.
 */
export function isException(entry: string): boolean {
  return !entry.startsWith('*.') && /:[0-9]+$/.test(entry) &&
    (!entry.startsWith('[') || /\]:[0-9]+$/.test(entry));
}
