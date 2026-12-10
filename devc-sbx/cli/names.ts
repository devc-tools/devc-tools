// A sandbox is a name: `devc-sbx-<name>-…` resources, `~/.cache/devc-sbx/<name>/` state and the
// Herdr machine `devc-sbx-<name>`. Its identity (mode, and a bind sandbox's folder) is the record
// `sandbox.json`, written once when the sandbox is created.

import { basename } from '@std/path';
import { isNotFound } from '@devc-tools/core/errors.ts';
import { SandboxError, usageError } from './errors.ts';
import { isWithin } from './folder.ts';
import { cacheRoot, statePaths } from './paths.ts';

/** The volume sandbox `up` makes without PATH or --name. */
export const DEFAULT_NAME = 'default';
/** `devc-sbx-<name>` is the Herdr machine: herdr-core keeps at most 32 characters. */
export const NAME_MAX = 23;
/** A sandbox name. */
export const NAME_RE = /^[a-z0-9][a-z0-9.-]*$/;

/** Whether `name` is a valid sandbox name (no message). */
export function isValidName(name: string): boolean {
  return NAME_RE.test(name) && name.length <= NAME_MAX;
}

/** `name` if it is a valid sandbox name, else exit 2 naming `--name`. */
export function checkName(name: string): string {
  if (/[^a-z0-9.-]/.test(name)) {
    throw usageError(
      `--name: ${JSON.stringify(name)} may hold only a-z, 0-9, "." and "-"`,
    );
  }
  if (!NAME_RE.test(name)) {
    throw usageError(
      `--name: ${JSON.stringify(name)} must start with a letter or digit`,
    );
  }
  if (name.length > NAME_MAX) {
    throw usageError(
      `--name: ${JSON.stringify(name)} is longer than ${NAME_MAX} characters`,
    );
  }
  return name;
}

/** The name a bind sandbox gets from its folder's basename; exit 2 when nothing usable is left. */
export function nameFromFolder(folder: string): string {
  const base = basename(folder);
  const name = base
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, NAME_MAX);
  if (name === '') {
    throw usageError(
      `cannot name a sandbox after the folder ${
        JSON.stringify(base)
      }; pass --name NAME`,
    );
  }
  return name;
}

/** Fixed at creation. */
export type SandboxMode = 'bind' | 'volume';

export interface SandboxRecord {
  name: string;
  mode: SandboxMode;
  /** Bind only: the folder's real path. */
  folder?: string;
  /**
   * A sandbox made from a sandbox home: the home's real path (`home.ts`). Its config is the
   * global one with the home's layered over it; a bind one's `folder` is the home's
   * `workspace.source` as of creation.
   */
  home?: string;
}

/** The damaged-state refusal (exit 1). */
export function damagedStateError(): SandboxError {
  return new SandboxError(
    `the sandbox's state is missing or damaged; run "devc-sbx build"`,
  );
}

/** A record read from `sandbox.json`, or null when it is not a valid one for `name`. */
function parseRecord(text: string, name: string): SandboxRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (r.name !== name) return null;
  let from: { home?: string } = {};
  if (r.home !== undefined) {
    if (typeof r.home !== 'string' || !r.home.startsWith('/')) return null;
    from = { home: r.home };
  }
  if (r.mode === 'volume') return { name, mode: 'volume', ...from };
  if (
    r.mode === 'bind' && typeof r.folder === 'string' &&
    r.folder.startsWith('/')
  ) {
    return { name, mode: 'bind', folder: r.folder, ...from };
  }
  return null;
}

/** null when there is no `sandbox.json`; a damaged one is exit 1. */
export async function readSandboxRecord(
  home: string,
  name: string,
): Promise<SandboxRecord | null> {
  let text: string;
  try {
    text = await Deno.readTextFile(statePaths(home, name).record);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw damagedStateError();
  }
  const record = parseRecord(text, name);
  if (record === null) throw damagedStateError();
  return record;
}

/** Writes the record (0644), creating the state directory. */
export async function writeSandboxRecord(
  home: string,
  record: SandboxRecord,
): Promise<void> {
  const paths = statePaths(home, record.name);
  await Deno.mkdir(paths.dir, { recursive: true });
  const from = record.home === undefined ? {} : { home: record.home };
  const body: SandboxRecord = record.mode === 'bind'
    ? { name: record.name, mode: 'bind', folder: record.folder, ...from }
    : { name: record.name, mode: 'volume', ...from };
  await Deno.writeTextFile(paths.record, JSON.stringify(body) + '\n', {
    mode: 0o644,
  });
  await Deno.chmod(paths.record, 0o644);
}

/** Every directory under cacheRoot with a readable record, sorted by name; others skipped. */
export async function listSandboxes(home: string): Promise<SandboxRecord[]> {
  const records: SandboxRecord[] = [];
  try {
    for await (const e of Deno.readDir(cacheRoot(home))) {
      if (!e.isDirectory || !isValidName(e.name)) continue;
      try {
        const r = await readSandboxRecord(home, e.name);
        if (r !== null) records.push(r);
      } catch { /* damaged: skipped */ }
    }
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  return records.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** `a`, `a and b`, `a, b and c`. */
function andList(items: string[]): string {
  return items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * `arg` as given; else the sandbox whose bind folder or home holds `cwd` (real path; the deepest
 * such path wins); else DEFAULT_NAME. Two sandboxes at that same depth (two on one folder, or
 * two from one home): exit 2.
 */
export async function resolveName(
  home: string,
  cwd: string,
  arg?: string,
): Promise<string> {
  if (arg !== undefined) return arg;
  let here = cwd;
  try {
    here = await Deno.realPath(cwd);
  } catch { /* a cwd that is gone: compared as given */ }
  const holding: { name: string; depth: number }[] = [];
  for (const r of await listSandboxes(home)) {
    const paths = [
      r.mode === 'bind' ? r.folder : undefined,
      r.home,
    ].filter((p): p is string => p !== undefined && isWithin(p, here));
    if (paths.length > 0) {
      holding.push({
        name: r.name,
        depth: Math.max(...paths.map((p) => p.length)),
      });
    }
  }
  if (holding.length === 0) return DEFAULT_NAME;
  const deepest = Math.max(...holding.map((r) => r.depth));
  const at = holding.filter((r) => r.depth === deepest);
  if (at.length > 1) {
    throw usageError(
      `the current folder is in the sandboxes ${
        andList(at.map((r) => r.name))
      }; name one (devc-sbx ls lists them)`,
    );
  }
  return at[0].name;
}
