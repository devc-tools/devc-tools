// The sandbox's folder: what is in it (read from files only — never by running git on the host,
// whose `core.fsmonitor` and hooks are exactly what the sandbox could plant), the refusals for a
// folder that cannot be protected, and the mount set that freezes every repo's git metadata.

import { PROG } from './prog.ts';
import {
  basenamePosix,
  dirnamePosix,
  resolvePosix,
} from '@devc-tools/core/posix.ts';
import {
  gitDirProtectMounts,
  gitProtectMounts,
} from '@devc-tools/core/mounts.ts';
import { relativeUnderPosix } from '@devc-tools/core/posix.ts';
import { usageError } from './errors.ts';
import { cacheRoot, configDir } from './paths.ts';

/** `workspace.maxRepos`'s default. */
export const DEFAULT_MAX_REPOS = 500;

/** One `.git` (or bare repo) the walk found. */
export interface GitFound {
  /** The directory holding `.git`, or the bare repo itself. */
  dir: string;
  kind: 'dotgit-dir' | 'dotgit-file' | 'dotgit-link' | 'bare';
}

/** `path` is `base` or under it. */
export function isWithin(base: string, path: string): boolean {
  return path === base || path.startsWith(base === '/' ? '/' : base + '/');
}

async function realOrNull(path: string): Promise<string | null> {
  try {
    return await Deno.realPath(path);
  } catch {
    return null;
  }
}

/** A file's text, or null when it cannot be read. */
export async function readOrNull(path: string): Promise<string | null> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return null;
  }
}

async function firstLine(path: string): Promise<string | null> {
  const text = await readOrNull(path);
  return text === null ? null : text.split('\n')[0].replace(/\r$/, '');
}

/** True when `path` holds a git dir's `HEAD` and `config` files and `objects/` (lstat, no links). */
export async function isGitDir(path: string): Promise<boolean> {
  const kind = async (p: string) => {
    try {
      const i = await Deno.lstat(p);
      return i.isDirectory ? 'dir' : i.isFile ? 'file' : 'other';
    } catch {
      return 'none';
    }
  };
  const [head, config, objects] = await Promise.all([
    kind(`${path}/HEAD`),
    kind(`${path}/config`),
    kind(`${path}/objects`),
  ]);
  return head === 'file' && config === 'file' && objects === 'dir';
}

/**
 * Every `.git` and bare repo under `folder` (itself included), reading directory listings only.
 * Covers every directory except the insides of `.git` directories and bare repos; symlinks are
 * never followed; nothing else is skipped (a skipped `node_modules/` would be a hiding place).
 * An unreadable directory throws: what it holds cannot be known.
 */
export async function walkGit(folder: string): Promise<GitFound[]> {
  const found: GitFound[] = [];
  const stack = [folder];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    const entries: Deno.DirEntry[] = [];
    try {
      for await (const e of Deno.readDir(dir)) entries.push(e);
    } catch (err) {
      throw usageError(
        `cannot read ${dir} (${
          err instanceof Error ? err.message : err
        }); devc-sbx must read every folder inside the sandbox folder to find its repos`,
      );
    }
    const byName = new Map(entries.map((e) => [e.name, e]));
    const dotGit = byName.get('.git');
    if (dotGit === undefined) {
      const head = byName.get('HEAD');
      const config = byName.get('config');
      const objects = byName.get('objects');
      if (head?.isFile && config?.isFile && objects?.isDirectory) {
        found.push({ dir, kind: 'bare' });
        continue;
      }
    } else {
      found.push({
        dir,
        kind: dotGit.isSymlink
          ? 'dotgit-link'
          : dotGit.isDirectory
          ? 'dotgit-dir'
          : 'dotgit-file',
      });
    }
    const subdirs = entries
      .filter((e) => e.isDirectory && !e.isSymlink && e.name !== '.git')
      .map((e) => `${dir === '/' ? '' : dir}/${e.name}`)
      .sort()
      .reverse();
    stack.push(...subdirs);
  }
  return found.sort((a, b) => a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0);
}

/** A `.git` file's pointer: the text after `gitdir: ` on its first line, or null. */
export async function readGitdirPointer(
  dotGit: string,
): Promise<string | null> {
  const line = await firstLine(dotGit);
  return line?.startsWith('gitdir: ') ? line.slice('gitdir: '.length) : null;
}

/** Where a `.git` file points, resolved to a real path; null when it does not resolve. */
export async function resolveGitFile(dir: string): Promise<string | null> {
  const raw = await readGitdirPointer(`${dir}/.git`);
  return raw === null ? null : await realOrNull(resolvePosix(dir, raw));
}

/** A checkout in the folder. Every path is a real path. */
export type Checkout =
  | { kind: 'primary'; path: string; gitDir: string }
  | {
    kind: 'worktree';
    path: string;
    gitDir: string;
    commonDir: string;
    name: string;
  }
  /** A `.git` file pointing at a git dir of its own (a submodule, `--separate-git-dir`). */
  | { kind: 'linked'; path: string; gitDir: string }
  | { kind: 'bare'; path: string };

/**
 * Checks a linked worktree's pointers as `devc/web/git_repo.ts` does: `<dir>/.git` points at
 * `<C>/worktrees/<name>`, whose `gitdir` points back at `<dir>/.git` and whose `commondir`
 * resolves to `<C>`, a git dir. Returns the worktree, or null when `<dir>/.git` does not point
 * into a `worktrees/` dir at all. Throws (exit 2) on pointers that do not agree.
 */
async function resolveWorktreeCheckout(
  dir: string,
  gitDir: string,
): Promise<Checkout | null> {
  const m = /^(.+)\/worktrees\/([^/]+)$/.exec(gitDir);
  if (m === null) return null;
  const [, commonDir, name] = m;
  const refuse = (why: string): never => {
    throw usageError(
      `worktree ${dir}: ${why}. devc-sbx only mounts worktrees whose .git, gitdir and commondir point at each other; run "git worktree repair" in it, or move it out of the folder`,
    );
  };
  const back = await firstLine(`${gitDir}/gitdir`);
  if (!back) refuse(`${gitDir}/gitdir is missing`);
  const backPath = resolvePosix(gitDir, back!);
  const backDir = await realOrNull(dirnamePosix(backPath));
  if (
    backDir === null ||
    `${backDir}/${basenamePosix(backPath)}` !== `${dir}/.git`
  ) {
    refuse(`${gitDir}/gitdir does not point back at ${dir}/.git`);
  }
  const common = await firstLine(`${gitDir}/commondir`);
  if (!common) refuse(`${gitDir}/commondir is missing`);
  if (await realOrNull(resolvePosix(gitDir, common!)) !== commonDir) {
    refuse(`${gitDir}/commondir does not point at ${commonDir}`);
  }
  if (!(await isGitDir(commonDir))) refuse(`${commonDir} is not a git dir`);
  if ((await readOrNull(`${commonDir}/commondir`)) !== null) {
    refuse(`${commonDir} itself has a commondir`);
  }
  return { kind: 'worktree', path: dir, gitDir, commonDir, name };
}

/** Classifies one walk finding, refusing (exit 2) what cannot be protected. */
async function classify(f: GitFound): Promise<Checkout> {
  const dotGit = `${f.dir}/.git`;
  switch (f.kind) {
    case 'bare':
      return { kind: 'bare', path: f.dir };
    case 'dotgit-link':
      throw usageError(
        `${dotGit} is a symlink; devc-sbx cannot protect a repo whose .git is a link`,
      );
    case 'dotgit-dir': {
      if (!(await isGitDir(dotGit))) {
        throw usageError(
          `${dotGit} is not a git dir (no HEAD, config or objects)`,
        );
      }
      if ((await readOrNull(`${dotGit}/commondir`)) !== null) {
        throw usageError(
          `${dotGit} has a commondir file, so it borrows another repo's config; devc-sbx will not mount it`,
        );
      }
      return { kind: 'primary', path: f.dir, gitDir: dotGit };
    }
    case 'dotgit-file': {
      const gitDir = await resolveGitFile(f.dir);
      if (gitDir === null) {
        throw usageError(
          `${dotGit} has no gitdir: line, or points at a path that does not exist`,
        );
      }
      const wt = await resolveWorktreeCheckout(f.dir, gitDir);
      if (wt !== null) return wt;
      if (!(await isGitDir(gitDir))) {
        throw usageError(
          `${dotGit} points at ${gitDir}, which is not a git dir`,
        );
      }
      if ((await readOrNull(`${gitDir}/commondir`)) !== null) {
        throw usageError(
          `${dotGit} points at ${gitDir}, which has a commondir file; devc-sbx will not mount it`,
        );
      }
      return { kind: 'linked', path: f.dir, gitDir };
    }
  }
}

/**
 * Refuses a folder devc-sbx must never mount: `/`, `$HOME`, or one holding (or inside)
 * devc-sbx's own config or state.
 */
export function assertFolderAllowed(folder: string, home: string): void {
  assertNotRootOrHome(folder, home);
  for (const own of [configDir(home), cacheRoot(home)]) {
    if (isWithin(folder, own) || isWithin(own, folder)) {
      throw usageError(
        `refusing to mount ${folder}: it overlaps ${own}, which holds devc-sbx's own config and credentials`,
      );
    }
  }
}

/** Refuses `/` and `$HOME` (exit 2). */
function assertNotRootOrHome(folder: string, home: string): void {
  if (folder === '/') {
    throw usageError('refusing to mount / (the whole disk)');
  }
  if (folder === home) {
    throw usageError(
      `refusing to mount your home folder ${home}; mount a project folder inside it`,
    );
  }
}

/** Characters a path in a mount spec cannot hold. */
function badPathChar(path: string): string | null {
  if (path.includes(',')) return 'a comma';
  if (path.includes('"')) return 'a double quote';
  // deno-lint-ignore no-control-regex
  if (/[\x00-\x1f]/.test(path)) return 'a control character';
  return null;
}

/**
 * Where host paths are in the sandbox: at their own path (`host`, `workspace.target: "host"`), or the
 * folder at `target` and everything inside it at `<target>/<path relative to the folder>`.
 */
export type PathLayout =
  | { mode: 'host' }
  | { mode: 'target'; folder: string; target: string };

/**
 * A host path's path in the sandbox. Under a target, the folder is the target and a path strictly
 * inside it `<target>/<rel>` (devc-core's `relativeUnderPosix`). devc-core's `defaultTarget` is
 * not used: it always roots at `/workspaces` and maps the root itself to `/workspaces/<basename>`.
 * Throws on a path outside the folder: a bug, never user input (planning refuses those first).
 */
export function containerPathFor(layout: PathLayout, hostPath: string): string {
  if (layout.mode === 'host') return hostPath;
  if (hostPath === layout.folder) return layout.target;
  const rel = relativeUnderPosix(layout.folder, hostPath);
  if (rel === null) {
    throw new Error(`${hostPath} is not inside ${layout.folder}`);
  }
  return `${layout.target}/${rel}`;
}

/** The folder's contents and the mounts that sandbox it. */
export interface FolderPlan {
  folder: string;
  /** Where host paths are in the sandbox. */
  layout: PathLayout;
  /** The folder's path in the sandbox. */
  workspaceFolder: string;
  /** The folder is itself a repo or worktree. (The folder is mounted read-write either way.) */
  folderIsCheckout: boolean;
  checkouts: Checkout[];
  /** Git dirs whose `config`/`hooks` are frozen, real paths. */
  frozenGitDirs: string[];
  /** Git dirs outside the folder (host paths), mounted beside it. */
  outsideGitDirs: string[];
  /** `hooks` dirs to create empty on the host before `up` (a bind source must exist). */
  hooksToCreate: string[];
  workspaceMount: string;
  mounts: string[];
}

function assertMountable(path: string): void {
  const why = badPathChar(path);
  if (why !== null) {
    throw usageError(`refusing ${path}: a path with ${why} cannot be mounted`);
  }
}

/** True when a pointer file's value is an absolute path. */
function isAbsolutePointer(value: string): boolean {
  return value.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(value);
}

/**
 * With a target, refuses a checkout in the folder whose link files hold an absolute path:
 * it names a host path that does not exist in the sandbox. Read from files only.
 */
async function assertRelativePointers(
  c: Checkout,
  target: string,
  forMount: boolean,
): Promise<void> {
  if (c.kind !== 'worktree' && c.kind !== 'linked') return;
  const files: Array<[string, string | null]> = [
    [`${c.path}/.git`, await readGitdirPointer(`${c.path}/.git`)],
  ];
  if (c.kind === 'worktree') {
    for (const f of ['gitdir', 'commondir']) {
      files.push([`${c.gitDir}/${f}`, await firstLine(`${c.gitDir}/${f}`)]);
    }
  }
  for (const [file, value] of files) {
    if (value === null || !isAbsolutePointer(value)) continue;
    throw usageError(
      `${
        c.kind === 'worktree' ? 'the worktree' : 'the checkout'
      } ${c.path}: ${file} holds an absolute path (${value}), which does not exist in the sandbox at ${
        forMount ? 'the mount target' : 'workspace.target'
      } ${target}. ${
        c.kind === 'worktree'
          ? `Run "git worktree repair --relative-paths" in ${c.path} (git 2.48+)`
          : 'Make its gitdir: line relative'
      }, or ${
        forMount
          ? 'mount the source at its own path (target = source)'
          : 'set "workspace": { "target": "host" } to mount the folder at its own path'
      }`,
    );
  }
}

/**
 * The layout for `folder`: with a target, the folder is the root. A git dir outside it (a
 * worktree's main repo, a submodule's git dir) has no place under the target, so it is refused
 * rather than mounted elsewhere. Refusals are exit 2.
 */
function chooseLayout(
  folder: string,
  outside: Array<{ gitDir: string; usedBy: string }>,
  target: string | undefined,
  forMount: boolean,
): PathLayout {
  if (target === undefined) return { mode: 'host' };
  const o = outside[0];
  if (o !== undefined) {
    throw usageError(
      forMount
        ? `${o.gitDir} (used by ${o.usedBy}) is outside ${folder}; with the mount target ${target} only the source is mounted, at ${target}, so it has no place in the sandbox. Mount a folder that holds both, or mount the source at its own path (target = source)`
        : `${o.gitDir} (used by ${o.usedBy}) is outside ${folder}; with workspace.target ${target} only the folder is mounted, at ${target}, so it has no place in the sandbox. Run "${PROG} up" in a folder that holds both, or set "workspace": { "target": "host" } to mount the folder at its own path`,
    );
  }
  return { mode: 'target', folder, target };
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Discovers `folder` (a real path) and builds its mount set. `forMount`: the folder is a bind
 * source in the user devcontainer file, not the workspace folder; only `/` and the home folder are
 * refused for it (the guards already checked it against devc-sbx's own dirs, and allow folders such
 * as `~/.config/devc-sbx/claude`), and the messages name the mount target, not `workspace.target`. Under `host` (the default)
 * everything is mounted at its own path, so absolute `gitdir:` pointers keep working; with a
 * `target` the folder is mounted there and everything in it at `<target>/<rel>`, so only
 * relative pointers do.
 * Refusals are exit 2 and name the path.
 */
export async function planFolder(
  folder: string,
  opts: {
    home: string;
    maxRepos?: number;
    target?: string;
    forMount?: boolean;
  },
): Promise<FolderPlan> {
  const forMount = opts.forMount ?? false;
  if (forMount) assertNotRootOrHome(folder, opts.home);
  else assertFolderAllowed(folder, opts.home);
  const bad = badPathChar(folder);
  if (bad !== null) {
    throw usageError(
      `refusing ${folder}: a path with ${bad} cannot be mounted`,
    );
  }
  const found = await walkGit(folder);
  const max = opts.maxRepos ?? DEFAULT_MAX_REPOS;
  if (found.length > max) {
    throw usageError(
      `${folder} holds ${found.length} git repos (more than ${max}); mount a smaller folder or raise workspace.maxRepos in config.jsonc`,
    );
  }
  const checkouts: Checkout[] = [];
  for (const f of found) checkouts.push(await classify(f));

  // The whole folder is read-write (bind mode's top level too, so agents can add worktrees and
  // repos beside the others); what is frozen is every git dir found here.
  const folderIsCheckout = checkouts.some((c) =>
    c.kind !== 'bare' && c.path === folder
  );

  // Git dirs to freeze. A primary's `.git` is frozen with its repo (gitProtectMounts); every other
  // git dir is mounted at its own path (a mountpoint cannot be renamed away) and frozen.
  const primaryGitDirs = new Set<string>();
  const standalone = new Set<string>();
  for (const c of checkouts) {
    if (c.kind === 'primary') primaryGitDirs.add(c.gitDir);
  }
  for (const c of checkouts) {
    if (c.kind === 'worktree' && !primaryGitDirs.has(c.commonDir)) {
      standalone.add(c.commonDir);
    }
    if (c.kind === 'linked') standalone.add(c.gitDir);
  }
  // Every bare repo: the whole folder is writable, so each is frozen (and becomes a mountpoint).
  for (const c of checkouts) {
    if (c.kind === 'bare') standalone.add(c.path);
  }
  const frozenGitDirs = [...primaryGitDirs, ...standalone].sort();
  const outsideGitDirs = frozenGitDirs.filter((g) => !isWithin(folder, g));
  for (const g of outsideGitDirs) assertFolderAllowed(g, opts.home);

  const usedBy = (g: string) =>
    checkouts.find((c) =>
      (c.kind === 'worktree' && c.commonDir === g) ||
      (c.kind === 'linked' && c.gitDir === g)
    )?.path ?? folder;
  const layout = chooseLayout(
    folder,
    outsideGitDirs.map((g) => ({ gitDir: g, usedBy: usedBy(g) })),
    opts.target,
    forMount,
  );
  if (layout.mode === 'target') {
    for (const c of checkouts) {
      await assertRelativePointers(c, layout.target, forMount);
    }
  }
  const at = (p: string) => containerPathFor(layout, p);

  const mounts: string[] = [];
  const hooksToCreate: string[] = [];
  // Every source is `bind`'s path or derived from one under it, so `bind` checks them all.
  const add = (...specs: string[]) => mounts.push(...specs);
  const bind = (path: string, ro: boolean): string => {
    assertMountable(path);
    return `type=bind,source=${path},target=${at(path)}${
      ro ? ',readonly' : ''
    }`;
  };
  for (const c of checkouts) {
    if (c.kind === 'bare') continue;
    if (c.path !== folder) add(bind(c.path, false));
    if (c.kind === 'primary') {
      add(...gitProtectMounts({ source: c.path, target: at(c.path) }, ''));
    } else {
      // The `.git` file itself: the pointer host git follows.
      add(bind(`${c.path}/.git`, true));
    }
  }
  for (const g of frozenGitDirs) {
    if (!primaryGitDirs.has(g)) {
      add(bind(g, false));
      add(...gitDirProtectMounts({ source: g, target: at(g) }, ''));
    }
    if (await exists(`${g}/config.worktree`)) {
      add(bind(`${g}/config.worktree`, true));
    }
    if (!(await exists(`${g}/hooks`))) hooksToCreate.push(`${g}/hooks`);
    // Every worktree's pointers, including worktrees outside the folder: host git follows them
    // from those worktrees too.
    for (const name of await worktreeNames(g)) {
      for (const file of ['gitdir', 'commondir', 'config.worktree']) {
        const p = `${g}/worktrees/${name}/${file}`;
        if (await exists(p)) add(bind(p, true));
      }
    }
  }

  // Read-write whether or not the folder is itself a repo (workspace-modes: bind mode).
  const workspaceMount = bind(folder, false);
  assertDistinctTargets([workspaceMount, ...mounts]);
  return {
    folder,
    layout,
    workspaceFolder: at(folder),
    folderIsCheckout,
    checkouts,
    frozenGitDirs,
    outsideGitDirs,
    hooksToCreate,
    workspaceMount,
    mounts,
  };
}

/** Refuses (exit 2) two bind mounts with one target and different sources. */
export function assertDistinctTargets(specs: string[]): void {
  const byTarget = new Map<string, string>();
  for (const spec of specs) {
    const source = /(?:^|,)source=([^,]*)/.exec(spec)?.[1];
    const target = /(?:^|,)target=([^,]*)/.exec(spec)?.[1];
    if (source === undefined || target === undefined) continue;
    const other = byTarget.get(target);
    if (other !== undefined && other !== source) {
      throw usageError(
        `two mounts map to ${target} in the sandbox: ${other} and ${source}`,
      );
    }
    byTarget.set(target, source);
  }
}

/** The names under `<gitDir>/worktrees/` that are directories, sorted. */
export async function worktreeNames(gitDir: string): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const e of Deno.readDir(`${gitDir}/worktrees`)) {
      if (e.isDirectory && !e.isSymlink) names.push(e.name);
    }
  } catch {
    return [];
  }
  return names.sort();
}

/** Creates the missing `hooks` dirs (empty) so they can be bind-mounted read-only. */
export async function createHooksDirs(plan: FolderPlan): Promise<void> {
  for (const dir of plan.hooksToCreate) {
    await Deno.mkdir(dir, { recursive: true });
  }
}
