// OSC 52, a program setting the clipboard: `ESC ] 52 ; <targets> ; <base64> BEL`. An agent in a
// container has no other way to reach the user's clipboard (on a Mac host Claude Code runs
// `pbcopy` instead), so a selection it makes itself, with mouse reporting on, arrives as this.

import { decodeBase64 } from './input.js';

/**
 * The text an OSC 52 sequence's data (what follows `52;`) puts on the clipboard, or null for one
 * that sets nothing: a query (`?`, never answered: a program may not read the clipboard), a clear
 * (empty data), or data that is not base64.
 *
 * @param {string} data  `<targets>;<base64>`, e.g. `c;aGVsbG8=`
 * @returns {string | null}
 */
export function osc52Text(data) {
  const semi = data.indexOf(';');
  if (semi < 0) return null;
  const payload = data.slice(semi + 1);
  if (payload === '' || payload === '?') return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      decodeBase64(payload),
    );
    return text === '' ? null : text;
  } catch {
    return null;
  }
}
