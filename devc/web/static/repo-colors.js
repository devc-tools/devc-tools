// Repo colors as this browser keeps them (see `lib/repo_colors.js`): read, marked, and followed,
// here and in every other devc web page of the browser (`/main`, `/sidebar`, a tile window),
// which a `storage` event tells. A tile's color is its repo's (`tileRepoColor`), a host tile's
// the repo its shell's folder is in.

import {
  parseRepoColors,
  REPO_COLORS_KEY,
  withRepoColor,
} from './lib/repo_colors.js';
import { hostRepoAt, repoCardKey } from './lib/sidebar.js';
import { hostTileFacts, projectRepos, projects, tileRepo } from './client.js';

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

/** @typedef {{kind: string, ref: any, file: any, diff: any, host?: string | null}} TileLike */

/**
 * The repo card keys of the repo a tile is in: none for an empty tile, or a host tile whose
 * folder is in no project's repo. A host tile's folder is on this machine, and the same repo
 * folder may be mounted in several projects: one key for each, in `projects` order.
 *
 * @param {TileLike} tile @returns {string[]}
 */
function tileRepoKeys(tile) {
  if (tile.kind === 'host') {
    const facts = tile.host ? hostTileFacts.get(tile.host) : undefined;
    const path = facts ? facts.foreground_cwd || facts.cwd : '';
    if (!path) return [];
    const found = [...projects.keys()].flatMap((localFolder) => {
      const repo = hostRepoAt(projectRepos(localFolder), path);
      return repo ? [{ localFolder, repo }] : [];
    });
    // The innermost repo only, when they nest.
    const depth = Math.max(0, ...found.map((f) => f.repo.folder.length));
    return found.filter((f) => f.repo.folder.length === depth).map((f) =>
      repoCardKey(f.localFolder, f.repo.folder)
    );
  }
  const { localFolder, repo } = tileRepo(tile);
  return localFolder ? [repoCardKey(localFolder, repo?.folder)] : [];
}

/**
 * The repo card key of the repo a tile is in, null for none: for a host tile whose repo is in
 * several projects, the first that is marked with a color, else the first.
 *
 * @param {TileLike} tile @returns {string | null}
 */
export function tileRepoKey(tile) {
  const keys = tileRepoKeys(tile);
  return keys.find((k) => colors.has(k)) ?? keys[0] ?? null;
}

/** The color of the repo a tile is in, null for none. @param {TileLike} tile */
export function tileRepoColor(tile) {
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
