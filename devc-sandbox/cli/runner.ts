// The one seam to `docker`, `gh` and `git` on the host. The real runner is devc-core's
// `exec.ts`; tests pass a fake that records argv and answers from a script.

import { output, status } from '@devc-tools/core/exec.ts';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Stream stdout/stderr to the terminal instead of capturing them (a long `docker build`). */
  inherit?: boolean;
}

export interface Runner {
  /**
   * Runs `cmd` to completion. Rejects only when it cannot be started (devc-core's message for a
   * missing binary: `<cmd> not found on PATH — …`); a non-zero exit resolves.
   */
  run(cmd: string, args: string[], opts?: RunOptions): Promise<RunResult>;
  /** Runs `cmd` with the terminal's stdin/stdout/stderr; resolves with its exit code. */
  interactive(cmd: string, args: string[]): Promise<number>;
}

const decoder = new TextDecoder();

export const realRunner: Runner = {
  async run(cmd, args, opts = {}) {
    const res = await output(cmd, {
      args,
      stdin: 'null',
      stdout: opts.inherit ? 'inherit' : 'piped',
      stderr: opts.inherit ? 'inherit' : 'piped',
    });
    return {
      code: res.code,
      stdout: decoder.decode(res.stdout),
      stderr: decoder.decode(res.stderr),
    };
  },
  async interactive(cmd, args) {
    const { code } = await status(cmd, {
      args,
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    });
    return code;
  },
};

/** True when `err` is devc-core's "binary not on PATH" failure. */
export function isMissingBinary(err: unknown): boolean {
  return err instanceof Error && / not found on PATH/.test(err.message);
}
