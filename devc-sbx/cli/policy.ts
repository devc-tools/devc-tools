// The resolved policy (`policy.json`) the proxy reads: the config's `github` and `egress` with
// every default filled, this sandbox's placeholder, and the service credentials entries (Claude,
// Jira, custom services). The config's `egress` maps onto the policy's: `"*"` in `public` is mode
// `open` (else `allowlist`, with the Jira site added to `public` when Jira is set); `private` and
// `deny` are copied. Shape and rules:
// `devc-sbx/schema/policy.schema.json`, shared with the proxy.

import policySchema from '../schema/policy.schema.json' with { type: 'json' };
import { denyCovers, EGRESS_ANY, type SandboxConfig } from './config.ts';
import {
  accessText,
  authText,
  CATALOGS,
  forbiddenAuthHeader,
  githubGroupProblem,
  hostParams,
  type PolicyCredential,
  requiredParams,
  ruleProblem,
  ruleText,
} from './services.ts';
import { validateSchema } from './schema.ts';
import { SandboxError } from './errors.ts';
import { GOOGLE_TOKEN_USER } from './gcloud.ts';
import {
  CLOUDFLARE_KINDS,
  CLOUDFLARE_TAIL_HOST,
  cloudflareAccess,
  cloudflareProblems,
  cloudflareTails,
} from './cloudflare.ts';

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
  /** The repo's GitHub API groups; none: no API access. */
  allow: string[];
}

export interface Policy {
  /** 1 until devc-sbx's first release. */
  version: 1;
  placeholder: string;
  github: {
    /** Account-level GitHub API groups (`user.read`, `search.read`). */
    allow: string[];
    repos: Record<string, PolicyRepo>;
    unlisted: 'refuse' | 'anonymous';
  };
  egress: {
    mode: 'open' | 'allowlist';
    /** Hosts reached at public addresses (never `"*"`: that is mode `open`). */
    public: string[];
    /** Hosts reached at private addresses (VPN, local network, this machine through Docker). */
    private: string[];
    deny: string[];
  };
  /** The service credentials besides GitHub's, one entry per configured service. */
  credentials: PolicyCredential[];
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
 * The policy for `config`, with `placeholder` and the service `credentials` entries. Under an
 * allowlist, the Jira site is added to `egress.public` (acli reads its cloud id there; it is
 * never intercepted), and `wrangler tail`'s host when a worker has `worker.tail`. Pure.
 */
export function resolvePolicy(
  config: SandboxConfig,
  placeholder: string,
  credentials: PolicyCredential[] = [],
): Policy {
  const repos: Record<string, PolicyRepo> = {};
  for (const [name, entry] of Object.entries(config.services.github.repos)) {
    repos[name] = {
      read: true,
      // pushDefaultBranch becomes the proxy's "default": true rule (policy.json is unchanged).
      push: [
        ...(entry.push ?? []).map((r) => ({
          branch: r.branch,
          default: false,
          force: r.force ?? false,
          delete: r.delete ?? false,
        })),
        ...(entry.pushDefaultBranch
          ? [{
            branch: entry.pushDefaultBranch.branch,
            default: true,
            force: entry.pushDefaultBranch.force ?? false,
            delete: false,
          }]
          : []),
      ],
      tags: (entry.tags ?? []).map((r) => ({
        tag: r.tag,
        force: r.force ?? false,
        delete: r.delete ?? false,
      })),
      workflows: entry.workflows ?? false,
      allow: [...(entry.allow ?? [])],
    };
  }
  const open = config.egress.public.includes(EGRESS_ANY);
  const pub = config.egress.public.filter((h) => h !== EGRESS_ANY);
  const site = config.services.jira?.site;
  if (!open && site !== undefined && !pub.includes(site)) pub.push(site);
  const tails = credentials.some((c) =>
    c.cloudflare !== undefined && cloudflareTails(c.cloudflare)
  );
  if (!open && tails && !pub.includes(CLOUDFLARE_TAIL_HOST)) {
    pub.push(CLOUDFLARE_TAIL_HOST);
  }
  return {
    version: 1,
    placeholder,
    // Repos not listed follow egress: open lets public ones through without the credential (as
    // their archives on codeload.github.com already are); an allowlist refuses them.
    github: {
      allow: [...config.services.github.allow],
      repos,
      unlisted: open ? 'anonymous' : 'refuse',
    },
    egress: {
      mode: open ? 'open' : 'allowlist',
      public: pub,
      private: [...config.egress.private],
      deny: [...config.egress.deny],
    },
    credentials,
  };
}

/** The GitHub hosts: never a credentials entry's. */
const GITHUB_HOSTS = ['github.com', 'api.github.com', 'uploads.github.com'];

/**
 * The problems with a policy: the schema's, plus the rules the schema cannot state — a repo
 * listed twice under names that differ only in case, and the credentials entries' hand checks
 * (the proxy's loader makes the same). Empty when valid.
 */
export function policyProblems(policy: unknown): string[] {
  const problems = validateSchema(
    policySchema as Record<string, unknown>,
    policy,
  );
  problems.push(...credentialProblems(policy));
  problems.push(...githubGroupProblems(policy));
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

/**
 * The GitHub groups the schema cannot check: each a group of the catalog, account-level ones in
 * `github.allow`, repo ones in a repo's `allow`.
 */
function githubGroupProblems(policy: unknown): string[] {
  const gh = (policy as { github?: { allow?: unknown; repos?: unknown } })
    ?.github;
  const out: string[] = [];
  const check = (allow: unknown, at: string, level: 'account' | 'repo') => {
    if (!Array.isArray(allow)) return;
    allow.forEach((g, i) => {
      if (typeof g !== 'string') return;
      const why = githubGroupProblem(g, level);
      if (why !== null) out.push(`${at}[${i}]: ${why}`);
    });
  };
  check(gh?.allow, '$.github.allow', 'account');
  if (typeof gh?.repos === 'object' && gh.repos !== null) {
    for (const [name, r] of Object.entries(gh.repos)) {
      check(
        (r as { allow?: unknown })?.allow,
        `$.github.repos.${JSON.stringify(name)}.allow`,
        'repo',
      );
    }
  }
  return out;
}

/**
 * The credentials entries' rules the schema cannot state: services, placeholders and hosts
 * unique (no placeholder the GitHub one or inside another); no GitHub host; no host in
 * `egress.deny`; an allowed auth header; `mint` only on gcloud with bearer auth; the catalog, its
 * params (one value or a list of distinct ones; those its groups need given) and groups known;
 * rule paths well formed.
 */
function credentialProblems(policy: unknown): string[] {
  const p = policy as {
    placeholder?: unknown;
    credentials?: unknown;
    egress?: { deny?: unknown };
  };
  if (!Array.isArray(p?.credentials)) return [];
  const out: string[] = [];
  const deny = Array.isArray(p.egress?.deny) ? p.egress.deny : [];
  const services = new Set<string>();
  const hosts = new Map<string, string>();
  const phs: string[] = typeof p.placeholder === 'string'
    ? [p.placeholder]
    : [];
  p.credentials.forEach((raw, i) => {
    const at = `$.credentials[${i}]`;
    if (typeof raw !== 'object' || raw === null) return;
    const c = raw as Record<string, unknown>;
    if (typeof c.service === 'string') {
      if (c.service === 'github') out.push(`${at}.service: not github`);
      if (services.has(c.service)) {
        out.push(`${at}.service: "${c.service}" is listed twice`);
      }
      services.add(c.service);
    }
    if (typeof c.placeholder === 'string') {
      const ph = c.placeholder;
      if (phs.some((o) => o.includes(ph) || ph.includes(o))) {
        out.push(`${at}.placeholder: must differ from the other placeholders`);
      }
      phs.push(ph);
    }
    for (const h of Array.isArray(c.hosts) ? c.hosts : []) {
      if (typeof h !== 'string') continue;
      if (GITHUB_HOSTS.includes(h)) out.push(`${at}.hosts: "${h}" is GitHub's`);
      const other = hosts.get(h);
      if (other !== undefined) {
        out.push(`${at}.hosts: "${h}" is also ${other}'s`);
      }
      hosts.set(h, String(c.service));
      for (const d of deny) {
        if (typeof d === 'string' && denyCovers(d, h)) {
          out.push(`${at}.hosts: "${h}" is also in egress.deny ("${d}")`);
        }
      }
    }
    const auth = c.auth as { header?: unknown } | undefined;
    if (
      typeof auth === 'object' && auth !== null &&
      typeof auth.header === 'string' && forbiddenAuthHeader(auth.header)
    ) {
      out.push(`${at}.auth.header: ${auth.header} cannot carry a credential`);
    }
    if (c.mint !== undefined) {
      if (c.service !== 'gcloud') {
        out.push(`${at}.mint: only the gcloud service mints its credential`);
      }
      if (c.auth !== 'bearer') out.push(`${at}.mint: needs "auth": "bearer"`);
    }
    out.push(...cloudflareProblems(c).map((why) => `${at}${why}`));
    if (typeof c.catalog === 'string') {
      const cat = CATALOGS[c.catalog];
      if (cat === undefined) {
        out.push(`${at}.catalog: the proxy has no catalog "${c.catalog}"`);
      } else {
        const params = (typeof c.params === 'object' && c.params !== null
          ? c.params
          : {}) as Record<string, unknown>;
        const want = cat.params ?? {};
        const groups = (Array.isArray(c.groups) ? c.groups : [])
          .filter((g): g is string =>
            typeof g === 'string'
          );
        const withHost = hostParams(cat);
        for (const name of requiredParams(cat, groups)) {
          if (!(name in params)) {
            out.push(`${at}.params: missing "${name}"`);
          }
        }
        for (const [name, v] of Object.entries(params)) {
          if (!(name in want)) {
            out.push(
              `${at}.params: catalog ${c.catalog} has no param "${name}"`,
            );
          } else {
            const re = new RegExp(want[name]);
            const list = Array.isArray(v) ? v : [v];
            if (
              list.length === 0 ||
              list.some((x) =>
                typeof x !== 'string' || !re.test(x) ||
                (x.includes('/') && !withHost.includes(name))
              )
            ) {
              out.push(`${at}.params.${name}: does not match ${want[name]}`);
            } else if (new Set(list).size !== list.length) {
              out.push(`${at}.params.${name}: lists a value twice`);
            } else if (withHost.includes(name)) {
              for (const x of list as string[]) {
                if (
                  !(Array.isArray(c.hosts) && c.hosts.includes(x.split('/')[0]))
                ) {
                  out.push(
                    `${at}.params.${name}: "${x}" is not on one of the entry's hosts`,
                  );
                }
              }
            }
          }
        }
        for (const g of groups) {
          if (!(g in cat.groups)) {
            out.push(`${at}.groups: catalog ${c.catalog} has no group "${g}"`);
          }
        }
      }
    }
    (Array.isArray(c.rules) ? c.rules : []).forEach((r, j) => {
      const why = ruleProblem(r);
      if (why !== null) out.push(`${at}.rules[${j}]: ${why}`);
    });
  });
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

/**
 * A listed repo's rules as `status` shows them: `fetch only`, or `fetch; push …; tags …`, then
 * `api <groups>` when it has GitHub API groups.
 */
export function repoText(r: PolicyRepo): string {
  const allow = r.allow ?? [];
  const parts = ['fetch'];
  if (r.push.length === 0 && r.tags.length === 0) parts[0] = 'fetch only';
  else {
    const others = r.push.filter((p) => !p.default);
    if (others.length > 0) {
      parts.push(`push ${others.map((p) => p.branch).join(', ')}`);
    }
    for (const d of r.push.filter((p) => p.default)) {
      parts.push(`push default branch ${d.branch}${d.force ? ' (force)' : ''}`);
    }
    if (r.tags.length > 0) {
      parts.push(`tags ${r.tags.map((t) => t.tag).join(', ')}`);
    }
    if (r.workflows) parts.push('workflow changes allowed');
  }
  if (allow.length > 0) parts.push(`api ${allow.join(', ')}`);
  return parts.join('; ');
}

/**
 * `status`'s policy lines, unindented, as `[label, text]`: one per listed repo (sorted), then
 * repos not listed, other sites, this machine and the local network, and always refused.
 */
export function policyEntries(policy: Policy): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  const names = Object.keys(policy.github.repos).sort();
  if ((policy.github.allow ?? []).length > 0) {
    entries.push(['GitHub API, no repo', policy.github.allow.join(', ')]);
  }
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
      : `only ${policy.egress.public.join(', ') || '(none)'}`,
  ]);
  entries.push([
    'this machine and local network',
    policy.egress.private.length === 0
      ? 'refused'
      : `only ${policy.egress.private.join(', ')}`,
  ]);
  if (policy.egress.deny.length > 0) {
    entries.push(['always refused', policy.egress.deny.join(', ')]);
  }
  return entries;
}

/** `status`'s policy lines, unindented: `<label>: <text>`. */
export function policySummary(policy: Policy): string[] {
  return policyEntries(policy).map(([label, text]) => `${label}: ${text}`);
}

/** A credentials entry's access, as `services:` and `status` name it: `issue.read`, `2 rules`. */
export function entryAccess(c: PolicyCredential): string {
  if (c.cloudflare !== undefined) return cloudflareAccess(c.cloudflare);
  return accessText(c.groups ?? c.rules ?? []);
}

/**
 * `status`'s lines for one credentials entry, unindented, as `[label, text]`: its hosts, the
 * auth form (never a value), the sandbox env names (`env`, from the config), and its groups or
 * rules in full.
 */
export function credentialEntries(
  c: PolicyCredential,
  env: string[],
): Array<[string, string]> {
  const out: Array<[string, string]> = [
    ['hosts', c.hosts.join(', ')],
    [
      'auth',
      c.mint === undefined
        ? authText(c.auth)
        : `${authText(c.auth)}${
          c.params?.artifact === undefined
            ? ''
            : `; on Maven hosts ${authText({ basic: GOOGLE_TOKEN_USER })}`
        } (minted from your Google login)`,
    ],
  ];
  if (env.length > 0) out.push(['env', env.join(', ')]);
  const projects = c.params?.project;
  if (c.service === 'gcloud' && projects !== undefined) {
    out.push([
      'projects',
      Array.isArray(projects) ? projects.join(', ') : projects,
    ]);
  }
  const artifacts = c.params?.artifact;
  if (c.service === 'gcloud' && artifacts !== undefined) {
    out.push([
      'artifacts',
      Array.isArray(artifacts) ? artifacts.join(', ') : artifacts,
    ]);
  }
  if (c.cloudflare !== undefined) {
    const { account, allow, resources } = c.cloudflare;
    out.push(['account', account]);
    if (cloudflareAccess(c.cloudflare) === 'no access') {
      out.push(['allow', 'nothing (no access)']);
    } else if (allow.length > 0) out.push(['allow', allow.join(', ')]);
    for (const kind of CLOUDFLARE_KINDS) {
      Object.entries(resources[kind] ?? {}).forEach(([key, groups], i) =>
        out.push([
          i === 0 ? kind : '',
          `${key} (${groups.join(', ') || 'only as a binding'})`,
        ])
      );
    }
    return out;
  }
  if (c.groups !== undefined) {
    out.push([
      'allow',
      c.groups.length === 0 ? 'nothing (no access)' : c.groups.join(', '),
    ]);
  } else {
    const rules = c.rules ?? [];
    if (rules.length === 0) out.push(['allow', 'nothing (no access)']);
    rules.forEach((r, i) => out.push([i === 0 ? 'allow' : '', ruleText(r)]));
  }
  return out;
}
