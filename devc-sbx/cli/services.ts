// The service model (`.plans/design/devc-sbx-services.md`): every service's `credential`
// (`source`, and `target` for a custom service), custom services (any name but a built-in's:
// `hosts` and method-and-path `allow` rules), the built-ins' group catalogs (the proxy's own
// files, read here only to refuse an unknown group), and the policy's `credentials` entries
// they compile to.

import { PROG } from './prog.ts';
import githubCatalog from '../proxy/catalog/github.json' with { type: 'json' };
import jiraCatalog from '../proxy/catalog/jira.json' with { type: 'json' };
import gcloudCatalog from '../proxy/catalog/gcloud.json' with { type: 'json' };
import { type CredentialSource, parseCredentialSource } from './credential.ts';
import { usageError } from './errors.ts';

/** The built-in services: devc-sbx knows their hosts, auth forms and setup. */
export const BUILTIN_SERVICES = [
  'github',
  'claude',
  'jira',
  'gcloud',
  'cloudflare',
] as const;
export type BuiltinService = typeof BUILTIN_SERVICES[number];

/** A service name, as the policy's `credentials[].service` has it. */
export const SERVICE_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * The hosts each built-in intercepts (configured or not): a custom service may never claim one.
 * The Jira site is added by `validateConfig` when Jira is configured.
 */
export const BUILTIN_HOSTS: Record<string, BuiltinService> = {
  'github.com': 'github',
  'api.github.com': 'github',
  'uploads.github.com': 'github',
  'api.anthropic.com': 'claude',
  'api.atlassian.com': 'jira',
  'logging.googleapis.com': 'gcloud',
  'api.cloudflare.com': 'cloudflare',
};

/** How the client sends a placeholder, and the only place the proxy swaps it. */
export type ServiceAuth = 'bearer' | { header: string } | { basic: string };

/** A method-and-path rule (custom `allow`, a catalog group's rules). */
export interface PathRule {
  methods: string[];
  paths: string[];
  /** A catalog rule's body check, run by the proxy on a request it matches. */
  check?: string;
}

/** A custom service's `credential.target`: env names (maybe none) and the auth form. */
export interface ServiceTarget {
  env: string[];
  auth: ServiceAuth;
}

/** A built-in's `credential`: its source only (devc-sbx sets how it is sent). */
export interface BuiltinCredential {
  source: CredentialSource;
}

/** A custom service block (`services.<name>`, any name but a built-in's). */
export interface CustomService {
  credential: { source: CredentialSource; target: ServiceTarget };
  /** Exact lower-case names, port 443. */
  hosts: string[];
  /** The rules a request on its hosts must match; none: no access. */
  allow: PathRule[];
}

/** One catalog, as `proxy/catalog/<name>.json` has it. */
export interface Catalog {
  params?: Record<string, string>;
  public?: PathRule[];
  groups: Record<string, PathRule[]>;
  /** Each group's one line for people (`devc-sbx policy`); the proxy only checks them. */
  descriptions: Record<string, string>;
  /** Scope notes for broad groups (`devc-sbx policy`'s ⚠ lines); optional. */
  notes?: Record<string, string>;
}

/** The proxy's catalogs, by name: the very files it embeds. */
export const CATALOGS: Record<string, Catalog> = {
  jira: jiraCatalog,
  gcloud: gcloudCatalog,
};

/** The params `rules`' paths name; `lead`: only those a path starts with (a host comes first). */
function paramsIn(rules: PathRule[], lead: boolean): string[] {
  return rules.flatMap((r) => r.paths).flatMap((p) => {
    const segs = p.split('/');
    return (lead ? segs.slice(0, 1) : segs).flatMap((s) =>
      /^\{(.+)\}$/.exec(s)?.[1] ?? []
    );
  });
}

/** The params an entry with `groups` must give: those its groups' or the public rules name. */
export function requiredParams(cat: Catalog, groups: string[]): string[] {
  const named = paramsIn([
    ...(cat.public ?? []),
    ...groups.flatMap((g) => cat.groups[g] ?? []),
  ], false);
  return Object.keys(cat.params ?? {}).filter((p) => named.includes(p));
}

/** The params whose values start with a host (gcloud's `artifact`); only they may hold a `/`. */
export function hostParams(cat: Catalog): string[] {
  return paramsIn([
    ...(cat.public ?? []),
    ...Object.values(cat.groups).flat(),
  ], true);
}

/** A catalog's group names, sorted. */
export function groupNames(catalog: string): string[] {
  return Object.keys(CATALOGS[catalog]?.groups ?? {}).sort();
}

/**
 * One group of the GitHub catalog (`proxy/catalog/github.json`): account-level (named in
 * `services.github.allow`) or a repo's (named in a repo's `allow`), its REST rules and GraphQL
 * fields.
 */
export interface GitHubGroup {
  account?: boolean;
  rest?: PathRule[];
  graphql?: {
    query?: string[];
    /** Mutation → the node types its subject may be ([]: the repository). */
    mutation?: Record<string, string[]>;
  };
}

/** The GitHub catalog: the very file the proxy embeds. */
export const GITHUB_CATALOG: {
  params?: Record<string, string>;
  groups: Record<string, GitHubGroup>;
  descriptions: Record<string, string>;
} = githubCatalog;

/** The built-ins with a group catalog: the catalog's name is the service's. */
export type CatalogService = 'github' | 'jira' | 'gcloud';

/** A catalog's groups in the file's order (`groups` key order); GitHub's of one level only. */
export function catalogGroups(
  catalog: CatalogService,
  level?: GitHubLevel,
): string[] {
  if (catalog !== 'github') return Object.keys(CATALOGS[catalog].groups);
  return Object.entries(GITHUB_CATALOG.groups)
    .filter(([, g]) =>
      level === undefined || (g.account === true) === (level === 'account')
    )
    .map(([n]) => n);
}

/** A group's one-line description (`descriptions` in the catalog), or "" when it has none. */
export function groupDescription(
  catalog: CatalogService,
  group: string,
): string {
  const c = catalog === 'github' ? GITHUB_CATALOG : CATALOGS[catalog];
  return c.descriptions[group] ?? '';
}

/** The unknown-group error's last line: where each group's meaning and rules are. */
export function groupsPointer(
  catalog: CatalogService | 'cloudflare',
): string {
  return `Run "${PROG} policy ${catalog}" for each group's meaning and rules.`;
}

/** Where a GitHub group is named: `services.github.allow` or a repo's `allow`. */
export type GitHubLevel = 'account' | 'repo';

/** The GitHub groups of one level, sorted. */
export function githubGroupNames(level: GitHubLevel): string[] {
  return Object.entries(GITHUB_CATALOG.groups)
    .filter(([, g]) => (g.account === true) === (level === 'account'))
    .map(([n]) => n)
    .sort();
}

/**
 * A GitHub `allow`: group names of `level`. An unknown group is refused listing the level's
 * groups; one of the other level says where it goes.
 */
export function parseGitHubGroups(
  v: unknown,
  key: string,
  level: GitHubLevel,
): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) fail(key, 'must be a list of group names');
  const out = v.map((g, i) => {
    const why = githubGroupProblem(g, level);
    if (why !== null) {
      fail(
        `${key}[${i}]`,
        why.startsWith('unknown group')
          ? `${why}\n${groupsPointer('github')}`
          : why,
      );
    }
    return g as string;
  });
  if (new Set(out).size !== out.length) fail(key, 'lists a group twice');
  return out;
}

/** Why `g` is not a GitHub group of `level`, or null. */
export function githubGroupProblem(
  g: unknown,
  level: GitHubLevel,
): string | null {
  const known = githubGroupNames(level);
  if (typeof g === 'string' && known.includes(g)) return null;
  const name = typeof g === 'string' ? g : JSON.stringify(g);
  if (typeof g === 'string' && g in GITHUB_CATALOG.groups) {
    return level === 'account'
      ? `${name} is a repo group: name it in a repo's "allow"`
      : `${name} is an account-level group: name it in services.github.allow`;
  }
  return `unknown group ${name} (groups: ${known.join(', ')})`;
}

/** One entry of the policy's `credentials`. */
export interface PolicyCredential {
  service: string;
  placeholder: string;
  hosts: string[];
  auth: ServiceAuth;
  /** How the proxy turns the real value into what it sends (gcloud's login: access tokens). */
  mint?: 'google-authorized-user';
  catalog?: string;
  /** A catalog param's value: one, or a list (a rule with it holds for each). */
  params?: Record<string, string | string[]>;
  groups?: string[];
  rules?: PathRule[];
  /** The Cloudflare entry's own block (`cloudflare.ts`). */
  cloudflare?: {
    account: string;
    allow: string[];
    /** Kind → name or `<prefix>*` → groups. */
    resources: Record<string, Record<string, string[]>>;
  };
}

/** A credentials entry's placeholder: an optional prefix, `DEVCSBX_` and 40 base62. */
export const SERVICE_PLACEHOLDER_RE =
  /^(?:[a-z0-9][a-z0-9-]{0,30}-)?DEVCSBX_[0-9A-Za-z]{40}$/;

/** A custom service's host: an exact lower-case name with a dot, not an IP literal. */
export const SERVICE_HOST_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

/** An HTTP header name (a token). */
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

/**
 * Headers that cannot carry a credential in `{ "header": … }` (lower case): Authorization (bearer
 * and basic cover it), the proxy's own, cookies, Host, the hop-by-hop headers.
 */
const FORBIDDEN_AUTH_HEADERS = [
  'authorization',
  'proxy-authorization',
  'proxy-authenticate',
  'cookie',
  'host',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

/** Whether a header name may not carry a credential. */
export function forbiddenAuthHeader(name: string): boolean {
  return FORBIDDEN_AUTH_HEADERS.includes(name.toLowerCase());
}

/** A header name as Go's `http.CanonicalHeaderKey` writes it (`x-api-key` → `X-Api-Key`). */
export function canonicalHeader(name: string): string {
  return name.toLowerCase().replace(
    /(^|-)([a-z])/g,
    (_, d, c) => d + c.toUpperCase(),
  );
}

/**
 * The env names devc-sbx sets in the sandbox (`target.env` may not take them): GitHub's, the
 * Claude credential's, the proxy and CA variables (and the proxy ones in lower case), and every
 * name the sandbox layer sets.
 */
export const SET_BY_DEVC_SBX: readonly string[] = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'DEVC_SBX_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CONFIG_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
  'GIT_SSL_CAINFO',
  'CLOUDSDK_AUTH_ACCESS_TOKEN_FILE',
  'CLOUDSDK_CORE_PROJECT',
  'CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE',
  'CLOUDSDK_CORE_DISABLE_USAGE_REPORTING',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'WRANGLER_SEND_METRICS',
];

/** Env names that change how processes run; a `*` entry is a prefix. */
export const CHANGES_HOW_PROCESSES_RUN: readonly string[] = [
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'LD_*',
  'DYLD_*',
  'NODE_OPTIONS',
  'BASH_ENV',
  'ENV',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PERL5OPT',
  'RUBYOPT',
  'GIT_*',
];

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why `name` may not be a `target.env` name, or null when it may. */
export function reservedEnvReason(name: string): string | null {
  if (SET_BY_DEVC_SBX.includes(name) || name.startsWith('DEVC_SBX_')) {
    return `${name} is set by devc-sbx`;
  }
  const hit = CHANGES_HOW_PROCESSES_RUN.some((r) =>
    r.endsWith('*') ? name.startsWith(r.slice(0, -1)) : name === r
  );
  return hit ? `${name} changes how processes run` : null;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fail(key: string, why: string): never {
  throw usageError(`config.jsonc: ${key}: ${why}`);
}

/**
 * A `credential` block: `source` (required) and, for a custom service, `target`. `builtin` is
 * the built-in's name (its `target` is refused), or null for a custom service (its `target` is
 * required).
 */
export function parseServiceCredential(
  v: unknown,
  key: string,
  builtin: string,
): BuiltinCredential;
export function parseServiceCredential(
  v: unknown,
  key: string,
  builtin: null,
): { source: CredentialSource; target: ServiceTarget };
export function parseServiceCredential(
  v: unknown,
  key: string,
  builtin: string | null,
): { source: CredentialSource; target?: ServiceTarget } {
  if (v === undefined) fail(key, 'missing source');
  if (!isObj(v)) {
    fail(
      key,
      'must be an object with "source", e.g. { "source": { "env": "TOKEN" } }',
    );
  }
  for (const k of Object.keys(v)) {
    if (k !== 'source' && k !== 'target') fail(`${key}.${k}`, 'unknown key');
  }
  if (v.source === undefined) fail(key, 'missing source');
  const source = parseCredentialSource(v.source, `${key}.source`);
  if (builtin !== null) {
    if (v.target !== undefined) {
      fail(
        `${key}.target`,
        `devc-sbx sets how the ${builtin} credential is sent; remove target`,
      );
    }
    return { source };
  }
  if (v.target === undefined) {
    fail(
      `${key}.target`,
      'a custom service needs target (with auth defaulting to "bearer", {} is enough)',
    );
  }
  return { source, target: parseTarget(v.target, `${key}.target`) };
}

function parseTarget(v: unknown, key: string): ServiceTarget {
  if (!isObj(v)) fail(key, 'must be an object: { "env"?, "auth"? }');
  for (const k of Object.keys(v)) {
    if (k !== 'env' && k !== 'auth') fail(`${key}.${k}`, 'unknown key');
  }
  let env: string[] = [];
  if (v.env !== undefined) {
    const list = typeof v.env === 'string' ? [v.env] : v.env;
    if (!Array.isArray(list)) {
      fail(`${key}.env`, 'must be a name or a list of names');
    }
    env = list.map((n, i) => {
      const k = Array.isArray(v.env) ? `${key}.env[${i}]` : `${key}.env`;
      if (typeof n !== 'string' || !ENV_NAME_RE.test(n)) {
        fail(k, `${JSON.stringify(n)} is not an environment variable name`);
      }
      const why = reservedEnvReason(n);
      if (why !== null) fail(k, why);
      return n;
    });
    if (new Set(env).size !== env.length) {
      fail(`${key}.env`, 'lists a name twice');
    }
  }
  return {
    env,
    auth: v.auth === undefined ? 'bearer' : parseAuth(v.auth, `${key}.auth`),
  };
}

const AUTH_WHY = 'auth is "bearer", { "header" } or { "basic" }';

function parseAuth(v: unknown, key: string): ServiceAuth {
  if (v === 'bearer') return 'bearer';
  if (!isObj(v) || Object.keys(v).length !== 1) fail(key, AUTH_WHY);
  if ('header' in v) {
    const h = v.header;
    if (typeof h !== 'string' || !HEADER_NAME_RE.test(h)) fail(key, AUTH_WHY);
    if (forbiddenAuthHeader(h)) {
      fail(
        `${key}.header`,
        `${canonicalHeader(h)} cannot carry a credential here${
          h.toLowerCase() === 'authorization'
            ? ' (use "bearer" or { "basic" } for Authorization)'
            : ''
        }`,
      );
    }
    return { header: h };
  }
  if ('basic' in v) {
    const u = v.basic;
    if (typeof u !== 'string' || u === '' || /[\s:]/.test(u)) {
      fail(key, AUTH_WHY);
    }
    return { basic: u };
  }
  return fail(key, AUTH_WHY);
}

/**
 * What is wrong with a path pattern, or null: not starting `/`, `*` or `**` inside a segment,
 * `**` not last, a `.`, `..` or empty segment (a trailing `/` excepted), a character a path
 * cannot hold. The proxy's `pathmatch.CheckPath`, word for word, for a custom service's rule (a
 * built-in catalog's paths, checked by the proxy, may also hold params and start with a host).
 */
export function pathProblem(p: string): string | null {
  if (!p.startsWith('/')) return `path "${p}" does not start with /`;
  // deno-lint-ignore no-control-regex
  if (/[\x00-\x20\x7f\\?#]/.test(p)) {
    return `path "${p}" has a character paths cannot hold (space, control, \\, ? or #)`;
  }
  const segs = p.slice(1).split('/');
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const last = i === segs.length - 1;
    if (s === '' && last) continue;
    if (s === '') return `path "${p}" has an empty segment`;
    if (s === '.' || s === '..') return `path "${p}" has a ${s} segment`;
    if (s === '**') {
      if (!last) return `path "${p}": ** is only allowed as the last segment`;
      continue;
    }
    if (s === '*') continue;
    if (s.includes('*')) {
      return `path "${p}": * and ** stand for whole segments`;
    }
  }
  return null;
}

/** What is wrong with a rule (methods, paths), or null. */
export function ruleProblem(r: unknown): string | null {
  if (!isObj(r)) {
    return 'must be an object { "methods": [...], "paths": [...] }';
  }
  for (const k of Object.keys(r)) {
    if (k !== 'methods' && k !== 'paths') return `unknown key "${k}"`;
  }
  const { methods, paths } = r;
  if (!Array.isArray(methods) || methods.length === 0) {
    return 'methods must be a non-empty list';
  }
  if (!Array.isArray(paths) || paths.length === 0) {
    return 'paths must be a non-empty list';
  }
  for (const m of methods) {
    if (typeof m !== 'string' || (m !== '*' && !/^[A-Z]+$/.test(m))) {
      return `method ${JSON.stringify(m)} is not upper-case letters or "*"`;
    }
  }
  for (const p of paths) {
    if (typeof p !== 'string') return 'paths must be strings';
    const why = pathProblem(p);
    if (why !== null) return why;
  }
  return null;
}

/** A custom service's `allow`: rules; `bad rule: <what>` naming the rule. */
export function parseRules(v: unknown, key: string): PathRule[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) fail(key, 'must be a list of rules');
  return v.map((r, i) => {
    const why = ruleProblem(r);
    if (why !== null) fail(`${key}[${i}]`, `bad rule: ${why}`);
    const o = r as { methods: string[]; paths: string[] };
    return { methods: [...o.methods], paths: [...o.paths] };
  });
}

/** A built-in's `allow`: group names of `catalog`; an unknown one is refused, listing them. */
export function parseGroups(
  v: unknown,
  key: string,
  catalog: 'jira' | 'gcloud',
): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) fail(key, 'must be a list of group names');
  const known = groupNames(catalog);
  const out = v.map((g, i) => {
    if (typeof g !== 'string' || !known.includes(g)) {
      fail(
        `${key}[${i}]`,
        `unknown group ${
          typeof g === 'string' ? g : JSON.stringify(g)
        } (groups: ${known.join(', ')})\n${groupsPointer(catalog)}`,
      );
    }
    return g;
  });
  if (new Set(out).size !== out.length) fail(key, 'lists a group twice');
  return out;
}

/** The `services:` text of a service's access: `(issue.read)`, `(2 rules)`, `(no access)`. */
export function accessText(allow: string[] | PathRule[]): string {
  if (allow.length === 0) return 'no access';
  if (typeof allow[0] === 'string') return (allow as string[]).join(', ');
  return allow.length === 1 ? '1 rule' : `${allow.length} rules`;
}

/** A rule in full, for `status`: `GET, HEAD /api/0/**`. */
export function ruleText(r: PathRule): string {
  return `${r.methods.join(', ')} ${r.paths.join(', ')}`;
}

/** An auth form for `status` (never a value): `Authorization: Bearer`, …. */
export function authText(a: ServiceAuth): string {
  if (a === 'bearer') return 'Authorization: Bearer';
  if ('header' in a) return `${canonicalHeader(a.header)} header`;
  return `Authorization: Basic (user ${a.basic})`;
}

/** A custom service's `credentials` entry. */
export function customEntry(
  service: string,
  placeholder: string,
  s: CustomService,
): PolicyCredential {
  return {
    service,
    placeholder,
    hosts: [...s.hosts],
    auth: s.credential.target.auth,
    rules: s.allow.map((r) => ({
      methods: [...r.methods],
      paths: [...r.paths],
    })),
  };
}
