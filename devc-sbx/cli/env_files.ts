// The `.env` files whose variables `${localEnv:NAME}` reads in a `services.github.repos` key or
// a value under `services` (`config.ts`). Read on this machine only: the sandbox never sees
// them. The terminal's own environment is never read for these.

import { isNotFound } from '@devc-tools/core/errors.ts';
import { usageError } from './errors.ts';
import { tildePath } from './output.ts';

/** A variable name in a `.env` file and in `${localEnv:NAME}`. */
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

/** A variable's value and the file (its path as given) that set it. */
export interface EnvValue {
  value: string;
  file: string;
}

/**
 * One `.env` file's text parsed: `NAME=value` lines (an optional `export ` prefix), blank and `#`
 * lines ignored, the value trimmed and one pair of matching outer quotes removed (nothing inside
 * unescaped), a later line for a name winning. Any other line is exit 2 naming `label` and the
 * line number, never the line's text (it may hold a secret).
 */
export function parseEnvText(text: string, label: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const m = LINE_RE.exec(line);
    if (m === null) throw usageError(`${label}:${i + 1}: not NAME=value`);
    let value = m[2].trim();
    if (
      value.length >= 2 && (value[0] === '"' || value[0] === "'") &&
      value[value.length - 1] === value[0]
    ) {
      value = value.slice(1, -1);
    }
    out.set(m[1], value);
  }
  return out;
}

/**
 * The variables of `files`, read in order, a later file's value replacing an earlier one's. A file
 * that does not exist is skipped; one that cannot be read is exit 2 naming it. Paths in messages
 * are shown with `~` for `home`.
 */
export async function readEnvFiles(
  files: readonly string[],
  home: string,
): Promise<Map<string, EnvValue>> {
  const vars = new Map<string, EnvValue>();
  for (const file of files) {
    const label = tildePath(file, home);
    let text: string;
    try {
      text = await Deno.readTextFile(file);
    } catch (err) {
      if (isNotFound(err)) continue;
      throw usageError(
        `${label} cannot be read (${
          err instanceof Error ? err.name : String(err)
        })`,
      );
    }
    for (const [name, value] of parseEnvText(text, label)) {
      vars.set(name, { value, file });
    }
  }
  return vars;
}
