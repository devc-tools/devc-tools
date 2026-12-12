// A sandbox is a name: `devc-sbx-<name>-…` resources, `~/.cache/devc-sbx/<name>/` state and the
// Herdr machine `devc-sbx-<name>`. Its identity (mode, home and the home's mount/ folder) is the
// record `sandbox.json`, written once when the sandbox is created.

import { PROG } from './prog.ts';
import { basename } from '@std/path';
import { isNotFound } from '@devc-tools/core/errors.ts';
import { EXIT, SandboxError, usageError } from './errors.ts';
import { isWithin } from './folder.ts';
import { cacheRoot, statePaths } from './paths.ts';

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

/** The name a home's sandbox gets from the home's basename; exit 2 when nothing usable is left. */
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

/** The home's `workspace.mode` when the sandbox was created; fixed then. */
export type SandboxMode = 'host' | 'volume';

export interface SandboxRecord {
  name: string;
  mode: SandboxMode;
  /**
   * The sandbox home it was made from (real path, `home.ts`). Its config is the global one with
   * the home's layered over it.
   */
  home: string;
  /** The home's `mount/` (real path) at creation: mounted in both modes. */
  folder: string;
}

/** Exit 2: a record from before every sandbox came from a home; only `rm` handles it. */
export class OlderRecordError extends SandboxError {
  constructor(name: string) {
    super(
      `sandbox "${name}" was made by an older devc-sbx; "${PROG} rm ${name}" removes it`,
      EXIT.usage,
    );
  }
}

/** The damaged-state refusal (exit 1). */
export function damagedStateError(): SandboxError {
  return new SandboxError(
    `the sandbox's state is missing or damaged; run "${PROG} build"`,
  );
}

/**
 * A record read from `sandbox.json`; `'older'` for one made before every sandbox came from a home
 * (no `home`, or mode `bind`); null when it is not a valid one for `name`.
 */
function parseRecord(
  text: string,
  name: string,
): SandboxRecord | 'older' | null {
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
  if (r.mode === 'bind' || (r.mode === 'volume' && r.home === undefined)) {
    return 'older';
  }
  if (r.mode !== 'host' && r.mode !== 'volume') return null;
  const abs = (v: unknown): v is string =>
    typeof v === 'string' && v.startsWith('/');
  if (!abs(r.home) || !abs(r.folder)) return null;
  return { name, mode: r.mode, home: r.home, folder: r.folder };
}

/**
 * null when there is no `sandbox.json`; a damaged one is exit 1; an older one
 * {@link OlderRecordError}.
 */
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
  if (record === 'older') throw new OlderRecordError(name);
  return record;
}

/** Writes the record (0644), creating the state directory. */
export async function writeSandboxRecord(
  home: string,
  record: SandboxRecord,
): Promise<void> {
  const paths = statePaths(home, record.name);
  await Deno.mkdir(paths.dir, { recursive: true });
  const body: SandboxRecord = {
    name: record.name,
    mode: record.mode,
    home: record.home,
    folder: record.folder,
  };
  await Deno.writeTextFile(paths.record, JSON.stringify(body) + '\n', {
    mode: 0o644,
  });
  await Deno.chmod(paths.record, 0o644);
}

/** Every directory under cacheRoot with a readable record, sorted by name; others skipped. */
export async function listSandboxes(home: string): Promise<SandboxRecord[]> {
  return (await listSandboxEntries(home)).filter((e): e is SandboxRecord =>
    !('older' in e)
  );
}

/**
 * {@link listSandboxes}, and the names of older records ({@link OlderRecordError}), sorted by
 * name. Damaged records are skipped.
 */
export async function listSandboxEntries(
  home: string,
): Promise<(SandboxRecord | { name: string; older: true })[]> {
  const out: (SandboxRecord | { name: string; older: true })[] = [];
  try {
    for await (const e of Deno.readDir(cacheRoot(home))) {
      if (!e.isDirectory || !isValidName(e.name)) continue;
      try {
        const r = await readSandboxRecord(home, e.name);
        if (r !== null) out.push(r);
      } catch (err) {
        if (err instanceof OlderRecordError) {
          out.push({ name: e.name, older: true });
        } /* damaged: skipped */
      }
    }
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  return out.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** No NAME given and no sandbox comes from a home holding the current folder. */
export const NO_SANDBOX_HERE =
  `no sandbox for the current folder (it is not in a sandbox home, or that home's sandbox is not created yet); name one ("${PROG} ls" lists them)`;

/** `a`, `a and b`, `a, b and c`. */
function andList(items: string[]): string {
  return items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * `arg` as given; else the sandbox whose home holds `cwd` (real path; the deepest home wins). Two
 * sandboxes from that home: exit 2; none: exit 2 ({@link NO_SANDBOX_HERE}).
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
    if (isWithin(r.home, here)) {
      holding.push({ name: r.name, depth: r.home.length });
    }
  }
  if (holding.length === 0) throw usageError(NO_SANDBOX_HERE);
  const deepest = Math.max(...holding.map((r) => r.depth));
  const at = holding.filter((r) => r.depth === deepest);
  if (at.length > 1) {
    throw usageError(
      `the current folder is in the sandboxes ${
        andList(at.map((r) => r.name))
      }; name one (${PROG} ls lists them)`,
    );
  }
  return at[0].name;
}
