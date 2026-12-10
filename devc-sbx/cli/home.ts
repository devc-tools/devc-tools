// Sandbox homes: a folder holding `.devc-sbx/` (its config, layered over the global config, with
// `workspace.mode`) and `mount/` (mounted writable by every sandbox from it), made by
// `devc-sbx init`. Every sandbox comes from a home: `up` anywhere under one starts the sandbox
// made from it; the home is recorded in `sandbox.json`.
//
// Config is never read from anywhere a sandbox can write: a home inside a folder some sandbox
// mounts writable is refused ({@link assertHomeTrusted}), and no sandbox may mount a known home's
// `.devc-sbx/` ({@link assertFolderClearOfHomes}, and the user mounts' guard).

import {
  cacheRoot,
  configDir,
  HOME_CONFIG_DIR,
  homeConfigDir,
  statePaths,
} from './paths.ts';
import { usageError } from './errors.ts';
import { isWithin } from './folder.ts';
import { listSandboxes } from './names.ts';

/**
 * The sandbox home holding `start` (itself included): walking up from its real path, the first
 * folder holding `.devc-sbx` as a directory. null when there is none. A `.devc-sbx` that is a
 * link is exit 2. Reads only.
 */
export async function findSandboxHome(start: string): Promise<string | null> {
  let dir = start;
  try {
    dir = await Deno.realPath(start);
  } catch { /* gone: walked as given */ }
  while (true) {
    const candidate = `${dir === '/' ? '' : dir}/${HOME_CONFIG_DIR}`;
    let info: Deno.FileInfo | null = null;
    try {
      info = await Deno.lstat(candidate);
    } catch { /* none here */ }
    if (info !== null) {
      if (info.isSymlink) {
        throw usageError(
          `${candidate} is a link; a sandbox home's config dir must be a directory`,
        );
      }
      if (info.isDirectory) return dir;
    }
    if (dir === '/') return null;
    const up = dir.slice(0, dir.lastIndexOf('/')) || '/';
    dir = up;
  }
}

/** Refuses (exit 2) a home at `/` or the home folder, or overlapping devc-sbx's own dirs. */
export function assertHomeAllowed(sandboxHome: string, home: string): void {
  if (sandboxHome === '/' || sandboxHome === home) {
    throw usageError(
      `a sandbox home cannot be ${
        sandboxHome === '/' ? '/ (the whole disk)' : `your home folder ${home}`
      }; put it in a project folder`,
    );
  }
  for (const own of [configDir(home), cacheRoot(home)]) {
    if (isWithin(sandboxHome, own) || isWithin(own, sandboxHome)) {
      throw usageError(
        `refusing the sandbox home ${sandboxHome}: it overlaps ${own}, which holds devc-sbx's own config and credentials`,
      );
    }
  }
}

/** A folder some sandbox mounts writable: its home's `mount/`, or a writable user bind source. */
export interface MountedFolder {
  name: string;
  folder: string;
}

/**
 * Every folder a sandbox mounts writable, by the records (each home's `mount/`, in both modes)
 * and each sandbox's `workspace.json` (`userBinds`, the user file's writable bind sources at its
 * last `up`).
 */
export async function writableMounts(home: string): Promise<MountedFolder[]> {
  const out: MountedFolder[] = [];
  for (const r of await listSandboxes(home)) {
    out.push({ name: r.name, folder: r.folder });
    for (const b of await recordedUserBinds(home, r.name)) {
      out.push({ name: r.name, folder: b });
    }
  }
  return out;
}

/** `workspace.json`'s `userBinds` (absent or unreadable: none). */
async function recordedUserBinds(
  home: string,
  name: string,
): Promise<string[]> {
  try {
    const raw = JSON.parse(
      await Deno.readTextFile(statePaths(home, name).workspace),
    );
    return Array.isArray(raw?.userBinds)
      ? raw.userBinds.filter((b: unknown): b is string =>
        typeof b === 'string' && b.startsWith('/')
      )
      : [];
  } catch {
    return [];
  }
}

/**
 * Refuses (exit 2) a home inside (or equal to) a folder some sandbox mounts writable: a sandbox
 * could have written its `.devc-sbx/`. Run before every read of a home's config.
 */
export async function assertHomeTrusted(
  sandboxHome: string,
  home: string,
): Promise<void> {
  assertHomeAllowed(sandboxHome, home);
  for (const m of await writableMounts(home)) {
    if (isWithin(m.folder, sandboxHome)) {
      throw usageError(
        `refusing the sandbox home ${sandboxHome}: it is inside ${m.folder}, which the sandbox ${m.name} mounts; a sandbox could have written ${
          homeConfigDir(sandboxHome)
        }`,
      );
    }
  }
}

/** The config dirs of every recorded home, and of `extra` (the home being started), sorted. */
export async function knownHomeConfigDirs(
  home: string,
  extra: string | null = null,
): Promise<string[]> {
  const homes = new Set<string>();
  for (const r of await listSandboxes(home)) homes.add(r.home);
  if (extra !== null) homes.add(extra);
  return [...homes].sort().map(homeConfigDir);
}

/**
 * Refuses (exit 2) mounting `folder` when it is, holds, or is inside one of `configDirs` (homes'
 * `.devc-sbx/`).
 */
export function assertFolderClearOfHomes(
  folder: string,
  configDirs: readonly string[],
): void {
  for (const c of configDirs) {
    if (isWithin(folder, c) || isWithin(c, folder)) {
      throw usageError(
        `refusing to mount ${folder}: it reaches ${c}, a sandbox home's config, which a sandbox must never reach`,
      );
    }
  }
}

/**
 * Refuses (exit 2) making `sandboxHome` a home when it is inside another home, or holds a recorded
 * one: a home cannot nest.
 */
export async function assertHomeNotNested(
  sandboxHome: string,
  home: string,
): Promise<void> {
  if (sandboxHome !== '/') {
    const parent = sandboxHome.slice(0, sandboxHome.lastIndexOf('/')) || '/';
    const outer = await findSandboxHome(parent);
    if (outer !== null) {
      throw usageError(
        `${sandboxHome} is inside the sandbox home ${outer}; a home cannot be inside another`,
      );
    }
  }
  for (const r of await listSandboxes(home)) {
    if (r.home !== sandboxHome && isWithin(sandboxHome, r.home)) {
      throw usageError(
        `${sandboxHome} holds the sandbox home ${r.home}; a home cannot hold another`,
      );
    }
  }
}
