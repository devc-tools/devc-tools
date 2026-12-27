// `devc __hc-via <localFolder> <line>`: the relay herdr-core reaches a devc container's machine
// through (`hc machine add --via '<self> __hc-via <folder>'`; herdr-core appends the shell line
// to run there as the last argument). It finds the project's **running** container and runs the
// line in it with `docker exec -i` built by devc-core's `dockerExecArgv`, as every other devc
// exec: stdin, stdout and stderr passed straight through, no TTY, nothing of its own on stdout.
// It never starts a container; when it can't reach one it exits 1 with one stderr line, which
// herdr-core shows as the machine's `why`. Hidden: not in `help.ts`. See
// `.plans/devc-web-hc.md` (C3).

import { shellQuote } from '@devc-tools/core/mount_check.ts';
import {
  type ContainerInfo,
  dockerExecArgv,
  runningContainerId,
} from '@devc-tools/core/container.ts';

/** The hidden subcommand. */
export const HC_VIA_SUBCOMMAND = '__hc-via';

/**
 * The `--via` command for `localFolder`'s machine: `self` (this devc's own argv, as
 * `host_starts.ts`'s `selfArgv` makes it), the subcommand, and the folder, shell-quoted.
 */
export function hcViaCommand(self: string[], localFolder: string): string {
  return viaCommand(self, hcViaTail(localFolder));
}

/** The `--via` command that runs this devc (`self`) with `tail`, a hidden subcommand's words. */
export function viaCommand(self: string[], tail: string): string {
  return self.map(shellQuote).join(' ') + tail;
}

/** The tail every devc machine's `target` ends with, whoever's devc binary it names. */
export function hcViaTail(localFolder: string): string {
  return ` ${HC_VIA_SUBCOMMAND} ${shellQuote(localFolder)}`;
}

/** The `docker` argv that runs `line` in the container. */
export function hcViaDockerArgv(info: ContainerInfo, line: string): string[] {
  return dockerExecArgv(info, {
    interactive: true,
    cmd: ['sh', '-c', line],
  });
}

/** What the relay needs from the outside; tests replace it. */
export interface HcViaDeps {
  runningId(localFolder: string): Promise<string | null>;
  connection(localFolder: string, id: string): Promise<ContainerInfo>;
  /** Runs `docker <args>` with the relay's own stdio; resolves its exit code. */
  docker(args: string[]): Promise<number>;
  err(line: string): void;
}

/** The relay: resolves the exit code to leave with. */
export async function runHcVia(
  args: string[],
  deps: HcViaDeps,
): Promise<number> {
  const [localFolder, line] = args;
  if (!localFolder || line === undefined || args.length !== 2) {
    deps.err(`devc: usage: devc ${HC_VIA_SUBCOMMAND} <folder> <line>`);
    return 2;
  }
  let id: string | null;
  try {
    id = await deps.runningId(localFolder);
  } catch (e) {
    deps.err(`devc: ${localFolder}: ${message(e)}`);
    return 1;
  }
  if (id === null) {
    deps.err(`devc: ${localFolder}: container is not running`);
    return 1;
  }
  let info: ContainerInfo;
  try {
    info = await deps.connection(localFolder, id);
  } catch (e) {
    deps.err(`devc: ${localFolder}: cannot reach the container: ${message(e)}`);
    return 1;
  }
  return await deps.docker(hcViaDockerArgv(info, line));
}

function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split('\n')[0];
}

/** The real deps: `docker ps`, the CLI's `connectionFor`, `docker exec` with inherited stdio. */
export function defaultHcViaDeps(
  connection: HcViaDeps['connection'],
): HcViaDeps {
  return {
    runningId: runningContainerId,
    connection,
    docker: async (args) => {
      const { code } = await new Deno.Command('docker', {
        args,
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
      }).output();
      return code;
    },
    err: (line) => console.error(line),
  };
}
