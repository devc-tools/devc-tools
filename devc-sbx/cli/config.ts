// The one global config, `~/.config/devc-sbx/config.jsonc`: read, validated, defaulted.
// Nothing in the sandbox's folder is ever read as configuration.

import { parse, type ParseError, printParseErrorCode } from 'jsonc-parser';
import { isNotFound } from '@devc-tools/core/errors.ts';
import { unfoldHome } from '@devc-tools/core/mounts.ts';
import { configPathForProfile, DEFAULT_PROFILE } from './paths.ts';
import { usageError } from './errors.ts';

export interface BranchRule {
  branch: string;
  default?: boolean;
  force?: boolean;
  delete?: boolean;
}

export interface TagRule {
  tag: string;
  force?: boolean;
  delete?: boolean;
}

export interface RepoEntry {
  read?: boolean;
  push?: BranchRule[];
  tags?: TagRule[];
  /** Allow pushes that bring new versions of `.github/workflows` or `.github/actions` files. */
  workflows?: boolean;
}

export type Unlisted = 'refuse' | 'anonymous';
export type EgressMode = 'open' | 'allowlist';
export type EgressPrivate = 'deny' | 'allow';
/** Where the folder is mounted in the sandbox: at its own path, or under `/workspaces` as devc does. */
export type PathsMode = 'host' | 'workspaces';

/** The agent CLIs the sandbox can install, and the agents Feature option for each. */
export const AGENTS: Record<string, string> = {
  claude: 'installClaudeCli',
  copilot: 'installCopilotCli',
  pi: 'installPiCli',
  opencode: 'installOpencodeCli',
};

export const DEFAULT_IMAGE = 'mcr.microsoft.com/devcontainers/base:ubuntu';

/**
 * The `unsafe` values: each lifts one of the user devcontainer's overridable refusals, and what it
 * means, as `up` and `status` print it every run.
 */
export const UNSAFE_MEANINGS = {
  network: 'the sandbox can bypass the proxy',
  privileged: 'the sandbox can take over the Docker host',
  'sys-admin': 'the sandbox can remount and escape more easily',
  'docker-socket':
    'the sandbox controls Docker on this machine and can read your credentials',
} as const;
export type UnsafeValue = keyof typeof UNSAFE_MEANINGS;

/** The validated config with every default filled in. */
export interface SandboxConfig {
  github: { repos: Record<string, RepoEntry>; unlisted: Unlisted };
  egress: {
    mode: EgressMode;
    private: EgressPrivate;
    allow: string[];
    deny: string[];
  };
  clones: { path: string; volume: string };
  agents: string[];
  herdr: boolean;
  git: { name?: string; email?: string };
  image: string;
  /** Refusals of the user devcontainer the user lifted. Never in the policy file. */
  unsafe: UnsafeValue[];
  /** The mount layout; `codeRoots` as written (`~` kept), see {@link resolveCodeRoots}. */
  paths: { mode: PathsMode; codeRoots: string[] };
}

/** `owner/repo`, as the policy schema's `propertyNames` has it. */
export const REPO_KEY_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;
/** A ref pattern: no character git refuses in a ref name, as the policy schema has it. */
// deno-lint-ignore no-control-regex
export const REF_PATTERN_RE = /^[^\x00-\x20\x7f~^:?[\\]+$/;
/** An egress host name: exact or `*.suffix`, lower case, as the policy schema has it. */
export const HOST_RE =
  /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
/**
 * An `egress.allow` / `egress.deny` entry, as the policy schema's `egressEntry` has it: a host
 * name (exact or `*.suffix`), an IPv4 address or a bracketed IPv6 address, and an optional port
 * (1-65535, no leading zero).
 */
export const EGRESS_ENTRY_RE = new RegExp(
  `^(?:(${HOST_RE.source.slice(1, -1)})|\\[([0-9a-f:.]+)\\])` +
    '(?::([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$',
);
/** The hosts the proxy intercepts: governed by the repo rules, never by egress. */
const INTERCEPTED_HOSTS = [
  'github.com',
  'api.github.com',
  'uploads.github.com',
];

/**
 * Validates one egress entry: lower-cased, an IPv6 address in its canonical form. Exit 2 naming
 * `key` when it is not one.
 */
function egressEntry(v: unknown, key: string): string {
  const raw = str(v, key);
  const s = raw.toLowerCase();
  const m = EGRESS_ENTRY_RE.exec(s);
  if (m === null) {
    const why = /^\[?[0-9a-f]*:[0-9a-f]*:/.test(s) && !s.startsWith('[')
      ? 'an IPv6 address is written in brackets, e.g. "[fd00::5]:8080"'
      : 'must be a host name (exact or *.suffix), an IPv4 address or a bracketed IPv6 address, optionally with :port (1-65535)';
    fail(key, `"${raw}" ${why}`);
  }
  if (m[2] === undefined) return s;
  let host: string;
  try {
    host = new URL(`http://[${m[2]}]/`).hostname;
  } catch {
    fail(key, `"${raw}": [${m[2]}] is not an IPv6 address`);
  }
  return m[3] === undefined ? host : `${host}:${m[3]}`;
}
/** Docker's volume-name syntax. */
export const VOLUME_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fail(key: string, why: string): never {
  throw usageError(`config: ${key}: ${why}`);
}

function onlyKeys(obj: Obj, allowed: readonly string[], where: string): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) {
      fail(where === '' ? k : `${where}.${k}`, 'unknown key');
    }
  }
}

function bool(v: unknown, key: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') fail(key, 'must be true or false');
  return v;
}

function obj(v: unknown, key: string): Obj {
  if (v === undefined) return {};
  if (!isObj(v)) fail(key, 'must be an object');
  return v;
}

function arr(v: unknown, key: string): unknown[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) fail(key, 'must be a list');
  return v;
}

function str(v: unknown, key: string): string {
  if (typeof v !== 'string' || v === '') {
    fail(key, 'must be a non-empty string');
  }
  return v;
}

function pattern(v: unknown, key: string): string {
  const s = str(v, key);
  if (!REF_PATTERN_RE.test(s)) {
    fail(
      key,
      `"${s}" has a character git does not allow in a ref (space, control, ~ ^ : ? [ \\)`,
    );
  }
  return s;
}

function readRepo(v: unknown, key: string): RepoEntry {
  const o = obj(v, key);
  onlyKeys(o, ['read', 'push', 'tags', 'workflows'], key);
  const entry: RepoEntry = {};
  const read = bool(o.read, `${key}.read`);
  if (read !== undefined) entry.read = read;
  const workflows = bool(o.workflows, `${key}.workflows`);
  if (workflows !== undefined) entry.workflows = workflows;
  if (o.push !== undefined) {
    entry.push = arr(o.push, `${key}.push`).map((r, i) => {
      const k = `${key}.push[${i}]`;
      const rule = obj(r, k);
      onlyKeys(rule, ['branch', 'default', 'force', 'delete'], k);
      const out: BranchRule = { branch: pattern(rule.branch, `${k}.branch`) };
      for (const f of ['default', 'force', 'delete'] as const) {
        const b = bool(rule[f], `${k}.${f}`);
        if (b !== undefined) out[f] = b;
      }
      if (out.default === true && out.branch.includes('*')) {
        fail(
          `${k}.branch`,
          'a "default": true rule must name the default branch exactly (no *)',
        );
      }
      return out;
    });
  }
  if (o.tags !== undefined) {
    entry.tags = arr(o.tags, `${key}.tags`).map((r, i) => {
      const k = `${key}.tags[${i}]`;
      const rule = obj(r, k);
      onlyKeys(rule, ['tag', 'force', 'delete'], k);
      const out: TagRule = { tag: pattern(rule.tag, `${k}.tag`) };
      for (const f of ['force', 'delete'] as const) {
        const b = bool(rule[f], `${k}.${f}`);
        if (b !== undefined) out[f] = b;
      }
      return out;
    });
  }
  return entry;
}

/** True when `value` reads as a host path rather than a volume name. */
export function looksLikeHostPath(value: string): boolean {
  return value.startsWith('/') || value.startsWith('~') ||
    value.startsWith('.');
}

/** An absolute, normalized container path that is not `/`. */
function containerPath(v: unknown, key: string): string {
  const s = str(v, key);
  if (!s.startsWith('/')) fail(key, `"${s}" must be an absolute path`);
  if (s === '/') fail(key, 'must not be /');
  const parts = s.slice(1).split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    fail(key, `"${s}" must be a plain path (no //, ., .. or trailing /)`);
  }
  if (/[,"\s]/.test(s)) {
    fail(key, `"${s}" must not contain a comma, quote or space`);
  }
  return s;
}

/**
 * A code root: an absolute host path, `~` or `~/<rest>`, normalized (one trailing `/` trimmed),
 * not `/`, nothing a mount spec cannot hold.
 */
function codeRoot(v: unknown, key: string): string {
  let s = str(v, key);
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (!s.startsWith('/') && s !== '~' && !s.startsWith('~/')) {
    fail(key, `"${s}" must be an absolute path, ~ or ~/<folder>`);
  }
  if (s === '/') fail(key, 'must not be /');
  const rest = s.startsWith('/') ? s.slice(1) : s.slice(2);
  if (
    s !== '~' &&
    rest.split('/').some((p) => p === '' || p === '.' || p === '..')
  ) {
    fail(key, `"${s}" must be a plain path (no //, . or ..)`);
  }
  // deno-lint-ignore no-control-regex
  if (/[,"\x00-\x1f]/.test(s)) {
    fail(key, `"${s}" must not contain a comma, quote or control character`);
  }
  return s;
}

/**
 * The code roots as host paths: `~` expanded through devc-core's `unfoldHome`, then the real path
 * when the root exists (the folder is always a real path), the expanded path otherwise.
 */
export async function resolveCodeRoots(
  codeRoots: readonly string[],
  home: string,
): Promise<string[]> {
  const out: string[] = [];
  for (const r of codeRoots) {
    const expanded = unfoldHome(r, home);
    let real = expanded;
    try {
      real = await Deno.realPath(expanded);
    } catch { /* a root that does not exist yet holds no folder */ }
    if (!out.includes(real)) out.push(real);
  }
  return out;
}

/** One git identity value: a single line. */
function identity(v: unknown, key: string): string | undefined {
  if (v === undefined) return undefined;
  const s = str(v, key);
  // deno-lint-ignore no-control-regex
  if (/[\x00-\x1f\x7f]/.test(s)) fail(key, 'must be one line of text');
  return s;
}

/**
 * Validates parsed config JSON and fills defaults. Every error is exit 2 and names the key.
 */
export function validateConfig(raw: unknown): SandboxConfig {
  if (!isObj(raw)) fail('(top level)', 'must be an object');
  onlyKeys(
    raw,
    [
      'github',
      'egress',
      'clones',
      'agents',
      'herdr',
      'git',
      'image',
      'unsafe',
      'paths',
    ],
    '',
  );

  const github = obj(raw.github, 'github');
  onlyKeys(github, ['repos', 'unlisted'], 'github');
  const reposRaw = obj(github.repos, 'github.repos');
  const repos: Record<string, RepoEntry> = {};
  const seen = new Map<string, string>();
  for (const [name, entry] of Object.entries(reposRaw)) {
    const key = `github.repos["${name}"]`;
    if (!REPO_KEY_RE.test(name)) {
      fail(key, 'a repo key must be shaped owner/repo');
    }
    const lower = name.toLowerCase();
    const other = seen.get(lower);
    if (other !== undefined) {
      fail(key, `listed twice (also as "${other}"); repo names ignore case`);
    }
    seen.set(lower, name);
    repos[name] = readRepo(entry, key);
  }
  const unlisted = github.unlisted ?? 'refuse';
  if (unlisted !== 'refuse' && unlisted !== 'anonymous') {
    fail('github.unlisted', 'must be "refuse" or "anonymous"');
  }

  const egressRaw = obj(raw.egress, 'egress');
  onlyKeys(egressRaw, ['mode', 'private', 'allow', 'deny'], 'egress');
  const mode = egressRaw.mode ?? 'open';
  if (mode !== 'open' && mode !== 'allowlist') {
    fail('egress.mode', 'must be "open" or "allowlist"');
  }
  const priv = egressRaw.private ?? 'deny';
  if (priv !== 'deny' && priv !== 'allow') {
    fail('egress.private', 'must be "deny" or "allow"');
  }
  const allow = arr(egressRaw.allow, 'egress.allow').map((h, i) =>
    egressEntry(h, `egress.allow[${i}]`)
  );
  const deny = arr(egressRaw.deny, 'egress.deny').map((h, i) => {
    const k = `egress.deny[${i}]`;
    const entry = egressEntry(h, k);
    const host = entry.startsWith('[') ? '' : entry.split(':')[0];
    if (INTERCEPTED_HOSTS.includes(host)) {
      fail(
        k,
        `${host} is governed by the github repo rules, never by egress`,
      );
    }
    return entry;
  });

  const clonesRaw = obj(raw.clones, 'clones');
  onlyKeys(clonesRaw, ['path', 'volume'], 'clones');
  const clonesPath = clonesRaw.path === undefined
    ? '/clones'
    : containerPath(clonesRaw.path, 'clones.path');
  const volume = clonesRaw.volume === undefined
    ? 'per-sandbox'
    : str(clonesRaw.volume, 'clones.volume');
  if (looksLikeHostPath(volume)) {
    fail(
      'clones.volume',
      `"${volume}" looks like a host path; clones live in a Docker volume, never on the host disk (a writable .git there would be read by host git). Use "per-sandbox", "shared" or a volume name`,
    );
  }
  if (
    volume !== 'per-sandbox' && volume !== 'shared' &&
    !VOLUME_NAME_RE.test(volume)
  ) {
    fail(
      'clones.volume',
      `"${volume}" must be "per-sandbox", "shared" or a Docker volume name ([a-zA-Z0-9][a-zA-Z0-9_.-]*)`,
    );
  }

  const agents = raw.agents === undefined
    ? ['claude']
    : arr(raw.agents, 'agents').map((a, i) => {
      const k = `agents[${i}]`;
      const name = str(a, k);
      if (!(name in AGENTS)) {
        fail(k, `"${name}" is not one of ${Object.keys(AGENTS).join(', ')}`);
      }
      return name;
    });
  if (new Set(agents).size !== agents.length) {
    fail('agents', 'lists an agent twice');
  }

  const herdr = bool(raw.herdr, 'herdr') ?? true;

  const gitRaw = obj(raw.git, 'git');
  onlyKeys(gitRaw, ['name', 'email'], 'git');
  const git: SandboxConfig['git'] = {};
  const gname = identity(gitRaw.name, 'git.name');
  if (gname !== undefined) git.name = gname;
  const gemail = identity(gitRaw.email, 'git.email');
  if (gemail !== undefined) git.email = gemail;

  const image = raw.image === undefined
    ? DEFAULT_IMAGE
    : str(raw.image, 'image');
  if (/\s/.test(image)) fail('image', 'must not contain whitespace');

  const unsafe = arr(raw.unsafe, 'unsafe').map((v, i) => {
    const k = `unsafe[${i}]`;
    if (typeof v !== 'string' || !(v in UNSAFE_MEANINGS)) {
      fail(
        k,
        `${JSON.stringify(v)} is not one of ${
          Object.keys(UNSAFE_MEANINGS).map((m) => `"${m}"`).join(', ')
        }`,
      );
    }
    return v as UnsafeValue;
  });
  unsafe.forEach((v, i) => {
    if (unsafe.indexOf(v) !== i) fail(`unsafe[${i}]`, `"${v}" is listed twice`);
  });

  const pathsRaw = obj(raw.paths, 'paths');
  onlyKeys(pathsRaw, ['mode', 'codeRoots'], 'paths');
  const pathsMode = pathsRaw.mode ?? 'host';
  if (pathsMode !== 'host' && pathsMode !== 'workspaces') {
    fail('paths.mode', 'must be "host" or "workspaces"');
  }
  const codeRoots = arr(pathsRaw.codeRoots, 'paths.codeRoots').map((r, i) =>
    codeRoot(r, `paths.codeRoots[${i}]`)
  );
  codeRoots.forEach((r, i) => {
    if (codeRoots.indexOf(r) !== i) {
      fail(`paths.codeRoots[${i}]`, `"${r}" is listed twice`);
    }
  });
  if (pathsMode === 'workspaces' && codeRoots.length === 0) {
    fail('paths.codeRoots', 'required when paths.mode is "workspaces"');
  }

  return {
    github: { repos, unlisted },
    egress: { mode, private: priv, allow, deny },
    clones: { path: clonesPath, volume },
    agents,
    herdr,
    git,
    image,
    unsafe,
    paths: { mode: pathsMode, codeRoots },
  };
}

/** The warning `up` and `status` print when `unsafe` is set, or null. */
export function unsafeWarning(unsafe: readonly UnsafeValue[]): string | null {
  if (unsafe.length === 0) return null;
  return `devc-sbx: WARNING: sandbox protections are off (config "unsafe"): ${
    unsafe.map((v) => `${v} (${UNSAFE_MEANINGS[v]})`).join(', ')
  }`;
}

/** Parses JSONC text (comments and trailing commas allowed) and validates it. */
export function parseConfig(text: string, where: string): SandboxConfig {
  const errors: ParseError[] = [];
  const raw = parse(text, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  if (errors.length > 0) {
    const e = errors[0];
    const line = text.slice(0, e.offset).split('\n').length;
    throw usageError(
      `${where}: line ${line}: ${printParseErrorCode(e.error)}`,
    );
  }
  return validateConfig(raw);
}

/** Loads the config for `profile`. Missing file → exit 2 pointing at `devc-sbx init`. */
export async function loadConfig(
  home: string,
  profile: string = DEFAULT_PROFILE,
): Promise<{ config: SandboxConfig; path: string }> {
  const path = configPathForProfile(profile, home);
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch (err) {
    if (isNotFound(err)) {
      throw usageError(
        `no config at ${path}. Run "devc-sbx init" to write a starter, then list the GitHub repos the sandbox may use.`,
      );
    }
    throw err;
  }
  return { config: parseConfig(text, path), path };
}

/** The commented starter `devc-sbx init` writes. It validates as is. */
export const STARTER_CONFIG =
  `// devc-sbx config: the only file devc-sbx reads. Every sandbox uses it.
// Nothing inside the folder you sandbox is read as configuration.
{
  "github": {
    // The GitHub repos the sandbox may fetch from, and push to under the rules you list.
    // A repo not listed here is refused (see "unlisted").
    "repos": {
      // "your-name/your-repo": {
      //   // Push rules. No rules: fetch only, no pushes.
      //   // "*" matches every branch except the default branch, which needs its own
      //   // rule with "default": true. "force" allows non-fast-forward pushes, "delete"
      //   // allows deleting the branch.
      //   "push": [
      //     { "branch": "*", "force": true },
      //     { "branch": "main", "default": true }
      //   ],
      //   // Tag rules: creating is allowed; "force" allows moving, "delete" removing.
      //   "tags": [{ "tag": "v*" }],
      //   // A push that brings a new version of anything under .github/workflows or
      //   // .github/actions is refused (GitHub runs it with the repo's secrets) unless the
      //   // branch already has that version on GitHub or it matches the default branch's.
      //   // true allows such pushes.
      //   "workflows": false
      // }
    },
    // "refuse": repos not listed above are refused.
    // "anonymous": public repos not listed above can be cloned, without your credential.
    "unlisted": "refuse"
  },
  "egress": {
    // "open": the sandbox can reach any other site (not through your GitHub credential).
    // "allowlist": only GitHub and the hosts in "allow".
    "mode": "open",
    // "deny": never this machine, the Docker host or your local network (host.docker.internal,
    // 10.x, 172.16-31.x, 192.168.x, link-local and cloud metadata, the Docker networks), even
    // through a name that resolves there. "allow" opens them all. Loopback is never reachable.
    "private": "deny",
    // Entries are host or host:port: "registry.npmjs.org", "*.pypi.org", "[fd00::5]:8080".
    // In "allowlist" mode, the hosts the sandbox may reach. An entry with an exact host and a
    // port, such as "host.docker.internal:5432", also opens that one private address and port.
    "allow": [],
    // Hosts always refused, in any mode, e.g. ["*.example.net", "metrics.example.org:443"].
    "deny": []
  },
  // Where the sandbox clones other repos: a path in the sandbox backed by a Docker volume.
  // "per-sandbox" (one volume per folder), "shared" (one for all sandboxes) or a volume name.
  "clones": { "path": "/clones", "volume": "per-sandbox" },
  // Agent CLIs to install: any of "claude", "copilot", "pi", "opencode".
  "agents": ["claude"],
  // Install the Herdr terminal multiplexer.
  "herdr": true
  // Commit name and email in the sandbox. Default: your own git config's user.name/email.
  // "git": { "name": "Your Name", "email": "you@example.com" },
  // The base image the sandbox is built from.
  // "image": "${DEFAULT_IMAGE}",
  // Lift refusals of ~/.config/devc-sbx/devc.jsonc that protect the sandbox: any of "network",
  // "privileged", "sys-admin", "docker-socket". Each weakens it; up and status warn every run.
  // "unsafe": [],
  // Where the folder is in the sandbox. "host" (default): at its own path. "workspaces": at
  // /workspaces/<its path under a code root>, as devc mounts it, so agent sessions keyed by the
  // folder's path match devc's. Worktree links must then be relative
  // ("git worktree repair --relative-paths").
  // "paths": { "mode": "workspaces", "codeRoots": ["~/code"] }
}
`;

/** Writes `text` to a new file at `path`; false (and nothing written) when it exists. */
export async function writeNewFile(
  path: string,
  text: string,
): Promise<boolean> {
  await Deno.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  try {
    await Deno.writeTextFile(path, text, { createNew: true });
  } catch (err) {
    if (err instanceof Deno.errors.AlreadyExists) return false;
    throw err;
  }
  return true;
}

/** Writes the starter config unless one exists. Never overwrites. */
export async function initConfig(
  home: string,
): Promise<{ path: string; wrote: boolean }> {
  const path = configPathForProfile(DEFAULT_PROFILE, home);
  return { path, wrote: await writeNewFile(path, STARTER_CONFIG) };
}
