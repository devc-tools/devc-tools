// A host terminal's colors, as devc-desktop sends them (`host-term:color`, a slot's `color`):
// xterm.js's `theme` and `minimumContrastRatio` for View → Host Terminal Color's theme in the
// current mode (`hostTerminalOptions` in devc-desktop's `main/policy.ts`). Replaced outright on
// each change, so no light color survives a switch to dark. Used by devc-desktop's drawer
// (bundled) and by `/main`'s host tiles (`host-slots.js`). See
// `.plans/archived/host-terminal-themes.md`.

/**
 * @typedef {object} TermColors
 * @property {Record<string, string>} theme
 * @property {number} minimumContrastRatio
 */

/** `#rgb`, `#rrggbb` or `#rrggbbaa`: what `terminalTheme` produces. */
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * The colors in `v`, or null for anything else.
 *
 * @param {unknown} v
 * @returns {TermColors | null}
 */
export function termColors(v) {
  const o =
    /** @type {{theme?: unknown, minimumContrastRatio?: unknown} | null} */ (v);
  if (typeof o !== 'object' || o === null) return null;
  const ratio = o.minimumContrastRatio;
  if (typeof ratio !== 'number' || !(ratio >= 1 && ratio <= 21)) return null;
  if (typeof o.theme !== 'object' || o.theme === null) return null;
  /** @type {Record<string, string>} */
  const theme = {};
  for (const [k, c] of Object.entries(o.theme)) {
    if (typeof c !== 'string' || !COLOR.test(c)) return null;
    theme[k] = c;
  }
  return { theme, minimumContrastRatio: ratio };
}
