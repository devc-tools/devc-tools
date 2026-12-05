// Exit codes and the one error type every command throws for a user-facing failure.

/** `devc-sandbox`'s exit codes (see the README). */
export const EXIT = {
  ok: 0,
  /** A runtime failure: Docker refused something, a file could not be written. */
  runtime: 1,
  /** Bad arguments, a bad config, or a folder that cannot be protected. */
  usage: 2,
  /** Docker or `gh` missing, not running, or not logged in. */
  missing: 3,
  /** The git metadata audit found changes. */
  audit: 4,
} as const;

/** A failure whose message is written for the user, with the exit code it maps to. */
export class SandboxError extends Error {
  override name = 'SandboxError';
  constructor(message: string, readonly code: number = EXIT.runtime) {
    super(message);
  }
}

/** A {@link SandboxError} with exit code 2. */
export function usageError(message: string): SandboxError {
  return new SandboxError(message, EXIT.usage);
}
