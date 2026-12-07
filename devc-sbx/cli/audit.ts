// The git metadata audit: a snapshot of every repo's config, hooks, `info/` files and pointers
// under the folder, and every checkout's `.gitmodules` and index gitlinks, taken at `up` before
// the sandbox starts and compared at `down` (or `devc-sbx audit`, safe any time). It is what
// catches a change the freezes did not stop — a `git init` or `git worktree add` in the folder, a
// commondir planted in a `.git`, a submodule planted for host `git status` to walk into, a
// read-only mount that vanished. Built by reading files only.

import { resolvePosix } from '@devc-tools/core/posix.ts';
import { isNotFound } from '@devc-tools/core/errors.ts';
import {
  isWithin,
  readGitdirPointer,
  readOrNull,
  resolveGitFile,
  walkGit,
  worktreeNames,
} from './folder.ts';
import { SandboxError } from './errors.ts';

export interface AuditEntry {
  path: string;
  kind: 'gitdir' | 'gitfile';
  config: string | null;
  configWorktree: string | null;
  hooks: Record<string, string>;
  gitdirPointer: string | null;
  commondir: string | null;
  worktrees: Record<string, { gitdir: string; commondir: string }>;
  /**
   * `kind: 'gitdir'` only (snapshot version 2): every file under `<git dir>/info/`, keyed by its
   * path relative to `info/`: its sha256, `link:<target>` for a symlink (never followed), or
   * `other` for anything that is neither. Absent in a version 1 snapshot.
   */
  info?: Record<string, string>;
}

/** One non-bare checkout's submodule metadata (snapshot version 2). */
export interface CheckoutEntry {
  /** sha256 of `<checkout>/.gitmodules`, or null when there is none. */
  gitmodules: string | null;
  /**
   * Sorted paths of the index's gitlinks (mode 160000), read from the index file; `["<unreadable>"]`
   * when the index does not parse.
   */
  gitlinks: string[];
}

export interface AuditSnapshot {
  version: 1 | 2;
  folder: string;
  taken: string;
  entries: AuditEntry[];
  /** By checkout path. Absent in a version 1 snapshot. */
  checkouts?: Record<string, CheckoutEntry>;
}

export const SNAPSHOT_VERSION = 2;
/** The gitlinks value of an index that does not parse. */
export const UNREADABLE_INDEX = '<unreadable>';

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function fileHash(path: string): Promise<string | null> {
  try {
    const info = await Deno.lstat(path);
    if (info.isSymlink) {
      return await sha256(
        new TextEncoder().encode(`symlink:${await Deno.readLink(path)}`),
      );
    }
    if (info.isDirectory) {
      return await sha256(new TextEncoder().encode('directory'));
    }
    if (!info.isFile) {
      // A FIFO or device: never read (a FIFO would block the audit).
      return await sha256(new TextEncoder().encode('other'));
    }
    return await sha256(await Deno.readFile(path));
  } catch (err) {
    if (isNotFound(err) || err instanceof Deno.errors.NotADirectory) {
      return null;
    }
    throw err;
  }
}

async function hooksOf(gitDir: string): Promise<Record<string, string>> {
  const hooks: Record<string, string> = {};
  const names: string[] = [];
  try {
    for await (const e of Deno.readDir(`${gitDir}/hooks`)) names.push(e.name);
  } catch {
    return hooks;
  }
  for (const name of names.sort()) {
    const h = await fileHash(`${gitDir}/hooks/${name}`);
    if (h !== null) hooks[name] = h;
  }
  return hooks;
}

/** Every entry under `<gitDir>/info/`, recursively, links not followed (see `AuditEntry.info`). */
async function infoOf(gitDir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string, rel: string) => {
    const entries: Deno.DirEntry[] = [];
    try {
      for await (const e of Deno.readDir(dir)) entries.push(e);
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
      const p = `${dir}/${e.name}`;
      const r = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isSymlink) {
        try {
          out[r] = `link:${await Deno.readLink(p)}`;
        } catch {
          out[r] = 'link:';
        }
      } else if (e.isDirectory) {
        await walk(p, r);
      } else {
        const h = await fileHash(p);
        if (h !== null) out[r] = e.isFile ? h : 'other';
      }
    }
  };
  await walk(`${gitDir}/info`, '');
  return out;
}

/** The hash size of a repo's objects: 32 when its config says `objectformat = sha256`. */
async function hashSize(commonDir: string): Promise<number> {
  const config = await readOrNull(`${commonDir}/config`);
  return config !== null && /^\s*objectformat\s*=\s*sha256\s*$/im.test(config)
    ? 32
    : 20;
}

/**
 * The paths of the gitlinks (mode 160000) in a git index file, parsed from its bytes (versions
 * 2-4), sorted; `[UNREADABLE_INDEX]` when it does not parse. Never throws.
 */
export function indexGitlinks(bytes: Uint8Array, hashLen = 20): string[] {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sig = new TextDecoder().decode(bytes.subarray(0, 4));
    const version = view.getUint32(4);
    if (sig !== 'DIRC' || version < 2 || version > 4) {
      return [UNREADABLE_INDEX];
    }
    const count = view.getUint32(8);
    const decoder = new TextDecoder();
    const links: string[] = [];
    let pos = 12;
    let prev: Uint8Array = new Uint8Array(0);
    for (let i = 0; i < count; i++) {
      const start = pos;
      const mode = view.getUint32(start + 24);
      const flagsAt = start + 40 + hashLen;
      const flags = view.getUint16(flagsAt);
      let p = flagsAt + 2;
      if (flags & 0x4000) {
        if (version < 3) return [UNREADABLE_INDEX];
        p += 2;
      }
      let name: Uint8Array;
      if (version === 4) {
        // Varint: bytes to drop from the end of the previous name, then the NUL-terminated rest.
        let c = bytes[p++];
        let strip = c & 0x7f;
        while (c & 0x80) {
          c = bytes[p++];
          strip = ((strip + 1) << 7) | (c & 0x7f);
        }
        if (strip > prev.length) return [UNREADABLE_INDEX];
        const end = bytes.indexOf(0, p);
        if (end < 0) return [UNREADABLE_INDEX];
        const rest = bytes.subarray(p, end);
        name = new Uint8Array(prev.length - strip + rest.length);
        name.set(prev.subarray(0, prev.length - strip));
        name.set(rest, prev.length - strip);
        pos = end + 1;
      } else {
        const end = bytes.indexOf(0, p);
        if (end < 0) return [UNREADABLE_INDEX];
        name = bytes.subarray(p, end);
        // Padded with 1-8 NULs to a multiple of 8 from the entry's start.
        pos = start + ((p - start + name.length + 8) & ~7);
      }
      if (pos > bytes.length) return [UNREADABLE_INDEX];
      prev = name;
      if ((mode & 0o170000) === 0o160000) links.push(decoder.decode(name));
    }
    return links.sort();
  } catch {
    return [UNREADABLE_INDEX];
  }
}

/** A checkout's `.gitmodules` hash and its index's gitlinks. Files only; never throws. */
async function checkoutEntry(
  dir: string,
  gitDir: string | null,
): Promise<CheckoutEntry> {
  const gitmodules = await fileHash(`${dir}/.gitmodules`).catch(() => null);
  if (gitDir === null) return { gitmodules, gitlinks: [] };
  const index = `${gitDir}/index`;
  let bytes: Uint8Array;
  try {
    const info = await Deno.lstat(index);
    if (!info.isFile) return { gitmodules, gitlinks: [UNREADABLE_INDEX] };
    bytes = await Deno.readFile(index);
  } catch (err) {
    if (isNotFound(err)) return { gitmodules, gitlinks: [] };
    return { gitmodules, gitlinks: [UNREADABLE_INDEX] };
  }
  const common = (await readOrNull(`${gitDir}/commondir`))?.split('\n')[0]
    .trim();
  const commonDir = common ? resolvePosix(gitDir, common) : gitDir;
  return {
    gitmodules,
    gitlinks: indexGitlinks(bytes, await hashSize(commonDir)),
  };
}

function trimmed(text: string | null): string | null {
  return text === null ? null : text.trim();
}

async function gitDirEntry(path: string): Promise<AuditEntry> {
  const worktrees: AuditEntry['worktrees'] = {};
  for (const name of await worktreeNames(path)) {
    worktrees[name] = {
      gitdir: trimmed(await readOrNull(`${path}/worktrees/${name}/gitdir`)) ??
        '',
      commondir:
        trimmed(await readOrNull(`${path}/worktrees/${name}/commondir`)) ??
          '',
    };
  }
  return {
    path,
    kind: 'gitdir',
    config: await fileHash(`${path}/config`),
    configWorktree: await fileHash(`${path}/config.worktree`),
    hooks: await hooksOf(path),
    gitdirPointer: null,
    commondir: trimmed(await readOrNull(`${path}/commondir`)),
    worktrees,
    info: await infoOf(path),
  };
}

async function gitFileEntry(dir: string, link: boolean): Promise<AuditEntry> {
  const dotGit = `${dir}/.git`;
  let pointer: string | null;
  if (link) {
    try {
      pointer = `symlink:${await Deno.readLink(dotGit)}`;
    } catch {
      pointer = null;
    }
  } else {
    pointer = trimmed(await readOrNull(dotGit));
  }
  return {
    path: dotGit,
    kind: 'gitfile',
    config: null,
    configWorktree: null,
    hooks: {},
    gitdirPointer: pointer,
    commondir: null,
    worktrees: {},
  };
}

/**
 * The git dir a `.git` file's pointer leads to — for a worktree, its common dir (the worktree's
 * own dir is covered by the common dir's `worktrees` entry); never throws.
 */
async function pointedGitDir(dir: string): Promise<string | null> {
  const raw = await readGitdirPointer(`${dir}/.git`);
  if (raw === null) return null;
  try {
    const g = await Deno.realPath(resolvePosix(dir, raw));
    const common = (await readOrNull(`${g}/commondir`))?.split('\n')[0].trim();
    return common ? await Deno.realPath(resolvePosix(g, common)) : g;
  } catch {
    return null; // a dangling pointer: the gitfile entry records it
  }
}

/**
 * The folder's git metadata now: every `.git` and bare repo the walk finds, plus every git dir a
 * `.git` file points at that the walk does not reach (outside the folder, or inside a `.git`).
 */
export async function takeSnapshot(
  folder: string,
  now: Date = new Date(),
): Promise<AuditSnapshot> {
  const entries = new Map<string, AuditEntry>();
  const gitDirs = new Set<string>();
  const checkouts: Record<string, CheckoutEntry> = {};
  for (const f of await walkGit(folder)) {
    if (f.kind === 'dotgit-dir') {
      checkouts[f.dir] = await checkoutEntry(f.dir, `${f.dir}/.git`);
    } else if (f.kind === 'dotgit-file') {
      checkouts[f.dir] = await checkoutEntry(
        f.dir,
        await resolveGitFile(f.dir).catch(() => null),
      );
    } else if (f.kind === 'dotgit-link') {
      // Not followed: the `.git` link itself is recorded below, and `up` refuses it.
      checkouts[f.dir] = await checkoutEntry(f.dir, null);
    }
    if (f.kind === 'dotgit-dir') gitDirs.add(`${f.dir}/.git`);
    else if (f.kind === 'bare') gitDirs.add(f.dir);
    else {
      const e = await gitFileEntry(f.dir, f.kind === 'dotgit-link');
      entries.set(e.path, e);
      if (f.kind === 'dotgit-file') {
        // Walked .git dirs are already in; this adds those the walk cannot reach.
        const g = await pointedGitDir(f.dir);
        if (g !== null && (!isWithin(folder, g) || g.includes('/.git/'))) {
          gitDirs.add(g);
        }
      }
    }
  }
  for (const g of gitDirs) entries.set(g, await gitDirEntry(g));
  return {
    version: SNAPSHOT_VERSION,
    folder,
    taken: now.toISOString(),
    entries: [...entries.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0
    ),
    checkouts,
  };
}

/**
 * One line per difference between `before` and `after`. Empty when nothing changed. A field
 * `before` lacks (a version 1 snapshot) is not compared. A new or removed `.git` is one finding;
 * its `info/` files, `.gitmodules` and gitlinks are not listed beside it.
 */
export function compareSnapshots(
  before: AuditSnapshot,
  after: AuditSnapshot,
): string[] {
  const findings: string[] = [];
  const old = new Map(before.entries.map((e) => [e.path, e]));
  const now = new Map(after.entries.map((e) => [e.path, e]));
  const paths = [...new Set([...old.keys(), ...now.keys()])].sort();
  for (const path of paths) {
    const a = old.get(path);
    const b = now.get(path);
    if (a === undefined) {
      findings.push(`new .git: ${path}`);
      continue;
    }
    if (b === undefined) {
      findings.push(`removed .git: ${path}`);
      continue;
    }
    if (a.config !== b.config || a.configWorktree !== b.configWorktree) {
      findings.push(`changed config: ${path}`);
    }
    const hookNames = [
      ...new Set([...Object.keys(a.hooks), ...Object.keys(b.hooks)]),
    ].sort();
    for (const name of hookNames) {
      if (!(name in a.hooks)) findings.push(`new hook ${name}: ${path}`);
      else if (!(name in b.hooks)) {
        findings.push(`removed hook ${name}: ${path}`);
      } else if (a.hooks[name] !== b.hooks[name]) {
        findings.push(`changed hook ${name}: ${path}`);
      }
    }
    if (
      a.kind !== b.kind || a.gitdirPointer !== b.gitdirPointer ||
      a.commondir !== b.commondir ||
      JSON.stringify(sortedKeys(a.worktrees)) !==
        JSON.stringify(sortedKeys(b.worktrees))
    ) {
      findings.push(`changed pointer: ${path}`);
    }
    if (a.info !== undefined) {
      const bi = b.info ?? {};
      for (
        const rel of [...new Set([...Object.keys(a.info), ...Object.keys(bi)])]
          .sort()
      ) {
        if (!(rel in a.info)) findings.push(`new info/${rel}: ${path}`);
        else if (!(rel in bi)) findings.push(`removed info/${rel}: ${path}`);
        else if (a.info[rel] !== bi[rel]) {
          findings.push(`changed info/${rel}: ${path}`);
        }
      }
    }
  }
  if (before.checkouts !== undefined) {
    const after_ = after.checkouts ?? {};
    for (const dir of Object.keys(before.checkouts).sort()) {
      const a = before.checkouts[dir];
      const b = after_[dir];
      if (b === undefined) continue; // the removed .git is the finding
      if (a.gitmodules !== b.gitmodules) {
        findings.push(
          `${
            a.gitmodules === null
              ? 'new'
              : b.gitmodules === null
              ? 'removed'
              : 'changed'
          } .gitmodules: ${dir}`,
        );
      }
      for (const l of b.gitlinks) {
        if (!a.gitlinks.includes(l)) findings.push(`new gitlink ${l}: ${dir}`);
      }
      for (const l of a.gitlinks) {
        if (!b.gitlinks.includes(l)) {
          findings.push(`removed gitlink ${l}: ${dir}`);
        }
      }
    }
  }
  return findings;
}

function sortedKeys<T>(o: Record<string, T>): [string, T][] {
  return Object.entries(o).sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0);
}

/** The stored snapshot, or null when there is none. Throws on a file that is not one. */
export async function readSnapshot(
  path: string,
): Promise<AuditSnapshot | null> {
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
  try {
    const snap = JSON.parse(text);
    if (
      (snap?.version !== 1 && snap?.version !== 2) ||
      !Array.isArray(snap.entries)
    ) {
      throw new Error();
    }
    return snap as AuditSnapshot;
  } catch {
    throw new SandboxError(
      `${path} is not a git audit snapshot; remove it and run "devc-sbx audit --accept"`,
    );
  }
}

export async function writeSnapshot(
  path: string,
  snap: AuditSnapshot,
): Promise<void> {
  await Deno.writeTextFile(path, JSON.stringify(snap, null, 2) + '\n');
}

/** The audit's printed lines: one per finding, then a total. */
export function auditReport(
  findings: string[],
  snap: AuditSnapshot,
): string[] {
  if (findings.length === 0) {
    return [`git metadata unchanged since ${snap.taken}`];
  }
  return [
    ...findings,
    `${findings.length} change${
      findings.length === 1 ? '' : 's'
    } to git metadata since ${snap.taken}`,
  ];
}
