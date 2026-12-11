// The container's environment for login shells, and the herdr-core state volume: what devc adds
// to every container so devc web's herdr-core terminals behave like `devc attach` (see
// `.plans/devc-web-hc.md` C5).
//
// herdr-core starts a terminal from the machine's login environment, never from `docker exec`'s,
// so `containerEnv`/`remoteEnv` (`CLAUDE_CONFIG_DIR`, say) would be missing from it. devc writes
// them to a host file per project and bind-mounts it read-only at `/etc/profile.d/devc-env.sh`,
// which login bash reads, and the devc-config Feature hooks into zsh's zshenv. The file is
// rewritten **in place** (same inode) so the bind mount, which pins an inode, shows the new
// content without a restart.

import { mkdir, open, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Where the login environment file is mounted in the container. */
export const LOGIN_ENV_TARGET = '/etc/profile.d/devc-env.sh';

/** Where the herdr-core state volume is mounted (the devc-config Feature links it). */
export const HC_STATE_TARGET = '/var/lib/devc/herdr-core';

/** Never written: each shell and terminal sets its own. */
export const LOGIN_ENV_EXCLUDED: ReadonlySet<string> = new Set([
  'HOME',
  'USER',
  'SHELL',
  'HOSTNAME',
  'PWD',
  'SHLVL',
  'TERM',
]);

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The host file for project `key` under `cacheRoot` (`~/.cache/devc`). */
export function loginEnvPath(cacheRoot: string, key: string): string {
  return `${cacheRoot.replace(/\/+$/, '')}/projects/${key}/login-env.sh`;
}

/** The read-only bind mount of the file at {@link LOGIN_ENV_TARGET}. */
export function loginEnvMount(source: string): string {
  return `type=bind,source=${source},target=${LOGIN_ENV_TARGET},readonly`;
}

/** The project's herdr-core state volume's name. */
export function hcStateVolumeName(key: string): string {
  return `devc-${key}-hc`;
}

/** The state volume's mount at {@link HC_STATE_TARGET}. */
export function hcStateVolumeMount(key: string): string {
  return `type=volume,source=${
    hcStateVolumeName(key)
  },target=${HC_STATE_TARGET}`;
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The file's text: a comment line, then `export K='v'` for the container's `Config.Env`
 * (`K=V` strings: containerEnv and image ENV) overlaid with `remoteEnv`, minus
 * {@link LOGIN_ENV_EXCLUDED} and any name a shell can't export. Pure.
 */
export function loginEnvText(
  configEnv: readonly string[],
  remoteEnv: Record<string, string>,
): string {
  const env = new Map<string, string>();
  for (const entry of configEnv) {
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    env.set(entry.slice(0, eq), entry.slice(eq + 1));
  }
  for (const [k, v] of Object.entries(remoteEnv)) env.set(k, v);
  const lines = [
    "# Written by devc: this container's environment, for login shells.",
  ];
  for (const [k, v] of env) {
    if (LOGIN_ENV_EXCLUDED.has(k) || !NAME.test(k)) continue;
    lines.push(`export ${k}=${quote(v)}`);
  }
  return lines.join('\n') + '\n';
}

/** Creates the file empty when it is missing (a bind mount's source must exist before `up`). */
export async function ensureLoginEnvFile(path: string): Promise<void> {
  try {
    await stat(path);
    return;
  } catch { /* missing */ }
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, 'a', 0o644);
  await file.close();
}

/** Rewrites the file in place: same inode, so a running container's bind mount sees it. */
export async function writeLoginEnvFile(
  path: string,
  text: string,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, 'w', 0o644);
  try {
    await file.writeFile(text);
  } finally {
    await file.close();
  }
}
