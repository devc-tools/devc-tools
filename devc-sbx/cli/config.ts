// The config: the global `~/.config/devc-sbx/config.jsonc`, and for a sandbox made from a sandbox
// home (`home.ts`) that home's `.devc-sbx/config.jsonc` merged over it. Read, validated,
// defaulted. Nothing a sandbox can write is ever read as configuration.

import {
  CLOUDFLARE_ACCOUNT_RE,
  CLOUDFLARE_HOST,
  CLOUDFLARE_KINDS,
  cloudflareGroupProblem,
  cloudflareKeyProblem,
  type CloudflareKind,
  type CloudflareResources,
  type CloudflareService,
} from './cloudflare.ts';
import { PROG } from './prog.ts';
import { basename } from '@std/path';
import { parse, type ParseError } from 'jsonc-parser';
import { isNotFound } from '@devc-tools/core/errors.ts';
import { ENV_NAME_RE, type EnvValue, readEnvFiles } from './env_files.ts';
import { tildePath } from './output.ts';
import {
  configPathForProfile,
  DEFAULT_PROFILE,
  envFilePaths,
  homeConfigDir,
  homeConfigPath,
  SANDBOX_HOME_TARGET,
} from './paths.ts';
import { SandboxError, usageError } from './errors.ts';
import { DEFAULT_MAX_REPOS } from './folder.ts';
import type { CredentialSource } from './credential.ts';
import {
  BUILTIN_HOSTS,
  BUILTIN_SERVICES,
  type BuiltinCredential,
  type CustomService,
  groupsPointer,
  parseGitHubGroups,
  parseGroups,
  parseRules,
  parseServiceCredential,
  SERVICE_HOST_RE,
  SERVICE_NAME_RE,
} from './services.ts';

/** A push rule. Never matches the repo's default branch: that is {@link DefaultBranchRule}'s. */
export interface BranchRule {
  branch: string;
  force?: boolean;
  delete?: boolean;
}

/**
 * `pushDefaultBranch`: pushes to the repo's default branch, allowed only while it is named
 * `branch` (a rename or switch of the default branch removes access, never adds it).
 */
export interface DefaultBranchRule {
  branch: string;
  force?: boolean;
}

export interface TagRule {
  tag: string;
  force?: boolean;
  delete?: boolean;
}

export interface RepoEntry {
  push?: BranchRule[];
  /** Pushes to the default branch; `false` (the default when absent): none. */
  pushDefaultBranch?: DefaultBranchRule | false;
  tags?: TagRule[];
  /** Allow pushes that bring new versions of `.github/workflows` or `.github/actions` files. */
  workflows?: boolean;
  /** The repo's GitHub API groups (`repo.read`, `pr.comment`, …); none: no API access. */
  allow?: string[];
  /**
   * CLI only (never in `policy.json`): the profile (`services.github.profiles.<name>`) the entry
   * was expanded from, by either form (`"work"` or `{ "use": "work", … }`).
   */
  profile?: string;
  /**
   * CLI only, set with {@link profile}: where `allow` comes from, the repo entry's own override
   * (`repo`) or the profile (`profile`).
   */
  allowFrom?: 'repo' | 'profile';
}

/** In `egress.public`, any public host (an open sandbox); a list without it is an allowlist. */
export const EGRESS_ANY = '*';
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

/** `workspace.target`'s value for the folder at its own path in the sandbox. */
export const HOST_TARGET = 'host';
/** `workspace.target`'s default: where devc mounts projects. */
export const DEFAULT_TARGET = '/workspaces';
/**
 * Where a volume-mode sandbox mounts its home's `mount/` folder (copy-out to this machine). Not
 * {@link HOST_TARGET}, which is a `workspace.target` value.
 */
export const HOST_FOLDER_TARGET = '/host';

/**
 * `workspace.mode`, set only in a sandbox home's config and fixed when the sandbox is created:
 * `host` (the home's `mount/` is the workspace) or `volume` (a Docker volume is the workspace,
 * `mount/` is at {@link HOST_FOLDER_TARGET}).
 */
export type WorkspaceMode = 'host' | 'volume';
export const WORKSPACE_MODES: readonly WorkspaceMode[] = ['host', 'volume'];

/** `services.github.credential`'s default: the host's `gh` login. */
export const DEFAULT_GITHUB_CREDENTIAL: CredentialSource = {
  command: ['gh', 'auth', 'token'],
};

/** The Claude service block (`services.claude`). */
export interface ClaudeService {
  /** Where `up` reads the Claude credential (no default). */
  credential: BuiltinCredential;
}

/** The agents that can use `services.claude`. */
export const CLAUDE_AGENTS: readonly string[] = ['claude', 'pi', 'opencode'];
/**
 * The only hosts the proxy swaps the Claude placeholder on (the capture pass: Claude Code, pi and
 * opencode send the credential nowhere else). Never refused by egress.
 */
export const ANTHROPIC_HOSTS: readonly string[] = ['api.anthropic.com'];

/** The Jira service block (`services.jira`). */
export interface JiraService {
  /** Where `up` reads the Atlassian API token (no default). */
  credential: BuiltinCredential;
  /** The Jira Cloud site, `<name>.atlassian.net`. */
  site: string;
  /** The Atlassian account's email: the Basic auth user name. */
  email: string;
  /** Group names of `catalog/jira.json` (default none: no access). */
  allow: string[];
}

/**
 * The only host the proxy swaps the Jira placeholder on (the devc-sbx-jira capture pass: acli
 * sends the token nowhere else). Never refused by egress, nor is the site.
 */
export const JIRA_HOSTS: readonly string[] = ['api.atlassian.com'];
/** `services.jira.site`: a Jira Cloud site's host, as the policy schema has it. */
export const JIRA_SITE_RE = /^[a-z0-9][a-z0-9-]*\.atlassian\.net$/;

/** The Google Cloud service block (`services.gcloud`). */
export interface GcloudService {
  /** Where `up` reads the Google login (source default {@link DEFAULT_GCLOUD_CREDENTIAL}). */
  credential: BuiltinCredential;
  /** The project IDs whose logs the agent may read ([]: none); the first is the CLI's default. */
  projects: string[];
  /** The Maven repos it may read, each `<location>-maven.pkg.dev/<project>/<repo>` ([]: none). */
  artifacts: string[];
  /** Group names of `catalog/gcloud.json` (default none: no access). */
  allow: string[];
}

/** Where `gcloud auth application-default login` writes the login. */
export const DEFAULT_GCLOUD_CREDENTIAL: CredentialSource = {
  file: '~/.config/gcloud/application_default_credentials.json',
};
/**
 * The host the proxy always swaps the gcloud stand-in on (the devc-sbx-gcloud-capture pass: every
 * logging command reaches only it); {@link gcloudHosts} adds the Maven ones. Never refused by
 * egress.
 */
export const GCLOUD_HOSTS: readonly string[] = ['logging.googleapis.com'];
/** A Google Cloud project ID (not a number, not domain-scoped), as the catalog's param has it. */
export const GCLOUD_PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
/** `services.gcloud.artifacts[]`: an Artifact Registry Maven repo, as the catalog's param has it. */
export const GCLOUD_ARTIFACT_RE =
  /^[a-z0-9]+(?:-[a-z0-9]+)*-maven\.pkg\.dev\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The hosts the gcloud stand-in is swapped on: logging's, then each listed Maven repo's. */
export function gcloudHosts(service: { artifacts?: string[] }): string[] {
  const maven = (service.artifacts ?? []).map((a) => a.split('/')[0]);
  return [...GCLOUD_HOSTS, ...[...new Set(maven)].sort()];
}

export type { CloudflareService };

/** `herdr`'s values. */
export type HerdrMode = 'prompt' | 'auto' | 'off';
export const HERDR_MODES: readonly HerdrMode[] = ['prompt', 'auto', 'off'];

/** The GitHub service block (`services.github`). */
export interface GitHubService {
  /** Where `up` reads the GitHub token (source default {@link DEFAULT_GITHUB_CREDENTIAL}). */
  credential: BuiltinCredential;
  /** Account-level GitHub API groups (`user.read`, `search.read`). */
  allow: string[];
  /**
   * Named rule sets (`services.github.profiles`) repo entries name; validated like a repo entry.
   * Missing in an older `applied.json`.
   */
  profiles: Record<string, RepoEntry>;
  /** Every repo entry, expanded: a profile's keys with the entry's overrides. */
  repos: Record<string, RepoEntry>;
}

/**
 * The validated config with every default filled in. Keys are in the file's order: the sandbox
 * settings alphabetically, then `services`.
 */
export interface SandboxConfig {
  agents: string[];
  /**
   * What the sandbox may reach besides the services. `public` holds {@link EGRESS_ANY} for any
   * public host (the default); without it, it is an allowlist. Private addresses (VPN, local
   * network, this machine through Docker) are reached only through a `private` entry, which never
   * holds {@link EGRESS_ANY}; `deny` wins.
   */
  egress: {
    public: string[];
    private: string[];
    deny: string[];
  };
  git: { name?: string; email?: string };
  /**
   * Whether `up` adds the sandbox's Herdr machine: `prompt` (ask on a terminal; the default),
   * `auto` (without asking) or `off` (never; it prints the `hc` command).
   */
  herdr: HerdrMode;
  image: string;
  /**
   * Where the workspace is in the sandbox. `target` is an absolute container path (a bind
   * sandbox's folder there, everything in it at `<target>/<path relative to the folder>`; a
   * volume sandbox's volume there; default `/workspaces`) or {@link HOST_TARGET} (a bind
   * sandbox's folder and everything in it at their own host paths; refused at `up` for a volume
   * sandbox). `maxRepos`: how many repos and worktrees `up` freezes in the home's `mount/` at
   * most. `mode`: the home's {@link WorkspaceMode} (set only in a home's config; null when no
   * home config is layered). `repos`: the repos the workspace should hold, `owner/repo` to the
   * checkout's path under the target; `devc-sbx clone` clones the missing ones. Missing in an
   * older `applied.json`.
   */
  workspace: {
    target: string;
    maxRepos: number;
    mode: WorkspaceMode | null;
    repos: Record<string, string>;
  };
  /**
   * The services the proxy holds credentials for: the built-ins, and the custom services (any
   * other name under `services`) by name.
   */
  services: {
    github: GitHubService;
    claude?: ClaudeService;
    jira?: JiraService;
    gcloud?: GcloudService;
    cloudflare?: CloudflareService;
    custom: Record<string, CustomService>;
  };
}

/** `owner/repo`, an exact repo name (the policy schema's `propertyNames` also takes patterns). */
export const REPO_KEY_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;
/**
 * `owner/<prefix>*`, a pattern repo key: one `*`, only at the end; the prefix may be empty. With
 * {@link REPO_KEY_RE}, what the policy schema's `propertyNames` takes.
 */
export const REPO_PATTERN_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]*\*$/;

/**
 * The entry for the repo `name` (case-insensitive), as the proxy's `Policy.Repo()` picks it: the
 * exact key's, else the pattern key's (`owner/<prefix>*`) with the longest prefix that starts the
 * name; null when none matches (the repo is unlisted). The entry is used whole, never merged.
 */
export function matchRepo(
  repos: Record<string, RepoEntry>,
  name: string,
): { key: string; entry: RepoEntry } | null {
  const lower = name.toLowerCase();
  let best: string | null = null;
  for (const key of Object.keys(repos)) {
    const k = key.toLowerCase();
    if (k === lower) return { key, entry: repos[key] };
    if (
      REPO_PATTERN_RE.test(key) && REPO_KEY_RE.test(name) &&
      lower.startsWith(k.slice(0, -1)) &&
      (best === null || key.length > best.length)
    ) {
      best = key;
    }
  }
  return best === null ? null : { key: best, entry: repos[best] };
}
/** A profile name (`services.github.profiles.<name>`). */
export const PROFILE_NAME_RE = /^[a-z][a-z0-9-]*$/;
/** A ref pattern: no character git refuses in a ref name, as the policy schema has it. */
// deno-lint-ignore no-control-regex
export const REF_PATTERN_RE = /^[^\x00-\x20\x7f~^:?[\\]+$/;
/** An egress host name: exact or `*.suffix`, lower case, as the policy schema has it. */
export const HOST_RE =
  /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
/**
 * An `egress.public` / `egress.private` / `egress.deny` entry, as the policy schema's `egressEntry` has it: a host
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
    if (s.startsWith('*:')) {
      fail(
        key,
        `"${raw}": "*" takes no port; it means any public host, every port`,
      );
    }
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
type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The config file's name in every message about it. */
export const CONFIG_FILE = 'config.jsonc';

function fail(key: string, why: string): never {
  throw usageError(`${CONFIG_FILE}: ${key}: ${why}`);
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

/** The keys a repo entry (and a profile) may set. */
const REPO_KEYS = [
  'push',
  'pushDefaultBranch',
  'tags',
  'workflows',
  'allow',
] as const;

function readRepo(v: unknown, key: string): RepoEntry {
  const o = obj(v, key);
  onlyKeys(o, REPO_KEYS, key);
  const entry: RepoEntry = {};
  if (o.allow !== undefined) {
    entry.allow = parseGitHubGroups(o.allow, `${key}.allow`, 'repo');
  }
  const workflows = bool(o.workflows, `${key}.workflows`);
  if (workflows !== undefined) entry.workflows = workflows;
  if (o.push !== undefined) {
    entry.push = arr(o.push, `${key}.push`).map((r, i) => {
      const k = `${key}.push[${i}]`;
      const rule = obj(r, k);
      if (rule.default !== undefined) {
        // No silent migration: the default branch moved to its own key.
        fail(
          `${k}.default`,
          rule.default === true
            ? `"default" is no longer a push rule setting; the default branch has its own key: replace this rule with "pushDefaultBranch": ${
              JSON.stringify({
                branch: rule.branch,
                ...(rule.force === true ? { force: true } : {}),
              })
            } on the repo or profile`
            : '"default" is no longer a push rule setting; remove it (push rules never match the default branch; see "pushDefaultBranch")',
        );
      }
      onlyKeys(rule, ['branch', 'force', 'delete'], k);
      const out: BranchRule = { branch: pattern(rule.branch, `${k}.branch`) };
      for (const f of ['force', 'delete'] as const) {
        const b = bool(rule[f], `${k}.${f}`);
        if (b !== undefined) out[f] = b;
      }
      return out;
    });
  }
  if (o.pushDefaultBranch !== undefined) {
    entry.pushDefaultBranch = readDefaultBranch(
      o.pushDefaultBranch,
      `${key}.pushDefaultBranch`,
    );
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

/** `pushDefaultBranch`: `false`, or `{ "branch": <exact name>, "force"?: boolean }`. */
function readDefaultBranch(v: unknown, key: string): DefaultBranchRule | false {
  if (v === false) return false;
  if (!isObj(v)) {
    fail(
      key,
      'must be false or { "branch": "<the default branch>" } (optionally with "force": true)',
    );
  }
  onlyKeys(v, ['branch', 'force'], key);
  const branch = pattern(v.branch, `${key}.branch`);
  if (branch.includes('*')) {
    fail(`${key}.branch`, 'names the default branch exactly (no *)');
  }
  const out: DefaultBranchRule = { branch };
  const force = bool(v.force, `${key}.force`);
  if (force !== undefined) out.force = force;
  return out;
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
  if (
    s === HOST_FOLDER_TARGET || s.startsWith(`${HOST_FOLDER_TARGET}/`) ||
    HOST_FOLDER_TARGET.startsWith(`${s}/`)
  ) {
    fail(
      key,
      `"${s}" overlaps ${HOST_FOLDER_TARGET}, where a volume sandbox mounts its home's mount/; pick a path such as /workspaces`,
    );
  }
  if (
    s === SANDBOX_HOME_TARGET || s.startsWith(`${SANDBOX_HOME_TARGET}/`) ||
    SANDBOX_HOME_TARGET.startsWith(`${s}/`)
  ) {
    fail(
      key,
      `"${s}" overlaps ${SANDBOX_HOME_TARGET}, where every sandbox mounts its home read-only; pick a path such as /workspaces`,
    );
  }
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

/**
 * `workspace.repos`: `owner/repo` (exact) to its checkout's path under the workspace. No two may
 * name the same repo, the same path, or a path inside another's.
 */
function workspaceReposOf(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const [repo, p] of Object.entries(obj(v, 'workspace.repos'))) {
    const key = `workspace.repos.${JSON.stringify(repo)}`;
    if (!REPO_KEY_RE.test(repo)) {
      fail(
        key,
        REPO_PATTERN_RE.test(repo)
          ? 'must name one repo (no *)'
          : 'not owner/repo',
      );
    }
    const other = seen.get(repo.toLowerCase());
    if (other !== undefined) {
      fail(key, `listed twice (also as "${other}"); repo names ignore case`);
    }
    seen.set(repo.toLowerCase(), repo);
    const path = checkoutPath(p, key, repo);
    for (const [r, q] of Object.entries(out)) {
      if (path === q) fail(key, `"${path}" is also the path of "${r}"`);
      if (path.startsWith(`${q}/`) || q.startsWith(`${path}/`)) {
        fail(key, `"${path}" and "${q}" (of "${r}") are one inside the other`);
      }
    }
    out[repo] = path;
  }
  return out;
}

/** A checkout's path, relative to the workspace: `tools/api`. */
function checkoutPath(v: unknown, key: string, repo: string): string {
  const s = str(v, key);
  const name = repo.slice(repo.indexOf('/') + 1);
  if (s.startsWith('/') || s.startsWith('~')) {
    fail(
      key,
      `"${s}" must be relative to the workspace, such as "tools/${name}"`,
    );
  }
  if (s.endsWith('/')) {
    fail(key, `"${s}" must name the checkout itself, such as "${s}${name}"`);
  }
  if (s.split('/').some((p) => ['', '.', '..', '.git'].includes(p))) {
    fail(key, `"${s}" must be a plain path (no //, ., .. or .git)`);
  }
  // deno-lint-ignore no-control-regex
  if (/[\x00-\x1f\x7f]/.test(s)) {
    fail(key, 'must not contain a control character');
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

/** A profile name in a key path: as is when valid, quoted otherwise. */
function profileKey(where: string, name: string): string {
  return PROFILE_NAME_RE.test(name)
    ? `${where}.profiles.${name}`
    : `${where}.profiles.${JSON.stringify(name)}`;
}

/**
 * One repo entry: a profile's name (a string), an object with `use` (a profile name) and
 * overrides, or a plain object. With `profiles` (null: names checked for syntax only, not
 * resolved), the entry expanded: the profile's keys, each override replacing its key.
 */
function readRepoEntry(
  v: unknown,
  key: string,
  profiles: Record<string, RepoEntry> | null,
): RepoEntry {
  let name: string;
  let useKey: string;
  let overrides: RepoEntry = {};
  if (typeof v === 'string') {
    name = v;
    useKey = key;
  } else if (isObj(v) && v.use !== undefined) {
    useKey = `${key}.use`;
    name = str(v.use, useKey);
    const { use: _use, ...rest } = v;
    overrides = readRepo(rest, key);
  } else {
    return readRepo(v, key);
  }
  if (!PROFILE_NAME_RE.test(name)) {
    fail(
      useKey,
      `"${name}" is not a profile name (lower-case letters, digits and -)`,
    );
  }
  if (profiles === null) {
    return { ...overrides, profile: name, allowFrom: allowFrom(overrides) };
  }
  const profile = profiles[name];
  if (profile === undefined) {
    const names = Object.keys(profiles).sort();
    fail(
      useKey,
      `no profile "${name}" (${
        names.length === 0
          ? 'no profiles defined'
          : `profiles: ${names.join(', ')}`
      })`,
    );
  }
  const entry: RepoEntry = {};
  for (const k of REPO_KEYS) {
    const value = overrides[k] ?? profile[k];
    if (value !== undefined) {
      (entry as Record<string, unknown>)[k] = structuredClone(value);
    }
  }
  entry.profile = name;
  entry.allowFrom = allowFrom(overrides);
  return entry;
}

function allowFrom(overrides: RepoEntry): 'repo' | 'profile' {
  return overrides.allow === undefined ? 'profile' : 'repo';
}

/**
 * The GitHub service block: where the credential comes from, its profiles, and repos and their
 * rules. Repos not listed follow `egress` (see `resolvePolicy`). `resolveProfiles` false: a
 * profile a repo names is checked for syntax only (a home's file alone may use a global one).
 */
function readGitHub(
  v: unknown,
  where: string,
  resolveProfiles: boolean,
): GitHubService {
  const github = obj(v, where);
  onlyKeys(github, ['credential', 'allow', 'profiles', 'repos'], where);
  const credential = github.credential === undefined
    ? { source: DEFAULT_GITHUB_CREDENTIAL }
    : isObj(github.credential) && github.credential.source === undefined &&
        Object.keys(github.credential).length === 0
    ? { source: DEFAULT_GITHUB_CREDENTIAL }
    : parseServiceCredential(
      github.credential,
      `${where}.credential`,
      'github',
    );
  const profilesRaw = obj(github.profiles, `${where}.profiles`);
  const profiles: Record<string, RepoEntry> = {};
  for (const [name, entry] of Object.entries(profilesRaw)) {
    const key = profileKey(where, name);
    if (!PROFILE_NAME_RE.test(name)) {
      fail(key, 'a profile name is lower-case letters, digits and -');
    }
    profiles[name] = readRepo(entry, key);
  }
  const reposRaw = obj(github.repos, `${where}.repos`);
  const written = WRITTEN_REPO_KEYS.get(reposRaw);
  const repos: Record<string, RepoEntry> = {};
  const seen = new Map<string, string>();
  for (const [name, entry] of Object.entries(reposRaw)) {
    // A key from `${localEnv:…}` is named in messages as written.
    const asWritten = written?.get(name) ?? name;
    const key = `${where}.repos.${JSON.stringify(asWritten)}`;
    if (!REPO_KEY_RE.test(name) && !REPO_PATTERN_RE.test(name)) {
      fail(key, 'not owner/repo or owner/<prefix>*');
    }
    const lower = name.toLowerCase();
    const other = seen.get(lower);
    if (other !== undefined) {
      fail(key, `listed twice (also as "${other}"); repo names ignore case`);
    }
    seen.set(lower, asWritten);
    repos[name] = readRepoEntry(
      entry,
      key,
      resolveProfiles ? profiles : null,
    );
  }
  const allow = parseGitHubGroups(github.allow, `${where}.allow`, 'account');
  return { credential, allow, profiles, repos };
}

/** The Claude service block: its credential, required (there is no default). */
function readClaude(v: unknown, where: string): ClaudeService {
  const claude = obj(v, where);
  onlyKeys(claude, ['credential'], where);
  return {
    credential: parseServiceCredential(
      claude.credential,
      `${where}.credential`,
      'claude',
    ),
  };
}

/** The Jira service block: its credential (no default), the site, the account's email, groups. */
function readJira(v: unknown, where: string): JiraService {
  const jira = obj(v, where);
  onlyKeys(jira, ['credential', 'site', 'email', 'allow'], where);
  const credential = parseServiceCredential(
    jira.credential,
    `${where}.credential`,
    'jira',
  );
  if (jira.site === undefined) {
    fail(`${where}.site`, 'missing; e.g. "yourcompany.atlassian.net"');
  }
  const site = str(jira.site, `${where}.site`);
  if (!JIRA_SITE_RE.test(site)) {
    fail(
      `${where}.site`,
      `"${site}" must be a Jira Cloud site's host, <name>.atlassian.net in lower case (no https://, port or path)`,
    );
  }
  if (jira.email === undefined) {
    fail(
      `${where}.email`,
      "missing; the Atlassian account's email (often not your git email)",
    );
  }
  const email = str(jira.email, `${where}.email`);
  if (/[\s:]/.test(email)) {
    fail(`${where}.email`, 'must be an email address (no spaces or colons)');
  }
  const allow = parseGroups(jira.allow, `${where}.allow`, 'jira');
  return { credential, site, email, allow };
}

/**
 * The Google Cloud service block: its credential (default the ADC file), projects, Maven repos,
 * groups. Each list is needed only by the group that reads it.
 */
function readGcloud(v: unknown, where: string): GcloudService {
  const gcloud = obj(v, where);
  onlyKeys(gcloud, ['credential', 'projects', 'artifacts', 'allow'], where);
  const credential = gcloud.credential === undefined
    ? { source: DEFAULT_GCLOUD_CREDENTIAL }
    : parseServiceCredential(
      gcloud.credential,
      `${where}.credential`,
      'gcloud',
    );
  const allow = parseGroups(gcloud.allow, `${where}.allow`, 'gcloud');
  if (gcloud.projects === undefined && allow.includes('logging.read')) {
    fail(
      `${where}.projects`,
      'missing; logging.read needs the project IDs the agent may read, e.g. ["my-project"]',
    );
  }
  if (gcloud.artifacts === undefined && allow.includes('artifacts.read')) {
    fail(
      `${where}.artifacts`,
      'missing; artifacts.read needs the Maven repos the agent may read, e.g. ["us-central1-maven.pkg.dev/my-project/my-repo"]',
    );
  }
  const list = gcloud.projects === undefined
    ? []
    : arr(gcloud.projects, `${where}.projects`);
  if (gcloud.projects !== undefined && list.length === 0) {
    fail(`${where}.projects`, 'must list at least one project ID');
  }
  const projects = list.map((p, i) => {
    const k = `${where}.projects[${i}]`;
    if (typeof p !== 'string' || !GCLOUD_PROJECT_RE.test(p)) {
      fail(
        k,
        `${
          JSON.stringify(p)
        } is not a project ID (6 to 30 lower-case letters, digits and -, starting with a letter; not a project number)`,
      );
    }
    return p;
  });
  if (new Set(projects).size !== projects.length) {
    fail(`${where}.projects`, 'lists a project twice');
  }
  const repos = gcloud.artifacts === undefined
    ? []
    : arr(gcloud.artifacts, `${where}.artifacts`);
  if (gcloud.artifacts !== undefined && repos.length === 0) {
    fail(`${where}.artifacts`, 'must list at least one Maven repo');
  }
  const artifacts = repos.map((a, i) => {
    if (typeof a !== 'string' || !GCLOUD_ARTIFACT_RE.test(a)) {
      fail(
        `${where}.artifacts[${i}]`,
        `${
          JSON.stringify(a)
        } is not an Artifact Registry Maven repo (<location>-maven.pkg.dev/<project>/<repo>, with no https:// and no final /)`,
      );
    }
    return a;
  });
  if (new Set(artifacts).size !== artifacts.length) {
    fail(`${where}.artifacts`, 'lists a repo twice');
  }
  return { credential, projects, artifacts, allow };
}

/**
 * The Cloudflare service block: its credential (no default), the account, the account groups, and
 * per kind the listed resources with their groups.
 */
function readCloudflare(v: unknown, where: string): CloudflareService {
  const cf = obj(v, where);
  for (const k of ['zones', 'dns', 'routes', 'domains']) {
    if (cf[k] !== undefined) {
      fail(
        `${where}.${k}`,
        'DNS, routes and domains are not supported: agents never manage them; set them up in the Cloudflare dashboard',
      );
    }
  }
  onlyKeys(cf, ['credential', 'account', 'allow', ...CLOUDFLARE_KINDS], where);
  const credential = parseServiceCredential(
    cf.credential,
    `${where}.credential`,
    'cloudflare',
  );
  if (cf.account === undefined) {
    fail(
      `${where}.account`,
      'missing; the account ID ("wrangler whoami" shows it)',
    );
  }
  const account = str(cf.account, `${where}.account`);
  if (!CLOUDFLARE_ACCOUNT_RE.test(account)) {
    fail(
      `${where}.account`,
      `"${account}" is not an account ID (32 lower-case hex characters)`,
    );
  }
  const groups = (
    v: unknown,
    key: string,
    kind: CloudflareKind | null,
  ): string[] => {
    if (!Array.isArray(v)) fail(key, 'must be a list of group names');
    v.forEach((g, i) => {
      const why = cloudflareGroupProblem(g, kind);
      if (why !== null) {
        fail(`${key}[${i}]`, `${why}\n${groupsPointer('cloudflare')}`);
      }
    });
    if (new Set(v).size !== v.length) fail(key, 'lists a group twice');
    return [...v];
  };
  const resources = Object.fromEntries(CLOUDFLARE_KINDS.map((kind) => {
    const entries = Object.entries(obj(cf[kind], `${where}.${kind}`));
    return [
      kind,
      Object.fromEntries(entries.map(([key, g]) => {
        const at = `${where}.${kind}.${JSON.stringify(key)}`;
        const why = cloudflareKeyProblem(kind, key);
        if (why !== null) fail(at, why);
        return [key, groups(g, at, kind)];
      })),
    ];
  })) as CloudflareResources;
  return {
    credential,
    account,
    allow: cf.allow === undefined
      ? []
      : groups(cf.allow, `${where}.allow`, null),
    resources,
  };
}

/**
 * A custom service block: its credential (`source` and `target`), the hosts it is used on and
 * its rules. A block without hosts is refused first, so a misspelled built-in is named as such.
 */
function readCustom(v: unknown, where: string): CustomService {
  const o = obj(v, where);
  if (
    o.hosts === undefined || (Array.isArray(o.hosts) && o.hosts.length === 0)
  ) {
    fail(
      where,
      `not a built-in service (${
        BUILTIN_SERVICES.join(', ')
      }); a custom service needs hosts`,
    );
  }
  onlyKeys(o, ['credential', 'hosts', 'allow'], where);
  const credential = parseServiceCredential(
    o.credential,
    `${where}.credential`,
    null,
  );
  const hosts = arr(o.hosts, `${where}.hosts`).map((h, i) => {
    const k = `${where}.hosts[${i}]`;
    if (typeof h !== 'string' || !SERVICE_HOST_RE.test(h)) {
      fail(k, 'hosts are exact names (port 443)');
    }
    const owner = BUILTIN_HOSTS[h];
    if (owner !== undefined) fail(k, `${h} belongs to services.${owner}`);
    return h;
  });
  if (new Set(hosts).size !== hosts.length) {
    fail(`${where}.hosts`, 'lists a host twice');
  }
  return { credential, hosts, allow: parseRules(o.allow, `${where}.allow`) };
}

/** A service name in a key path: as is when valid, quoted otherwise. */
function serviceKey(name: string): string {
  return SERVICE_NAME_RE.test(name)
    ? `services.${name}`
    : `services.${JSON.stringify(name)}`;
}

/** The hosts each configured service's credential is used on (Jira: its site too). */
export function serviceHosts(
  services: SandboxConfig['services'],
): Array<[name: string, hosts: string[]]> {
  const out: Array<[string, string[]]> = [];
  if (services.claude !== undefined) out.push(['claude', [...ANTHROPIC_HOSTS]]);
  if (services.jira !== undefined) {
    out.push(['jira', [...JIRA_HOSTS, services.jira.site]]);
  }
  if (services.gcloud !== undefined) {
    out.push(['gcloud', gcloudHosts(services.gcloud)]);
  }
  if (services.cloudflare !== undefined) {
    out.push(['cloudflare', [CLOUDFLARE_HOST]]);
  }
  for (const [name, c] of Object.entries(services.custom)) {
    out.push([name, c.hosts]);
  }
  return out;
}

/** What the credential is called in messages: `the Claude credential`, `the sentry credential`. */
function credentialLabel(name: string): string {
  return name === 'claude'
    ? 'Claude'
    : name === 'jira'
    ? 'Jira'
    : name === 'gcloud'
    ? 'Google Cloud'
    : name === 'cloudflare'
    ? 'Cloudflare'
    : name;
}

/**
 * Validates a config and fills in the defaults. Every error is exit 2 and names the key.
 * `homeConfig`: the text is (or includes) a sandbox home's config, the only place
 * `workspace.mode` may be set. `resolveProfiles` (default true) false: the profile names repo
 * entries use are checked for syntax only and the entries not expanded, for a home's file on its
 * own (it may use a profile only the global file defines).
 */
export function validateConfig(
  raw: unknown,
  opts: { homeConfig?: boolean; resolveProfiles?: boolean } = {},
): SandboxConfig {
  if (!isObj(raw)) fail('(top level)', 'must be an object');
  onlyKeys(
    raw,
    [
      'agents',
      'egress',
      'git',
      'herdr',
      'image',
      'workspace',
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

  const egressRaw = obj(raw.egress, 'egress');
  if (egressRaw.allow !== undefined) {
    fail(
      'egress.allow',
      'renamed; use "public", and "private" for hosts on your VPN or local network',
    );
  }
  onlyKeys(egressRaw, ['public', 'private', 'deny'], 'egress');
  const publicHosts = egressRaw.public === undefined
    ? [EGRESS_ANY]
    : arr(egressRaw.public, 'egress.public').map((h, i) =>
      h === EGRESS_ANY ? h : egressEntry(h, `egress.public[${i}]`)
    );
  if (publicHosts.filter((h) => h === EGRESS_ANY).length > 1) {
    fail('egress.public', `lists "${EGRESS_ANY}" twice`);
  }
  const privateHosts = arr(egressRaw.private, 'egress.private').map((h, i) => {
    if (h === EGRESS_ANY) {
      fail(
        `egress.private[${i}]`,
        `"${EGRESS_ANY}" is not allowed; list the hosts on your VPN or local network`,
      );
    }
    return egressEntry(h, `egress.private[${i}]`);
  });
  const deny = arr(egressRaw.deny, 'egress.deny').map((h, i) => {
    const k = `egress.deny[${i}]`;
    if (h === EGRESS_ANY) {
      fail(
        k,
        `"${EGRESS_ANY}" cannot be denied; to refuse every other host, list only the hosts to reach in "public" (without "${EGRESS_ANY}")`,
      );
    }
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

  const herdr = raw.herdr === undefined ? 'prompt' : raw.herdr;
  if (!HERDR_MODES.includes(herdr as HerdrMode)) {
    fail('herdr', 'must be "prompt", "auto" or "off"');
  }

  const image = raw.image === undefined
    ? DEFAULT_IMAGE
    : str(raw.image, 'image');
  if (/\s/.test(image)) fail('image', 'must not contain whitespace');

  const workspaceRaw = obj(raw.workspace, 'workspace');
  onlyKeys(workspaceRaw, ['target', 'maxRepos', 'mode', 'repos'], 'workspace');
  if (workspaceRaw.mode !== undefined && !opts.homeConfig) {
    fail(
      'workspace.mode',
      "only a sandbox home's .devc-sbx/config.jsonc may set it",
    );
  }
  let mode: WorkspaceMode | null = null;
  if (workspaceRaw.mode !== undefined) {
    const m = str(workspaceRaw.mode, 'workspace.mode');
    if (!(WORKSPACE_MODES as readonly string[]).includes(m)) {
      fail('workspace.mode', `"${m}" must be "host" or "volume"`);
    }
    mode = m as WorkspaceMode;
  }
  const target = workspaceRaw.target === undefined
    ? DEFAULT_TARGET
    : mountTarget(workspaceRaw.target, 'workspace.target');
  const maxRepos = workspaceRaw.maxRepos === undefined
    ? DEFAULT_MAX_REPOS
    : workspaceRaw.maxRepos;
  if (
    typeof maxRepos !== 'number' || !Number.isInteger(maxRepos) || maxRepos < 1
  ) {
    fail('workspace.maxRepos', 'must be a whole number, 1 or more');
  }
  const workspaceRepos = workspaceReposOf(workspaceRaw.repos);

  const servicesRaw = obj(raw.services, 'services');
  for (const name of Object.keys(servicesRaw)) {
    if (!SERVICE_NAME_RE.test(name)) {
      fail(
        serviceKey(name),
        'service names are lower-case letters, digits and -',
      );
    }
  }
  const github = readGitHub(
    servicesRaw.github,
    'services.github',
    opts.resolveProfiles ?? true,
  );
  const claude = servicesRaw.claude === undefined
    ? undefined
    : readClaude(servicesRaw.claude, 'services.claude');
  if (claude !== undefined) {
    if (!agents.some((a) => CLAUDE_AGENTS.includes(a))) {
      fail(
        'services.claude',
        `no agent uses it: "agents" lists none of ${
          CLAUDE_AGENTS.map((a) => `"${a}"`).join(', ')
        }`,
      );
    }
  }
  const jira = servicesRaw.jira === undefined
    ? undefined
    : readJira(servicesRaw.jira, 'services.jira');
  const gcloud = servicesRaw.gcloud === undefined
    ? undefined
    : readGcloud(servicesRaw.gcloud, 'services.gcloud');
  const cloudflare = servicesRaw.cloudflare === undefined
    ? undefined
    : readCloudflare(servicesRaw.cloudflare, 'services.cloudflare');
  const custom: Record<string, CustomService> = {};
  for (
    const [name, v] of Object.entries(servicesRaw).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )
  ) {
    if ((BUILTIN_SERVICES as readonly string[]).includes(name)) continue;
    custom[name] = readCustom(v, serviceKey(name));
  }
  const services: SandboxConfig['services'] = {
    github,
    ...(claude === undefined ? {} : { claude }),
    ...(jira === undefined ? {} : { jira }),
    ...(gcloud === undefined ? {} : { gcloud }),
    ...(cloudflare === undefined ? {} : { cloudflare }),
    custom,
  };
  // Hosts and env names are each one service's.
  const hostOwner = new Map<string, string>();
  if (jira !== undefined) hostOwner.set(jira.site, 'jira');
  if (gcloud !== undefined) {
    for (const h of gcloudHosts(gcloud)) hostOwner.set(h, 'gcloud');
  }
  const envOwner = new Map<string, string>();
  for (const [name, c] of Object.entries(custom)) {
    c.hosts.forEach((h, i) => {
      const other = hostOwner.get(h);
      if (other !== undefined) {
        fail(
          `services.${name}.hosts[${i}]`,
          `${h} belongs to services.${other}`,
        );
      }
      hostOwner.set(h, name);
    });
    c.credential.target.env.forEach((n) => {
      const other = envOwner.get(n);
      if (other !== undefined) {
        fail(
          `services.${name}.credential.target.env`,
          `${n} is used by services.${other}`,
        );
      }
      envOwner.set(n, name);
    });
  }
  // A service's hosts are governed by its rules, never refused by egress.
  for (const [name, hosts] of serviceHosts(services)) {
    deny.forEach((d, i) => {
      const host = hosts.find((h) => denyCovers(d, h));
      if (host !== undefined) {
        fail(
          `egress.deny[${i}]`,
          `"${d}" covers ${host}, which carries the ${
            credentialLabel(name)
          } credential (services.${name}); remove it, or remove "${name}" from services`,
        );
      }
    });
  }

  return {
    agents,
    egress: { public: publicHosts, private: privateHosts, deny },
    git,
    herdr: herdr as HerdrMode,
    image,
    workspace: { target, maxRepos, mode, repos: workspaceRepos },
    services,
  };
}

/** Parses JSONC text (comments and trailing commas allowed) and validates it. */
export function parseConfig(text: string, where: string): SandboxConfig {
  return validateConfig(parseConfigText(text, basename(where)));
}

/** JSONC text (comments and trailing commas allowed) parsed; exit 2 naming `label` and the line. */
export function parseConfigText(text: string, label: string): unknown {
  const errors: ParseError[] = [];
  const raw = parse(text, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  if (errors.length > 0) {
    const e = errors[0];
    const line = text.slice(0, e.offset).split('\n').length;
    const at = text[e.offset];
    throw usageError(
      `${label} line ${line}: ${
        at === undefined ? 'unexpected end of file' : `unexpected "${at}"`
      }`,
    );
  }
  return raw;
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
      throw usageError(`no config at ${path}; run "${PROG} init --global"`);
    }
    throw err;
  }
  return { config: await parseGlobalConfig(text, path, home), path };
}

/** The global file's text parsed, its `${localEnv:…}` substituted, validated. */
async function parseGlobalConfig(
  text: string,
  path: string,
  home: string,
): Promise<SandboxConfig> {
  const label = basename(path);
  const raw = parseConfigText(text, label);
  const vars = new ConfigVars(home, null);
  return validateConfig(await vars.substitute(raw, label));
}

/**
 * The config for `profile`, or, with no file, the defaults (as an empty config). Invalid: exit 2,
 * as {@link loadConfig}.
 */
export async function loadConfigOrDefaults(
  home: string,
  profile: string = DEFAULT_PROFILE,
): Promise<SandboxConfig> {
  const path = configPathForProfile(profile, home);
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch (err) {
    if (isNotFound(err)) return validateConfig({});
    throw err;
  }
  return await parseGlobalConfig(text, path, home);
}

/** A file's text, or null when it does not exist. */
async function readIfExists(path: string): Promise<string | null> {
  try {
    return await Deno.readTextFile(path);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/**
 * `over` merged over `base`, as a home's config is over the global one: objects merge key by key,
 * arrays and scalars replace. Replaced whole, never merged: each
 * `services.github.repos."<owner/repo>"` entry, each `services.github.profiles.<name>` and each
 * service's `credential` block (merging two would mix their rules, or give two sources). Pure.
 */
export function mergeConfigRaw(
  base: unknown,
  over: unknown,
  path: readonly string[] = [],
): unknown {
  if (!isObj(base) || !isObj(over) || replacedWhole(path)) return over;
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = k in base ? mergeConfigRaw(base[k], v, [...path, k]) : v;
  }
  const baseWritten = WRITTEN_REPO_KEYS.get(base);
  const overWritten = WRITTEN_REPO_KEYS.get(over);
  if (baseWritten !== undefined || overWritten !== undefined) {
    WRITTEN_REPO_KEYS.set(
      out,
      new Map([...(baseWritten ?? []), ...(overWritten ?? [])]),
    );
  }
  return out;
}

function replacedWhole(path: readonly string[]): boolean {
  if (path.length === 4 && path[0] === 'services' && path[1] === 'github') {
    return path[2] === 'repos' || path[2] === 'profiles';
  }
  return path.length === 3 && path[0] === 'services' &&
    path[2] === 'credential';
}

/** A usage error about `config.jsonc` (the validator's prefix) restated about `label`. */
function relabel(err: unknown, label: string): unknown {
  const prefix = `${CONFIG_FILE}: `;
  if (
    err instanceof SandboxError && label !== CONFIG_FILE &&
    err.message.startsWith(prefix)
  ) {
    return usageError(`${label}: ${err.message.slice(prefix.length)}`);
  }
  return err;
}

// ---- ${localEnv:NAME} in repo keys and services values ------------------------------------

/**
 * For a `services.github.repos` object whose keys were substituted: each resolved key → the key as
 * written, so messages name what the file says. Carried through {@link mergeConfigRaw}.
 */
const WRITTEN_REPO_KEYS = new WeakMap<object, Map<string, string>>();

/** What a variable's value may be: a GitHub name, so it never makes a wildcard or a segment. */
const ENV_VALUE_RE = /^[A-Za-z0-9._-]+$/;

/** Every `${…}` in a string (an unclosed one to the end). */
const DOLLAR_BRACE_RE = /\$\{[^}]*\}?/g;

const LOCAL_ENV_RE = /^\$\{localEnv:([^}]*)\}$/;

const OUTSIDE_SERVICES =
  '${localEnv:…} is substituted only in services values and services.github.repos keys';

/** A config path segment: `.name`, or `."quoted"` when it is not a plain name. */
function pathSegment(k: string): string {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(k)
    ? `.${k}`
    : `.${JSON.stringify(k)}`;
}

/**
 * `${localEnv:NAME}` in the `services.github.repos` keys and the `services` values of a sandbox's
 * config files, from the `.env` files that apply ({@link envFilePaths}), never the terminal's
 * environment. The files are read once, and only when the config uses a variable.
 */
class ConfigVars {
  readonly #files: string[];
  readonly #home: string;
  #vars: Promise<Map<string, EnvValue>> | null = null;

  constructor(home: string, sandboxHome: string | null) {
    this.#home = home;
    this.#files = envFilePaths(home, sandboxHome);
  }

  #show(path: string): string {
    return tildePath(path, this.#home);
  }

  #fileList(): string {
    return this.#files.map((f) => this.#show(f)).join(', ');
  }

  /**
   * `raw` (one file's parsed config, its messages prefixed `label`) with `${localEnv:NAME}`
   * substituted in its `services.github.repos` keys and in every string value under `services`;
   * `raw` itself when none holds one. `${localEnv:` in any other key or outside `services`, a
   * `${…}` that is not `${localEnv:NAME}` beside one, an undefined (all reported together) or
   * empty value, or a repo key's value that is not a name: exit 2. One pass: a substituted value
   * is never scanned again.
   */
  async substitute(raw: unknown, label: string): Promise<unknown> {
    const fail: (key: string, why: string) => never = (key, why) => {
      throw usageError(`${label}: ${key}: ${why}`);
    };
    const services = isObj(raw) ? raw.services : undefined;
    const github = isObj(services) ? services.github : undefined;
    const repos = isObj(github) ? github.repos : undefined;
    const uses: { key: string; names: string[] }[] = [];
    /** The `${localEnv:NAME}` names in `text`, any other `${…}` refused; [] for none. */
    const namesIn = (text: string, key: string): string[] => {
      const names: string[] = [];
      for (const [t] of text.matchAll(DOLLAR_BRACE_RE)) {
        const name = LOCAL_ENV_RE.exec(t)?.[1];
        if (name === undefined || !ENV_NAME_RE.test(name)) {
          fail(
            key,
            `"${t}" is not a variable devc-sbx substitutes here; write \${localEnv:NAME} (NAME: letters, digits and _), set in ${this.#fileList()}`,
          );
        }
        names.push(name);
      }
      return names;
    };
    const walk = (v: unknown, path: string, inServices: boolean): void => {
      if (Array.isArray(v)) {
        v.forEach((x, i) => walk(x, `${path}[${i}]`, inServices));
        return;
      }
      if (typeof v === 'string') {
        if (!v.includes('${localEnv:')) return;
        if (!inServices) fail(path, OUTSIDE_SERVICES);
        uses.push({ key: path, names: namesIn(v, path) });
        return;
      }
      if (!isObj(v)) return;
      for (const [k, x] of Object.entries(v)) {
        if (v === repos) {
          const key = `services.github.repos.${JSON.stringify(k)}`;
          const names = namesIn(k, key);
          if (names.length > 0) uses.push({ key, names });
          walk(x, key, true);
          continue;
        }
        const at = path === '' ? k : `${path}${pathSegment(k)}`;
        if (k.includes('${localEnv:')) fail(at, OUTSIDE_SERVICES);
        walk(x, at, inServices || (path === '' && k === 'services'));
      }
    };
    walk(raw, '', false);
    if (uses.length === 0) return raw;

    this.#vars ??= readEnvFiles(this.#files, this.#home);
    const vars = await this.#vars;
    const undefinedLines: string[] = [];
    const reported = new Set<string>();
    for (const { key, names } of uses) {
      for (const name of names) {
        if (vars.has(name) || reported.has(name)) continue;
        reported.add(name);
        undefinedLines.push(
          `${label}: ${key}: \${localEnv:${name}} is not defined; set ${name} in one of ${this.#fileList()}`,
        );
      }
    }
    if (undefinedLines.length > 0) {
      throw usageError(undefinedLines.join('\n'));
    }

    /** `text` with every `${localEnv:NAME}` replaced; `nameOnly` for a repo key's rule. */
    const resolve = (text: string, key: string, nameOnly: boolean): string =>
      text.replace(DOLLAR_BRACE_RE, (t) => {
        const n = LOCAL_ENV_RE.exec(t)![1];
        const { value, file } = vars.get(n)!;
        if (value === '') {
          fail(key, `\${localEnv:${n}} is empty in ${this.#show(file)}`);
        }
        if (nameOnly && !ENV_VALUE_RE.test(value)) {
          fail(
            key,
            `\${localEnv:${n}} is "${value}" (from ${
              this.#show(file)
            }); a value here may only hold letters, digits, ".", "_" and "-"`,
          );
        }
        return value;
      });

    const build = (v: unknown, path: string): unknown => {
      if (Array.isArray(v)) return v.map((x, i) => build(x, `${path}[${i}]`));
      if (typeof v === 'string') {
        return v.includes('${localEnv:') ? resolve(v, path, false) : v;
      }
      if (!isObj(v)) return v;
      if (v === repos) {
        const resolved: Obj = {};
        const written = new Map<string, string>();
        const seen = new Map<string, string>();
        for (const [k, entry] of Object.entries(v)) {
          const key = `services.github.repos.${JSON.stringify(k)}`;
          const name = k.includes('${') ? resolve(k, key, true) : k;
          // Two keys giving one name would collapse into one: the validator's "listed twice".
          const other = seen.get(name.toLowerCase());
          if (other !== undefined) {
            fail(
              key,
              `listed twice (also as "${other}"); repo names ignore case`,
            );
          }
          seen.set(name.toLowerCase(), k);
          resolved[name] = build(entry, key);
          if (name !== k) written.set(name, k);
        }
        WRITTEN_REPO_KEYS.set(resolved, written);
        return resolved;
      }
      const out: Obj = {};
      for (const [k, x] of Object.entries(v)) {
        out[k] = build(x, path === '' ? k : `${path}${pathSegment(k)}`);
      }
      return out;
    };
    const rawObj = raw as Obj;
    return { ...rawObj, services: build(services, 'services') };
  }
}

/** The config a sandbox runs with, and the files it was read from (in layering order). */
export interface LoadedConfig {
  config: SandboxConfig;
  files: string[];
  /**
   * The `services.github.profiles` names both the global file and the home's define (the home's
   * replaces the global one), sorted; [] without a home file.
   */
  redefinedProfiles: string[];
}

/** The `services.github.profiles` names a raw (unvalidated) config defines. */
function rawProfileNames(raw: unknown): string[] {
  const services = isObj(raw) ? raw.services : undefined;
  const github = isObj(services) ? services.github : undefined;
  const profiles = isObj(github) ? github.profiles : undefined;
  return isObj(profiles) ? Object.keys(profiles) : [];
}

/**
 * `profile "work" redefined by ~/proj/.devc-sbx/config.jsonc`, one per name in
 * {@link LoadedConfig.redefinedProfiles} (the home file is the last of `files`), the path as
 * `show` writes it.
 */
export function redefinedProfileLines(
  loaded: Pick<LoadedConfig, 'files' | 'redefinedProfiles'>,
  show: (path: string) => string,
): string[] {
  const file = loaded.files[loaded.files.length - 1];
  return loaded.redefinedProfiles.map((n) =>
    `profile "${n}" redefined by ${show(file)}`
  );
}

/**
 * The config of a sandbox made from the home `sandboxHome` (null: none): the global file, with
 * the home's `.devc-sbx/config.jsonc` merged over it ({@link mergeConfigRaw}). An error names the
 * file it is in; one only the merge gives names both (`config.jsonc + <home file>`). With no file
 * at all: `missing: 'error'` is the `devc-sbx init` refusal, `'defaults'` the defaults. A home
 * must be complete ({@link assertHomeComplete}). Does not check that the home can be trusted
 * (`home.ts`'s `assertHomeTrusted`): run that first.
 */
export async function loadSandboxConfig(
  home: string,
  sandboxHome: string | null,
  opts: { missing?: 'error' | 'defaults' } = {},
): Promise<LoadedConfig> {
  const globalPath = configPathForProfile(DEFAULT_PROFILE, home);
  const homePath = sandboxHome === null ? null : homeConfigPath(sandboxHome);
  const globalText = await readIfExists(globalPath);
  const homeText = homePath === null ? null : await readIfExists(homePath);
  if (sandboxHome !== null && homeText === null) {
    throw incompleteHome(sandboxHome, 'no config.jsonc');
  }
  if (homeText === null) {
    if (globalText === null) {
      if (opts.missing === 'defaults') {
        return { config: validateConfig({}), files: [], redefinedProfiles: [] };
      }
      throw usageError(
        `no config at ${globalPath}; run "${PROG} init --global"`,
      );
    }
    return {
      config: await parseGlobalConfig(globalText, globalPath, home),
      files: [globalPath],
      redefinedProfiles: [],
    };
  }
  const homeLabel = homePath!;
  const vars = new ConfigVars(home, sandboxHome);
  const globalRaw = globalText === null
    ? {}
    : parseConfigText(globalText, CONFIG_FILE);
  const homeParsed = parseConfigText(homeText, homeLabel);
  // Before any check, so an undefined variable is the first thing reported.
  const globalSubst = await vars.substitute(globalRaw, CONFIG_FILE);
  const homeRaw = await vars.substitute(homeParsed, homeLabel);
  const files = globalText === null ? [homeLabel] : [globalPath, homeLabel];
  // Each file on its own first, so an error names the file it is in. The home's alone may fail a
  // rule another key in the global file satisfies: then only the merge counts. Nor are profile
  // names resolved in it: it may use a profile only the global file defines.
  if (globalText !== null) validateConfig(globalSubst);
  let homeAlone: unknown = null;
  try {
    validateConfig(homeRaw, { homeConfig: true, resolveProfiles: false });
  } catch (err) {
    homeAlone = relabel(err, homeLabel);
  }
  let config: SandboxConfig;
  try {
    config = validateConfig(mergeConfigRaw(globalSubst, homeRaw), {
      homeConfig: true,
    });
  } catch (err) {
    throw homeAlone ??
      relabel(
        err,
        globalText === null ? homeLabel : `${CONFIG_FILE} + ${homeLabel}`,
      );
  }
  if (config.workspace.mode === null) {
    throw usageError(
      `${homeLabel} does not set workspace.mode; add "workspace": { "mode": "host" } or "volume"`,
    );
  }
  const globalProfiles = new Set(rawProfileNames(globalRaw));
  const redefinedProfiles = rawProfileNames(homeRaw)
    .filter((n) => globalProfiles.has(n)).sort();
  return { config, files, redefinedProfiles };
}

/** Exit 2: a `.devc-sbx/` that is not a complete sandbox home, and how to finish it. */
export function incompleteHome(sandboxHome: string, why: string): SandboxError {
  return usageError(
    `${
      homeConfigDir(sandboxHome)
    }/ is not a complete sandbox home (${why}); run "${PROG} init --host" or "--volume" there`,
  );
}

/** The commented starter `devc-sbx init` writes. It validates as is and equals the defaults. */
export const STARTER_CONFIG =
  `// devc-sbx config: every sandbox uses it; a sandbox home's .devc-sbx/config.jsonc is merged
// over it. Nothing inside the folder a sandbox mounts is read as configuration. No secrets here: a service's
// "credential" says where the credential comes from, never the credential itself.
{
  // ---- Sandbox ---------------------------------------------------------------------------
  // What every sandbox installs, what it can reach and where your folder is in it.

  // Agent CLIs to install: any of "claude", "copilot", "pi", "opencode".
  "agents": ["claude"],
  // What the sandbox may reach besides the services (GitHub is always reachable, under the
  // repo rules below).
  "egress": {
    // Entries are host or host:port: "registry.npmjs.org", "*.pypi.org", "[fd00::5]:8080".
    // No port means every port.
    // public: hosts reached at public addresses. "*" is any public host; a list without "*"
    // is an allowlist.
    "public": ["*"],
    // private: hosts on your VPN or local network, or this machine through Docker
    // (host.docker.internal, 10.x, 172.16-31.x, 192.168.x, link-local, the Docker networks),
    // e.g. ["*.corp.example", "host.docker.internal:5432"]. Never "*". Loopback is never
    // reachable.
    "private": [],
    // Hosts always refused, whatever the lists above say, e.g. ["*.example.net"].
    "deny": []
  },
  // Commit name and email in the sandbox. Default: your own git config's user.name/email.
  // "git": { "name": "Your Name", "email": "you@example.com" },
  // Whether "devc-sbx up" adds the sandbox to Herdr (hc machine add): "prompt" asks first,
  // "auto" adds it without asking, "off" never does and prints the hc command instead.
  // "herdr": "prompt",
  // The base image the sandbox is built from.
  // "image": "${DEFAULT_IMAGE}",
  "workspace": {
    // Where the workspace is in the sandbox. A sandbox home's "workspace.mode" (set by
    // "devc-sbx init --host" or "--volume", in the home's own config) says what is there: the
    // home's mount/ folder ("host"; what agents write lands on this machine), or a Docker volume
    // of the sandbox's own ("volume"; the home's mount/ is then at ${HOST_FOLDER_TARGET}). "/workspaces"
    // matches devc, so agent sessions keyed by the path match devc's; worktree links must then
    // be relative ("git worktree repair --relative-paths"). "host": mount/ at its own path
    // ("host" mode only).
    "target": "${DEFAULT_TARGET}"
    // The most repos and worktrees "devc-sbx up" freezes in a home's mount/.
    // "maxRepos": ${DEFAULT_MAX_REPOS}
    // The repos "devc-sbx clone" clones into the workspace when they are missing, each with its
    // path there. Usually in a sandbox home's config, not here. It gives no access: list the
    // repos under services.github.repos too.
    // "repos": { "your-name/your-repo": "tools/your-repo" }
  },

  // ---- Services --------------------------------------------------------------------------
  // The services whose credentials the proxy holds. The sandbox only ever gets a stand-in.
  // Every service has a "credential" whose "source" says where "up" reads it on this machine:
  // exactly one of { "command": [...] } (run without a shell; it prints the credential),
  // { "env": "NAME" } (a variable of the terminal you run devc-sbx in) or { "file": "~/path" }
  // (chmod 600). "allow" says what the sandbox may do with it: nothing until named.
  "services": {
    "github": {
      // Where "up" reads your GitHub token.
      // "credential": { "source": { "command": ["gh", "auth", "token"] } },
      // GitHub API (gh, api.github.com) groups that name no repo: "user.read" (who you are:
      // gh auth status, gh api user) and "search.read" (a search not scoped by repo: to listed
      // repos, such as gh status). Without them, nothing account-level passes.
      // "devc-sbx policy github" shows them and each repo's with their rules, the allowed
      // ones marked.
      // "allow": ["user.read"],
      // Named rule sets for many repos: a repo entry names one ("acme/api": "work") or uses
      // one with its own keys replacing the profile's ({ "use": "work", "workflows": true }).
      // A profile takes the keys a repo entry does (push, pushDefaultBranch, tags, workflows,
      // allow; below).
      // "profiles": {
      //   "work": {
      //     "push": [{ "branch": "*", "force": true }],
      //     // A repo whose default branch is master: { "use": "work", "pushDefaultBranch":
      //     // { "branch": "master" } }.
      //     "pushDefaultBranch": { "branch": "main" },
      //     "allow": ["repo.read", "pr.create", "pr.comment"]
      //   },
      //   "readonly": { "allow": ["repo.read"] }
      // },
      // The GitHub repos the sandbox may use. A listed repo can be fetched with your token.
      // A repo not listed here follows "egress": with "*", public ones can be cloned without
      // your token; with an allowlist, it is refused. Pushes to it are always refused, and it
      // gets no API access. A repo name, and any value under "services", may use
      // \${localEnv:NAME} (e.g. "\${localEnv:GITHUB_USER}/your-repo"), set in ~/.config/devc-sbx/.env
      // or .env.local, or a sandbox home's .devc-sbx/.env or .env.local; never from the terminal's
      // environment.
      "repos": {
        // "your-name/work-repo": "work",
        // "your-name/your-repo": {
        //   // Push rules for every branch but the default one. No rules: fetch only, no
        //   // pushes. "force" allows non-fast-forward pushes, "delete" deleting the branch.
        //   "push": [{ "branch": "*", "force": true }],
        //   // Pushes to the default branch: false (the default) refuses them. { "branch":
        //   // "main" } allows them while the default branch is named main, so a rename or a
        //   // switch to another branch takes access away; "force": true allows rewriting it.
        //   "pushDefaultBranch": false,
        //   // Tag rules: creating is allowed; "force" allows moving, "delete" removing.
        //   "tags": [{ "tag": "v*" }],
        //   // A push that brings a new version of anything under .github/workflows or
        //   // .github/actions is refused (GitHub runs it with the repo's secrets) unless the
        //   // branch already has that version on GitHub or it matches the default branch's.
        //   // true allows such pushes.
        //   "workflows": false,
        //   // What gh (the GitHub API) may do in this repo; without "allow", nothing.
        //   // "repo.read" reads anything (gh pr view, gh run list, …); writes add their group:
        //   // pr.create, pr.edit, pr.comment, pr.review, pr.merge, pr.close, issue.create,
        //   // issue.edit, issue.comment, issue.close, issue.delete, actions.rerun,
        //   // actions.cancel, actions.dispatch, actions.delete, release.create, release.edit,
        //   // release.delete. A write that changes a ref (a merge, --delete-branch, a release's
        //   // new tag) also needs the push or tag rule a push would. "devc-sbx policy
        //   // github" lists every group with what it allows.
        //   "allow": ["repo.read", "pr.create", "pr.comment"]
        // }
      }
    }
    // Claude without a login in each sandbox: run "claude setup-token" once, save the token in
    // a file only you can read (chmod 600), and point at it. The proxy then holds it and the
    // sandbox gets a stand-in; without this block each sandbox keeps its own Claude login.
    // A Console API key (sk-ant-api03-…) works the same way.
    // "claude": {
    //   "credential": { "source": { "file": "~/.config/devc-sbx/claude-token" } }
    //   // or { "env": "NAME" }, or { "command": [...] } (a keychain or password manager)
    // },
    // Jira with Atlassian's CLI (acli) in the sandbox: create an API token (no scopes) at
    // id.atlassian.com/manage-profile/security/api-tokens, save it in a file only you can read
    // (chmod 600), and point at it. The proxy holds it and acli is logged in with a stand-in.
    // "jira": {
    //   "credential": { "source": { "file": "~/.config/devc-sbx/jira-token" } },
    //   "site": "yourcompany.atlassian.net",
    //   // Your Atlassian account's email (often not your git email).
    //   "email": "you@example.com",
    //   // What acli (and curl) may do; without "allow", nothing passes. "issue.read" views
    //   // and searches issues; writes add their group: issue.create, issue.edit,
    //   // issue.transition, issue.delete, issue.archive, comment.add, comment.edit,
    //   // comment.delete, worklog.add, worklog.edit, worklog.delete, attachment.add,
    //   // attachment.delete, watcher.delete, link.add, link.delete. A --jql form also needs
    //   // issue.read. "devc-sbx policy jira" lists every group with what it allows.
    //   "allow": ["issue.read"]
    // },
    // Google Cloud with the gcloud CLI in the sandbox: run "gcloud auth
    // application-default login" once on this computer. The proxy holds that login and mints
    // hour-long tokens from it; the sandbox gets the CLI with a stand-in. "logging.read" reads
    // the listed projects' logs (gcloud logging read, gcloud logging logs list);
    // "artifacts.read" reads packages from the Artifact Registry Maven repos in "artifacts"
    // (Gradle and Maven builds); nothing else passes. "devc-sbx policy gcloud" lists every group
    // with what it allows.
    // "gcloud": {
    //   // The project IDs the agent may read; the first is the CLI's default project. Only
    //   // logging.read needs them.
    //   "projects": ["my-project"],
    //   // For artifacts.read: "artifacts": ["us-central1-maven.pkg.dev/my-project/my-repo"],
    //   "allow": ["logging.read"]
    //   // "credential" defaults to
    //   // { "source": { "file": "~/.config/gcloud/application_default_credentials.json" } }
    // },
    // Cloudflare with wrangler in the sandbox: create an API token (dash.cloudflare.com/profile/
    // api-tokens) with no zone permissions, save it in a file only you can read (chmod 600), and
    // point at it. The proxy holds it; wrangler gets a stand-in and reaches only the resources
    // listed here, by name or "<prefix>*", each with its own groups. DNS, routes and custom
    // domains are always refused. A deployed worker can use everything bound to it, so listing a
    // resource, even with [], lets an agent that may deploy use its data. Deleting always needs
    // its own group (worker.delete, kv.delete, …). "devc-sbx policy cloudflare" lists every group.
    // "cloudflare": {
    //   "credential": { "source": { "file": "~/.config/devc-sbx/cloudflare-token" } },
    //   "account": "0123456789abcdef0123456789abcdef",
    //   "allow": ["account.read"],
    //   "workers": { "my-app": ["worker.deploy", "worker.secret", "worker.tail"] },
    //   "kv": { "my-app-*": ["kv.read", "kv.write", "kv.create"] },
    //   "d1": { "my-app": ["d1.query"] }
    //   // also "r2", "queues" and "pages"
    // },
    // Any other name is a custom service: a token the proxy holds, the hosts it is sent to,
    // and the requests it may make there ("methods"; "paths", where * is one segment and a
    // final /** everything below). "target" is how the sandbox gets and sends its stand-in:
    // "env" names the variables set to it (it is also in /run/devc-sbx/services/<name>);
    // "auth" is how the client sends it: "bearer" (the default), { "header": "X-Api-Key" } or
    // { "basic": "<user>" }.
    // "sentry": {
    //   "credential": {
    //     "source": { "env": "SENTRY_AUTH_TOKEN" },
    //     "target": { "env": "SENTRY_AUTH_TOKEN", "auth": "bearer" }
    //   },
    //   "hosts": ["sentry.io"],
    //   "allow": [{ "methods": ["GET"], "paths": ["/api/0/**"] }]
    // }
  }
}
`;

/**
 * Whether an `egress.deny` entry covers `host` on port 443: exactly, or by its `*.suffix`, on
 * every port or 443.
 */
export function denyCovers(entry: string, host: string): boolean {
  const m = /^(.*?)(?::([0-9]+))?$/.exec(entry);
  if (m === null || entry.startsWith('[')) return false;
  if (m[2] !== undefined && m[2] !== '443') return false;
  const h = m[1];
  return h === host || (h.startsWith('*.') && host.endsWith(h.slice(1)));
}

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

/**
 * The starter `devc-sbx init --host|--volume` writes as a home's `.devc-sbx/config.jsonc`. Its one
 * setting is `workspace.mode`; it validates as a home config and repeats no global default.
 */
export function homeStarterConfig(mode: WorkspaceMode): string {
  return `// devc-sbx sandbox home config: merged over ~/.config/devc-sbx/config.jsonc for this home's
// sandboxes. Objects merge key by key; a list or a single value here replaces the global one; a
// repo under services.github.repos, a profile under services.github.profiles and a service's
// "credential" are replaced whole. A repo here may name a global profile ("OWNER/REPO": "work").
// Only what this sandbox needs differently belongs here. "devc-sbx policy --config" shows the
// result.
{
  "workspace": {
    // Fixed when the sandbox is created (a later change is reported, not applied; "devc-sbx rm",
    // then "devc-sbx up"):
    //   "host":   this home's mount/ is the workspace, at workspace.target (/workspaces); what
    //             agents write there lands on this machine.
    //   "volume": a Docker volume of the sandbox's own is the workspace; this home's mount/ is at
    //             ${HOST_FOLDER_TARGET}, for handing files back and forth.
    // Git repos in mount/ are frozen either way (their git settings read-only in the sandbox).
    "mode": "${mode}"
    // The repos "devc-sbx clone" clones into the workspace when they are missing, each with its
    // path there:
    // ,"repos": { "OWNER/REPO": "tools/REPO" }
  }

  // A repo name, and any value under "services", may use \${localEnv:NAME}, set in this home's
  // .devc-sbx/.env or .env.local (or the global ones in ~/.config/devc-sbx/).
  // A repo only this sandbox may push to, for example:
  // ,"services": {
  //   "github": {
  //     "repos": {
  //       "OWNER/REPO": { "push": [{ "branch": "agent/*" }] }
  //     }
  //   }
  // }
}
`;
}

/** Writes the starter config unless one exists. Never overwrites. */
export async function initConfig(
  home: string,
): Promise<{ path: string; wrote: boolean }> {
  const path = configPathForProfile(DEFAULT_PROFILE, home);
  return { path, wrote: await writeNewFile(path, STARTER_CONFIG) };
}
