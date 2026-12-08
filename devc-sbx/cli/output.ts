// Output layouts shared by the commands.

/** The column a hint's note starts at. */
const HINT_NOTE_COLUMN = 24;
/** A longer command puts its note on the next line. */
const HINT_COMMAND_MAX = 20;

/**
 * Hint rows: a blank line, then each row as two spaces and the command, its note at column 24;
 * a command longer than 20 characters puts its note on the next line, indented to column 24.
 */
export function hintLines(
  rows: Array<[command: string, note: string]>,
): string[] {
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
