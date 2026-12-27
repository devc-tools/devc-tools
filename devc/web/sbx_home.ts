// A devc-sbx sandbox's home folder, read and committed to **on the machine it is on**: this one, or
// a `sandboxHosts` one over ssh. The home is a host folder holding the sandbox's config; the sandbox
// only has it read-only, with empty folders over `.devc-sbx/` and `mount/`, so its git would call
// those files deleted and could commit nothing. Every other repo of a sandbox is read in it.
//
// Host git is safe in the home because the sandbox can't write it: its `.git/config`, hooks and
// `.gitattributes` are the user's own. `mount/` is the exception, writable by agents, so git here is
// never given a path in it (`exclude`) and never looks into a submodule (`--ignore-submodules=all`:
// `git status` in one runs that repo's own config).

import { createHash } from 'node:crypto';
import { dirname } from 'jsr:@std/path';
import type { ContainerMount } from '@devc-tools/core/container.ts';
import type {
  BridgeRun,
  EnvExec,
  EnvFiles,
  Environment,
  ExecOutput,
  RunLimits,
} from './environment.ts';
import { execFiles } from './container_files.ts';
import { HostEnvironment, type HostShell } from './env_host.ts';
import { FilesError } from './files.ts';
import type { SshHost } from './ssh_host.ts';

/** The home's folder agents can write. */
const MOUNT = 'mount';

/** What reading and committing to a home uses of an environment. */
type HomeRunner = Pick<Environment, 'run' | 'runLimited' | 'files'>;

/** `cmd`, when it is a git that looks at the working tree, never looking into a submodule. */
export function homeGit(cmd: readonly string[]): string[] {
  if (cmd[0] !== 'git') return [...cmd];
  let i = 1;
  while (i < cmd.length && cmd[i].startsWith('-')) {
    i += cmd[i] === '-c' || cmd[i] === '-C' ? 2 : 1;
  }
  return cmd[i] === 'status' || cmd[i] === 'diff'
    ? [...cmd.slice(0, i + 1), '--ignore-submodules=all', ...cmd.slice(i + 1)]
    : [...cmd];
}

export class SandboxHome {
  readonly id: string;
  /** Pathspecs git here always gets: all but `mount/`. */
  readonly exclude = [`:(top,exclude)${MOUNT}`];
  readonly files: EnvFiles;
  readonly sandboxHost?: string;

  constructor(
    /** The project's folder: for another machine's, one that only stands for `path` there. */
    readonly localFolder: string,
    /** The home on its own machine. */
    readonly path: string,
    private readonly runner: HomeRunner,
    sandboxHost?: string,
  ) {
    this.id = `home-${
      createHash('sha256').update(localFolder, 'utf8').digest('hex')
        .slice(0, 16)
    }`;
    this.files = runner.files;
    if (sandboxHost !== undefined) this.sandboxHost = sandboxHost;
  }

  /** `x` with {@link homeGit}, and never a repo the home is merely inside of. */
  #safe(x: EnvExec): EnvExec {
    return {
      ...x,
      cmd: homeGit(x.cmd),
      env: { ...x.env, GIT_CEILING_DIRECTORIES: dirname(this.path) },
    };
  }

  runLimited(x: EnvExec, limits: RunLimits): Promise<BridgeRun> {
    return this.runner.runLimited(this.#safe(x), limits);
  }

  mounts(): Promise<ContainerMount[]> {
    return Promise.resolve([{
      type: 'bind',
      source: this.localFolder,
      destination: this.path,
      rw: true,
    }]);
  }
}

/** A home on this machine. */
export function localHome(folder: string, shell: HostShell): SandboxHome {
  return new SandboxHome(folder, folder, new HostEnvironment(folder, shell));
}

/** A home at `path` on another machine, `folder` standing for it. */
export function remoteHome(
  folder: string,
  path: string,
  host: SshHost,
): SandboxHome {
  return new SandboxHome(folder, path, remoteRunner(host, path), host.name);
}

/**
 * Run as `sh -c RUN_SCRIPT home <cwd> <seconds> <cmd>…`: under `timeout` where there is one, as
 * killing the ssh here does not end what it started there.
 */
const RUN_SCRIPT = [
  'cd -- "$1" || exit 1',
  's=$2; shift 2',
  'if command -v timeout >/dev/null 2>&1; then exec timeout -k 2 "$s" "$@"; fi',
  'exec "$@"',
].join('\n');

/** Run as `sh -c REAL_SCRIPT real <root> <path>`: the path with links followed, if under the root. */
const REAL_SCRIPT = [
  'r=$(realpath -- "$1") && p=$(realpath -- "$2") || exit 3',
  'case "$p/" in "$r"/*) printf %s "$p" ;; *) exit 4 ;; esac',
].join('\n');

const RUN_TIMEOUT_MS = 30_000;

function remoteRunner(host: SshHost, root: string): HomeRunner {
  const argv = (x: EnvExec, timeoutMs: number) => [
    'env',
    ...Object.entries(x.env ?? {}).map(([k, v]) => `${k}=${v}`),
    'sh',
    '-c',
    RUN_SCRIPT,
    'home',
    x.cwd ?? root,
    String(Math.ceil(timeoutMs / 1000)),
    ...x.cmd,
  ];
  const run = (x: EnvExec, input?: Uint8Array): Promise<ExecOutput> =>
    host.run(argv(x, RUN_TIMEOUT_MS), RUN_TIMEOUT_MS + 3_000, input);
  const files = execFiles({ run });
  /** `path` confined to the home, links followed: an agent may have put one in `mount/`. */
  const real = async (path: string): Promise<string> => {
    const out = await run({
      cmd: ['sh', '-c', REAL_SCRIPT, 'real', root, path],
    });
    if (out.code === 0) return new TextDecoder().decode(out.stdout);
    throw out.code === 4
      ? new FilesError('forbidden', `${path} is outside the project`)
      : new FilesError('not_found', `${path} does not exist`);
  };
  const readOnly = () =>
    Promise.reject(new FilesError('forbidden', 'read-only from here'));
  return {
    run,
    runLimited: (x, limits) =>
      host.capped(argv(x, limits.timeoutMs), {
        ...limits,
        timeoutMs: limits.timeoutMs + 3_000,
      }),
    files: {
      list: async (path) => files.list(await real(path)),
      read: async (path) => files.read(await real(path)),
      readBytes: async (path, max) => files.readBytes(await real(path), max),
      create: readOnly,
      rename: readOnly,
      delete: readOnly,
      write: readOnly,
      writeText: readOnly,
      writeImage: readOnly,
    },
  };
}
