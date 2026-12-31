// `devc-sbx policy`'s view of the ruleset `devc-sbx-proxy rules` prints (the proxy's
// internal/ruleset): its JSON shape, what the CLI adds to it (the sandbox, where it came from,
// each credential's source and each group's config key), and the text. Pure.

import { PROG } from './prog.ts';
import type { SandboxConfig } from './config.ts';
import type { CredentialSource } from './credential.ts';

/** A ruleset rule: REST (methods, one path), GraphQL (an operation's fields) or any request. */
export interface RulesetRule {
  kind: 'rest' | 'graphql' | 'any';
  methods?: string[];
  path?: string;
  wildcard?: boolean;
  operation?: 'query' | 'mutation';
  fields?: string[];
  /** A mutation's subject node types ([]: the repository itself). */
  subject?: string[];
  condition?: string;
}

export interface RulesetGroup {
  name: string;
  applied: boolean;
  description?: string;
  note?: string;
  /** false: never sent with the credential ((public)). */
  token?: boolean;
  rules: RulesetRule[];
  /** CLI: the config key that turns the group on (none for pseudo-groups). */
  config?: string;
}

export interface RulesetGit {
  fetch: boolean;
  push: Array<
    { branch: string; default: boolean; force: boolean; delete: boolean }
  >;
  tags: Array<{ tag: string; force: boolean; delete: boolean }>;
  workflows: boolean;
  web: boolean;
}

export interface RulesetRepo {
  repo: string;
  /** CLI: the profile (`services.github.profiles.<name>`) the repo's entry uses. */
  profile?: string;
  git: RulesetGit;
  groups: RulesetGroup[];
}

/** One kind of Cloudflare resource: the listed ones, and every group the kind has. */
export interface RulesetKind {
  kind: string;
  resources: Array<{ key: string; allow: string[] }>;
  groups: RulesetGroup[];
}

export interface RulesetCheck {
  name: string;
  rule: string;
  fields?: string[];
}

/** A credential's source as the CLI's JSON names it (never a value). */
export type CredentialJSON =
  | { kind: 'env'; name: string }
  | { kind: 'file'; path: string }
  | { kind: 'command'; argv: string[] };

export interface RulesetService {
  name: string;
  configured: boolean;
  hosts?: string[];
  auth?: unknown;
  /** Each param's value, or `{pattern}` when the policy has none. */
  /** A param's value, its values (a list param: each rule is listed per value), or unknown. */
  params?: Record<string, string | string[] | { pattern: string }>;
  groups?: RulesetGroup[];
  unlisted?: 'refuse' | 'anonymous';
  account?: { groups: RulesetGroup[] };
  repos?: RulesetRepo[];
  /** Cloudflare's kinds of resources; its `groups` are the account groups. */
  kinds?: RulesetKind[];
  checks?: RulesetCheck[];
  /** CLI: where the token comes from, as config.jsonc has it. */
  credential?: CredentialJSON;
}

export interface Ruleset {
  /** CLI. */
  sandbox?: string;
  /** CLI: a running proxy's own, the image's on the policy last applied, or config.jsonc's. */
  source?: 'running' | 'applied' | 'config';
  /** CLI: when the policy was last applied (ISO); absent for `config`. */
  applied_at?: string;
  services: RulesetService[];
  egress: {
    any: boolean;
    public: string[];
    private: string[];
    deny: string[];
  };
}

/** The pseudo-groups: rules that come with a service, not from its allow. */
export const PSEUDO_GROUPS = ['(public)', '(rules)', '(all)'];

/** The services `policy SERVICE` takes besides the ruleset's: egress. */
export const EGRESS = 'egress';

export function credentialJSON(s: CredentialSource): CredentialJSON {
  if ('env' in s) return { kind: 'env', name: s.env };
  if ('file' in s) return { kind: 'file', path: s.file };
  return { kind: 'command', argv: [...s.command] };
}

function credentialText(c: CredentialJSON | undefined): string {
  if (c === undefined) return 'held by the proxy';
  if (c.kind === 'env') return `env ${c.name}`;
  if (c.kind === 'file') return `file ${c.path}`;
  return `command ${c.argv.join(' ')}`;
}

/** The config's credential source for a service, when it has one. */
function sourceOf(
  config: SandboxConfig | null,
  service: string,
): CredentialSource | undefined {
  if (config === null) return undefined;
  const s = config.services;
  if (service === 'github') return s.github.credential.source;
  if (service === 'claude') return s.claude?.credential.source;
  if (service === 'jira') return s.jira?.credential.source;
  if (service === 'gcloud') return s.gcloud?.credential.source;
  if (service === 'cloudflare') return s.cloudflare?.credential.source;
  return s.custom[service]?.credential.source;
}

/** `services.github.repos."acme/api".allow`. */
export function repoAllowKey(repo: string): string {
  return `services.github.repos.${JSON.stringify(repo)}.allow`;
}

/**
 * The config key that turns a repo's groups on: the repo entry's `allow`, or its profile's when
 * the entry uses one and does not set its own (an older `applied.json`'s entries have neither).
 */
export function repoGroupKey(
  repo: string,
  entry: { profile?: string; allowFrom?: 'repo' | 'profile' } | undefined,
): string {
  return entry?.profile !== undefined && entry.allowFrom !== 'repo'
    ? `services.github.profiles.${entry.profile}.allow`
    : repoAllowKey(repo);
}

/**
 * Adds what only the CLI knows to the proxy's ruleset, in place: each configured service's
 * credential source (from `config`, the config the policy was applied from), each repo's
 * profile and each group's config key.
 */
export function annotate(
  rs: Ruleset,
  config: SandboxConfig | null,
  meta: Pick<Ruleset, 'sandbox' | 'source' | 'applied_at'>,
): Ruleset {
  for (const s of rs.services) {
    const src = s.configured ? sourceOf(config, s.name) : undefined;
    if (src !== undefined) s.credential = credentialJSON(src);
    const key = (g: RulesetGroup, k: string) => {
      if (!PSEUDO_GROUPS.includes(g.name)) g.config = k;
    };
    for (const g of s.account?.groups ?? []) key(g, 'services.github.allow');
    for (const r of s.repos ?? []) {
      const entry = s.name === 'github'
        ? config?.services.github.repos[r.repo]
        : undefined;
      if (entry?.profile !== undefined) r.profile = entry.profile;
      for (const g of r.groups) key(g, repoGroupKey(r.repo, entry));
    }
    for (const g of s.groups ?? []) key(g, `services.${s.name}.allow`);
    for (const k of s.kinds ?? []) {
      for (const g of k.groups) key(g, `services.${s.name}.${k.kind}`);
    }
  }
  return {
    ...(meta.sandbox !== undefined ? { sandbox: meta.sandbox } : {}),
    ...(meta.source !== undefined ? { source: meta.source } : {}),
    ...(meta.applied_at !== undefined ? { applied_at: meta.applied_at } : {}),
    ...rs,
  };
}

/** The names `policy SERVICE` accepts: the ruleset's services, then egress. */
export function serviceNames(rs: Ruleset): string[] {
  return [...rs.services.map((s) => s.name), EGRESS];
}

// ---- text ----

const INDENT_GROUP = '  ';
const INDENT_RULE = '      ';

/** A param's value written back as `{name}` in paths, so a long id does not fill every line. */
function unfill(path: string, params: RulesetService['params']): string {
  // A listed Maven repo (gcloud's artifact) is shown whole: its project is not {project}'s.
  const whole = Object.values(params ?? {}).flat().some((v) =>
    typeof v === 'string' && v.includes('/') && path.startsWith(`${v}/`)
  );
  if (whole) return path;
  let out = path;
  for (const [name, v] of Object.entries(params ?? {})) {
    if (typeof v === 'string') out = out.split(`/${v}/`).join(`/{${name}}/`);
  }
  return out;
}

/**
 * `[left, right]` rows for a group's rules: `GET,HEAD  /path`, `PUT  /path  (check)`,
 * `QUERY  a  b  (cond)`.
 */
function ruleRows(
  rules: RulesetRule[],
  pathOf: (p: string) => string,
): Array<[string, string]> {
  return rules.map((r): [string, string] => {
    if (r.kind === 'any') return ['*', 'every request'];
    if (r.kind === 'rest') {
      const path = pathOf(r.path!);
      return [
        r.methods!.join(','),
        r.condition ? `${path}  (${r.condition})` : path,
      ];
    }
    const fields = r.fields!.join('  ');
    if (r.operation === 'mutation') {
      const subject = r.subject ?? [];
      return [
        'MUTATION',
        `${fields}  (on ${
          subject.length === 0 ? 'the repository' : subject.join(' or ')
        })`,
      ];
    }
    return ['QUERY', r.condition ? `${fields}  (${r.condition})` : fields];
  });
}

/** How wide a line may grow before a field list wraps. */
const LINE_WIDTH = 100;

/**
 * Rows, the left column padded to the widest + 2, indented; a right column longer than the line
 * wraps at its spaces, continued under itself.
 */
function columns(rows: Array<[string, string]>, indent: string): string[] {
  const width = Math.max(0, ...rows.map(([l]) => l.length)) + 2;
  const room = Math.max(40, LINE_WIDTH - indent.length - width);
  return rows.flatMap(([l, r]) =>
    wrap(r, room).map((part, i) =>
      `${indent}${(i === 0 ? l : '').padEnd(width)}${part}`.trimEnd()
    )
  );
}

/** One group: its head line (marked when `mark`), its note, its rules. */
function groupLines(
  g: RulesetGroup,
  opts: { mark: boolean; extra?: string; pathOf: (p: string) => string },
): string[] {
  const pseudo = PSEUDO_GROUPS.includes(g.name);
  const head = [
    opts.mark ? (g.applied && !pseudo ? '✓ ' : '  ') : '',
    g.name,
    opts.extra ? `  ${opts.extra}` : '',
    opts.mark && g.description ? `  ${g.description}` : '',
    g.token === false ? '  (no token)' : '',
  ].join('');
  const out = [`${INDENT_GROUP}${head}`];
  if (g.note) out.push(`${INDENT_RULE}⚠ ${g.note}`);
  out.push(...columns(ruleRows(g.rules, opts.pathOf), INDENT_RULE));
  return out;
}

function pushText(git: RulesetGit): string {
  const flags = (r: { force: boolean; delete: boolean; default?: boolean }) => {
    const f = (['default', 'force', 'delete'] as const).filter((k) =>
      (r as Record<string, boolean | undefined>)[k] === true
    ).map((k) => k === 'default' ? 'default branch' : k);
    return f.length === 0 ? '' : ` (${f.join(', ')})`;
  };
  const parts = ['fetch'];
  parts.push(
    git.push.length === 0
      ? 'no push'
      : `push ${git.push.map((r) => r.branch + flags(r)).join(', ')}`,
  );
  if (git.tags.length > 0) {
    parts.push(`tags ${git.tags.map((r) => r.tag + flags(r)).join(', ')}`);
  }
  if (git.push.length > 0 || git.tags.length > 0) {
    parts.push(git.workflows ? 'workflows allowed' : 'workflows refused');
  }
  return parts.join(' · ');
}

/** The git block: one line per listed repo, then web pages and other repos. */
function gitLines(s: RulesetService): string[] {
  const repos = s.repos ?? [];
  const rows: Array<[string, string]> = repos.map((
    r,
  ) => [r.repo, pushText(r.git)]);
  if (repos.length > 0) {
    rows.push(['web pages', 'the listed repos, without the token']);
  }
  rows.push([
    'other repos',
    s.unlisted === 'anonymous'
      ? 'fetch and web pages, without the token'
      : 'refused',
  ]);
  return [
    `github · github.com (git) · token: ${credentialText(s.credential)}`,
    ...columns(rows, INDENT_GROUP),
  ];
}

const REPO_PREFIX = /^\/repos\/[^/]+\/[^/]+(?=\/|$)/;

/** `policy`'s GitHub API block: the applied groups, a repo group once with its repos. */
function githubSummary(s: RulesetService): string[] {
  const out = [
    `github · api.github.com, uploads.github.com · token: ${
      credentialText(s.credential)
    }`,
  ];
  const plain = (p: string) => p;
  for (const g of s.account?.groups ?? []) {
    if (g.applied) out.push(...groupLines(g, { mark: false, pathOf: plain }));
  }
  const merged = new Map<string, { group: RulesetGroup; repos: string[] }>();
  for (const r of s.repos ?? []) {
    for (const g of r.groups) {
      if (!g.applied) continue;
      const m = merged.get(g.name);
      if (m === undefined) merged.set(g.name, { group: g, repos: [r.repo] });
      else m.repos.push(r.repo);
    }
  }
  for (const { group, repos } of merged.values()) {
    out.push(
      ...groupLines(group, {
        mark: false,
        extra: repos.join(', '),
        pathOf: (p) => p.replace(REPO_PREFIX, '/repos/{repo}'),
      }),
    );
  }
  if (out.length === 1) out.push(`${INDENT_GROUP}no API access`);
  out.push(
    `${INDENT_GROUP}also: ${
      (s.checks ?? []).map((c) => c.name).join(', ')
    } (${PROG} policy github)`,
  );
  return out;
}

/** `policy github`: account groups, each repo's git rules and groups, the checks in full. */
function githubFull(s: RulesetService): string[] {
  const plain = (p: string) => p;
  const out = [
    `github · token: ${credentialText(s.credential)} · other repos: ${
      s.unlisted === 'anonymous'
        ? 'fetch and web pages without the token'
        : 'refused'
    }`,
    '',
    'account (services.github.allow)',
  ];
  for (const g of s.account?.groups ?? []) {
    out.push(...groupLines(g, { mark: true, pathOf: plain }));
  }
  for (const r of s.repos ?? []) {
    out.push(
      '',
      r.profile !== undefined
        ? `${r.repo} (profile ${r.profile})`
        : `${r.repo} (${repoAllowKey(r.repo)})`,
    );
    out.push(
      `${INDENT_GROUP}git  ${pushText(r.git)} · web pages without the token`,
    );
    for (const g of r.groups) {
      out.push(...groupLines(g, { mark: true, pathOf: plain }));
    }
  }
  if ((s.repos ?? []).length === 0) {
    out.push('', 'repos (services.github.repos): none');
  }
  out.push('', ...checkLines(s));
  return out;
}

/** The checks in full. */
function checkLines(s: RulesetService): string[] {
  const out = ['checks (decisions that are not a method and path)'];
  for (const c of s.checks ?? []) {
    out.push(
      ...wrap(`${c.name}: ${c.rule}`, LINE_WIDTH - INDENT_GROUP.length).map((
        l,
        i,
      ) => `${INDENT_GROUP}${i === 0 ? '' : '  '}${l}`),
    );
    if (c.fields !== undefined) {
      out.push(
        ...wrap(c.fields.join(' '), 92).map((l) => `${INDENT_RULE}${l}`),
      );
    }
  }
  return out;
}

/** The keys of a kind's resources that have group `g`. */
function keysWith(k: RulesetKind, g: string): string {
  return k.resources.filter((r) => r.allow.includes(g)).map((r) => r.key)
    .join(', ');
}

/** `policy`'s Cloudflare block: the applied groups, a kind's once with its resources. */
function cloudflareSummary(s: RulesetService): string[] {
  const pathOf = (p: string) => unfill(p, s.params);
  const out = [serviceHead(s)];
  for (const g of s.groups ?? []) {
    if (g.applied) out.push(...groupLines(g, { mark: false, pathOf }));
  }
  for (const k of s.kinds ?? []) {
    for (const g of k.groups) {
      if (!g.applied) continue;
      out.push(
        ...groupLines(g, { mark: false, extra: keysWith(k, g.name), pathOf }),
      );
    }
    const bound = k.resources.filter((r) => r.allow.length === 0);
    if (bound.length > 0) {
      out.push(
        `${INDENT_GROUP}${k.kind} only as bindings: ${
          bound.map((r) => r.key).join(', ')
        }`,
      );
    }
  }
  if (out.length === 1) out.push(`${INDENT_GROUP}no access`);
  out.push(
    `${INDENT_GROUP}also: ${
      (s.checks ?? []).map((c) => c.name).join(', ')
    } (${PROG} policy cloudflare)`,
  );
  return out;
}

/** `policy cloudflare`: account groups, each kind's resources and groups, the checks. */
function cloudflareFull(s: RulesetService, fill = false): string[] {
  const pathOf = fill ? (p: string) => p : (p: string) => unfill(p, s.params);
  const out = [
    s.configured ? serviceHead(s) : `${s.name} · not configured`,
    '',
    'account (services.cloudflare.allow)',
  ];
  for (const g of s.groups ?? []) {
    out.push(...groupLines(g, { mark: true, pathOf }));
  }
  for (const k of s.kinds ?? []) {
    out.push('', `${k.kind} (services.cloudflare.${k.kind})`);
    if (s.configured) {
      out.push(
        ...columns(
          k.resources.length === 0
            ? [['listed', 'none']]
            : k.resources.map((r): [string, string] => [
              r.key,
              r.allow.join(', ') || 'only as a binding (no group)',
            ]),
          INDENT_GROUP,
        ),
      );
    }
    for (const g of k.groups) {
      out.push(
        ...groupLines(g, { mark: true, extra: keysWith(k, g.name), pathOf }),
      );
    }
  }
  out.push('', ...checkLines(s));
  if (SERVICE_NOTES[s.name] !== undefined) out.push('', SERVICE_NOTES[s.name]);
  out.push(
    '',
    s.configured
      ? `✓ = on a listed resource (its names follow) · changes apply at "${PROG} up"`
      : NOT_CONFIGURED_HINT[s.name],
  );
  return out;
}

/** Words wrapped at `width` characters. */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of text.split(' ')) {
    if (line !== '' && line.length + 1 + w.length > width) {
      out.push(line);
      line = w;
    } else line = line === '' ? w : `${line} ${w}`;
  }
  if (line !== '') out.push(line);
  return out;
}

function paramText(s: RulesetService): string {
  return Object.entries(s.params ?? {}).map(([n, v]) =>
    typeof v === 'string'
      ? `${n} ${v}`
      : Array.isArray(v)
      ? `${n} ${v.join(', ')}`
      : `${n} (not known until "${PROG} up")`
  ).join(' · ');
}

/** A catalog or custom service's head line. */
function serviceHead(s: RulesetService): string {
  return [
    s.name,
    (s.hosts ?? []).join(', '),
    `token: ${credentialText(s.credential)}`,
    paramText(s),
  ].filter((p) => p !== '').join(' · ');
}

/** A service's notes under its groups in `policy SERVICE`. */
const SERVICE_NOTES: Record<string, string> = {
  jira: 'Writes on many issues at once (--jql) also need issue.read.',
  gcloud:
    'The token is minted from your Google login, an hour at a time; the login never enters the sandbox.',
  cloudflare:
    'A deployed worker can use everything bound to it: listing a resource lets an agent that may deploy use its data.',
};

const NOT_CONFIGURED_HINT: Record<string, string> = {
  jira:
    'Add "services.jira" to config.jsonc (site, email, credential, allow); see the README\'s "Jira".',
  gcloud:
    'Add "services.gcloud" to config.jsonc (projects or artifacts, allow) after "gcloud auth application-default login"; see the README\'s "Google Cloud".',
  cloudflare:
    'Add "services.cloudflare" to config.jsonc (credential, account, allow, workers, kv, d1, r2, queues, pages); see the README\'s "Cloudflare".',
  claude:
    'Add "services.claude" to config.jsonc to hold your Claude token in the proxy; see the README\'s "Claude without a login".',
};

/**
 * `policy SERVICE` for any service but GitHub. `fill`: paths keep each param's value (the
 * sandbox's details file) instead of `{name}`.
 */
function serviceFull(s: RulesetService, fill = false): string[] {
  if (!s.configured) {
    const out = [`${s.name} · not configured`];
    const groups = s.groups ?? [];
    if (groups.length > 0) {
      out.push('');
      for (const g of groups) {
        out.push(
          ...groupLines(g, {
            mark: true,
            pathOf: (p) => p,
          }),
        );
      }
    }
    if (SERVICE_NOTES[s.name] !== undefined) {
      out.push('', SERVICE_NOTES[s.name]);
    }
    const hint = NOT_CONFIGURED_HINT[s.name];
    if (hint !== undefined) out.push('', hint);
    return out;
  }
  const out = [serviceHead(s), ''];
  const pathOf = fill ? (p: string) => p : (p: string) => unfill(p, s.params);
  for (const g of s.groups ?? []) {
    out.push(
      ...groupLines(g, { mark: true, pathOf }),
    );
  }
  const keyed = (s.groups ?? []).some((g) => !PSEUDO_GROUPS.includes(g.name));
  if (SERVICE_NOTES[s.name] !== undefined) out.push('', SERVICE_NOTES[s.name]);
  out.push(
    '',
    keyed
      ? `✓ = in services.${s.name}.allow · changes apply at "${PROG} up"`
      : `Rules from services.${s.name}.allow · changes apply at "${PROG} up"`,
  );
  return out;
}

/** `policy`'s block for a service but GitHub: its pseudo-groups and applied groups. */
function serviceSummary(s: RulesetService): string[] {
  const pathOf = (p: string) => unfill(p, s.params);
  const out = [serviceHead(s)];
  const groups = (s.groups ?? []).filter((g) => g.applied);
  for (const g of groups) out.push(...groupLines(g, { mark: false, pathOf }));
  if (
    groups.every((g) => PSEUDO_GROUPS.includes(g.name) && g.token === false)
  ) {
    out.push(`${INDENT_GROUP}nothing else (no group allowed)`);
  }
  return out;
}

function egressLines(rs: Ruleset): string[] {
  const e = rs.egress;
  const rows: Array<[string, string]> = [[
    'egress',
    e.any
      ? 'any host, without a token'
      : e.public.length === 0
      ? 'no other host'
      : `${e.public.join(', ')} (without a token)`,
  ]];
  if (e.deny.length > 0) rows.push(['denied', e.deny.join(', ')]);
  rows.push([
    'private',
    e.private.length === 0
      ? 'refused (this machine and the local network)'
      : `${
        e.private.join(', ')
      } (without a token); the rest of this machine and the local network refused`,
  ]);
  return columns(rows, '');
}

/** The heading: the sandbox and when its policy was applied, or the config's. */
export function headingLine(rs: Ruleset, appliedText: string | null): string {
  if (rs.source === 'config') return 'config.jsonc (not applied yet)';
  const parts = [`sandbox: ${rs.sandbox}`];
  if (rs.source === 'applied') parts.push('not running');
  if (appliedText !== null) parts.push(`applied ${appliedText}`);
  return parts.join(' · ');
}

/** `policy`: every configured service with its applied groups, then egress. */
export function summaryLines(
  rs: Ruleset,
  appliedText: string | null,
): string[] {
  const out = [headingLine(rs, appliedText)];
  for (const s of rs.services) {
    if (!s.configured) continue;
    out.push('');
    if (s.name === 'github') {
      out.push(...githubSummary(s), '', ...gitLines(s));
    } else if (s.name === 'cloudflare') out.push(...cloudflareSummary(s));
    else out.push(...serviceSummary(s));
  }
  out.push('', ...egressLines(rs));
  out.push(
    '',
    `Run "${PROG} policy SERVICE" for every group a service has, the applied ones marked.`,
  );
  return out;
}

/** `policy SERVICE`; null when the ruleset has no such service. */
export function serviceLines(
  rs: Ruleset,
  name: string,
  appliedText: string | null,
): string[] | null {
  if (name === EGRESS) {
    return [headingLine(rs, appliedText), '', ...egressLines(rs)];
  }
  const s = rs.services.find((x) => x.name === name);
  if (s === undefined) return null;
  const body = s.name === 'github'
    ? githubFull(s)
    : s.name === 'cloudflare'
    ? cloudflareFull(s)
    : serviceFull(s);
  return [headingLine(rs, appliedText), '', ...body];
}

/**
 * The rules part of the sandbox's details file for a configured service: `policy SERVICE`'s
 * lines without the heading, the service's head line (it names the credential's source on the
 * user's computer) and the blank line after it, with param values kept in paths. null when the
 * ruleset has no such configured service.
 */
export function serviceRuleLines(rs: Ruleset, name: string): string[] | null {
  const s = rs.services.find((x) => x.name === name);
  if (s === undefined || !s.configured) return null;
  const body = s.name === 'github'
    ? githubFull(s)
    : s.name === 'cloudflare'
    ? cloudflareFull(s, true)
    : serviceFull(s, true);
  return body.slice(2);
}
