// The git metadata audit: a snapshot of every repo's config, hooks and pointers under the folder,
// taken at `up` before the sandbox starts and compared at `down` (or `devc-sandbox audit`). It is
// what catches a change the freezes did not stop — a `git init` or `git worktree add` inside a
// writable repo, a commondir planted in a `.git`, a read-only mount that vanished. Built by
// reading files only.

import { resolvePosix } from '@devc-tools/core/posix.ts';
import { isNotFound } from '@devc-tools/core/errors.ts';
import {
  isWithin,
  readGitdirPointer,
  readOrNull,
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
}

export interface AuditSnapshot {
  version: 1;
  folder: string;
  taken: string;
  entries: AuditEntry[];
}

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
  for (const f of await walkGit(folder)) {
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
    version: 1,
    folder,
    taken: now.toISOString(),
    entries: [...entries.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0
    ),
  };
}

/** One line per difference between `before` and `after`. Empty when nothing changed. */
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
    if (snap?.version !== 1 || !Array.isArray(snap.entries)) throw new Error();
    return snap as AuditSnapshot;
  } catch {
    throw new SandboxError(
      `${path} is not a git audit snapshot; remove it and run "devc-sandbox audit --accept"`,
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
