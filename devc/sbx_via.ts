// `devc __sbx-via <host> <sandbox> <line>`: the relay herdr-core reaches a sandbox on another
// machine through (`hc machine add --via '<self> __sbx-via <host> <sandbox>'`; herdr-core appends
// the shell line to run there as the last argument). The ssh counterpart of `__hc-via`, which
// reaches a container on this machine: it looks `<host>` up in the global config's `sandboxHosts`
// and runs `devc-sbx exec <sandbox> -- sh -c <line>` there, stdin, stdout and stderr passed
// straight through, nothing of its own on stdout. Hidden: not in `help.ts`. See
// `.plans/archived/devc-web-remote-sandboxes.md`.

import { shellQuote } from '@devc-tools/core/mount_check.ts';
import {
  loadGlobalConfig,
  type SandboxHost,
  sandboxHostsFromConfig,
} from '@devc-tools/core/config.ts';
import { ensureSshControlDir, sshArgv } from './web/ssh_host.ts';

/** The hidden subcommand. */
export const SBX_VIA_SUBCOMMAND = '__sbx-via';

/** The tail a remote sandbox's machine's `target` ends with, whoever's devc binary it names. */
export function sbxViaTail(host: string, sandbox: string): string {
  return ` ${SBX_VIA_SUBCOMMAND} ${shellQuote(host)} ${shellQuote(sandbox)}`;
}

/** What the relay needs from the outside; tests replace it. */
export interface SbxViaDeps {
  hosts(): Promise<SandboxHost[]>;
  /** Runs `argv` with the relay's own stdio; resolves its exit code. */
  exec(argv: string[]): Promise<number>;
  err(line: string): void;
}

/** The relay: resolves the exit code to leave with. */
export async function runSbxVia(
  args: string[],
  deps: SbxViaDeps = defaultDeps,
): Promise<number> {
  const [name, sandbox, line] = args;
  if (!name || !sandbox || line === undefined || args.length !== 3) {
    deps.err(`devc: usage: devc ${SBX_VIA_SUBCOMMAND} <host> <sandbox> <line>`);
    return 2;
  }
  const host = (await deps.hosts()).find((h) => h.name === name);
  if (host === undefined) {
    deps.err(`devc: ${name} is not in "sandboxHosts" in devc's config`);
    return 1;
  }
  return await deps.exec(
    sshArgv(host, [
      ...host.devcSbx,
      'exec',
      sandbox,
      '--',
      'sh',
      '-c',
      line,
    ]),
  );
}

const defaultDeps: SbxViaDeps = {
  hosts: async () => sandboxHostsFromConfig(await loadGlobalConfig()).hosts,
  exec: async ([cmd, ...args]) => {
    await ensureSshControlDir().catch(() => {});
    const { code } = await new Deno.Command(cmd, {
      args,
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    }).output();
    return code;
  },
  err: (line) => console.error(line),
};
