import process from 'node:process';
import { statSync } from 'node:fs';
import { normalizePath as _normalizePath } from './paths.ts';
import { dirnamePosix, resolvePosix } from './posix.ts';
import {
  CLAUDE_HOME_HOST_DIR,
  CLAUDE_SEED_HOST_DIR,
  ensureClaudeConfigDir,
  resolveRemoteEnv,
} from './default_config.ts';
import {
  type ConfigMode,
  ensureMergedConfig,
  type MergedConfig,
  projectKey,
} from './merged_config.ts';
import { displayPath } from './config.ts';
import { unfoldHome } from './mounts.ts';
import { unprotectedRowWarning } from './overlay.ts';
import { missingMountSources, mountSpecProblems } from './mount_check.ts';
import {
  type DevcontainerRunner,
  nodeDevcontainerRunner,
} from './devcontainer.ts';
import { output, status } from './exec.ts';
import { loginEnvText, writeLoginEnvFile } from './login_env.ts';
import { logNotice, logWarning } from './log.ts';

export type ContainerStatus = 'running' | 'stopped' | 'missing';

/**
 * How to reach a devcontainer: everything a `docker exec` into it needs (see
 * {@link dockerExecArgv}). Two producers, and only two: {@link startContainer} (runs `up`) and
 * {@link connectionFor} (a container already running, no `up`).
 */
export interface ContainerInfo {
  containerId: string;
  remoteUser: string;
  remoteWorkspaceFolder: string;
  remoteEnv: Record<string, string>;
}

export interface ExecOptions {
  /** Container-side working directory. Defaults to remoteWorkspaceFolder. */
  cwd?: string;
  /** Extra env, applied on top of the container's remoteEnv. */
  env?: Record<string, string>;
  /** argv[0] and its arguments, exec'd directly (no shell). */
  cmd: string[];
  /**
   * `'inherit'` (default): stdin/stdout/stderr are the caller's own, streamed straight through
   * — `devc exec`'s shape. `'piped'`: stdin is not inherited, and stdout/stderr are captured
   * and returned on {@link ExecResult} instead of printed — what a library consumer wants.
   */
  stdio?: 'inherit' | 'piped';
  /**
   * The devcontainer CLI to run `up` through, when `exec` has to start the container first.
   * Same field, same default, as {@link StartOptions.devcontainer} — `execInContainer` calls
   * `startContainer` internally and has to forward whichever runner the caller bound.
   */
  devcontainer?: DevcontainerRunner;
  /** Forwarded to that `startContainer` — see {@link StartOptions.beforeUp}. */
  beforeUp?: StartOptions['beforeUp'];
  /** Forwarded to that `startContainer` — see {@link StartOptions.afterUp}. */
  afterUp?: StartOptions['afterUp'];
}

export interface ExecResult {
  /** The command's own exit code. */
  code: number;
  /** Captured stdout — only set when `opts.stdio` was `'piped'`. */
  stdout?: string;
  /** Captured stderr — only set when `opts.stdio` was `'piped'`. */
  stderr?: string;
}

export interface ContainerMount {
  type: 'bind' | 'volume';
  /**
   * Host-side path, as the host itself would name it — Docker Desktop's `/host_mnt` graft
   * point is stripped on the way in (see `hostSourceFromMount`). For volumes, the
   * docker-managed `/var/lib/docker/...` dir.
   */
  source: string;
  /** Container-side mount point. */
  destination: string;
  rw: boolean;
}

function normalizePath(p: string): string {
  return _normalizePath(p).toLowerCase();
}

/** One `docker ps` row: the container id, its `local_folder` label, and its state. */
export interface ContainerRow {
  id: string;
  labelPath: string;
  state: string;
}

/**
 * Picks the container for `localFolder` out of `docker ps`'s rows, which arrive
 * newest-created first.
 *
 * **More than one row can match**, and the state is reachable in normal use: the
 * devcontainer CLI keys a container on `devcontainer.local_folder` *and*
 * `devcontainer.config_file`, and when it finds a `local_folder` match carrying a
 * different `config_file` it builds a new container and leaves the old one in place
 * rather than removing it. Anything that changes the config path for a workspace —
 * a project gaining its own `.devcontainer/`, or the zero-config cache key moving —
 * therefore leaves two containers sharing one `local_folder`.
 *
 * So the choice is made explicitly rather than falling out of row order: prefer a
 * running container, and among equals take the newest. That is the one the most
 * recent `up` produced, which is what every caller here means by "the container for
 * this folder".
 */
export function selectContainer(
  rows: ContainerRow[],
  localFolder: string,
): { id: string; state: string } | null {
  const target = normalizePath(localFolder);
  const matches = rows.filter((r) => normalizePath(r.labelPath) === target);
  if (matches.length === 0) return null;
  const picked = matches.find((r) => r.state === 'running') ?? matches[0];
  return { id: picked.id, state: picked.state };
}

/**
 * Finds the container labeled `devcontainer.local_folder=<localFolder>` (after
 * `normalizePath`), via {@link selectContainer}. `all` controls whether stopped
 * containers are included (`docker ps -a`) or only running ones (`docker ps`).
 * Returns `null` if docker errors or no container matches.
 */
async function findContainer(
  localFolder: string,
  all: boolean,
): Promise<{ id: string; state: string } | null> {
  const { code, stdout } = await output('docker', {
    args: [
      'ps',
      ...(all ? ['-a'] : []),
      '--filter',
      'label=devcontainer.local_folder',
      '--format',
      '{{.ID}}\t{{.Label "devcontainer.local_folder"}}\t{{.State}}',
    ],
    stdout: 'piped',
    stderr: 'inherit',
  });
  if (code !== 0) return null;

  const rows = new TextDecoder().decode(stdout).trim().split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, labelPath, state] = line.split('\t');
      return { id, labelPath, state };
    });

  return selectContainer(rows, localFolder);
}

/**
 * The id of the **running** container for `localFolder`, or null (none, only a stopped one, or
 * `docker ps` failing). Never starts anything: `devc __hc-via`'s lookup.
 */
export async function runningContainerId(
  localFolder: string,
): Promise<string | null> {
  return (await findContainer(localFolder, false))?.id ?? null;
}

/**
 * The `devcontainer.local_folder` label of every devcontainer on this Docker host, running or
 * stopped. Throws when `docker ps` fails, rather than returning an empty list: a caller deciding
 * what is safe to delete must not read "docker is down" as "no containers exist".
 */
export async function listContainerFolders(): Promise<string[]> {
  const { code, stdout } = await output('docker', {
    args: [
      'ps',
      '-a',
      '--filter',
      'label=devcontainer.local_folder',
      '--format',
      '{{.Label "devcontainer.local_folder"}}',
    ],
    stdout: 'piped',
    stderr: 'inherit',
  });
  if (code !== 0) {
    throw new Error(`docker ps failed with exit code ${code}`);
  }
  return new TextDecoder().decode(stdout).split('\n').map((l) => l.trim())
    .filter(Boolean);
}

export async function getContainerStatus(
  localFolder: string,
): Promise<ContainerStatus> {
  const found = await findContainer(localFolder, true);
  if (found === null) return 'missing';
  return found.state === 'running' ? 'running' : 'stopped';
}

/** What {@link dockerExecArgv} runs, and how. Everything else comes from the `ContainerInfo`. */
export interface DockerExecSpec {
  /** `-i`. */
  interactive?: boolean;
  /** `-t`. Never for a consumer that speaks JSON over stdio: a pty corrupts it. */
  tty?: boolean;
  /** `-d`. */
  detach?: boolean;
  /** `-w`. Defaults to the container's `remoteWorkspaceFolder`. */
  cwd?: string;
  /** Applied *below* `remoteEnv`, so `remoteEnv` wins on collision (attach's TERM identity). */
  envDefaults?: Record<string, string>;
  /** Applied *above* `remoteEnv`, so it wins on collision (`ExecOptions.env`, TMUX, …). */
  env?: Record<string, string>;
  /** argv[0] and its arguments, exec'd as given after the container id. */
  cmd: string[];
}

/**
 * The one `docker exec` argv builder: every exec devc makes into a devcontainer, from the CLI or
 * from `devc web`, goes through here, so they all reach it the same way.
 *
 * `['exec', -i/-t/-d…, one '-e K=V' per key (envDefaults < remoteEnv < env), '-u', remoteUser,
 * '-w', cwd, containerId, ...cmd]`. Every exec carries the full `remoteEnv`: it is not stored on
 * the container (each client applies it per connection), so an exec without it runs with an
 * environment no devcontainer client would give it. Pure/exported for unit testing.
 */
export function dockerExecArgv(
  info: ContainerInfo,
  spec: DockerExecSpec,
): string[] {
  // Spreading in this order keeps one entry per key, with the higher layer's value winning.
  const merged = { ...spec.envDefaults, ...info.remoteEnv, ...spec.env };
  return [
    'exec',
    ...(spec.interactive ? ['-i'] : []),
    ...(spec.tty ? ['-t'] : []),
    ...(spec.detach ? ['-d'] : []),
    ...Object.entries(merged).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    '-u',
    info.remoteUser,
    '-w',
    spec.cwd ?? info.remoteWorkspaceFolder,
    info.containerId,
    ...spec.cmd,
  ];
}

/**
 * A login shell, for a `cmd` that needs the remote user's profile (`~/.local/bin` on `PATH`, say).
 * With no script, an interactive one: `['/bin/bash', '-l']`. With one,
 * `['/bin/bash', '-lc', script, ...args]`: the args ride along as `$0`/`$@` rather than being
 * spliced into the script, so they arrive exactly as given with no quoting to get wrong.
 */
export function loginShellArgv(script?: string, ...args: string[]): string[] {
  return script === undefined
    ? ['/bin/bash', '-l']
    : ['/bin/bash', '-lc', script, ...args];
}

/**
 * Ensures the container for `localFolder` is running (via `startContainer`,
 * rebuild=false), then runs `opts.cmd` non-interactively via `docker exec -i`
 * (no TTY), with `-u remoteUser`, `-w (opts.cwd ?? remoteWorkspaceFolder)`, and
 * `-e` flags for remoteEnv then opts.env.
 *
 * `opts.stdio` (default `'inherit'`) picks which of two shapes this is: the CLI's, where
 * stdin/stdout/stderr are the caller's own and the result is just an exit code, or a library
 * consumer's, where `'piped'` captures stdout/stderr instead of printing them (and does not
 * inherit stdin — there is no terminal to read from). Throws only on infra failure (container
 * won't start / docker not runnable), never on the command's own non-zero exit.
 */
export async function execInContainer(
  localFolder: string,
  opts: ExecOptions,
): Promise<ExecResult> {
  const info = await startContainer(localFolder, false, {
    devcontainer: opts.devcontainer,
    beforeUp: opts.beforeUp,
    afterUp: opts.afterUp,
  });
  const args = dockerExecArgv(info, {
    interactive: true,
    cwd: opts.cwd,
    env: opts.env,
    cmd: opts.cmd,
  });

  if (opts.stdio === 'piped') {
    const { code, stdout, stderr } = await output('docker', {
      args,
      stdin: 'null',
      stdout: 'piped',
      stderr: 'piped',
    });
    return {
      code,
      stdout: new TextDecoder().decode(stdout),
      stderr: new TextDecoder().decode(stderr),
    };
  }

  const { code } = await status('docker', {
    args,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  return { code };
}

/** Docker Desktop's graft point for the host filesystem inside its own Linux VM. */
const HOST_MNT_PREFIX = '/host_mnt';

/**
 * The real host path behind a `docker inspect` bind `Source`.
 *
 * Docker Desktop runs the daemon in a Linux VM and reports a bind mount's source as a path
 * *in that VM*, where the host filesystem is grafted under `/host_mnt`. Measured on Docker
 * Desktop for macOS (2026-09-02): both forms appear in one table —
 *
 *   /host_mnt/Users/me/code/tools/devc-tools -> /workspaces/tools/devc-tools   (devcontainer.json `mounts`, and Feature mounts)
 *   /Users/me/code/tools/devc-dev            -> /workspaces/devc-dev           (the workspace folder mount)
 *
 * — so the prefix has to be stripped when present rather than assumed either way.
 *
 * This matters well beyond cosmetics: `/host_mnt/...` does not exist *on* the host, so every
 * consumer that asks a filesystem question about a source (does it exist, is this path
 * inside it, what container path does it correspond to) silently gets the wrong answer for
 * exactly the mounts a user declared themselves.
 *
 * Stripping is unconditional when the prefix is present. A Linux host with a genuine
 * `/host_mnt` bind would be mis-translated, which is judged the far less likely error — and
 * on such a host Docker reports host-real sources anyway, so the prefix would not appear.
 *
 * Windows/WSL2 is **unverified**: Docker Desktop is believed to report a different graft
 * point there (`/run/desktop/mnt/host/...`), so add it here if it turns up rather than
 * guessing at it now. Note that a stripped `/host_mnt/c/Users/...` becomes `/c/Users/...`,
 * which `paths.ts`'s `normalizePath` already turns into `C:/Users/...` on win32 — also
 * unverified, and not relied on anywhere.
 */
export function hostSourceFromMount(source: string): string {
  if (typeof source !== 'string') return source;
  if (source === HOST_MNT_PREFIX) return '/';
  if (!source.startsWith(HOST_MNT_PREFIX + '/')) return source;
  return source.slice(HOST_MNT_PREFIX.length);
}

/**
 * Parses the JSON emitted by `docker inspect --format '{{json .Mounts}}'` into a
 * `ContainerMount[]`. Maps `Type → type`, `Source → source`, `Destination →
 * destination`, `RW → rw`. `null`/empty/unparseable input → `[]`. Pure/exported
 * for unit testing.
 *
 * `source` is the **host** path, per `ContainerMount`'s own contract — see
 * {@link hostSourceFromMount} for why that is not simply what Docker reports.
 */
export function parseMounts(json: string | null): ContainerMount[] {
  if (!json) return [];
  // deno-lint-ignore no-explicit-any
  let raw: any;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.map((m) => ({
    type: m.Type === 'volume' ? 'volume' : 'bind',
    source: hostSourceFromMount(m.Source),
    destination: m.Destination,
    rw: m.RW === true,
  }));
}

/**
 * Returns the mount table for `localFolder`'s container (found via
 * `findContainer(localFolder, true)` — running or stopped, never started), from
 * `docker inspect --format '{{json .Mounts}}'`. Returns `null` if no container
 * matches. Does not resolve symlinks in `source` (the caller does), but does
 * normalize Docker Desktop's `/host_mnt` sources back to host paths, so a caller
 * may stat a bind `source` or compare a host path against it.
 */
export async function getContainerMounts(
  localFolder: string,
): Promise<ContainerMount[] | null> {
  const found = await findContainer(localFolder, true);
  if (found === null) return null;
  const json = await dockerInspect(found.id, '{{json .Mounts}}');
  return parseMounts(json);
}

async function isGitWorktree(localFolder: string): Promise<boolean> {
  const [commonDir, gitDir] = await Promise.all([
    output('git', {
      args: ['-C', localFolder, 'rev-parse', '--git-common-dir'],
      stdout: 'piped',
      stderr: 'null',
    }),
    output('git', {
      args: ['-C', localFolder, 'rev-parse', '--git-dir'],
      stdout: 'piped',
      stderr: 'null',
    }),
  ]);
  if (commonDir.code !== 0 || gitDir.code !== 0) return false;
  return new TextDecoder().decode(commonDir.stdout).trim() !==
    new TextDecoder().decode(gitDir.stdout).trim();
}

/**
 * Resolves a user-supplied path argument to an absolute, slash-normalized path
 * against `cwd` (default: the process cwd). A bare relative path such as `.` must
 * become absolute before it reaches container naming
 * (`containerNameForLocalFolder`), the per-project cache key
 * (`projectKey`), or the `devcontainer.local_folder` label match in
 * `findContainer` — otherwise `.` yields the invalid image tag `devc-.-<hash>`
 * and fails to match the absolute path the `devcontainer` CLI records in the
 * label (so `status`/`stop`/`down`/`mounts` can't find the container). An
 * already-absolute argument is returned normalized as-is. Mirrors how
 * `devcontainer up` resolves `--workspace-folder` internally.
 */
export function resolveLocalFolder(
  pathArg?: string,
  cwd: string = process.cwd(),
): string {
  return resolvePosix(_normalizePath(cwd), _normalizePath(pathArg ?? '.'));
}

/**
 * Derives a deterministic container name for `localFolder`:
 * `devc-<sanitized-basename>-<8-hex-sha256-prefix>`, mirroring the devcontainer CLI's
 * `vsc-<workspaceFolderBasename>-<hash>` convention for auto-built image tags. The hash
 * is over `normalizePath(localFolder)` (lowercased), so:
 *  - the name is stable across runs for the same folder
 *  - two folders with the same basename (e.g. two checkouts of the same repo) get
 *    different names
 * The basename is sanitized to `[a-zA-Z0-9_.-]` (other characters become `-`); an empty
 * basename (e.g. `localFolder === "/"`) falls back to `"workspace"`. The `devc-` prefix
 * guarantees the result starts with an alphanumeric character (Docker container name
 * requirement) even if the basename starts with `.` or `-`.
 *
 * The `<basename>-<hash>` half is {@link import("./merged_config.ts").projectKey}, which also
 * names that project's merged-config cache directory — the container and its config are meant to
 * be recognizably about the same project.
 */
export async function containerNameForLocalFolder(
  localFolder: string,
): Promise<string> {
  return `devc-${await projectKey(localFolder)}`;
}

/**
 * The started container's own environment (its image `ENV` plus the `devcontainer.json`
 * `containerEnv` that `docker run -e` applied), as a `NAME -> value` record.
 *
 * This is what `${containerEnv:VAR}` in `remoteEnv` resolves against. The devcontainer CLI
 * does the equivalent from the inside; devc runs `exec`/`attach` through `docker exec`, which
 * carries `containerEnv` but never `remoteEnv`, so it has to read the same environment back
 * out here — see `resolveRemoteEnv`.
 *
 * Best-effort, matching {@link dockerInspect}: `{}` when the container cannot be inspected or
 * reports no env, which leaves the tokens unresolved rather than substituting a wrong value.
 */
async function inspectContainerEnv(
  containerId: string,
): Promise<Record<string, string>> {
  const json = await dockerInspect(containerId, '{{json .Config.Env}}');
  if (json === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return {};
  }
  // `.Config.Env` is null, not [], on a container that declares none.
  if (!Array.isArray(parsed)) return {};
  const env: Record<string, string> = {};
  for (const entry of parsed) {
    if (typeof entry !== 'string') continue;
    const eq = entry.indexOf('=');
    // Docker writes `NAME=value`; a bare `NAME` (no `=`) is not a value to substitute.
    if (eq === -1) continue;
    env[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return env;
}

/**
 * Rewrites the project's login environment file (`login_env.ts`, beside the merged config) from
 * the container's `Config.Env` and `info.remoteEnv`, in place. A failure is a warning: the
 * container still works, its herdr-core terminals just lack the environment.
 */
async function refreshLoginEnv(
  merged: MergedConfig,
  info: ContainerInfo,
): Promise<void> {
  try {
    const raw = await dockerInspect(info.containerId, '{{json .Config.Env}}');
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    const configEnv = Array.isArray(parsed)
      ? parsed.filter((e): e is string => typeof e === 'string')
      : [];
    await writeLoginEnvFile(
      `${dirnamePosix(merged.path)}/login-env.sh`,
      loginEnvText(configEnv, info.remoteEnv),
    );
  } catch (e) {
    logWarning(
      `devc: could not write the container's login environment: ${
        e instanceof Error ? e.message : e
      }`,
    );
  }
}

async function dockerInspect(
  containerId: string,
  format: string,
): Promise<string | null> {
  try {
    const { code, stdout } = await output('docker', {
      args: ['inspect', '--format', format, containerId],
      stdout: 'piped',
      stderr: 'null',
    });
    if (code !== 0) return null;
    return new TextDecoder().decode(stdout).trim();
  } catch {
    return null;
  }
}

/**
 * The warning text for a container-name conflict, in two shapes.
 *
 * A conflict on a *different* workspace is a hash collision between two folders whose
 * names happen to agree, and it may clear on its own if the other container is on its
 * way out — so that message says to re-run.
 *
 * A conflict on the *same* workspace is a different animal. The name is derived from
 * the workspace path alone (see {@link containerNameForLocalFolder}), so two containers
 * wanting it means two containers for one folder — the state the devcontainer CLI leaves
 * behind whenever a workspace's config path changes: it keys a container on
 * `devcontainer.local_folder` *and* `devcontainer.config_file`, rejects a `local_folder`
 * match whose `config_file` differs, builds a new container, and only ever *removes* a
 * container carrying no `config_file` label at all. Nothing will clear that one, so
 * telling the user to wait (as the cross-workspace message does) would send them to wait
 * for something that never happens. Name the removal command instead.
 *
 * Pure/exported so both shapes are assertable without a Docker daemon.
 */
export function renameConflictWarning(input: {
  containerId: string;
  conflictId: string;
  desiredName: string;
  localFolder: string;
  otherLocalFolder: string | null;
}): string {
  const {
    containerId,
    conflictId,
    desiredName,
    localFolder,
    otherLocalFolder,
  } = input;

  const sameWorkspace = otherLocalFolder !== null &&
    normalizePath(otherLocalFolder) === normalizePath(localFolder);

  if (sameWorkspace) {
    return `warning: two containers exist for workspace ${localFolder}. ${containerId} is the ` +
      `current one; ${conflictId} is stale — it holds the name "${desiredName}", so the current ` +
      `container keeps its default name. Nothing will remove it automatically; once you are sure ` +
      `you do not need it:\n  docker rm -f ${conflictId}`;
  }

  return `warning: could not rename container ${containerId} (workspace: ${localFolder}) to ` +
    `"${desiredName}" — container ${conflictId} (workspace: ${
      otherLocalFolder ?? 'unknown'
    }) ` +
    `already has that name. If ${conflictId} is being removed, this is transient — re-run ` +
    `\`devc attach\` once it's gone. ${containerId} will keep its default name for now.`;
}

/**
 * Best-effort: if the container's current name (from `docker inspect --format
 * '{{.Name}}'`, with the leading `/` stripped) already equals `desiredName`, returns
 * (no-op — the reuse/restart case).
 *
 * Otherwise, checks whether some *other* container already holds `desiredName` (via
 * `docker ps -a --filter name=^<desiredName>$ --format '{{.ID}}'`, excluding
 * `containerId`). If found, warns and returns without renaming — `containerId` keeps
 * its Docker-assigned name for now. The warning comes in two shapes, told apart by the
 * conflicting container's own `devcontainer.local_folder` label (fetched via `docker
 * inspect --format '{{index .Config.Labels "devcontainer.local_folder"}}'`): a
 * *different* workspace is a hash collision that may clear on its own, while the *same*
 * workspace is a stale duplicate that nothing will ever remove — see the comment at the
 * branch.
 *
 * Otherwise (no conflict) runs `docker rename <containerId> <desiredName>`.
 *
 * Never throws and never aborts `devc attach` — naming is cosmetic — but a conflict
 * is surfaced loudly (stderr warning with a concrete next step) rather than swallowed,
 * since an unrenamed container is otherwise indistinguishable from one where renaming
 * was simply never attempted.
 */
async function renameContainerIfNeeded(
  containerId: string,
  desiredName: string,
  localFolder: string,
): Promise<void> {
  try {
    const currentName = await dockerInspect(containerId, '{{.Name}}');
    if (
      currentName !== null && currentName.replace(/^\//, '') === desiredName
    ) return;

    const { stdout } = await output('docker', {
      args: [
        'ps',
        '-a',
        '--filter',
        `name=^${desiredName}$`,
        '--format',
        '{{.ID}}',
      ],
      stdout: 'piped',
      stderr: 'null',
    });
    const conflictId = new TextDecoder().decode(stdout).trim().split('\n')
      .map((id) => id.trim())
      .find((id) => id && id !== containerId);

    if (conflictId) {
      const otherLocalFolder = await dockerInspect(
        conflictId,
        '{{index .Config.Labels "devcontainer.local_folder"}}',
      );
      logWarning(
        renameConflictWarning({
          containerId,
          conflictId,
          desiredName,
          localFolder,
          otherLocalFolder,
        }),
      );
      return;
    }

    await output('docker', {
      args: ['rename', containerId, desiredName],
      stdout: 'null',
      stderr: 'inherit',
    });
  } catch {
    // naming is cosmetic — never abort devc attach
  }
}

/**
 * The image repository name for the alias tag {@link tagImageIfNeeded} adds: `containerName` with
 * every run of non-`[a-z0-9]` characters collapsed to a single `-`.
 *
 * A container name allows `[a-zA-Z0-9_.-]` in any order, but an image repository component is
 * lowercase alphanumerics joined by single separators (`.`, `_`, `__`, or a run of `-`), so two
 * different separators may not touch. `devc-_wksp-<hash>` (folder `_wksp`) is a valid container
 * name and an invalid image reference, as are `devc-.dotfiles-<hash>` and `devc-foo_-<hash>`.
 * The `devc-` prefix and the hex hash suffix keep both ends alphanumeric, so the result is always
 * a valid repository name. Only the image tag is rewritten — the container name and
 * {@link import("./merged_config.ts").projectKey} stay as they are, since existing containers
 * and cache directories are keyed on them.
 */
export function imageNameForContainerName(containerName: string): string {
  return containerName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * Best-effort: tags the image currently used by `containerId` (its image ID, from
 * `docker inspect --format '{{.Image}}'`) as `<name>:latest` — an *additional* alias
 * tag, not a replacement (named by {@link imageNameForContainerName}). Does not remove or alter the devcontainer CLI's own
 * `vsc-<basename>-<hash>` tag, which the CLI uses to detect "image already built,
 * skip rebuild" on the next `up`; deleting or repointing that tag would force a
 * rebuild on every `devc attach`. `docker tag` is idempotent/overwriting, so calling
 * this on every `startContainer` keeps the alias pointing at the current image even
 * after a rebuild. Swallows failures from either `docker` call.
 */
async function tagImageIfNeeded(
  containerId: string,
  name: string,
): Promise<void> {
  try {
    const imageId = await dockerInspect(containerId, '{{.Image}}');
    if (imageId === null) return;

    await output('docker', {
      args: ['tag', imageId, `${imageNameForContainerName(name)}:latest`],
      stdout: 'null',
      stderr: 'inherit',
    });
  } catch {
    // image alias tagging is cosmetic — never abort devc attach
  }
}

/**
 * Best-effort dump of captured `devcontainer up` stdout as `warning` lines
 * (stderr under the default sink — see `log.ts`) when a build fails. The CLI emits one JSON log record per line (typically
 * `{"type":"...","level":N,"text":"..."}`); we print each record's `text` field
 * when present, falling back to the raw line. This is the "print on failure"
 * diagnostic — stdout is otherwise consumed only to parse the final outcome JSON,
 * so postCreate/build detail on it would be invisible.
 */
function dumpBuildOutput(text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  logWarning('--- devcontainer up output ---');
  for (const line of trimmed.split('\n')) {
    try {
      const rec = JSON.parse(line);
      logWarning(
        typeof rec?.text === 'string' ? rec.text.replace(/\r?\n$/, '') : line,
      );
    } catch {
      logWarning(line);
    }
  }
  logWarning('--- end devcontainer up output ---');
}

/**
 * Fail-fast guard for the container-creating commands (attach/claude/up/exec):
 * throws if `localFolder` doesn't exist or isn't a directory, so a mistyped path
 * never reaches `devcontainer up` — which would otherwise try to build a brand-new
 * container for the bogus path. Lookup-only commands (status/stop/down/mounts) do
 * not use this: for them a missing directory simply has no matching container.
 */
export function assertLocalFolderExists(localFolder: string): void {
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(localFolder);
  } catch {
    throw new Error(`no such directory: ${localFolder}`);
  }
  if (!info.isDirectory()) {
    throw new Error(`not a directory: ${localFolder}`);
  }
}

/** Extra knobs for the image build performed by `devcontainer up`. */
export interface StartOptions {
  /** Pass `--build-no-cache`, so the image is rebuilt from scratch. */
  noCache?: boolean;
  /** The devcontainer CLI to run `up` through. Defaults to {@link nodeDevcontainerRunner}. */
  devcontainer?: DevcontainerRunner;
  /**
   * Runs once the merged config is written and before `devcontainer up`. A throw aborts the start
   * with nothing created. The CLI uses it to create the devc-bridge key directory the merged
   * config bind-mounts — a mount source must exist before `up` — which core deliberately does
   * not do itself: see `bridge.ts`'s header.
   */
  beforeUp?: (merged: MergedConfig) => Promise<void>;
  /**
   * Runs after the container is up and named, before `startContainer` resolves. A throw
   * propagates — the container stays up. The CLI uses it to write or refresh the devc-bridge
   * policy, which needs the live mount table.
   */
  afterUp?: (merged: MergedConfig, info: ContainerInfo) => Promise<void>;
}

/**
 * Builds the full `devcontainer up` argv. Pure/exported for unit testing, in the same spirit as
 * {@link dockerExecArgv}.
 *
 * There are no per-mount, per-env or per-Feature args any more: everything the overlay
 * contributes is already inside the merged config at `mergedConfigPath` (see
 * {@link import("./merged_config.ts").ensureMergedConfig}), which is the whole point of merging
 * rather than translating to flags.
 *
 * How that file is delivered is the one thing `mode` decides, and the difference matters:
 *
 * - **`project`** → `--override-config`. The CLI takes the config's *content* from this file but
 *   still records the project's own `.devcontainer/devcontainer.json` as `configFilePath`, so
 *   relative `build.dockerfile`/`context`/`dockerComposeFile` and local Features resolve where
 *   the project meant them to, and the container keeps the identity labels it has always had
 *   (so VS Code still matches it).
 * - **`zero-config`** → `--config`. There is no project config to anchor to, and the merged file
 *   is the config path for every purpose. Deliberately *not* `--override-config` here: that
 *   would record `<project>/.devcontainer/devcontainer.json` — the same identity a later
 *   `devc init` produces — so devc would silently reuse this container for a project that had
 *   since gained its own config.
 *
 * **`--no-lockfile` is unconditional**, and it is load-bearing in both modes. The CLI otherwise
 * writes a `devcontainer-lock.json` beside whatever it recorded as `configFilePath`, pins every
 * floating Feature reference (`agents:0`) to the digest it first resolved, and honours that pin
 * forever after. Neither place that file lands is one devc may leave it in:
 *
 * - `zero-config` → `~/.cache/devc/projects/<key>/`, which no user ever looks in. A Feature that
 *   later gains a `mounts`/`containerEnv`/anything declaration is still fetched at its old
 *   version, silently and permanently. That is the whole of the
 *   `.plans/pending/zero-config-feature-mounts.md` bug: `agents`' and `node-nvmrc`'s declared
 *   volumes never reached the container because a lock written before they existed kept
 *   resolving `0.1.0`.
 * - `project` → the user's own `.devcontainer/`, which makes devc write a generated file into a
 *   repo that need not know devc exists — the exact thing
 *   {@link import("./merged_config.ts").ensureMergedConfig}'s header refuses to do — and the
 *   Features it locks are devc's injected ones, not the project's.
 *
 * The pinning is no loss: the effective config is recomputed from its layers on every run, so a
 * lock is the one thing that made a devc container *not* a pure function of its current inputs.
 * Anyone who wants a version pinned writes it in the reference (`agents:0.2.2`), which devc
 * passes through untouched.
 */
export function buildUpArgs(input: {
  localFolder: string;
  worktree: boolean;
  rebuild: boolean;
  noCache: boolean;
  /** The merged effective config to run. */
  mergedConfigPath: string;
  /** Which flag carries it — see above. */
  mode: ConfigMode;
  /**
   * `name=value` labels passed as `--id-label`, which replace the CLI's own
   * `devcontainer.local_folder` / `devcontainer.config_file` identity: the container carries these
   * instead and `up` finds an existing one by them. devc never sets this (its containers are found
   * by `local_folder`); a consumer whose containers devc must not pick up does.
   */
  idLabels?: readonly string[];
}): string[] {
  const args = ['up', '--workspace-folder', input.localFolder, '--no-lockfile'];
  if (input.worktree) args.push('--mount-git-worktree-common-dir');
  if (input.rebuild) args.push('--remove-existing-container');
  if (input.noCache) args.push('--build-no-cache');
  for (const label of input.idLabels ?? []) args.push('--id-label', label);
  args.push(...configFlag(input.mode, input.mergedConfigPath));
  return args;
}

/**
 * The outcome object `devcontainer up` prints as its final stdout line, or null when there is no
 * output or that line is not JSON. Whether it says `success` is the caller's to check (its
 * `outcome` field); on success it carries `containerId`, `remoteUser` and
 * `remoteWorkspaceFolder`. Pure/exported for a consumer that runs `up` through
 * {@link buildUpArgs} itself.
 */
export function parseUpOutcome(text: string): Record<string, unknown> | null {
  const lines = text.trim().split('\n').filter(Boolean);
  if (lines.length === 0) return null;
  try {
    const result = JSON.parse(lines[lines.length - 1]);
    return typeof result === 'object' && result !== null &&
        !Array.isArray(result)
      ? result
      : null;
  } catch {
    return null;
  }
}

/** How the merged config is delivered — see {@link buildUpArgs}. */
function configFlag(mode: ConfigMode, mergedConfigPath: string): string[] {
  return [
    mode === 'project' ? '--override-config' : '--config',
    mergedConfigPath,
  ];
}

/**
 * The `devcontainer read-configuration` argv {@link connectionFor} runs: `up`'s workspace and
 * config flags, so the CLI resolves the same workspace folder `up` would, pointed at one
 * container by id. With `--container-id`, `--include-merged-configuration` reads that container's
 * own metadata, so its `remoteUser` is the one `up` reports. There is no `--no-lockfile`:
 * `read-configuration` rejects it, and writes no lockfile anyway. Pure/exported for unit testing.
 */
export function buildReadConfigArgs(input: {
  localFolder: string;
  worktree: boolean;
  mergedConfigPath: string;
  mode: ConfigMode;
  containerId: string;
}): string[] {
  return [
    'read-configuration',
    '--workspace-folder',
    input.localFolder,
    ...(input.worktree ? ['--mount-git-worktree-common-dir'] : []),
    '--container-id',
    input.containerId,
    '--include-merged-configuration',
    ...configFlag(input.mode, input.mergedConfigPath),
  ];
}

/**
 * The two fields {@link connectionFor} needs from `read-configuration`'s output (its last line
 * is one JSON object): `workspace.workspaceFolder`, which is the value `up` reports as
 * `remoteWorkspaceFolder`, and `mergedConfiguration.remoteUser`, absent when nothing sets one.
 * Throws when there is no workspace folder. Pure/exported for unit testing.
 */
export function parseReadConfiguration(
  stdout: string,
): { workspaceFolder: string; remoteUser?: string } {
  const lines = stdout.trim().split('\n').filter(Boolean);
  // deno-lint-ignore no-explicit-any
  let result: any;
  try {
    result = JSON.parse(lines[lines.length - 1] ?? '');
  } catch {
    throw new Error('devcontainer read-configuration printed no configuration');
  }
  const workspaceFolder = result?.workspace?.workspaceFolder;
  if (typeof workspaceFolder !== 'string' || workspaceFolder === '') {
    throw new Error(
      'devcontainer read-configuration reported no workspace folder',
    );
  }
  const remoteUser = result?.mergedConfiguration?.remoteUser;
  return typeof remoteUser === 'string' && remoteUser !== ''
    ? { workspaceFolder, remoteUser }
    : { workspaceFolder };
}

/**
 * The user `up` reports, given the merged `remoteUser` and the container's `Config.User`: the
 * first that is set, else `root`, and only its user part (`user:group` → `user`; uid `0` →
 * `root`), as the CLI's own resolution does. Pure/exported for unit testing.
 */
export function resolveRemoteUserName(
  mergedRemoteUser: string | undefined,
  configUser: string,
): string {
  const spec = mergedRemoteUser || configUser.trim() || 'root';
  const user = spec.split(':')[0];
  return user === '0' || user === '' ? 'root' : user;
}

/**
 * Re-derives `remoteEnv` from the merged config — `docker exec` never sees it otherwise. One call
 * over one object: the overlay's own `remoteEnv` is already folded into it, so there is no second
 * layer to apply. Shared by {@link startContainer} and {@link connectionFor}, so the two ways of
 * reaching a container cannot drift apart. `${containerWorkspaceFolder}` resolves against the
 * CLI's own workspace folder, and `${containerEnv:…}` against the started container's
 * environment.
 */
async function deriveRemoteEnv(
  merged: MergedConfig,
  containerId: string,
  remoteWorkspaceFolder: string,
  localFolder: string,
): Promise<Record<string, string>> {
  return resolveRemoteEnv(
    merged.config,
    remoteWorkspaceFolder,
    localFolder,
    await inspectContainerEnv(containerId),
  );
}

/** The outcome `description` the CLI gives when `initializeCommand` exits non-zero. */
const INIT_FAILED = 'The initializeCommand in the devcontainer.json failed.';

/**
 * The lines a failed `up`'s error gains when a bind mount source is missing on the host, or `''`.
 * Added after the CLI's own message, which is kept: where the check in `initializeCommand` was
 * skipped (an object-form command, win32), the failure is a later one (the image build, the
 * container create) and that message names it. A failed `initializeCommand` is told apart in
 * {@link startContainer}, whose error is then this note alone.
 */
function missingSourcesNote(merged: MergedConfig, localFolder: string): string {
  const missing = missingMountSources(merged.config, localFolder);
  if (missing.length === 0) return '';
  return [
    '',
    'bind mount source(s) missing on the host:',
    ...missing.map((m) => `  ${m.source} (target ${m.target})`),
  ].join('\n');
}

export async function startContainer(
  localFolder: string,
  rebuild = false,
  opts: StartOptions = {},
): Promise<ContainerInfo> {
  // Guard before any git/docker/devcontainer work so a bad path fails fast
  // instead of spinning up a container for it.
  assertLocalFolderExists(localFolder);

  // Both mount sources must exist before `devcontainer up` runs: a bind mount with a missing
  // source is a hard error, not an auto-created directory.
  //
  // Announced on creation only, and separately — this is the one place a devc user is told these
  // directories exist, so the notice has to distinguish them. They do very different things:
  // `.claude` IS the container's ~/.claude, while `claude-seed` does nothing at all until the
  // agents Feature's `claudeSeed` option is turned on.
  const claudeHome = await ensureClaudeConfigDir(
    CLAUDE_HOME_HOST_DIR,
    'devc container ~/.claude directory',
  );
  if (claudeHome.created) {
    logNotice(
      `devc: created ${
        displayPath(CLAUDE_HOME_HOST_DIR)
      } — this directory IS the container's ~/.claude, shared by every devc container on this machine. Put CLAUDE.md, settings.json, statusline.sh here; Claude Code writes its login here too.`,
    );
  }

  const seed = await ensureClaudeConfigDir();
  if (seed.created) {
    logNotice(
      `devc: created ${
        displayPath(CLAUDE_SEED_HOST_DIR)
      } — the agents Feature's optional seed. It does nothing unless you set "claudeSeed": true; the directory above is where your Claude config normally goes.`,
    );
  }

  const worktree = await isGitWorktree(localFolder);

  // The effective config: the base config (the project's own, or the materialized bundled
  // default) with devc's own layer and both `devc.json` overlays merged in, written to this
  // project's cache directory. The `devc.json` overlay applies in *both* modes — a project with
  // its own config is exactly the case where a dev most often wants a local, gitignored mount —
  // and nothing is ever written into the project itself, so its `.devcontainer/` stays
  // standalone.
  const merged = await ensureMergedConfig(localFolder);
  // Named on every start, not only by `devc status`: a repo devc cannot freeze is a host-execution
  // path the user believes is closed.
  for (const row of merged.unprotectedRows) {
    logWarning(
      unprotectedRowWarning(row, displayPath(unfoldHome(row.source))),
    );
  }
  await opts.beforeUp?.(merged);

  // A malformed mount spec fails container create, after the image build. Refused here, before
  // anything runs. Missing sources are not checked here: `initializeCommand` may yet create them,
  // so that check is appended to it in the merged config (see `mount_check.ts`).
  const problems = mountSpecProblems(merged.config, localFolder);
  if (problems.length > 0) {
    throw new Error(
      [
        `invalid mount(s) in the merged config ${displayPath(merged.path)}:`,
        ...problems.map((p) => `  ${p.entry}: ${p.reason}`),
      ].join('\n'),
    );
  }

  const args = buildUpArgs({
    localFolder,
    worktree,
    rebuild,
    noCache: opts.noCache === true,
    mergedConfigPath: merged.path,
    mode: merged.mode,
  });

  // The devcontainer CLI is a `DevcontainerRunner`, not resolved from PATH — see
  // `devcontainer.ts`. Same argv, same captured stdout the PATH binary produced.
  const runner = opts.devcontainer ?? nodeDevcontainerRunner;
  const { code, stdout: text } = await runner.run(args);

  // devcontainer up emits one JSON object per line; the final line is the outcome
  if (text.trim() === '') {
    dumpBuildOutput(text);
    throw new Error(
      `devcontainer up failed with exit code ${code} (no output)${
        missingSourcesNote(merged, localFolder)
      }`,
    );
  }

  // deno-lint-ignore no-explicit-any
  const result: any = parseUpOutcome(text);
  if (result === null) {
    // The final line wasn't the expected outcome JSON — surface everything so
    // the real error (build/postCreate failure, etc.) isn't lost.
    throw new Error(
      `devcontainer up failed with exit code ${code} (unparseable output)${
        missingSourcesNote(merged, localFolder)
      }`,
    );
  }

  if (result.outcome !== 'success') {
    // `initializeCommand` failed with a source missing: devc's own check stopped it, or the
    // project's command (which runs first) did. Either way the CLI's `message` is only
    // `Command failed: <the whole command text>`, with no output or status, and stdout holds
    // nothing but that outcome; what the command printed is above, on the CLI's stderr. So
    // neither is repeated, and the error says only what failed and which sources are missing,
    // without claiming which of the two stopped it.
    const missing = missingSourcesNote(merged, localFolder);
    if (result.description === INIT_FAILED && missing !== '') {
      throw new Error(`devcontainer up failed: ${INIT_FAILED}${missing}`);
    }
    dumpBuildOutput(text);
    throw new Error(
      `devcontainer up failed: ${result.message ?? JSON.stringify(result)}${
        missingSourcesNote(merged, localFolder)
      }`,
    );
  }

  const name = await containerNameForLocalFolder(localFolder);
  await renameContainerIfNeeded(result.containerId, name, localFolder);
  await tagImageIfNeeded(result.containerId, name);

  // After the `up`, so `${containerWorkspaceFolder}` resolves against the CLI's own
  // `remoteWorkspaceFolder`, and `${containerEnv:…}` has a started container to read from.
  const remoteEnv = await deriveRemoteEnv(
    merged,
    result.containerId,
    result.remoteWorkspaceFolder,
    localFolder,
  );

  const info: ContainerInfo = {
    containerId: result.containerId,
    remoteUser: result.remoteUser,
    remoteWorkspaceFolder: result.remoteWorkspaceFolder,
    remoteEnv,
  };
  await refreshLoginEnv(merged, info);
  await opts.afterUp?.(merged, info);
  return info;
}

/**
 * How to reach a container that is already running, without `devcontainer up`: the same
 * {@link ContainerInfo} {@link startContainer} returns. For a consumer that observes containers
 * rather than starting them (`devc web`), which must not pay for — or cause the side effects of —
 * an `up` (the rename, the image tag, the CLI's start hooks).
 *
 * Recomputes the merged config ({@link ensureMergedConfig}), so a config edit since the start is
 * reflected exactly as the next `devc attach` would see it. The workspace folder and `remoteUser`
 * come from the devcontainer CLI itself (`read-configuration`, see {@link buildReadConfigArgs}),
 * not from a re-implementation of its git-root and worktree rules; `remoteEnv` from the same
 * {@link deriveRemoteEnv} `startContainer` uses.
 *
 * Throws on what `startContainer` would fail on before `up` (a missing folder, a merged config
 * that does not load), and on a failed `read-configuration`.
 */
export async function connectionFor(
  localFolder: string,
  containerId: string,
  opts: { devcontainer?: DevcontainerRunner } = {},
): Promise<ContainerInfo> {
  assertLocalFolderExists(localFolder);
  const [merged, worktree] = await Promise.all([
    ensureMergedConfig(localFolder),
    isGitWorktree(localFolder),
  ]);
  const runner = opts.devcontainer ?? nodeDevcontainerRunner;
  const { code, stdout } = await runner.run(buildReadConfigArgs({
    localFolder,
    worktree,
    mergedConfigPath: merged.path,
    mode: merged.mode,
    containerId,
  }));
  if (code !== 0) {
    throw new Error(
      `devcontainer read-configuration failed with exit code ${code}`,
    );
  }
  const read = parseReadConfiguration(stdout);
  const [configUser, remoteEnv] = await Promise.all([
    dockerInspect(containerId, '{{.Config.User}}'),
    deriveRemoteEnv(merged, containerId, read.workspaceFolder, localFolder),
  ]);
  const info: ContainerInfo = {
    containerId,
    remoteUser: resolveRemoteUserName(read.remoteUser, configUser ?? ''),
    remoteWorkspaceFolder: read.workspaceFolder,
    remoteEnv,
  };
  // A config edit since the start reaches login shells (herdr-core terminals) too.
  await refreshLoginEnv(merged, info);
  return info;
}

/**
 * Recreate the container for `localFolder` from scratch: `devcontainer up` with
 * `--remove-existing-container` (plus `--build-no-cache` when asked). This — not an
 * image-only build — is what makes a `devcontainer.json` change take effect, because
 * mounts are bound at container-create time.
 *
 * Backs both `devc build` and the `devc config` post-apply rebuild prompt.
 */
export function rebuildContainer(
  localFolder: string,
  opts: StartOptions = {},
): Promise<ContainerInfo> {
  return startContainer(localFolder, true, opts);
}

/**
 * Stops the running container for `localFolder`. Resolves `true` when one was
 * stopped, `false` when no running container matched — so the caller can report
 * "stopped" and "there was nothing to stop" differently.
 */
export async function stopContainer(localFolder: string): Promise<boolean> {
  const found = await findContainer(localFolder, false);
  if (found === null) return false;

  // `docker stop`/`docker rm` echo the container id they acted on; discard that so the
  // caller's own "Stopped/Removed container for <folder>" line is the only output.
  await output('docker', {
    args: ['stop', found.id],
    stdout: 'null',
    stderr: 'inherit',
  });
  return true;
}

/**
 * Stops (if running) and removes the container for `localFolder`. After this, the
 * next `devc attach` for `localFolder` creates a brand-new container.
 *
 * Resolves `true` when a container was removed, `false` when no container (running
 * or stopped) matched — so the caller can report "removed" and "there was nothing
 * to remove" differently.
 */
export async function downContainer(localFolder: string): Promise<boolean> {
  const found = await findContainer(localFolder, true);
  if (found === null) return false;

  if (found.state === 'running') {
    await output('docker', {
      args: ['stop', found.id],
      stdout: 'null',
      stderr: 'inherit',
    });
  }

  await output('docker', {
    args: ['rm', found.id],
    stdout: 'null',
    stderr: 'inherit',
  });
  return true;
}
