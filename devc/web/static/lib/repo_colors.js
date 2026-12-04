// Repo colors: a color marked on a repo (**Color…** in a tile's menu, or in its repo card's)
// tints its repo card in the sidebar and the tab of every tile in it: its terminals, its files,
// its pull request's files. **Auto**, the default (no mark), gives a repo with an open tile the
// color fewest repos have (`autoRepoColor`), kept as `auto:<color>` so it stays the same;
// **No color** (`'none'`) leaves the repo uncolored. Kept per browser, by repo card key
// (`repoCardKey`), under `REPO_COLORS_KEY`; `repo-colors.js` reads and writes it.

/** Where the repo marks are saved: `{[cardKey]: color | 'auto:<color>' | 'none'}`. */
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

/** The mark of a repo left uncolored (**No color**): Auto doesn't give it one. */
export const NO_REPO_COLOR = 'none';

/** The prefix of a color Auto gave a repo (`auto:red`), as against one chosen. */
const AUTO_PREFIX = 'auto:';

/**
 * A repo's mark: a color chosen, a color Auto gave it (`auto:<color>`), or {@link NO_REPO_COLOR}.
 * No mark at all is Auto with no color given yet.
 *
 * @typedef {RepoColor | `auto:${RepoColor}` | typeof NO_REPO_COLOR} RepoMark
 */

/** The mark of `color` given by Auto. @param {RepoColor} color @returns {RepoMark} */
export function autoMark(color) {
  return `${AUTO_PREFIX}${color}`;
}

/** Whether `mark` is a color Auto gave. @param {unknown} mark */
export function isAutoMark(mark) {
  return typeof mark === 'string' && mark.startsWith(AUTO_PREFIX) &&
    isRepoColor(mark.slice(AUTO_PREFIX.length));
}

/**
 * The color a repo with `mark` shows, chosen or given by Auto; null for none.
 *
 * @param {RepoMark | null | undefined} mark @returns {RepoColor | null}
 */
export function markColor(mark) {
  if (isRepoColor(mark)) return mark;
  if (isAutoMark(mark)) {
    return /** @type {RepoColor} */ (String(mark).slice(AUTO_PREFIX.length));
  }
  return null;
}

/** Whether `v` is one of {@link REPO_COLORS}. @returns {v is RepoColor} */
export function isRepoColor(v) {
  return typeof v === 'string' &&
    /** @type {readonly string[]} */ (REPO_COLORS).includes(v);
}

/**
 * The repo marks saved as `text` (JSON), by card key (see {@link RepoMark}). Other entries are
 * dropped, and anything unreadable is none.
 *
 * @param {string | null} text @returns {Map<string, RepoMark>}
 */
export function parseRepoColors(text) {
  /** @type {Map<string, RepoMark>} */
  const out = new Map();
  let v;
  try {
    v = JSON.parse(text ?? 'null');
  } catch {
    return out;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [key, color] of Object.entries(v)) {
    if (
      isRepoColor(color) || isAutoMark(color) || color === NO_REPO_COLOR
    ) out.set(key, /** @type {RepoMark} */ (color));
  }
  return out;
}

/**
 * `colors` with each repo card key of `marks` marked as it says (`null` drops its mark), as the
 * JSON to save.
 *
 * @param {Map<string, RepoMark>} colors
 * @param {Iterable<[string, RepoMark | null]>} marks @returns {string}
 */
export function withRepoColors(colors, marks) {
  const next = new Map(colors);
  for (const [key, mark] of marks) {
    if (mark) next.set(key, mark);
    else next.delete(key);
  }
  return JSON.stringify(Object.fromEntries(next));
}

/**
 * `colors` with repo card `key` marked `mark` (`null` drops its mark), as the JSON to save.
 *
 * @param {Map<string, RepoMark>} colors @param {string} key
 * @param {RepoMark | null} mark @returns {string}
 */
export function withRepoColor(colors, key, mark) {
  return withRepoColors(colors, [[key, mark]]);
}

/**
 * The color Auto gives a repo: of {@link REPO_COLORS}, the one fewest repos of `colors` show
 * (chosen or given by Auto), the first in menu order of those tied.
 *
 * @param {Map<string, RepoMark>} colors @returns {RepoColor}
 */
export function autoRepoColor(colors) {
  /** @type {Map<RepoColor, number>} */
  const uses = new Map(REPO_COLORS.map((c) => [c, 0]));
  for (const mark of colors.values()) {
    const c = markColor(mark);
    if (c) uses.set(c, (uses.get(c) ?? 0) + 1);
  }
  let best = REPO_COLORS[0];
  for (const c of REPO_COLORS) {
    if ((uses.get(c) ?? 0) < (uses.get(best) ?? 0)) best = c;
  }
  return best;
}

/**
 * Where each page with tiles (a `/main` page: the primary, or a devc-desktop tile window) keeps
 * the repo card keys its tiles are in: `{[mainId]: cardKey[]}`. Auto takes back a color it gave
 * a repo no page claims ({@link withoutUnclaimedAuto}).
 */
export const REPO_TILES_KEY = 'devc-web-repo-tiles-v1';

/**
 * The repo claims saved as `text` (JSON), by main id; anything unreadable is none.
 *
 * @param {string | null} text @returns {Map<string, string[]>}
 */
export function parseRepoClaims(text) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  let v;
  try {
    v = JSON.parse(text ?? 'null');
  } catch {
    return out;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [id, keys] of Object.entries(v)) {
    if (Array.isArray(keys)) {
      out.set(id, keys.filter((k) => typeof k === 'string'));
    }
  }
  return out;
}

/**
 * The marks of `colors` that change once no page claims a repo: each color Auto gave a repo in
 * none of `claimed`, dropped (back to Auto with no color given). Chosen colors and No color stay.
 *
 * @param {Map<string, RepoMark>} colors @param {Set<string>} claimed
 * @returns {[string, null][]}
 */
export function withoutUnclaimedAuto(colors, claimed) {
  /** @type {[string, null][]} */
  const out = [];
  for (const [key, mark] of colors) {
    if (isAutoMark(mark) && !claimed.has(key)) out.push([key, null]);
  }
  return out;
}
