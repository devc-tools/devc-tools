// Repo colors as this browser keeps them (see `lib/repo_colors.js`): read, marked, and followed,
// here and in every other devc web page of the browser (`/main`, `/sidebar`, a tile window),
// which a `storage` event tells. A tile's color is its repo's (`tileRepoColor`).

import {
  parseRepoColors,
  REPO_COLORS_KEY,
  withRepoColor,
} from './lib/repo_colors.js';
import { repoCardKey } from './lib/sidebar.js';
import { tileRepo } from './client.js';

/** @typedef {import('./lib/repo_colors.js').RepoColor} RepoColor */

/** The colors as last read. */
let colors = read();
/** @type {Set<() => void>} */
const listeners = new Set();

function read() {
  try {
    return parseRepoColors(localStorage.getItem(REPO_COLORS_KEY));
  } catch {
    return /** @type {Map<string, RepoColor>} */ (new Map());
  }
}

function changed() {
  for (const fn of listeners) fn();
}

addEventListener('storage', (e) => {
  if (e.key !== REPO_COLORS_KEY && e.key !== null) return;
  colors = read();
  changed();
});

/** Repo card `key`'s color, null for none. @param {string} key @returns {RepoColor | null} */
export function repoColor(key) {
  return colors.get(key) ?? null;
}

/**
 * The repo card key of the repo a tile is in, null for one in none (an empty tile, a host tile).
 *
 * @param {{kind: string, ref: any, file: any, diff: any}} tile
 * @returns {string | null}
 */
export function tileRepoKey(tile) {
  if (tile.kind === 'host') return null;
  const { localFolder, repo } = tileRepo(tile);
  return localFolder ? repoCardKey(localFolder, repo?.folder) : null;
}

/** The color of the repo a tile is in, null for none. @returns {RepoColor | null} */
export function tileRepoColor(
  /** @type {Parameters<typeof tileRepoKey>[0]} */ tile,
) {
  const key = tileRepoKey(tile);
  return key ? repoColor(key) : null;
}

/**
 * Marks repo card `key` with `color` (`null` clears it), over the colors saved now, so a color
 * another page marked meanwhile stays.
 *
 * @param {string} key @param {RepoColor | null} color
 */
export function setRepoColor(key, color) {
  const text = withRepoColor(read(), key, color);
  try {
    localStorage.setItem(REPO_COLORS_KEY, text);
  } catch { /* storage unavailable: the color holds until this page reloads */ }
  colors = parseRepoColors(text);
  changed();
}

/** Calls `fn` whenever a repo's color changes, here or in another page. @param {() => void} fn */
export function onRepoColorsChange(fn) {
  listeners.add(fn);
}
