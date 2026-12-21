// Host paths devc-sbx reads and writes. Configuration is read from `configDir` only, through
// `configPathForProfile` and `userDevcontainerPathForProfile`; everything else here is state under
// `~/.cache/devc-sbx/`.

import { usageError } from './errors.ts';

/** The only profile there is for now (see the plan's "Profiles, later"). */
export const DEFAULT_PROFILE = 'default';

/** `~/.config/devc-sbx`. */
export function configDir(home: string): string {
  return `${home}/.config/devc-sbx`;
}

/** `~/.cache/devc-sbx`. */
export function cacheRoot(home: string): string {
  return `${home}/.cache/devc-sbx`;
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

/**
 * A sandbox home's config dir: a folder holding it is a sandbox home (`home.ts`). Its
 * `config.jsonc` is layered over the global one, and its `.env` and `.env.local` are read for
 * `${localEnv:NAME}` ({@link envFilePaths}); nothing else in it is read (the home's user
 * devcontainer file is in {@link HOME_DEVCONTAINER_DIR}).
 */
export const HOME_CONFIG_DIR = '.devc-sbx';

/** `<sandboxHome>/.devc-sbx`. */
export function homeConfigDir(sandboxHome: string): string {
  return `${sandboxHome}/${HOME_CONFIG_DIR}`;
}

/**
 * A sandbox home's folder every sandbox from it mounts, writable: the workspace in `host` mode, at
 * `/host` beside a volume workspace in `volume` mode.
 */
export const HOME_MOUNT_DIR = 'mount';

/** `<sandboxHome>/mount`. */
export function homeMountDir(sandboxHome: string): string {
  return `${sandboxHome}/${HOME_MOUNT_DIR}`;
}

/** The `.env` files `configDir` and a home's config dir may hold, in the order they are read. */
export const ENV_FILE_NAMES = ['.env', '.env.local'] as const;

/**
 * The `.env` files whose variables `${localEnv:NAME}` in a config's `services` reads, in order (a
 * later one's value wins): `~/.config/devc-sbx/.env`, `.env.local`, then, with a sandbox home,
 * its `.devc-sbx/.env` and `.env.local`. Whether or not they exist.
 */
export function envFilePaths(
  home: string,
  sandboxHome: string | null,
): string[] {
  const dirs = [configDir(home)];
  if (sandboxHome !== null) dirs.push(homeConfigDir(sandboxHome));
  return dirs.flatMap((d) => ENV_FILE_NAMES.map((n) => `${d}/${n}`));
}

/** `<sandboxHome>/.devc-sbx/config.jsonc`. */
export function homeConfigPath(sandboxHome: string): string {
  return `${homeConfigDir(sandboxHome)}/config.jsonc`;
}

/**
 * A sandbox home's container settings: its user devcontainer file and the files that file uses
 * (scripts, local Features). Mounted read-only in every sandbox at {@link SANDBOX_HOME_TARGET};
 * no sandbox may write it.
 */
export const HOME_DEVCONTAINER_DIR = '.devcontainer';

/** `<sandboxHome>/.devcontainer`. */
export function homeDevcontainerDir(sandboxHome: string): string {
  return `${sandboxHome}/${HOME_DEVCONTAINER_DIR}`;
}

/**
 * The user devcontainer file's names in a home's `.devcontainer/`. Not `devcontainer.json(c)`:
 * those would make VS Code and the devcontainer CLI open the home without devc-sbx.
 */
export const HOME_DEVCONTAINER_NAMES = ['devc.jsonc', 'devc.json'] as const;

/** The home's path in every sandbox (read-only; `.devc-sbx/` and `mount/` hidden). */
export const SANDBOX_HOME_TARGET = '/sbx-home';

/**
 * The home's user devcontainer file (`<home>/.devcontainer/devc.jsonc` or `devc.json`), or null
 * when there is none; both is exit 2, as for the global one.
 */
export async function homeDevcontainerPath(
  sandboxHome: string,
): Promise<string | null> {
  const dir = homeDevcontainerDir(sandboxHome);
  const found = await userDevcontainerCandidates(dir, HOME_DEVCONTAINER_NAMES);
  if (found.length > 1) {
    throw usageError(
      `more than one user devcontainer file in ${dir}: ${
        found.map((p) => p.slice(dir.length + 1)).join(', ')
      }; keep one`,
    );
  }
  return found[0] ?? null;
}

/** The user devcontainer file's names in `configDir`, in the order they are looked for. */
export const USER_DEVCONTAINER_NAMES = [
  'devc.jsonc',
  'devc.json',
  'devcontainer.jsonc',
  'devcontainer.json',
] as const;

/**
 * Every name devc-sbx reads in `configDir`. A user mount may not reach any of them (nor the
 * directory itself); other subdirectories, such as a sandbox-only Claude home, are allowed. A new
 * file devc-sbx reads from `configDir` must be added here.
 */
export const CONFIG_DIR_READ_NAMES: readonly string[] = [
  'config.jsonc',
  ...ENV_FILE_NAMES,
  ...USER_DEVCONTAINER_NAMES,
  'profiles',
];

/** Which user devcontainer candidates exist in `dir` (lstat: a dangling link counts). */
export async function userDevcontainerCandidates(
  dir: string,
  names: readonly string[] = USER_DEVCONTAINER_NAMES,
): Promise<string[]> {
  const found: string[] = [];
  for (const name of names) {
    try {
      await Deno.lstat(`${dir}/${name}`);
      found.push(`${dir}/${name}`);
    } catch (err) {
      if (!(err instanceof Deno.errors.NotFound)) throw err;
    }
  }
  return found;
}

/**
 * The user devcontainer file for `profile`, or null when there is none. The one function that
 * names it (beside `init`'s starter). More than one candidate is exit 2: only one may be in use,
 * and guessing which would silently drop the other's settings.
 */
export async function userDevcontainerPathForProfile(
  profile: string,
  home: string,
): Promise<string | null> {
  // Same refusal as the config file's: named profiles decide later where their file lives.
  configPathForProfile(profile, home);
  const dir = configDir(home);
  const found = await userDevcontainerCandidates(dir);
  if (found.length > 1) {
    throw usageError(
      `more than one user devcontainer file in ${dir}: ${
        found.map((p) => p.slice(dir.length + 1)).join(', ')
      }; keep one`,
    );
  }
  return found[0] ?? null;
}

/** Where one sandbox's host state lives. */
export interface StatePaths {
  dir: string;
  /** The sandbox's identity, written once at creation: `{ name, mode, folder?, home? }` (0644). */
  record: string;
  /** The resolved policy the proxy reads (0644). */
  policy: string;
  /**
   * What the sandbox may do, as text (0644, no secrets), mounted read-only at
   * `/etc/devc-sbx/policy.txt`; rewritten in place whenever {@link policy} is.
   */
  policyText: string;
  /**
   * How to call each service, one `<name>.txt` per service (0644, no secrets, in a 0755 dir),
   * mounted read-only at `/etc/devc-sbx/services`; rewritten whenever {@link policyText} is.
   */
  serviceDetailsDir: string;
  /** The directory only the proxy mounts (0700). */
  secretsDir: string;
  /** The real GitHub token (0600). */
  token: string;
  /**
   * The service credentials (0600 files in a 0700 dir, one per credentials entry, named by its
   * service), the proxy's `--service-credentials-dir`.
   */
  serviceSecretsDir: string;
  /**
   * The services' placeholders (one 0444 file per credentials entry, named by its service, and
   * GitHub's as `github`),
   * mounted read-only at `/run/devc-sbx/services` in the sandbox.
   */
  servicePlaceholdersDir: string;
  /** The proxy CA's public certificate. */
  caCert: string;
  /** The sandbox's `/etc/gitconfig`. */
  gitconfig: string;
  /** The sandbox's environment as `export` lines, at {@link LOGIN_ENV_TARGET} in the sandbox. */
  loginEnv: string;
  /** The note the agents read (`/etc/claude-code/CLAUDE.md` in the sandbox). */
  agentNote: string;
  /** The risky settings found at the last `up`, for its warning in `status` and "already up". */
  warnings: string;
  /** The workspace the last `up` mounted: `{ target, volume?, userBinds? }`. */
  workspace: string;
  /** The git dirs whose relative-worktree offer was declined (a JSON list); not asked again. */
  relativeDeclined: string;
  /** How to reach the sandbox: user, workspace folder, remote env. */
  connection: string;
  /** What the running sandbox was built and last brought in line with (0644, no secrets). */
  applied: string;
  /** The devcontainer config dir: `devcontainer.json`, `Dockerfile`, its `ca.crt`. */
  devcontainerDir: string;
  /** An empty folder (0555), mounted read-only over the home's `.devc-sbx/` and `mount/`. */
  empty: string;
  devcontainerJson: string;
}

/** Where the sandbox `name`'s host state lives: `~/.cache/devc-sbx/<name>/`. */
export function statePaths(home: string, name: string): StatePaths {
  const dir = `${cacheRoot(home)}/${name}`;
  const devcontainerDir = `${dir}/devcontainer`;
  return {
    dir,
    record: `${dir}/sandbox.json`,
    policy: `${dir}/policy.json`,
    policyText: `${dir}/policy.txt`,
    serviceDetailsDir: `${dir}/service-details`,
    secretsDir: `${dir}/secrets`,
    token: `${dir}/secrets/github-token`,
    serviceSecretsDir: `${dir}/secrets/services`,
    servicePlaceholdersDir: `${dir}/services`,
    caCert: `${dir}/ca.crt`,
    gitconfig: `${dir}/gitconfig`,
    loginEnv: `${dir}/login-env.sh`,
    agentNote: `${dir}/agent-note.md`,
    warnings: `${dir}/warnings.json`,
    workspace: `${dir}/workspace.json`,
    relativeDeclined: `${dir}/relative-worktrees-declined.json`,
    connection: `${dir}/connection.json`,
    applied: `${dir}/applied.json`,
    devcontainerDir,
    empty: `${dir}/empty`,
    devcontainerJson: `${devcontainerDir}/devcontainer.json`,
  };
}
