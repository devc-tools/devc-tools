// The one global config, `~/.config/devc-sbx/config.jsonc`: read, validated, defaulted.
// Nothing in the sandbox's folder is ever read as configuration.

import { parse, type ParseError, printParseErrorCode } from 'jsonc-parser';
import { isNotFound } from '@devc-tools/core/errors.ts';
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
/**
 * Container paths `workspace.target` must not equal or sit under: the image's system trees (a bind
 * there would shadow or break the container), the remote user's home (`/home/vscode`, by refusing
 * `/home`), and every tree the sandbox layer mounts into (`/etc/devc-sbx`, `/etc/gitconfig`,
 * `/etc/claude-code`, all under `/etc`). `/` is refused separately (it holds them all). `/lib*`
 * (`/lib32`, `/lib64`, `/libx32`, …) is matched by prefix.
 */
export const RESERVED_TARGET_ROOTS: readonly string[] = [
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/home',
  '/lib*',
  '/opt',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/sys',
  '/tmp',
  '/usr',
  '/var',
];

/** The reserved root (see {@link RESERVED_TARGET_ROOTS}) that `path` equals or sits under, or null. */
export function reservedRootOf(path: string): string | null {
  const first = '/' + path.split('/')[1];
  if (/^\/lib/.test(first)) return '/lib*';
  return RESERVED_TARGET_ROOTS.includes(first) ? first : null;
}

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

/** `workspace.target`'s value for the folder at its own path in the sandbox. */
export const HOST_TARGET = 'host';
/** `workspace.target`'s default: where devc mounts projects. */
export const DEFAULT_TARGET = '/workspaces';

/** The GitHub service block (`services.github`). */
export interface GitHubService {
  repos: Record<string, RepoEntry>;
  unlisted: Unlisted;
}

/**
 * The validated config with every default filled in. Keys are in the file's order: the sandbox
 * settings alphabetically with `unsafe` last, then `services`.
 */
export interface SandboxConfig {
  agents: string[];
  clones: { path: string; volume: string };
  egress: {
    mode: EgressMode;
    private: EgressPrivate;
    allow: string[];
    deny: string[];
  };
  git: { name?: string; email?: string };
  herdr: boolean;
  image: string;
  /**
   * Where the folder is in the sandbox. `target` is an absolute container path (the folder there,
   * everything in it at `<target>/<path relative to the folder>`; default `/workspaces`) or
   * {@link HOST_TARGET} (the folder and everything in it at their own host paths).
   */
  workspace: { target: string };
  /** Refusals of the user devcontainer the user lifted. Never in the policy file. */
  unsafe: UnsafeValue[];
  /** The services the proxy holds credentials for. */
  services: { github: GitHubService };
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
 * `workspace.target`: {@link HOST_TARGET}, or an absolute, normalized container path (one trailing
 * `/` trimmed), not `/`, nothing a mount spec cannot hold, and not on a reserved root (see
 * {@link RESERVED_TARGET_ROOTS}).
 */
function mountTarget(v: unknown, key: string): string {
  let s = str(v, key);
  if (s === HOST_TARGET) return s;
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (!s.startsWith('/')) {
    fail(key, `"${s}" must be an absolute path or "${HOST_TARGET}"`);
  }
  if (s === '/') fail(key, 'must not be /');
  if (s.slice(1).split('/').some((p) => p === '' || p === '.' || p === '..')) {
    fail(key, `"${s}" must be a plain path (no //, . or ..)`);
  }
  // deno-lint-ignore no-control-regex
  if (/[,"\x00-\x1f\x7f]/.test(s)) {
    fail(key, `"${s}" must not contain a comma, quote or control character`);
  }
  const reserved = reservedRootOf(s);
  if (reserved !== null) {
    fail(
      key,
      `"${s}" is under ${reserved}, which the container or the sandbox needs; pick a path such as /workspaces`,
    );
  }
  return s;
}

/** One git identity value: a single line. */
function identity(v: unknown, key: string): string | undefined {
  if (v === undefined) return undefined;
  const s = str(v, key);
  // deno-lint-ignore no-control-regex
  if (/[\x00-\x1f\x7f]/.test(s)) fail(key, 'must be one line of text');
  return s;
}

/** The GitHub service block: repos and their rules, and what happens to unlisted repos. */
function readGitHub(v: unknown, where: string): GitHubService {
  const github = obj(v, where);
  onlyKeys(github, ['repos', 'unlisted'], where);
  const reposRaw = obj(github.repos, `${where}.repos`);
  const repos: Record<string, RepoEntry> = {};
  const seen = new Map<string, string>();
  for (const [name, entry] of Object.entries(reposRaw)) {
    const key = `${where}.repos["${name}"]`;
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
    fail(`${where}.unlisted`, 'must be "refuse" or "anonymous"');
  }
  return { repos, unlisted };
}

/**
 * Top-level keys of earlier config layouts, refused with where their settings went. Never
 * migrated silently: the user moves them.
 */
const MOVED_KEYS: Record<string, string> = {
  github:
    'moved; put this block under "services": { "github": { … } } (same contents)',
  paths:
    'renamed; "paths": { "target": … } is now "workspace": { "target": … } (default "/workspaces"; "host" for the folder at its own path)',
};

/**
 * Validates parsed config JSON and fills defaults. Every error is exit 2 and names the key.
 */
export function validateConfig(raw: unknown): SandboxConfig {
  if (!isObj(raw)) fail('(top level)', 'must be an object');
  for (const [k, why] of Object.entries(MOVED_KEYS)) {
    if (k in raw) fail(k, why);
  }
  onlyKeys(
    raw,
    [
      'agents',
      'clones',
      'egress',
      'git',
      'herdr',
      'image',
      'workspace',
      'unsafe',
      'services',
    ],
    '',
  );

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
        `${host} is governed by the services.github repo rules, never by egress`,
      );
    }
    return entry;
  });

  const gitRaw = obj(raw.git, 'git');
  onlyKeys(gitRaw, ['name', 'email'], 'git');
  const git: SandboxConfig['git'] = {};
  const gname = identity(gitRaw.name, 'git.name');
  if (gname !== undefined) git.name = gname;
  const gemail = identity(gitRaw.email, 'git.email');
  if (gemail !== undefined) git.email = gemail;

  const herdr = bool(raw.herdr, 'herdr') ?? true;

  const image = raw.image === undefined
    ? DEFAULT_IMAGE
    : str(raw.image, 'image');
  if (/\s/.test(image)) fail('image', 'must not contain whitespace');

  const workspaceRaw = obj(raw.workspace, 'workspace');
  onlyKeys(workspaceRaw, ['target'], 'workspace');
  const target = workspaceRaw.target === undefined
    ? DEFAULT_TARGET
    : mountTarget(workspaceRaw.target, 'workspace.target');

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

  const servicesRaw = obj(raw.services, 'services');
  onlyKeys(servicesRaw, ['github'], 'services');
  const github = readGitHub(servicesRaw.github, 'services.github');

  return {
    agents,
    clones: { path: clonesPath, volume },
    egress: { mode, private: priv, allow, deny },
    git,
    herdr,
    image,
    workspace: { target },
    unsafe,
    services: { github },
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

/** The commented starter `devc-sbx init` writes. It validates as is and equals the defaults. */
export const STARTER_CONFIG =
  `// devc-sbx config: the only file devc-sbx reads. Every sandbox uses it.
// Nothing inside the folder you sandbox is read as configuration.
{
  // ---- Sandbox ---------------------------------------------------------------------------
  // What every sandbox installs, what it can reach and where your folder is in it.

  // Agent CLIs to install: any of "claude", "copilot", "pi", "opencode".
  "agents": ["claude"],
  // Where the sandbox clones other repos: a path in the sandbox backed by a Docker volume.
  // "per-sandbox" (one volume per folder), "shared" (one for all sandboxes) or a volume name.
  "clones": { "path": "/clones", "volume": "per-sandbox" },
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
  // Commit name and email in the sandbox. Default: your own git config's user.name/email.
  // "git": { "name": "Your Name", "email": "you@example.com" },
  // Install the Herdr terminal multiplexer.
  "herdr": true,
  // The base image the sandbox is built from.
  // "image": "${DEFAULT_IMAGE}",
  "workspace": {
    // Where the folder you run "devc-sbx up" in is in the sandbox. A path: the folder is mounted
    // there and everything in it at <target>/<its path in the folder>; "/workspaces" matches
    // devc, so agent sessions keyed by the path match devc's. Worktree links must then be
    // relative ("git worktree repair --relative-paths"). "host": the folder at its own path.
    "target": "${DEFAULT_TARGET}"
  },
  // Lift refusals of ~/.config/devc-sbx/devc.jsonc that protect the sandbox: any of "network",
  // "privileged", "sys-admin", "docker-socket". Each weakens it; up and status warn every run.
  // "unsafe": [],

  // ---- Services --------------------------------------------------------------------------
  // The services whose credentials the proxy holds. The sandbox only ever gets a stand-in.
  "services": {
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
    }
  }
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
