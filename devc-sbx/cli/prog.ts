// The name devc-sbx was started under, for the commands its help and messages tell you to run.

import { argv0 } from 'node:process';

/** The fallback, and the name the product goes by everywhere else (paths, labels, the proxy). */
export const DEFAULT_PROG = 'devc-sbx';

/**
 * The program name to show for `argv0`: its last path part, so a symlink named `sbx`, or a shell
 * function that runs `exec -a sbx devc-sbx`, shows `sbx`. Falls back to `devc-sbx` when there is
 * no name, and when the name is Deno's own: `deno run main.ts` and `deno test` start as `deno`.
 */
export function progName(argv0: string | undefined): string {
  const name = (argv0 ?? '').split(/[\\/]/).pop() ?? '';
  return name === '' || /^deno(\.exe)?$/i.test(name) ? DEFAULT_PROG : name;
}

/** The name this process was started under (see {@link progName}). */
export const PROG = progName(argv0);
