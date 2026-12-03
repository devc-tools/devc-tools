// Host tiles: devc-desktop's host shells in `/main`'s layout
// (`.plans/devc-desktop-inpage-host-tiles.md`). Inside devc-desktop, `/main` views have a preload
// of their own (`window.devcHost`), and a host tile draws its terminal itself (`host-terminal.js`)
// on its slot's pane, which it asks the app for. The app checks every call, and host shell I/O
// goes only through that preload, never through devc web's server. In a browser, or VS Code,
// there is no `window.devcHost`: the tile shows a placeholder.
//
// The page tells the app with console lines, as it does of its dialogs (`client.js`):
//   devc-desktop:slot-end <id>                        the user's trash on a host tile (its tab, its
//                                                     sidebar row): the app asks before it ends
//                                                     the shell; the page ends nothing itself
//   devc-desktop:tile-out new <payload>               **Move to New Window**: a new window with
//                                                     this tile (a drag payload, `lib/view.js`)
//   devc-desktop:tile-out drop <payload>              a tab let go outside the page: the window
//                                                     under the pointer takes it, else a new one
//   devc-desktop:tile-drag out                        a tab that can move is dragged outside the
//                                                     page: the app shows the window under the
//                                                     pointer where it would land (`onTileDrag`)
//   devc-desktop:tile-drag end                        that drag came back in, or ended
//   devc-desktop:window raise                         a relayed intent showed a tile here
//   devc-desktop:window empty                         a tile window's last tile closed
// The tile-window lines only with `#…&windows=1` (`tiles.js`, `main-page.js`).
// In a browser they are debug lines no one sees.

import { h, IS_MAC, LABELS } from './ui.js';
import { mountHostTerminal, writeNote } from './host-terminal.js';
import { hostShortcut } from './lib/host_keys.js';
import { termColors } from './lib/term_colors.js';

/** @typedef {import('./layout.js').Tile} Tile */
/** @typedef {import('./host-terminal.js').HostTerminal} HostTerminal */
/** @typedef {import('./lib/term_colors.js').TermColors} TermColors */

/**
 * A slot's facts, as the app answers `slotInfo`: who the shells run as, why they are off (a
 * sentence, or null), the slot's pane (null when it is unknown or over) and the terminal's colors.
 *
 * @typedef {{user: string, host: string, refused: string | null, pane: string | null,
 *   color: unknown}} SlotInfo
 */

/**
 * devc-desktop's `/main` preload (`preload/devc.ts`): a host terminal's `PaneApi`, and the slot's
 * own calls.
 *
 * @typedef {import('./host-terminal.js').PaneApi & {
 *   slotInfo(slot: string): Promise<SlotInfo>,
 *   command(slot: string, name: string): void,
 *   pasteGuard(): Promise<boolean>,
 *   onColor(cb: (colors: unknown) => void): void,
 *   onTileDrag?(cb: (at: unknown) => void): void,
 * }} DevcHost
 */

/** @type {DevcHost | null} */
const devcHost =
  /** @type {{devcHost?: DevcHost}} */ (/** @type {unknown} */ (window))
    .devcHost ?? null;

/**
 * @typedef {object} HostTile
 * @property {Tile} tile
 * @property {HTMLElement} el  what the tile shows: the terminal with its strip, or the placeholder
 * @property {boolean} visible  its stack shows it (Golden Layout's show/hide)
 * @property {HostTerminal | null} term  once its pane is known
 * @property {boolean} gone  unmounted: a late `slotInfo` answer mounts nothing
 * @property {boolean} focusWanted  focus its terminal once it is mounted
 */

/** @type {Map<string, HostTile>} by Tile.id */
const hostTiles = new Map();

/** The host terminals' colors, as the app last sent them; null before any. */
/** @type {TermColors | null} */
let colors = null;

/**
 * Says `line` to devc-desktop (a `devc-desktop:` console line; nothing in a browser).
 *
 * @param {string} line
 */
export const tellDesktop = (line) => console.debug(`devc-desktop:${line}`);

/**
 * Calls `cb` while a tab dragged out of another of the app's windows (or this one) is over this
 * window: with the pointer's point in this page's CSS pixels (outside the viewport when over the
 * window's other parts), or null once it has left or been let go. Never in a browser, nor with an
 * app whose preload has no `onTileDrag`.
 *
 * @param {(at: {x: number, y: number} | null) => void} cb
 */
export function onTileDrag(cb) {
  devcHost?.onTileDrag?.((at) => {
    const p = /** @type {{x?: unknown, y?: unknown} | null} */ (at);
    cb(
      p && typeof p.x === 'number' && typeof p.y === 'number' &&
        Number.isFinite(p.x) && Number.isFinite(p.y)
        ? { x: p.x, y: p.y }
        : null,
    );
  });
}

/**
 * Asks devc-desktop to end slot `id`'s shell: its own confirm (**Close terminal…**) decides. Also
 * from `/sidebar`, which the app hears too. Nothing in a browser.
 *
 * @param {string} id
 */
export function askToEndHostSlot(id) {
  tellDesktop(`slot-end ${id}`);
}

/** The tile's colors: its strip's and its padding's, from the terminal theme. @param {HostTile} entry */
function paintTile(entry) {
  if (colors === null) return;
  const bg = colors.theme.background;
  const fg = colors.theme.foreground;
  if (bg) entry.el.style.setProperty('--host-bg', bg);
  if (fg) entry.el.style.setProperty('--host-fg', fg);
}

devcHost?.onColor((v) => {
  const c = termColors(v);
  if (c === null) return;
  colors = c;
  for (const entry of hostTiles.values()) {
    paintTile(entry);
    entry.term?.setColors(c);
  }
});

/** Builds a host tile: its terminal inside devc-desktop, else the placeholder. */
export function mountHostTile(/** @type {Tile} */ tile) {
  tile.setTitle(LABELS.hostTile);
  if (devcHost === null) {
    const el = h(
      'div',
      { class: 'host-slot' },
      h(
        'div',
        { class: 'host-slot-title' },
        'Host terminal — not running here',
      ),
      h('div', { class: 'host-slot-hint' }, 'Close this tab'),
    );
    tile.element.append(el);
    hostTiles.set(tile.id, {
      tile,
      el,
      visible: true,
      term: null,
      gone: false,
      focusWanted: false,
    });
    return;
  }
  mountTerminalTile(devcHost, tile);
}

/**
 * A host tile's strip, paste bar and terminal, on the pane the app names for its slot.
 *
 * @param {DevcHost} api @param {Tile} tile
 */
function mountTerminalTile(api, tile) {
  const who = h('span', {});
  const pasteLines = h('b', {});
  const pasteText = h('pre', {});
  const pasteOk = /** @type {HTMLButtonElement} */ (
    h('button', { type: 'button' }, 'Paste')
  );
  const pasteCancel = h('button', { type: 'button' }, 'Cancel');
  const pasteBar = h(
    'div',
    { class: 'host-paste', hidden: true },
    h('span', {}, 'Paste ', pasteLines, ' into the host shell?'),
    pasteText,
    pasteOk,
    pasteCancel,
  );
  const screen = h('div', { class: 'host-term-screen' });
  const note = h('p', { class: 'host-note', hidden: true });
  const el = h(
    'div',
    { class: 'host-tile' },
    h('header', { class: 'host-strip' }, h('b', {}, 'HOST'), ' · ', who),
    pasteBar,
    h('div', { class: 'host-term' }, screen, note),
  );
  tile.element.append(el);
  /** @type {HostTile} */
  const entry = {
    tile,
    el,
    visible: true,
    term: null,
    gone: false,
    focusWanted: false,
  };
  hostTiles.set(tile.id, entry);
  paintTile(entry);

  // A paste with a line break in it is shown first while devc web runs `--live`, as the drawer
  // does. Otherwise, and for a single line, it goes straight in.
  /** @type {{text: string, send: (text: string) => void} | null} */
  let pending = null;
  /** @param {string} text @param {(text: string) => void} send */
  const confirmPaste = (text, send) => {
    void api.pasteGuard().catch(() => true).then((guard) => {
      if (!guard) {
        send(text);
        return;
      }
      pending = { text, send };
      const lines = text.replace(/[\r\n]+$/, '').split(/\r\n|\r|\n/).length;
      pasteLines.textContent = `${lines} lines`;
      pasteText.textContent = text;
      pasteBar.hidden = false;
      pasteOk.focus();
    });
  };
  /** @param {boolean} ok */
  const closePaste = (ok) => {
    if (ok && pending !== null) pending.send(pending.text);
    pending = null;
    pasteBar.hidden = true;
    entry.term?.focus();
  };
  pasteOk.addEventListener('click', () => closePaste(true));
  pasteCancel.addEventListener('click', () => closePaste(false));
  pasteBar.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePaste(false);
  });

  // The split shortcuts, in the capture phase so xterm.js never types them and the page's own
  // shortcuts never see them: each asks the app for a new host tile beside this one. (Its Close is
  // in the right-click menu.)
  el.addEventListener('keydown', (e) => {
    const name = hostShortcut(e, IS_MAC);
    if (name === null || name === 'close') return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && tile.host) api.command(tile.host, name);
  }, true);

  const slot = tile.host;
  if (!slot) return;
  /** @param {string} text */
  const showNote = (text) => {
    note.textContent = text;
    note.hidden = false;
  };
  void api.slotInfo(slot).then((info) => {
    if (entry.gone) return;
    who.textContent = `${info.user}@${info.host}`;
    if (colors === null) {
      colors = termColors(info.color);
      paintTile(entry);
    }
    if (info.refused !== null || info.pane === null) {
      showNote(info.refused ?? 'This host shell is over. Close this tab.');
      return;
    }
    const t = mountHostTerminal(api, screen, info.pane, {
      colors,
      onGone: (reason) => writeNote(t, `[${reason}] Close this tab.`),
      confirmPaste,
    });
    entry.term = t;
    if (entry.focusWanted) {
      entry.focusWanted = false;
      t.focus();
    }
  }).catch((e) => {
    if (!entry.gone) showNote(`No host shell: ${e?.message ?? e}`);
  });
}

/** The tile is going: its terminal lets go of the pane, which keeps running. */
export function unmountHostTile(/** @type {Tile} */ tile) {
  const entry = hostTiles.get(tile.id);
  if (!entry) return;
  hostTiles.delete(tile.id);
  entry.gone = true;
  entry.term?.dispose(true);
  entry.term = null;
}

/** Its stack shows it, or another tab. A hidden one keeps its pane attached. */
export function hostTileVisibility(
  /** @type {Tile} */ tile,
  /** @type {boolean} */ visible,
) {
  const entry = hostTiles.get(tile.id);
  if (entry) entry.visible = visible;
}

/** Focuses host tile `id`'s terminal, now or once it is mounted. @param {string} id */
export function focusHostTile(id) {
  const entry = hostTiles.get(id);
  if (!entry) return;
  if (entry.term) entry.term.focus();
  else entry.focusWanted = true;
}

/** Every host tile in the layout. @returns {Tile[]} */
export function hostTileList() {
  return [...hostTiles.values()].map((e) => e.tile);
}

/** The host tile showing slot `id`, if any. @param {string} id */
export function hostTileWithSlot(id) {
  for (const entry of hostTiles.values()) {
    if (entry.tile.host === id) return entry.tile;
  }
  return null;
}
