// Repo colors: a color marked on a repo (**Color…** in a tile's menu, or in its repo card's)
// tints its repo card in the sidebar and the tab of every tile in it: its terminals, its files,
// its pull request's files. Kept per browser, by repo card key (`repoCardKey`), under
// `REPO_COLORS_KEY`; `repo-colors.js` reads and writes it.

/** Where the repo colors are saved: `{[cardKey]: color}`. */
export const REPO_COLORS_KEY = 'devc-web-repo-colors-v1';

/**
 * The colors a repo can be marked with, in menu order. style.css gives each its hue
 * (`[data-repo-color=…]`).
 *
 * @typedef {'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'purple' | 'pink'}
 *   RepoColor
 */
export const REPO_COLORS = /** @type {const} */ ([
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
]);

/** Whether `v` is one of {@link REPO_COLORS}. @returns {v is RepoColor} */
export function isRepoColor(v) {
  return typeof v === 'string' &&
    /** @type {readonly string[]} */ (REPO_COLORS).includes(v);
}

/**
 * The repo colors saved as `text` (JSON), by card key: entries that aren't a known color are
 * dropped, and anything unreadable is none.
 *
 * @param {string | null} text @returns {Map<string, RepoColor>}
 */
export function parseRepoColors(text) {
  /** @type {Map<string, RepoColor>} */
  const out = new Map();
  let v;
  try {
    v = JSON.parse(text ?? 'null');
  } catch {
    return out;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [key, color] of Object.entries(v)) {
    if (isRepoColor(color)) out.set(key, color);
  }
  return out;
}

/**
 * `colors` with repo card `key` marked `color` (`null` clears it), as the JSON to save.
 *
 * @param {Map<string, RepoColor>} colors @param {string} key
 * @param {RepoColor | null} color @returns {string}
 */
export function withRepoColor(colors, key, color) {
  const next = new Map(colors);
  if (color) next.set(key, color);
  else next.delete(key);
  return JSON.stringify(Object.fromEntries(next));
}
