// Output layouts shared by the commands: hint rows, how a hint names the sandbox, `~` paths,
// counts and the result headings. Results go to stdout; progress, warnings and errors to stderr.
import { PROG } from './prog.ts';

/** The column a hint's note starts at. */
const HINT_NOTE_COLUMN = 24;
/** A longer command puts its note on the next line. */
const HINT_COMMAND_MAX = 20;

/** A hint row: a command and what it does. */
export type Hint = [command: string, note: string];

/**
 * Hint rows: a blank line, then each row as two spaces and the command, its note at column 24;
 * a command longer than 20 characters puts its note on the next line, indented to column 24.
 * No rows: no lines.
 */
export function hintLines(rows: Hint[]): string[] {
  if (rows.length === 0) return [];
  const lines = [''];
  for (const [command, note] of rows) {
    const head = `  ${command}`;
    if (command.length > HINT_COMMAND_MAX) {
      lines.push(head, `${' '.repeat(HINT_NOTE_COLUMN)}${note}`);
    } else {
      lines.push(`${head.padEnd(HINT_NOTE_COLUMN)}${note}`);
    }
  }
  return lines;
}

/** The commands a hint or message names a sandbox for. */
export type NamedCommand =
  | 'up'
  | 'build'
  | 'clone'
  | 'down'
  | 'exec'
  | 'status'
  | 'rm';

/**
 * `devc-sbx <cmd>` with the sandbox's name as `cmd` needs it from the current folder: left out
 * when the current folder already names this sandbox; else `up` and `build` take it as `--name`.
 * `nameFromCwd`: for the NAME commands `resolveName` with no argument, for `up` and `build` the
 * sandbox a bare `up` starts there (named after the home); null when it could not be told.
 */
export function commandFor(
  cmd: NamedCommand,
  name: string,
  nameFromCwd: string | null,
): string {
  if (cmd === 'up' || cmd === 'build') {
    return name === nameFromCwd
      ? `${PROG} ${cmd}`
      : `${PROG} ${cmd} --name ${name}`;
  }
  return name === nameFromCwd ? `${PROG} ${cmd}` : `${PROG} ${cmd} ${name}`;
}

/** `path` with the home folder written `~` (`~/code/acme`); other paths as they are. */
export function tildePath(path: string, home: string): string {
  if (path === home) return '~';
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** `1 repo`, `2 repos`. */
export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** `2 repos, 1 worktree`; a zero count left out; both zero `no repos`. */
export function checkoutCounts(repos: number, worktrees: number): string {
  const parts = [];
  if (repos > 0) parts.push(plural(repos, 'repo'));
  if (worktrees > 0) parts.push(plural(worktrees, 'worktree'));
  return parts.length === 0 ? 'no repos' : parts.join(', ');
}

/** The result headings, each followed by the sandbox's name. */
export const HEADING = {
  up: 'Up:',
  alreadyUp: 'Already up:',
  rebuilt: 'Rebuilt:',
  down: 'Down:',
  notRunning: 'Not running:',
  repos: 'Repos:',
  removed: 'Removed:',
  status: 'Status:',
} as const;

/** A warning line for stderr: `devc-sbx: warning: <message>`. */
export function warning(message: string): string {
  return `${PROG}: warning: ${message}`;
}
