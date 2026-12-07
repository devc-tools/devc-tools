// A repo's `config` file, written by the host **in place**, and the relative-worktree keys that
// need it. Shared by devc web (`devc/web/git_worktree.ts`: a worktree's upstream, relative
// worktrees before `git worktree add --relative-paths`) and devc-sbx (`up` enables relative
// worktrees in each repo of a bind-mode folder with a target).
//
// A container's read-only bind mount of `.git/config` follows the file's inode, and git's own
// lock + rename would replace it, leaving the mount on the old file (and failing inside the
// container: "Device or resource busy"). So the host edits a copy and writes its bytes over the
// original, without a rename.
//
// git only ever runs as `git config --file <path>`: no repo, cwd `/`, a clean environment (no
// inherited `GIT_DIR`, `GIT_CONFIG_*` or `GIT_CONFIG_PARAMETERS`), no system or global config.
// `git config` runs no hooks.

import { execFile } from 'node:child_process';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import process from 'node:process';
import { isAlreadyExists } from './errors.ts';

/** The oldest git with `git worktree add --relative-paths` (and `extensions.relativeWorktrees`). */
export const MIN_GIT: readonly [number, number] = [2, 48];

/** `[major, minor]` out of `git version` output, or null. */
export function parseGitVersion(out: string): [number, number] | null {
  const m = /^git version (\d+)\.(\d+)/.exec(out.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Whether `v` is at least {@link MIN_GIT}. */
export function gitVersionAtLeastMin(v: readonly [number, number]): boolean {
  return v[0] > MIN_GIT[0] || (v[0] === MIN_GIT[0] && v[1] >= MIN_GIT[1]);
}

/** The first non-empty line of `text`, trimmed, or `''`. */
function firstLine(text: string): string {
  return text.split('\n').map((l) => l.trim()).find((l) => l) ?? '';
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface ConfigRun {
  ok: boolean;
  stdout: string;
  /** stderr's first line, else the spawn error's message. */
  problem: string;
}

/**
 * Runs `git config --file <file> …` on the host with no repo and no other config: cwd `/`, no
 * repo discovery above it, and only `PATH` from this process's environment. Never rejects.
 */
function configFile(file: string, args: string[]): Promise<ConfigRun> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['config', '--file', file, ...args],
      {
        cwd: '/',
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CEILING_DIRECTORIES: '/',
        },
        timeout: 5000,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        resolve({
          ok: err === null,
          stdout: String(stdout ?? ''),
          problem: firstLine(String(stderr ?? '')) ||
            (err === null ? '' : message(err)),
        });
      },
    );
  });
}

/** A key's value in `commonDir`'s config, read as a file (no includes); null when unset. */
export async function configValue(
  commonDir: string,
  key: string,
): Promise<string | null> {
  const out = await configFile(`${commonDir}/config`, [
    '--no-includes',
    '--get',
    key,
  ]);
  return out.ok ? out.stdout.trim() : null;
}

/**
 * Sets each `[key, value]` in `<commonDir>/config`, **in place**: take git's own `config.lock`
 * (exclusive; given up when it exists), let `git config --file` edit a copy, then write the
 * copy's bytes over the original without a rename. `null` once written, else why not. Never
 * throws.
 */
export async function writeConfigInPlace(
  commonDir: string,
  entries: [string, string][],
): Promise<string | null> {
  const config = `${commonDir}/config`;
  const lock = `${config}.lock`;
  let held;
  try {
    held = await open(lock, 'wx');
  } catch (e) {
    return isAlreadyExists(e)
      ? 'the repo config is locked'
      : `could not lock the repo config: ${message(e)}`;
  }
  let tmpDir: string | null = null;
  try {
    tmpDir = await mkdtemp(`${tmpdir()}/devc-worktree-config-`);
    const tmp = `${tmpDir}/config`;
    await writeFile(tmp, await readFile(config));
    for (const [k, v] of entries) {
      const out = await configFile(tmp, [k, v]);
      if (!out.ok) return `git config: ${out.problem || 'failed'}`;
    }
    // Truncate and write: the same inode, so a read-only bind mount of it stays on it.
    await writeFile(config, await readFile(tmp));
    return null;
  } catch (e) {
    return `could not write the repo config: ${message(e)}`;
  } finally {
    await held.close().catch(() => {});
    await rm(lock, { force: true }).catch(() => {});
    if (tmpDir !== null) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Whether `commonDir`'s config already has what `git worktree add --relative-paths` needs:
 * `core.repositoryformatversion = 1` and `extensions.relativeWorktrees = true`.
 */
export async function relativeWorktreesEnabled(
  commonDir: string,
): Promise<boolean> {
  return await configValue(commonDir, 'core.repositoryformatversion') === '1' &&
    await configValue(commonDir, 'extensions.relativeWorktrees') === 'true';
}

/**
 * Turns on what `git worktree add --relative-paths` needs in the repo config before it runs:
 * `core.repositoryformatversion = 1` and `extensions.relativeWorktrees = true`. Git writes them
 * itself on the first relative add, by lock + rename, which a protected container's read-only
 * `.git/config` refuses; once they are set it leaves the config alone. Written by the host, in
 * place ({@link writeConfigInPlace}), and only when missing. A git older than 2.48
 * ({@link MIN_GIT}) refuses a repo with that extension. `null` when set, else why not. Never
 * throws.
 */
export async function enableRelativeWorktrees(
  commonDir: string,
): Promise<string | null> {
  if (await relativeWorktreesEnabled(commonDir)) return null;
  return await writeConfigInPlace(commonDir, [
    ['core.repositoryformatversion', '1'],
    ['extensions.relativeWorktrees', 'true'],
  ]);
}
