// Where a service's credential comes from, on the host: the `credential.source` key every service
// block has (`services.<name>.credential.source`), validated here, and read here at `up`. Shared
// by every service. The value is never printed: it goes only to the proxy's credential file.

import { isNotFound } from '@devc-tools/core/errors.ts';
import { EXIT, SandboxError, usageError } from './errors.ts';
import { isMissingBinary, type Runner } from './runner.ts';

/**
 * A credential source: exactly one of an environment variable's name, a file's path (`~`
 * expands) or a command's argv (no shell; stdout is the credential).
 */
export type CredentialSource =
  | { env: string }
  | { file: string }
  | { command: string[] };

/** What reading a credential needs from the host. */
export interface CredentialHost {
  runner: Runner;
  /** The host user's home, for `~` in a `file`. */
  home: string;
  /** An environment variable of the terminal `up` runs in. */
  env(name: string): string | undefined;
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KINDS = ['env', 'file', 'command'] as const;

function fail(key: string, why: string): never {
  throw usageError(`config.jsonc: ${key}: ${why}`);
}

/**
 * Validates a `credential.source` value (config validation; nothing is run or read). Exit 2
 * naming `key` (e.g. `services.github.credential.source`).
 */
export function parseCredentialSource(
  v: unknown,
  key: string,
): CredentialSource {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    fail(key, 'exactly one of env, file, command');
  }
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!(KINDS as readonly string[]).includes(k)) {
      fail(`${key}.${k}`, 'unknown key');
    }
  }
  const given = KINDS.filter((k) => k in o);
  if (given.length !== 1) fail(key, 'exactly one of env, file, command');
  if ('env' in o) {
    if (typeof o.env !== 'string' || !ENV_NAME_RE.test(o.env)) {
      fail(
        `${key}.env`,
        'must be an environment variable name, e.g. "GH_SBX_TOKEN"',
      );
    }
    return { env: o.env };
  }
  if ('file' in o) {
    const f = o.file;
    if (typeof f !== 'string' || f === '') {
      fail(`${key}.file`, 'must be a non-empty path');
    }
    if (!f.startsWith('/') && f !== '~' && !f.startsWith('~/')) {
      fail(`${key}.file`, `"${f}" must be an absolute path or start with ~/`);
    }
    // deno-lint-ignore no-control-regex
    if (/[\x00-\x1f\x7f]/.test(f)) {
      fail(`${key}.file`, 'must not contain a control character');
    }
    return { file: f };
  }
  const c = o.command;
  if (
    !Array.isArray(c) || c.length === 0 ||
    c.some((a) => typeof a !== 'string' || a === '')
  ) {
    fail(
      `${key}.command`,
      'must be a non-empty list of non-empty strings: the program, then its arguments (no shell)',
    );
  }
  return { command: [...c] as string[] };
}

/** `path` with a leading `~` expanded to `home`. */
export function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  return path.startsWith('~/') ? `${home}${path.slice(1)}` : path;
}

/** The value, trimmed; an error naming `where` when it is empty (spaces and lines allowed). */
function wholeValue(
  raw: string,
  key: string,
  where: string,
  empty: string,
  _many: string,
): string {
  const value = raw.trim();
  if (value === '') {
    throw new SandboxError(`${key}: ${where} ${empty}`, EXIT.missing);
  }
  return value;
}

/** The value, trimmed; an error naming `where` unless it is one non-empty token. */
function oneWord(
  raw: string,
  key: string,
  where: string,
  empty: string,
  many: string,
): string {
  const value = raw.trim();
  if (value === '') {
    throw new SandboxError(`${key}: ${where} ${empty}`, EXIT.missing);
  }
  if (/\s/.test(value)) {
    throw new SandboxError(`${key}: ${where} ${many}`, EXIT.missing);
  }
  return value;
}

/**
 * Reads the credential `source` names, on the host. `key` is the config key it came from (e.g.
 * `services.github.credential.source`), named in every error. Errors: an unset or empty variable, a
 * missing or empty file, a failing or silent command, or more than one word are exit 3; a file
 * group or others can read or write is exit 2 (with the `chmod 600` to run). The value is never
 * part of a message. `whole`: the value is a document (the gcloud login's JSON), trimmed but
 * not held to one word.
 */
export async function readCredential(
  source: CredentialSource,
  key: string,
  host: CredentialHost,
  opts: { whole?: boolean } = {},
): Promise<string> {
  const oneToken = opts.whole === true ? wholeValue : oneWord;
  if ('env' in source) {
    const raw = host.env(source.env);
    if (raw === undefined || raw.trim() === '') {
      throw new SandboxError(
        `${key}: the environment variable ${source.env} is ${
          raw === undefined ? 'not set' : 'empty'
        } in this terminal; set it to the credential, then try again`,
        EXIT.missing,
      );
    }
    return oneToken(
      raw,
      key,
      `the environment variable ${source.env}`,
      'is empty',
      'holds more than one word; it must hold only the credential',
    );
  }
  if ('file' in source) {
    const path = expandHome(source.file, host.home);
    let info: Deno.FileInfo;
    try {
      info = await Deno.stat(path);
    } catch (err) {
      if (isNotFound(err)) {
        throw new SandboxError(`${key}: no file at ${path}`, EXIT.missing);
      }
      throw new SandboxError(
        `${key}: cannot read ${path}: ${(err as Error).message}`,
      );
    }
    if (!info.isFile) {
      throw usageError(`${key}: ${path} is not a file`);
    }
    if (info.mode !== null && (info.mode & 0o077) !== 0) {
      throw usageError(
        `${key}: ${path} can be read or written by other users; run "chmod 600 ${path}", then try again`,
      );
    }
    let text: string;
    try {
      text = await Deno.readTextFile(path);
    } catch (err) {
      throw new SandboxError(
        `${key}: cannot read ${path}: ${(err as Error).message}`,
      );
    }
    return oneToken(
      text,
      key,
      path,
      'is empty',
      'holds more than one word; it must hold only the credential',
    );
  }
  const [prog, ...args] = source.command;
  let res;
  try {
    res = await host.runner.run(prog, args);
  } catch (err) {
    if (isMissingBinary(err)) {
      throw new SandboxError(
        `${key}: the command "${prog}" is not installed (not on PATH)`,
        EXIT.missing,
      );
    }
    throw err;
  }
  if (res.code !== 0) {
    const why = res.stderr.trim().split('\n')[0] ?? '';
    throw new SandboxError(
      `${key}: the command "${prog}" failed (exit code ${res.code}); it must print the credential${
        why === '' ? '' : `: ${why}`
      }`,
      EXIT.missing,
    );
  }
  return oneToken(
    res.stdout,
    key,
    `the command "${prog}"`,
    'printed nothing; it must print the credential',
    'printed more than one word; it must print only the credential',
  );
}
