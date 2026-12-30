// The user devcontainer file (`~/.config/devc-sbx/devc.jsonc` …): devcontainer.json settings the
// user adds to every sandbox, merged between devc-sbx's defaults and its sandbox layer. It is host
// configuration the sandbox cannot reach, so it is trusted; the guards here refuse only the
// settings that would silently undo the sandbox, and name the risky
// ones `up` and `status` warn about. The same guards run again on the devcontainer CLI's merged
// configuration, so a Feature that declares such a setting is caught too, named by its id.

import { PROG } from './prog.ts';
import { parse, type ParseError, printParseErrorCode } from 'jsonc-parser';
import type { ConfigObject } from '@devc-tools/core/merge.ts';
import { DEVC_ONLY_KEYS, KNOWN_CONFIG_KEYS } from '@devc-tools/core/overlay.ts';
import { substituteVars } from '@devc-tools/core/default_config.ts';
import { resolvePosix } from '@devc-tools/core/posix.ts';
import { SandboxError, usageError } from './errors.ts';
import { containerPathFor, type FolderPlan, isWithin } from './folder.ts';
import {
  cacheRoot,
  CONFIG_DIR_READ_NAMES,
  configDir,
  HOME_MOUNT_DIR,
  homeDevcontainerDir,
  homeMountDir,
  SANDBOX_HOME_TARGET,
} from './paths.ts';
import { HOST_FOLDER_TARGET } from './config.ts';
import { hostPathExists, hostRealPath } from './host_path.ts';

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** True when `text` holds nothing but whitespace and comments (as devc's overlay loader). */
function isTokenFree(text: string): boolean {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .trim() === '';
}

/**
 * Parses the user file's text: JSONC, devcontainer.json keys only. An empty or comment-only file
 * is no layer (`{}`). Every problem is exit 2 naming `path`.
 */
export function parseUserDevcontainer(
  text: string,
  path: string,
): ConfigObject {
  if (isTokenFree(text)) return {};
  const errors: ParseError[] = [];
  const raw = parse(text, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  if (errors.length > 0) {
    const e = errors[0];
    const line = text.slice(0, e.offset).split('\n').length;
    throw usageError(`${path}: line ${line}: ${printParseErrorCode(e.error)}`);
  }
  if (!isObj(raw)) {
    throw usageError(`${path}: must be a JSON object ({ … })`);
  }
  for (const key of Object.keys(raw)) {
    if ((DEVC_ONLY_KEYS as readonly string[]).includes(key)) {
      throw usageError(
        `${path}: "${key}" is a devc setting, not a devcontainer.json one; devc-sbx does not read devc's settings`,
      );
    }
    if (!KNOWN_CONFIG_KEYS.includes(key)) {
      throw usageError(`${path}: "${key}" is not a devcontainer.json key`);
    }
  }
  return raw;
}

/** Reads and parses the user file at `path`. */
export async function loadUserDevcontainer(
  path: string,
): Promise<ConfigObject> {
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch (err) {
    throw usageError(
      `${path}: cannot be read (${err instanceof Error ? err.message : err})`,
    );
  }
  return parseUserDevcontainer(text, path);
}

/** One risky setting found: allowed, but `up` and `status` warn about it every run. */
export interface Risk {
  /** The setting as written: `--pid=host`, `--device=/dev/kvm`, `mount <source>`. */
  setting: string;
  meaning: string;
  /** The Feature that declared it, when one did. */
  feature?: string;
}

/**
 * The warning line for `risks`, or null when there are none. `file` is the user devcontainer
 * file's name (`devc.jsonc`, or whichever of the four names it has).
 */
export function riskWarning(
  risks: readonly Risk[],
  file: string,
): string | null {
  if (risks.length === 0) return null;
  return `${PROG}: warning: ${file} weakens the sandbox: ${
    risks.map((r) =>
      `${r.setting}${
        r.feature === undefined ? '' : ` [Feature ${r.feature}]`
      } (${r.meaning})`
    ).join(', ')
  }`;
}

/** What the guards compare against: the host's devc-sbx dirs and the sandbox layer's targets. */
export interface GuardContext {
  home: string;
  /** `${localWorkspaceFolder}`: the sandbox's home, in both modes. */
  folder: string;
  /**
   * The folder's path in the sandbox: `${containerWorkspaceFolder}`. The folder itself without
   * `workspace.target: "host"`, the target otherwise.
   */
  containerFolder: string;
  /** Targets the sandbox layer mounts: a user mount there would be dropped by the merge. */
  ownedTargets: string[];
  /** Targets a user mount may not be at or inside: git metadata and devc-sbx's files. */
  ownedTrees: string[];
  /**
   * Known sandbox homes' config dirs (`home.ts`): no mount source may be, hold, or be inside one,
   * read-only included. Absent: none.
   */
  homeConfigDirs?: readonly string[];
  /**
   * Known sandbox homes' `.devcontainer/` dirs (`home.ts`): no writable mount source may be,
   * hold, or be inside one; read-only ones pass. Absent: none.
   */
  homeDevcontainerDirs?: readonly string[];
}

/**
 * The owned targets of the home folder's `plan` (see the plan's Guards), by their paths in the
 * sandbox (the plan's layout: the workspace in host mode, `/host` in volume mode), and of volume
 * mode's workspace at `volumeTarget` (a user mount on or under it is refused). `/host` is owned
 * in both modes.
 */
export function ownedTargetsFor(
  plan: FolderPlan | null,
  volumeTarget: string | null = null,
): Pick<GuardContext, 'ownedTargets' | 'ownedTrees'> {
  const ownedTargets = new Set<string>();
  const ownedTrees = new Set<string>([
    '/etc/devc-sbx',
    '/etc/gitconfig',
    '/etc/claude-code',
    '/run/devc-sbx',
    HOST_FOLDER_TARGET,
    SANDBOX_HOME_TARGET,
  ]);
  if (volumeTarget !== null) {
    ownedTargets.add(volumeTarget);
    ownedTrees.add(volumeTarget);
  }
  if (plan !== null) {
    const at = (p: string) => containerPathFor(plan.layout, p);
    ownedTargets.add(plan.workspaceFolder);
    for (const c of plan.checkouts) {
      if (c.kind !== 'bare') {
        ownedTargets.add(at(c.path));
        ownedTrees.add(`${at(c.path)}/.git`);
      }
    }
    for (const g of plan.frozenGitDirs) ownedTrees.add(at(g));
    for (const m of plan.mounts) {
      const t = /(?:^|,)target=([^,]*)/.exec(m)?.[1];
      if (t !== undefined) ownedTargets.add(t);
    }
  }
  return { ownedTargets: [...ownedTargets], ownedTrees: [...ownedTrees] };
}

/** The env keys the sandbox layer owns. */
function ownedEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY'].includes(
    upper,
  ) || key === 'GH_TOKEN' || key.startsWith('DEVC_SBX_') ||
    key === 'NODE_EXTRA_CA_CERTS' || CLAUDE_ENV_KEYS.includes(upper);
}

/**
 * The Claude credential's env names (Claude Code, pi, opencode, the Anthropic SDK), where its
 * requests go, and the Claude home: owned whether or not `services.claude` is configured, in any
 * case.
 */
const CLAUDE_ENV_KEYS = [
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CONFIG_DIR',
];

/** Why an owned env key is refused. */
function ownedEnvReason(key: string): string {
  return CLAUDE_ENV_KEYS.includes(key.toUpperCase())
    ? 'devc-sbx sets this variable itself (the Claude credential stays in the proxy, which swaps its placeholder on api.anthropic.com; the Claude home is /home/vscode/.claude)'
    : 'devc-sbx sets this variable itself (the proxy, its CA and the placeholder token)';
}

/** Top-level keys the sandbox layer owns, and why. */
const OWNED_KEYS: Record<string, string> = {
  workspaceMount:
    'devc-sbx sets the workspace mount itself (the folder with its git freezes, or the workspace volume)',
  workspaceFolder: 'devc-sbx sets the folder itself',
  dockerComposeFile:
    'devc-sbx runs one container on its own network, not a Compose project',
  service:
    'devc-sbx runs one container on its own network, not a Compose project',
  runServices:
    'devc-sbx runs one container on its own network, not a Compose project',
  image:
    'the image is config.jsonc\'s "image": devc-sbx\'s own build adds the proxy CA',
  build:
    'the image is config.jsonc\'s "image": devc-sbx\'s own build adds the proxy CA',
  dockerFile:
    'the image is config.jsonc\'s "image": devc-sbx\'s own build adds the proxy CA',
  context:
    'the image is config.jsonc\'s "image": devc-sbx\'s own build adds the proxy CA',
};

/** `SYS_ADMIN` or `ALL`, in any case, with or without `CAP_`. */
function forbiddenCap(cap: string): boolean {
  const c = cap.trim().toUpperCase().replace(/^CAP_/, '');
  return c === 'SYS_ADMIN' || c === 'ALL';
}

/** Basenames of the Docker and Podman API sockets. */
const SOCKET_NAMES = ['docker.sock', 'docker.sock.raw', 'podman.sock'];
/** Directories that hold `/var/run/docker.sock` or `/run/docker.sock`. */
const SOCKET_DIRS = ['/', '/var', '/var/run', '/run'];

/** The `runArgs` flags whose value may be the next argument. */
const VALUE_FLAGS = new Set([
  '--network',
  '--net',
  '--cap-add',
  '--name',
  '--label',
  '-l',
  '--label-file',
  '-e',
  '--env',
  '--env-file',
  '-v',
  '--volume',
  '--mount',
  '--tmpfs',
  '--device',
  '--device-cgroup-rule',
  '--pid',
  '--userns',
  '--ipc',
  '--uts',
  '--cgroupns',
  '--volumes-from',
  '--security-opt',
  '-p',
  '--publish',
]);
const SHORT_VALUE_FLAGS = new Set(['-l', '-e', '-v', '-p']);

interface Flag {
  name: string;
  value: string | undefined;
  /** The flag as written, value included. */
  written: string;
}

/** `runArgs` as flags. Never consumes the next argument for a flag it does not know. */
function parseRunArgs(args: unknown[], where: string): Flag[] {
  const flags: Flag[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a !== 'string') {
      throw usageError(`${where}: runArgs[${i}]: must be a string`);
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        flags.push({
          name: a.slice(0, eq),
          value: a.slice(eq + 1),
          written: a,
        });
      } else if (VALUE_FLAGS.has(a) && typeof args[i + 1] === 'string') {
        const value = args[++i] as string;
        flags.push({ name: a, value, written: `${a} ${value}` });
      } else {
        flags.push({ name: a, value: undefined, written: a });
      }
    } else if (a.startsWith('-') && a.length > 1) {
      const name = a.slice(0, 2);
      if (SHORT_VALUE_FLAGS.has(name)) {
        const rest = a.slice(2);
        if (rest !== '') {
          flags.push({
            name,
            value: rest.startsWith('=') ? rest.slice(1) : rest,
            written: a,
          });
        } else if (typeof args[i + 1] === 'string') {
          const value = args[++i] as string;
          flags.push({ name, value, written: `${a} ${value}` });
        } else {
          flags.push({ name, value: undefined, written: a });
        }
      } else {
        flags.push({ name: a, value: undefined, written: a });
      }
    }
  }
  return flags;
}

/** One mount, in any form, as the guards see it. */
interface MountUse {
  /** How to name it in a message: `mounts[0] (…)`, `runArgs -v …`. */
  setting: string;
  type: string | undefined;
  source: string | undefined;
  target: string | undefined;
  /** `volume-opt=device=…` values: a local volume over a host path. */
  devices: string[];
  /** Whether the source is a host path the user mounts (for the missing-source check). */
  form: 'mount' | 'volume-flag';
  /** `readonly`/`ro` in a `--mount` spec (a `-v` flag's `ro` is read from its value). */
  readonly: boolean;
}

/** A `--mount`-style spec (`type=bind,source=…,target=…`). */
function parseMountSpec(spec: string, setting: string): MountUse {
  const out: MountUse = {
    setting,
    type: undefined,
    source: undefined,
    target: undefined,
    devices: [],
    form: 'mount',
    readonly: false,
  };
  for (const part of spec.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) {
      const flag = part.trim().toLowerCase();
      if (flag === 'readonly' || flag === 'ro') out.readonly = true;
      continue;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1);
    if (key === 'readonly' || key === 'ro') {
      out.readonly = ['true', '1'].includes(value.trim().toLowerCase());
    } else if (key === 'type') out.type = value;
    else if (key === 'source' || key === 'src') out.source = value;
    else if (key === 'target' || key === 'destination' || key === 'dst') {
      out.target = value;
    } else if (key === 'volume-opt' && value.startsWith('device=')) {
      out.devices.push(value.slice('device='.length));
    }
  }
  return out;
}

function mountUses(
  mounts: unknown,
  flags: Flag[],
  where: string,
): MountUse[] {
  const uses: MountUse[] = [];
  if (mounts !== undefined && mounts !== null) {
    if (!Array.isArray(mounts)) {
      throw usageError(`${where}: mounts: must be a list`);
    }
    mounts.forEach((m, i) => {
      if (typeof m === 'string') {
        uses.push(parseMountSpec(m, `mount ${m}`));
      } else if (isObj(m)) {
        uses.push({
          setting: `mount ${JSON.stringify(m)}`,
          type: typeof m.type === 'string' ? m.type : undefined,
          source: typeof m.source === 'string' ? m.source : undefined,
          target: typeof m.target === 'string' ? m.target : undefined,
          devices: [],
          form: 'mount',
          readonly: false,
        });
      } else {
        throw usageError(
          `${where}: mounts[${i}]: must be a mount string or object`,
        );
      }
    });
  }
  for (const f of flags) {
    if (f.value === undefined) continue;
    if (f.name === '--mount') {
      uses.push(parseMountSpec(f.value, `runArgs ${f.written}`));
    } else if (f.name === '-v' || f.name === '--volume') {
      uses.push({
        setting: `runArgs ${f.written}`,
        type: undefined,
        source: f.value,
        target: undefined,
        devices: [],
        form: 'volume-flag',
        readonly: false,
      });
    } else if (f.name === '--tmpfs') {
      uses.push({
        setting: `runArgs ${f.written}`,
        type: 'tmpfs',
        source: undefined,
        target: f.value.split(':')[0],
        devices: [],
        form: 'mount',
        readonly: false,
      });
    }
  }
  return uses;
}

/**
 * `${localEnv:HOME}` as `home`, then devc-core's substitution: `${containerWorkspaceFolder}` is
 * the folder's path in the sandbox, `${localWorkspaceFolder}` the host folder.
 */
function substitute(value: string, ctx: GuardContext): string {
  const withHome = value.replace(
    /\$\{localEnv:HOME(?::[^}]*)?\}/g,
    ctx.home,
  );
  return substituteVars(withHome, ctx.containerFolder, ctx.folder);
}

/** Collects refusals; throws the first, as exit 2, once a check is done. */
class Refusals {
  constructor(readonly where: string) {}

  refuse(setting: string, why: string): void {
    throw usageError(`${this.where}: ${setting}: ${why}`);
  }
}

/** The result of guarding one layer. */
export interface GuardResult {
  risks: Risk[];
  /** Resolved host paths bind-mounted (for the missing-source check), with their setting. */
  binds: Array<{ setting: string; path: string }>;
  /**
   * The writable bind mounts (not `readonly`) with an absolute target, in order: their git repos
   * are frozen (`user_mounts.ts`). `source` is as written, substituted and normalized.
   */
  writable: WritableBind[];
  /** Every mount's target in the sandbox (substituted, absolute ones only), with its setting. */
  targets: Array<{ setting: string; target: string }>;
}

/** A writable user bind mount: planned with `planFolder` when its source is a directory. */
export interface WritableBind {
  setting: string;
  source: string;
  target: string;
}

/** The devices a sandbox may have without a warning. */
const QUIET_DEVICES = ['/dev/net/tun', '/dev/fuse'];

/**
 * A git repo whose metadata a mount reaches: the mount is the repo, or holds it. A mount inside a
 * repo is not one: only the repo's working tree is reachable, and changes there show in `git diff`.
 * The user file's own binds are frozen instead (`user_mounts.ts`); a writable one a Feature or the
 * image declares cannot be (it is known only after the merge), so it is refused.
 */
export interface RepoTouch {
  /** The repo: its work tree (the directory holding `.git`) or a bare repo's directory. */
  repo: string;
  relation: 'is' | 'contains';
}

/**
 * The first git repo whose metadata `path` reaches, or null: `path` holds `.git` (`is`), else `.git`
 * or a bare repo somewhere under it (`contains`; links not followed, stopping at the first; an
 * unreadable directory counts as none). Ancestors are not checked.
 */
export async function gitRepoTouched(path: string): Promise<RepoTouch | null> {
  try {
    await Deno.lstat(`${path === '/' ? '' : path}/.git`);
    return { repo: path, relation: 'is' };
  } catch { /* none here */ }
  let info: Deno.FileInfo;
  try {
    info = await Deno.stat(path);
  } catch {
    return null;
  }
  if (!info.isDirectory) return null;
  const stack = [path];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    const entries: Deno.DirEntry[] = [];
    try {
      for await (const e of Deno.readDir(dir)) entries.push(e);
    } catch {
      continue;
    }
    const by = new Map(entries.map((e) => [e.name, e]));
    if (
      by.has('.git') ||
      (by.get('HEAD')?.isFile && by.get('config')?.isFile &&
        by.get('objects')?.isDirectory)
    ) {
      return { repo: dir, relation: dir === path ? 'is' : 'contains' };
    }
    for (const e of entries) {
      if (e.isDirectory && !e.isSymlink) stack.push(`${dir}/${e.name}`);
    }
  }
  return null;
}

/**
 * The meaning of the risk older `up`s recorded for a mount that reached a repo (`warnings.json`);
 * such repos are now frozen or refused, so a recorded one is dropped when read.
 */
export function isLegacyRepoRisk(r: Risk): boolean {
  return r.setting.startsWith('mount ') &&
    /^(is|contains) the git repo .*: its git metadata is writable, no freezes$/
      .test(r.meaning);
}

/** Checks one host path a mount reaches (each of its literal and real forms). */
function checkSource(
  r: Refusals,
  setting: string,
  forms: string[],
  ownDirs: string[][],
  homeConfigDirs: readonly string[] = [],
  homeDevcontainerDirs: readonly string[] = [],
  readonly = false,
): void {
  const [configDirs, cacheDirs] = ownDirs;
  for (const p of forms) {
    // Neither can be checked further: Deno cannot read them, and /proc's links depend on who follows.
    if (isWithin('/proc', p)) {
      r.refuse(
        setting,
        `the source ${p} is in /proc, whose links (/proc/<pid>/root, …) reach any file on this machine`,
      );
    }
    if (p === '/dev' || isWithin('/dev/shm', p)) {
      r.refuse(
        setting,
        `the source ${p} is (or holds) /dev/shm, where devc-sbx cannot find and freeze git repos; mount what you need elsewhere in /dev, or another folder`,
      );
    }
    for (const c of homeConfigDirs) {
      if (isWithin(p, c) || isWithin(c, p)) {
        r.refuse(
          setting,
          `the source ${p} reaches ${c}, a sandbox home's config, which the sandbox must never reach`,
        );
      }
    }
    if (!readonly) {
      for (const c of homeDevcontainerDirs) {
        if (isWithin(p, c) || isWithin(c, p)) {
          r.refuse(
            setting,
            `the source ${p} reaches ${c}, a sandbox home's container settings, which a sandbox may mount only read-only`,
          );
        }
      }
    }
    for (const c of [...configDirs, ...cacheDirs]) {
      if (isWithin(p, c)) {
        r.refuse(
          setting,
          `the source ${p} holds ${c}, devc-sbx's own config and credentials`,
        );
      }
    }
    for (const c of cacheDirs) {
      if (isWithin(c, p)) {
        r.refuse(
          setting,
          `the source ${p} is inside ${c}, devc-sbx's state and credentials`,
        );
      }
    }
    for (const c of configDirs) {
      if (p !== c && isWithin(c, p)) {
        const name = p.slice(c.length + 1).split('/')[0];
        if (CONFIG_DIR_READ_NAMES.includes(name)) {
          r.refuse(
            setting,
            `the source ${p} is devc-sbx's own ${c}/${name}, which the sandbox must never reach (other folders in ${c}, such as ${c}/claude, are fine)`,
          );
        }
      }
    }
    const base = p.slice(p.lastIndexOf('/') + 1);
    if (SOCKET_NAMES.includes(base) || SOCKET_DIRS.includes(p)) {
      r.refuse(
        setting,
        `the source ${p} is (or holds) the Docker socket: the sandbox would control Docker on this machine`,
      );
    }
  }
}

/** The host's devc-sbx config and cache dirs, literal and real. */
async function ownDirsOf(home: string): Promise<string[][]> {
  const both = async (p: string) => {
    const real = await hostRealPath(p);
    return real === null || real === p ? [p] : [p, real];
  };
  return [await both(configDir(home)), await both(cacheRoot(home))];
}

/**
 * Guards every mount use; returns the risky ones and the bind sources. `repos`: what a writable
 * bind reaching a git repo means: `plan` (the user file: frozen by `user_mounts.ts`) or `refuse`
 * (a Feature's, or the image's: `whose` names it in the message).
 */
async function guardMounts(
  r: Refusals,
  uses: MountUse[],
  ctx: GuardContext,
  repos: { mode: 'plan' } | { mode: 'refuse'; whose: string },
  result: GuardResult,
): Promise<void> {
  const ownDirs = await ownDirsOf(ctx.home);
  for (const u of uses) {
    let readonly = u.readonly;
    let rawTarget = u.target;
    if (u.form === 'volume-flag' && u.source !== undefined) {
      // `-v source:target[:options]`: substituted first (`${localEnv:HOME}` holds a colon).
      const parts = substitute(u.source, ctx).split(':');
      if (parts.length >= 2) rawTarget = parts[1];
      if (parts.length >= 3 && parts[2].split(',').includes('ro')) {
        readonly = true;
      }
    }
    // The target.
    let target: string | undefined;
    if (rawTarget !== undefined) {
      const sub = substitute(rawTarget, ctx);
      if (sub.startsWith('/')) {
        const t = resolvePosix('/', sub);
        target = t;
        result.targets.push({ setting: u.setting, target: t });
        if (ctx.ownedTargets.includes(t)) {
          r.refuse(
            u.setting,
            `the target ${t} is one devc-sbx mounts in the sandbox itself`,
          );
        }
        for (const o of ctx.ownedTrees) {
          if (isWithin(o, t)) {
            r.refuse(
              u.setting,
              `the target ${t} is ${
                t === o ? '' : 'inside '
              }${o}, which devc-sbx owns in the sandbox`,
            );
          }
        }
      }
    }
    // The source: which host paths it reaches.
    const hostPaths: string[] = [];
    let isBind = false;
    if (u.type !== 'tmpfs' && u.source !== undefined && u.source !== '') {
      let raw = substitute(u.source, ctx);
      if (u.form === 'volume-flag') {
        // `-v source:target[:options]`, or `-v target` (an anonymous volume).
        const parts = raw.split(':');
        if (parts.length < 2) raw = '';
        else raw = parts[0];
      }
      const typed = u.type === 'bind';
      const pathLike = raw.startsWith('/') || raw.startsWith('.') ||
        raw.startsWith('~') || raw.includes('${');
      if (raw !== '' && (typed || (u.type !== 'volume' && pathLike))) {
        if (raw.includes('${') || !raw.startsWith('/')) {
          r.refuse(
            u.setting,
            `the source ${raw} cannot be resolved for the check (a variable devc-sbx cannot substitute, or a relative path); write an absolute path or \${localEnv:HOME}/…`,
          );
        }
        hostPaths.push(resolvePosix('/', raw));
        isBind = true;
      }
    }
    for (const d of u.devices) {
      const sub = substitute(d, ctx);
      if (sub.includes('${') || !sub.startsWith('/')) {
        r.refuse(
          u.setting,
          `the volume device ${sub} cannot be resolved for the check`,
        );
      }
      hostPaths.push(resolvePosix('/', sub));
    }
    for (const p of hostPaths) {
      const real = await hostRealPath(p);
      checkSource(
        r,
        u.setting,
        real === null || real === p ? [p] : [p, real],
        ownDirs,
        ctx.homeConfigDirs,
        ctx.homeDevcontainerDirs,
        readonly,
      );
      if (repos.mode === 'refuse' && !readonly) {
        const touch = await gitRepoTouched(real ?? p);
        if (touch !== null) {
          r.refuse(
            u.setting,
            `${p} is (or holds) the git repo ${touch.repo}; devc-sbx cannot freeze ${repos.whose} mounts`,
          );
        }
      }
    }
    if (isBind) {
      result.binds.push({ setting: u.setting, path: hostPaths[0] });
      if (!readonly && target !== undefined) {
        result.writable.push({
          setting: u.setting,
          source: hostPaths[0],
          target,
        });
      }
    }
  }
}

/**
 * Refuses a `--label-file` that sets a `devc-sbx.` label, or that cannot be read for the check.
 * Docker's format: one `key=value` per line, `#` comments and blank lines ignored.
 */
async function checkLabelFile(
  r: Refusals,
  setting: string,
  value: string | undefined,
  ctx: GuardContext,
): Promise<void> {
  const sub = substitute(value ?? '', ctx);
  if (sub === '' || sub.includes('${') || !sub.startsWith('/')) {
    r.refuse(
      setting,
      `the label file ${
        sub === '' ? '(none given)' : sub
      } cannot be resolved for the check (a variable devc-sbx cannot substitute, or a relative path); write an absolute path or \${localEnv:HOME}/…`,
    );
  }
  const path = resolvePosix('/', sub);
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch (err) {
    r.refuse(
      setting,
      `the label file ${path} cannot be read for the check (${
        err instanceof Error ? err.message : err
      })`,
    );
    return;
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trimStart();
    if (line === '' || line.startsWith('#')) continue;
    const key = line.split('=')[0];
    if (key.startsWith('devc-sbx.')) {
      r.refuse(
        setting,
        `the label file ${path} sets ${key}: devc-sbx.* labels are how devc-sbx finds its containers`,
      );
    }
  }
}

/** The risky `runArgs` flags (warned, not refused). */
function flagRisk(f: Flag): string | null {
  const host = (v: string | undefined) => v === 'host';
  switch (f.name) {
    case '--pid':
      return host(f.value)
        ? "the sandbox sees and can signal this machine's processes"
        : null;
    case '--userns':
      return host(f.value)
        ? "the sandbox's users are this machine's users"
        : null;
    case '--ipc':
      return host(f.value)
        ? "the sandbox shares this machine's IPC and shared memory"
        : null;
    case '--uts':
      return host(f.value)
        ? "the sandbox can change this machine's hostname"
        : null;
    case '--cgroupns':
      return host(f.value) ? "the sandbox sees this machine's cgroups" : null;
    case '--volumes-from':
      return "the sandbox mounts another container's volumes";
    case '--device':
      return f.value !== undefined &&
          QUIET_DEVICES.includes(f.value.split(':')[0])
        ? null
        : 'the sandbox has a host device';
    case '--device-cgroup-rule':
      return `the sandbox may use host devices matching ${f.value ?? '(none)'}`;
  }
  return null;
}

/**
 * Refuses owned env keys in `env`. `ours`: the values devc-sbx itself wrote; a key set to exactly
 * that value passes (the agents Feature's `CLAUDE_CONFIG_DIR`, which devc-sbx sets the same).
 */
function checkEnv(
  r: Refusals,
  env: unknown,
  key: string,
  ours: Obj = {},
): void {
  if (env === undefined || env === null) return;
  if (!isObj(env)) {
    throw usageError(`${r.where}: ${key}: must be an object`);
  }
  for (const [k, v] of Object.entries(env)) {
    if (ownedEnvKey(k) && !(k in ours && ours[k] === v)) {
      r.refuse(
        `${key}.${k}`,
        ownedEnvReason(k),
      );
    }
  }
}

function checkPrivileged(r: Refusals, value: unknown): void {
  if (value !== undefined && value !== null && value !== false) {
    r.refuse(
      `"privileged": ${JSON.stringify(value)}`,
      'a privileged container can take over the Docker host',
    );
  }
}

function checkCapAdd(r: Refusals, caps: unknown): void {
  if (caps === undefined || caps === null) return;
  if (!Array.isArray(caps)) {
    throw usageError(`${r.where}: capAdd: must be a list`);
  }
  for (const c of caps) {
    if (typeof c === 'string' && forbiddenCap(c)) {
      r.refuse(
        `capAdd ${c}`,
        'SYS_ADMIN (or ALL) lets the sandbox remount and escape more easily',
      );
    }
  }
}

/**
 * Guards the user file's layer. Refusals throw (exit 2) naming `where` and the setting; risky
 * settings are returned. Bind sources are resolved for the missing-source check.
 */
export async function guardUserLayer(
  layer: ConfigObject,
  where: string,
  ctx: GuardContext,
): Promise<GuardResult> {
  const r = new Refusals(where);
  const result: GuardResult = {
    risks: [],
    binds: [],
    writable: [],
    targets: [],
  };
  for (const [key, why] of Object.entries(OWNED_KEYS)) {
    if (key in layer) r.refuse(`"${key}"`, why);
  }
  checkPrivileged(r, layer.privileged);
  checkCapAdd(r, layer.capAdd);
  checkEnv(r, layer.containerEnv, 'containerEnv');
  checkEnv(r, layer.remoteEnv, 'remoteEnv');

  let flags: Flag[] = [];
  if (layer.runArgs !== undefined && layer.runArgs !== null) {
    if (!Array.isArray(layer.runArgs)) {
      throw usageError(`${where}: runArgs: must be a list`);
    }
    flags = parseRunArgs(layer.runArgs, where);
  }
  for (const f of flags) {
    const s = `runArgs ${f.written}`;
    // `-dp 3000:3000` too: short flags written together.
    if (/^(-[dit]*[pP].*|--publish(-all)?)$/.test(f.name)) {
      r.refuse(
        s,
        'Docker does not publish ports on the sandbox\'s network; use "appPort"',
      );
    }
    switch (f.name) {
      case '--network':
      case '--net':
        r.refuse(
          s,
          'devc-sbx puts the sandbox on its own network, whose only way out is the proxy',
        );
        break;
      case '--privileged':
        if (f.value !== 'false') {
          r.refuse(
            s,
            'a privileged container can take over the Docker host',
          );
        }
        break;
      case '--cap-add':
        if ((f.value ?? '').split(',').some(forbiddenCap)) {
          r.refuse(
            s,
            'SYS_ADMIN (or ALL) lets the sandbox remount and escape more easily',
          );
        }
        break;
      case '-e':
      case '--env': {
        const k = (f.value ?? '').split('=')[0];
        if (ownedEnvKey(k)) {
          r.refuse(
            s,
            ownedEnvReason(k),
          );
        }
        break;
      }
      case '--env-file':
        r.refuse(
          s,
          'its variables cannot be checked against the ones devc-sbx owns; use "containerEnv"',
        );
        break;
      case '--name':
        r.refuse(s, 'devc-sbx names the sandbox container itself');
        break;
      case '--label':
      case '-l':
        if ((f.value ?? '').startsWith('devc-sbx.')) {
          r.refuse(
            s,
            'devc-sbx.* labels are how devc-sbx finds its containers',
          );
        }
        break;
      case '--label-file':
        await checkLabelFile(r, s, f.value, ctx);
        break;
    }
    const risk = flagRisk(f);
    if (risk !== null) result.risks.push({ setting: f.written, meaning: risk });
  }
  await guardMounts(
    r,
    mountUses(layer.mounts, flags, where),
    ctx,
    { mode: 'plan' },
    result,
  );
  return result;
}

/**
 * The bind sources that do not exist, or cannot be checked: exit 2, naming the first. devc-sbx
 * creates none, and suggests creating none in /dev or /sys. With
 * `sandboxHome`, a missing source in the home that exists under its `mount/` gets a hint:
 * `${localWorkspaceFolder}` meant `mount/` in host mode before it became the home.
 */
export async function assertBindSourcesExist(
  where: string,
  binds: GuardResult['binds'],
  sandboxHome: string | null = null,
): Promise<void> {
  const exists = async (p: string) => {
    try {
      return await hostPathExists(p);
    } catch (err) {
      throw usageError(
        `${where}: cannot check the mount source ${p}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  };
  for (const b of binds) {
    if (await exists(b.path)) continue;
    let hint = '';
    if (
      sandboxHome !== null && b.path.startsWith(`${sandboxHome}/`) &&
      !isWithin(homeMountDir(sandboxHome), b.path)
    ) {
      const rest = b.path.slice(sandboxHome.length + 1);
      if (await exists(`${homeMountDir(sandboxHome)}/${rest}`)) {
        hint =
          ` (\${localWorkspaceFolder} is now the home; write \${localWorkspaceFolder}/${HOME_MOUNT_DIR}/${rest})`;
      }
    }
    const system = isWithin('/dev', b.path) || isWithin('/sys', b.path);
    throw usageError(
      `${where}: the mount source ${b.path} does not exist${
        system ? '' : `; create it (mkdir -p ${b.path})`
      }${hint}`,
    );
  }
}

/**
 * Rewrites local Features (`./x` keys) in a sandbox home's user file (`layer`, read from
 * `where`): each becomes the path from `devcontainerDir` (the state dir the written config is in)
 * to `<home>/.devcontainer/x`, options kept. A local Feature that is not inside
 * `<home>/.devcontainer/`, or written as `../x` or `/x`, is exit 2. Returns a new layer.
 */
export function rewriteHomeLocalFeatures(
  layer: ConfigObject,
  where: string,
  sandboxHome: string,
  devcontainerDir: string,
): ConfigObject {
  const features = layer.features;
  if (!isObj(features)) return layer;
  const dir = homeDevcontainerDir(sandboxHome);
  const out: Obj = {};
  for (const [key, options] of Object.entries(features)) {
    refuseNonLocalPath(key, where);
    if (!key.startsWith('./')) {
      out[key] = options;
      continue;
    }
    const resolved = resolvePosix(dir, key);
    if (resolved === dir || !isWithin(dir, resolved)) {
      throw usageError(
        `${where}: features."${key}": a local Feature must be inside ${dir}/`,
      );
    }
    out[relativePosix(devcontainerDir, resolved)] = options;
  }
  return { ...layer, features: out };
}

/**
 * Refuses (exit 2) local Features in the global user file (`where`): it has no `.devcontainer/`
 * for them to live in.
 */
export function refuseGlobalLocalFeatures(
  layer: ConfigObject,
  where: string,
): void {
  const features = layer.features;
  if (!isObj(features)) return;
  for (const key of Object.keys(features)) {
    refuseNonLocalPath(key, where);
    if (key.startsWith('./')) {
      throw usageError(
        `${where}: features."${key}": a local Feature can only be in a sandbox home's .devcontainer/, not in ${where}`,
      );
    }
  }
}

function refuseNonLocalPath(key: string, where: string): void {
  if (key.startsWith('../') || key.startsWith('/')) {
    throw usageError(
      `${where}: features."${key}": write a local Feature as ./<folder> inside a sandbox home's .devcontainer/`,
    );
  }
}

/** The POSIX path from the directory `from` to `to` (both absolute, normalized). */
function relativePosix(from: string, to: string): string {
  const a = from.split('/').filter(Boolean);
  const b = to.split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/') || '.';
}

/**
 * Host mode's `initializeCommand` warning: one that names something in the home's `mount/`
 * (`${localWorkspaceFolder}/mount…`, a word starting `mount/` or `./mount/`, or an absolute path
 * in `<home>/mount/`), which the sandbox can write and the host would run. Every form: a string,
 * an array, or an object of either. Returns the risks (one per command naming it).
 */
export function initializeCommandRisks(
  layer: ConfigObject,
  sandboxHome: string,
): Risk[] {
  const cmd = layer.initializeCommand;
  const commands: string[] = [];
  const add = (v: unknown) => {
    if (typeof v === 'string') commands.push(v);
    else if (Array.isArray(v)) {
      for (const e of v) if (typeof e === 'string') commands.push(e);
    }
  };
  if (isObj(cmd)) Object.values(cmd).forEach(add);
  else add(cmd);
  const mount = homeMountDir(sandboxHome);
  const risks: Risk[] = [];
  const seen = new Set<string>();
  for (const c of commands) {
    for (const word of c.split(/[\s;&|()<>'"`=]+/)) {
      if (word === '') continue;
      const lwf = `\${localWorkspaceFolder}/${HOME_MOUNT_DIR}`;
      const hit = word === lwf || word.startsWith(`${lwf}/`)
        ? word
        : word.startsWith(`${HOME_MOUNT_DIR}/`) ||
            word.startsWith(`./${HOME_MOUNT_DIR}/`)
        ? word
        : word.startsWith('/') &&
            isWithin(mount, resolvePosix('/', word))
        ? word
        : null;
      if (hit !== null && !seen.has(hit)) {
        seen.add(hit);
        risks.push({
          setting: 'initializeCommand',
          meaning:
            `runs on your computer, and ${hit} is in ${HOME_MOUNT_DIR}/, which the sandbox can write; keep scripts it runs in .devcontainer/`,
        });
      }
    }
  }
  return risks;
}

/** One Feature in `read-configuration`'s `featuresConfiguration`. */
interface FeatureMeta {
  id: string;
  meta: Obj;
}

function featuresOf(read: Obj): FeatureMeta[] {
  const out: FeatureMeta[] = [];
  const fc = read.featuresConfiguration;
  if (!isObj(fc) || !Array.isArray(fc.featureSets)) return out;
  for (const set of fc.featureSets) {
    if (!isObj(set) || !Array.isArray(set.features)) continue;
    const info = isObj(set.sourceInformation) ? set.sourceInformation : {};
    for (const f of set.features) {
      if (!isObj(f)) continue;
      const id = typeof info.userFeatureId === 'string'
        ? info.userFeatureId
        : String(f.id ?? '(unnamed)');
      out.push({ id, meta: f });
    }
  }
  return out;
}

/** A mount's target, substituted and normalized, for telling whose mount it is. */
function targetOf(m: unknown, ctx: GuardContext): string | undefined {
  const t = typeof m === 'string'
    ? parseMountSpec(m, '').target
    : isObj(m) && typeof m.target === 'string'
    ? m.target
    : undefined;
  if (t === undefined) return undefined;
  const sub = substitute(t, ctx);
  return sub.startsWith('/') ? resolvePosix('/', sub) : sub;
}

/**
 * Guards the devcontainer CLI's own merged view of the written config (`read-configuration
 * --include-merged-configuration --include-features-configuration`): each Feature's declared
 * `privileged`, `capAdd`, `mounts`, `containerEnv` and `devices`, named by its id, then what the
 * merged configuration holds beyond the written config and the Features (the base image's
 * metadata). Returns the risky settings Features declare.
 */
export async function guardMergedConfiguration(
  stdout: string,
  written: ConfigObject,
  image: string,
  ctx: GuardContext,
): Promise<Risk[]> {
  const lines = stdout.trim().split('\n').filter(Boolean);
  let read: unknown;
  try {
    read = JSON.parse(lines[lines.length - 1] ?? '');
  } catch {
    read = null;
  }
  if (!isObj(read) || !isObj(read.mergedConfiguration)) {
    throw new SandboxError(
      'the devcontainer CLI printed no merged configuration, so the sandbox config cannot be checked; not starting it',
    );
  }
  const merged = read.mergedConfiguration;
  const result: GuardResult = {
    risks: [],
    binds: [],
    writable: [],
    targets: [],
  };
  const features = featuresOf(read);
  const featureTargets = new Set<string>();
  for (const { id, meta } of features) {
    const r = new Refusals(`Feature ${id}`);
    checkPrivileged(r, meta.privileged);
    checkCapAdd(r, meta.capAdd);
    checkEnv(
      r,
      meta.containerEnv,
      'containerEnv',
      isObj(written.containerEnv) ? written.containerEnv : {},
    );
    checkEnv(
      r,
      meta.remoteEnv,
      'remoteEnv',
      isObj(written.remoteEnv) ? written.remoteEnv : {},
    );
    await guardMounts(r, mountUses(meta.mounts, [], r.where), ctx, {
      mode: 'refuse',
      whose: "a Feature's",
    }, result);
    if (Array.isArray(meta.mounts)) {
      for (const m of meta.mounts) {
        const t = targetOf(m, ctx);
        if (t !== undefined) featureTargets.add(t);
      }
    }
    if (Array.isArray(meta.devices)) {
      for (const d of meta.devices) {
        const path = typeof d === 'string'
          ? d
          : isObj(d) && typeof d.path === 'string'
          ? d.path
          : JSON.stringify(d);
        if (!QUIET_DEVICES.includes(path.split(':')[0])) {
          result.risks.push({
            setting: `device ${path}`,
            meaning: 'the sandbox has a host device',
            feature: id,
          });
        }
      }
    }
  }

  // What is left can only come from the base image's metadata.
  const r = new Refusals(`the image ${image} (its devcontainer metadata)`);
  checkPrivileged(r, merged.privileged);
  checkCapAdd(r, merged.capAdd);
  for (const key of ['containerEnv', 'remoteEnv'] as const) {
    const env = merged[key];
    const ours = isObj(written[key]) ? written[key] as Obj : {};
    if (!isObj(env)) continue;
    for (const [k, v] of Object.entries(env)) {
      if (ownedEnvKey(k) && ours[k] !== v) {
        r.refuse(
          `${key}.${k}`,
          ownedEnvReason(k),
        );
      }
    }
  }
  const writtenTargets = new Set(
    (Array.isArray(written.mounts) ? written.mounts : []).map((m) =>
      targetOf(m, ctx)
    ),
  );
  const unexplained = (Array.isArray(merged.mounts) ? merged.mounts : [])
    .filter((m) => {
      const t = targetOf(m, ctx);
      return t === undefined ||
        (!writtenTargets.has(t) && !featureTargets.has(t));
    });
  await guardMounts(
    r,
    mountUses(unexplained, [], r.where),
    ctx,
    { mode: 'refuse', whose: "the image's" },
    result,
  );
  return result.risks;
}

/** The starter `devc-sbx init` writes as `devc.jsonc`. It validates as is and adds nothing. */
export const STARTER_USER_DEVCONTAINER =
  `// devc-sbx user devcontainer: devcontainer.json settings added to every sandbox.
// Only devcontainer.json keys; devc's own settings are not read. Settings that would undo the
// sandbox (network, privileged, SYS_ADMIN, the Docker socket, devc-sbx's own files and env)
// are refused; see the README.
{
  // A Claude home shared by every sandbox (login, sessions). Create the folder first:
  //   mkdir -p ~/.config/devc-sbx/claude
  // Each sandbox can then plant hooks, settings and skills the others run, and read their
  // sessions (see the README's "Claude home"). Keep it out of ~/.claude and devc's
  // ~/.config/devc/.claude.
  // "mounts": [
  //   "type=bind,source=\${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude"
  // ]
}
`;

/**
 * The starter `devc-sbx init --host|--volume` writes as a home's `.devcontainer/devc.jsonc`: the
 * global starter's comment and mounts example, plus commented examples of what a home's
 * `.devcontainer/` is for. It validates as is and adds nothing.
 */
export const STARTER_HOME_DEVCONTAINER =
  `// devc-sbx: this home's devcontainer.json settings, layered over ~/.config/devc-sbx/devc.jsonc.
// Only devcontainer.json keys; devc's own settings are not read. Settings that would undo the
// sandbox (network, privileged, SYS_ADMIN, the Docker socket, devc-sbx's own files and env)
// are refused; see the README. This folder is mounted read-only in the sandbox at /sbx-home/.devcontainer;
// \${localWorkspaceFolder} is the home (this file's parent's parent).
{
  // Runs on your computer, in the home, before the sandbox is created. Keep the scripts it
  // runs here in .devcontainer/, never in mount/ (the sandbox can write mount/).
  // "initializeCommand": ".devcontainer/init.sh",

  // Runs in the sandbox once it is created. Replaces a postCreateCommand in the global file.
  // "postCreateCommand": "/sbx-home/.devcontainer/post-create.sh",

  // A local Feature: a folder in .devcontainer/ with its devcontainer-feature.json.
  // "features": { "./my-feature": {} }

  // Open a server in the sandbox (listening on 0.0.0.0) at http://localhost:3000 on this
  // computer. "0.0.0.0:3000:3000" opens it to your network too.
  // "appPort": [3000]
}
`;
