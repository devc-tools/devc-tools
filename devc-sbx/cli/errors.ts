// Exit codes and the one error type every command throws for a user-facing failure.

/** `devc-sbx`'s exit codes (see the README). */
export const EXIT = {
  ok: 0,
  /** A runtime failure: Docker refused something, a file could not be written. */
  runtime: 1,
  /** Bad arguments, a bad config, or a folder that cannot be protected. */
  usage: 2,
  /** Docker or `gh` missing, not running, or not logged in. */
  missing: 3,
} as const;

/** A failure whose message is written for the user, with the exit code it maps to. */
export class SandboxError extends Error {
  override name = 'SandboxError';
  /** Printed as it is, without the `devc-sbx: ` prefix (the usage lines alone). */
  readonly bare: boolean;
  constructor(
    message: string,
    readonly code: number = EXIT.runtime,
    opts: { bare?: boolean } = {},
  ) {
    super(message);
    this.bare = opts.bare ?? false;
  }
}

/** A {@link SandboxError} with exit code 2. */
export function usageError(message: string): SandboxError {
  return new SandboxError(message, EXIT.usage);
}
