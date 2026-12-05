// Host paths devc-sandbox reads and writes. Configuration is read from one place only,
// `configPathForProfile`; everything else here is state under `~/.cache/devc-sandbox/`.

import { usageError } from './errors.ts';

/** The only profile there is for now (see the plan's "Profiles, later"). */
export const DEFAULT_PROFILE = 'default';

/** `~/.config/devc-sandbox`. */
export function configDir(home: string): string {
  return `${home}/.config/devc-sandbox`;
}

/** `~/.cache/devc-sandbox`. */
export function cacheRoot(home: string): string {
  return `${home}/.cache/devc-sandbox`;
}

/**
 * The config file for `profile`. The one function that names a config path: named profiles
 * (`profiles/<name>.jsonc`, `extends`) drop in here later. Only `default` exists now.
 */
export function configPathForProfile(profile: string, home: string): string {
  if (profile !== DEFAULT_PROFILE) {
    throw usageError(
      `profile "${profile}" is not supported yet; only "${DEFAULT_PROFILE}" exists`,
    );
  }
  return `${configDir(home)}/config.jsonc`;
}

/** Where one sandbox's host state lives. */
export interface StatePaths {
  dir: string;
  /** The resolved policy the proxy reads (0644). */
  policy: string;
  /** The directory only the proxy mounts (0700). */
  secretsDir: string;
  /** The real GitHub token (0600). */
  token: string;
  /** The proxy CA's public certificate. */
  caCert: string;
  /** The git metadata snapshot. */
  audit: string;
  /** The sandbox's `/etc/gitconfig`. */
  gitconfig: string;
  /** The note the agents read (`~/.claude/CLAUDE.md` in the sandbox). */
  agentNote: string;
  /** How to reach the sandbox: user, workspace folder, remote env. */
  connection: string;
  /** The devcontainer config dir: `devcontainer.json`, `Dockerfile`, its `ca.crt`. */
  devcontainerDir: string;
  devcontainerJson: string;
}

export function statePaths(home: string, id: string): StatePaths {
  const dir = `${cacheRoot(home)}/${id}`;
  const devcontainerDir = `${dir}/devcontainer`;
  return {
    dir,
    policy: `${dir}/policy.json`,
    secretsDir: `${dir}/secrets`,
    token: `${dir}/secrets/github-token`,
    caCert: `${dir}/ca.crt`,
    audit: `${dir}/git-audit.json`,
    gitconfig: `${dir}/gitconfig`,
    agentNote: `${dir}/agent-note.md`,
    connection: `${dir}/connection.json`,
    devcontainerDir,
    devcontainerJson: `${devcontainerDir}/devcontainer.json`,
  };
}
