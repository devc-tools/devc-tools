// Repo colors as this browser keeps them (see `lib/repo_colors.js`): read, marked, and followed,
// here and in every other devc web page of the browser (`/main`, `/sidebar`, a tile window),
// which a `storage` event tells. A tile's color is its repo's (`tileRepoColor`), a host tile's
// the repo its shell's folder is in. A repo in use (an open tile in some page, or a terminal its
// card lists: a running container's pane) with no mark is given one, and a color so given is
// taken back once it is in use no more (`autoColorRepos`). A repo's card shows its color only
// while it is in use (`repoCardColor`).

import {
  autoMark,
  autoRepoColor,
  markColor,
  parseRepoClaims,
  parseRepoColors,
  REPO_COLORS_KEY,
  REPO_TILES_KEY,
  withoutUnclaimedAuto,
  withRepoColor,
  withRepoColors,
} from './lib/repo_colors.js';
import { PRIMARY_MAIN } from './lib/view.js';
import { hostRepoAt, repoCardKey } from './lib/sidebar.js';
import {
  containers,
  hostTileFacts,
  MAIN_ID,
  paneRepo,
  projectRepos,
  projects,
  reposLoaded,
  resolveRef,
  snapshots,
  tileRepo,
} from './client.js';
import { isOrchestratorPane } from './lib/orchestrator.js';

/** @typedef {import('./lib/repo_colors.js').RepoColor} RepoColor */
/** @typedef {import('./lib/repo_colors.js').RepoMark} RepoMark */

/** A tile window's saved layout's key, before its id. */
const LAYOUT_KEY_PREFIX = 'devc-web-layout-v2:';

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
  if (e.key === REPO_COLORS_KEY || e.key === null) {
    colors = read();
    claimed = readClaimed();
    changed();
  } else if (e.key === REPO_TILES_KEY || e.key.startsWith(LAYOUT_KEY_PREFIX)) {
    // Another page's tiles changed repos, or a tile window closed (its layout removed).
    refreshClaimed();
  }
});

/** Repo card `key`'s color, null for none. @param {string} key @returns {RepoColor | null} */
export function repoColor(key) {
  return markColor(colors.get(key));
}

/**
 * The color repo card `key` shows, null for none: its color while its repo is in use (some page
 * has a tile in it, or its card lists a terminal), else none, even when one was chosen (it comes
 * back with a tile or terminal).
 *
 * @param {string} key @returns {RepoColor | null}
 */
export function repoCardColor(key) {
  return claimed.has(key) ? repoColor(key) : null;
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
 * waiting for its data: the project's repos are read (`reposLoaded`) and, for a terminal, its
 * pane is listed with its folder.
 *
 * @param {TileLike} tile @param {string | null} localFolder
 */
function outsideEveryRepo(tile, localFolder) {
  if (!localFolder || !reposLoaded(localFolder)) return false;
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
 * Whether a tile's repo is known: an empty tile's (none), a host tile's once devc-desktop told its
 * shell's folder, another's once its repo is found or it is known to be outside them all.
 *
 * @param {TileLike} tile
 */
function tileRepoKnown(tile) {
  if (tile.kind === 'host') {
    const facts = tile.host ? hostTileFacts.get(tile.host) : undefined;
    return Boolean(facts);
  }
  const { localFolder, repo } = tileRepo(tile);
  return !localFolder || Boolean(repo) || outsideEveryRepo(tile, localFolder);
}

/**
 * The repo card keys of the repos the running containers' terminals are in, as their cards list
 * them (the orchestrator's aside), each as a list of one; and whether each is known yet: its
 * project's repos read and its folder told.
 *
 * @returns {{keys: string[], known: boolean}[]}
 */
function paneRepoKeys() {
  /** @type {{keys: string[], known: boolean}[]} */
  const out = [];
  for (const c of containers.values()) {
    if (c.state !== 'connected') continue;
    for (const pane of snapshots.get(c.id)?.panes ?? []) {
      if (isOrchestratorPane(pane)) continue;
      const known = reposLoaded(c.localFolder) &&
        Boolean(pane.foreground_cwd || pane.cwd);
      out.push({
        keys: known
          ? [repoCardKey(c.localFolder, paneRepo(c.localFolder, pane)?.folder)]
          : [],
        known,
      });
    }
  }
  return out;
}

/**
 * Auto, for this page's `tiles` and the terminals the repo cards list: gives each repo they are
 * in that has no mark the color fewest repos have (`autoRepoColor`), and takes back a color it
 * gave a repo no longer in use, over the marks saved now. Each page claims the repos its tiles
 * and the listed terminals are in (`REPO_TILES_KEY`); a tile window's claim goes with its layout,
 * which devc-desktop removes when it closes. While a tile's or terminal's repo isn't known yet
 * this page keeps what it claimed before, so a reload doesn't take a color back and give another.
 * Whether it changed any mark: their change has been told.
 *
 * @param {Iterable<TileLike>} tiles @returns {boolean}
 */
export function autoColorRepos(tiles) {
  const now = read();
  const claims = readClaims();
  /** @type {Set<string>} */
  const mine = new Set();
  let allKnown = true;
  /** @type {Map<string, RepoMark | null>} */
  const marks = new Map();
  const inUse = [
    ...[...tiles].map((tile) => ({
      keys: tileRepoKeys(tile, true),
      known: tileRepoKnown(tile),
    })),
    ...paneRepoKeys(),
  ];
  for (const { keys, known } of inUse) {
    if (!known) allKnown = false;
    for (const k of keys) mine.add(k);
    if (
      !keys.length ||
      keys.some((k) => now.has(k) || colors.has(k) || marks.has(k))
    ) {
      continue;
    }
    marks.set(
      keys[0],
      autoMark(
        autoRepoColor(
          /** @type {Map<string, RepoMark>} */ (new Map([...now, ...marks])),
        ),
      ),
    );
  }
  if (!allKnown) { for (const k of claims.get(MAIN_ID) ?? []) mine.add(k); }
  claims.set(MAIN_ID, [...mine].sort());
  saveClaims(claims);
  if (withoutUnclaimedAuto(now, new Set([...claims.values()].flat())).length) {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(releaseUnclaimed, RELEASE_DELAY_MS);
  }
  if (!marks.size) return false;
  save(withRepoColors(now, marks));
  return true;
}

/**
 * How long a color Auto gave stays after its repo's last tile goes: a tile moved to another
 * window is claimed there a moment after it leaves here.
 */
const RELEASE_DELAY_MS = 3000;
/** @type {number | undefined} */
let releaseTimer;

/** Takes back the colors Auto gave repos no page (still open) claims now. */
function releaseUnclaimed() {
  const claims = readClaims();
  let pruned = false;
  for (const id of [...claims.keys()]) {
    if (id !== MAIN_ID && !pageAlive(id)) pruned = claims.delete(id);
  }
  if (pruned) saveClaims(claims);
  const now = read();
  const drops = withoutUnclaimedAuto(now, new Set([...claims.values()].flat()));
  if (drops.length) save(withRepoColors(now, drops));
}

/** The repo card keys some page (still open) has a tile in, as last read. */
let claimed = readClaimed();

function readClaimed() {
  return new Set(
    [...readClaims()].flatMap(([id, keys]) => pageAlive(id) ? keys : []),
  );
}

/** Reads the claimed repos again, and tells a change. */
function refreshClaimed() {
  const now = readClaimed();
  if (now.size === claimed.size && [...now].every((k) => claimed.has(k))) {
    return;
  }
  claimed = now;
  changed();
}

/** The pages' repo claims saved now. */
function readClaims() {
  try {
    return parseRepoClaims(localStorage.getItem(REPO_TILES_KEY));
  } catch {
    return /** @type {Map<string, string[]>} */ (new Map());
  }
}

/** Saves the pages' repo claims, when they changed. @param {Map<string, string[]>} claims */
function saveClaims(claims) {
  const text = JSON.stringify(Object.fromEntries(claims));
  try {
    if (localStorage.getItem(REPO_TILES_KEY) === text) return;
    localStorage.setItem(REPO_TILES_KEY, text);
  } catch { /* storage unavailable: Auto then keeps the colors it gave */ }
  refreshClaimed();
}

/**
 * Whether page `id` may still have tiles: the primary always (its layout outlives it), a tile
 * window while its layout is saved (devc-desktop removes it as the window closes).
 *
 * @param {string} id
 */
function pageAlive(id) {
  if (id === PRIMARY_MAIN) return true;
  try {
    return localStorage.getItem(`${LAYOUT_KEY_PREFIX}${id}`) !== null;
  } catch {
    return true;
  }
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
