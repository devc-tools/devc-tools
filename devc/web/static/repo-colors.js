// Repo colors as this browser keeps them (see `lib/repo_colors.js`): read, marked, and followed,
// here and in every other devc web page of the browser (`/main`, `/sidebar`, a tile window),
// which a `storage` event tells. A tile's color is its repo's (`tileRepoColor`), a host tile's
// the repo its shell's folder is in. A repo with an open tile and no mark is given one
// (`autoColorRepos`).

import {
  autoMark,
  autoRepoColor,
  markColor,
  parseRepoColors,
  REPO_COLORS_KEY,
  withRepoColor,
  withRepoColors,
} from './lib/repo_colors.js';
import { hostRepoAt, repoCardKey } from './lib/sidebar.js';
import {
  hostTileFacts,
  projectRepos,
  projects,
  resolveRef,
  tileRepo,
} from './client.js';

/** @typedef {import('./lib/repo_colors.js').RepoColor} RepoColor */
/** @typedef {import('./lib/repo_colors.js').RepoMark} RepoMark */

/** The marks as last read. */
let colors = read();
/** @type {Set<() => void>} */
const listeners = new Set();

function read() {
  try {
    return parseRepoColors(localStorage.getItem(REPO_COLORS_KEY));
  } catch {
    return /** @type {Map<string, RepoMark>} */ (new Map());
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
  return markColor(colors.get(key));
}

/** Repo card `key`'s mark, null for none (Auto with no color given yet). @param {string} key */
export function repoMark(key) {
  return colors.get(key) ?? null;
}

/** @typedef {{kind: string, ref: any, file: any, diff: any, host?: string | null}} TileLike */

/**
 * The repo card keys of the repo a tile is in: none for an empty tile, or a host tile whose
 * folder is in no project's repo. A host tile's folder is on this machine, and the same repo
 * folder may be mounted in several projects: one key for each, in `projects` order.
 *
 * With `resolvedOnly`, none for a tile whose card isn't known yet (see `outsideEveryRepo`). A
 * tile whose folder is in none of the project's repos has one: the project's card outside every
 * repo.
 *
 * @param {TileLike} tile @param {boolean} [resolvedOnly] @returns {string[]}
 */
function tileRepoKeys(tile, resolvedOnly = false) {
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
  if (resolvedOnly && !repo && !outsideEveryRepo(tile, localFolder)) return [];
  return localFolder ? [repoCardKey(localFolder, repo?.folder)] : [];
}

/**
 * Whether a tile in no repo of project `localFolder` is known to be outside them all, not just
 * waiting for its data: the project's repos are listed with their container folders and, for a
 * terminal, its pane with its folder.
 *
 * @param {TileLike} tile @param {string | null} localFolder
 */
function outsideEveryRepo(tile, localFolder) {
  if (!localFolder) return false;
  const repos = projectRepos(localFolder);
  if (!repos.length || !repos.some((r) => r.containerFolder)) return false;
  if (tile.kind !== 'pane') return true;
  const { pane } = resolveRef(tile.ref);
  return Boolean(pane && (pane.foreground_cwd || pane.cwd));
}

/**
 * The repo card key of the repo a tile is in, null for none: for a host tile whose repo is in
 * several projects, the first that is marked with a color, else the first.
 *
 * @param {TileLike} tile @returns {string | null}
 */
export function tileRepoKey(tile) {
  const keys = tileRepoKeys(tile);
  return keys.find((k) => markColor(colors.get(k))) ?? keys[0] ?? null;
}

/** The color of the repo a tile is in, null for none. @param {TileLike} tile */
export function tileRepoColor(tile) {
  const key = tileRepoKey(tile);
  return key ? repoColor(key) : null;
}

/**
 * Marks repo card `key` with `mark` (a color chosen, or `'none'`: No color; `null` drops the
 * mark: Auto, which gives it a color again while it has a tile), over the marks saved now, so
 * one another page marked meanwhile stays.
 *
 * @param {string} key @param {RepoMark | null} mark
 */
export function setRepoColor(key, mark) {
  save(withRepoColor(read(), key, mark));
}

/**
 * Auto: gives each repo `tiles` are in that has no mark the color fewest repos have (`autoRepoColor`), over the marks saved now. A tile whose repo isn't known yet
 * waits for a later call. Whether it marked any: their change has been told.
 *
 * @param {Iterable<TileLike>} tiles @returns {boolean}
 */
export function autoColorRepos(tiles) {
  const now = read();
  /** @type {Map<string, RepoMark>} */
  const marks = new Map();
  for (const tile of tiles) {
    const keys = tileRepoKeys(tile, true);
    if (
      !keys.length ||
      keys.some((k) => now.has(k) || colors.has(k) || marks.has(k))
    ) {
      continue;
    }
    marks.set(keys[0], autoMark(autoRepoColor(new Map([...now, ...marks]))));
  }
  if (!marks.size) return false;
  save(withRepoColors(now, marks));
  return true;
}

/** Saves the marks as `text` and tells them. @param {string} text */
function save(text) {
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
