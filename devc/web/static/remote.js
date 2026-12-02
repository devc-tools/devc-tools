// The remote halves of `lib/view.js`'s contracts, for the split pages: on `/sidebar` (and
// `/containers`), a tiling area that is another page's (`remoteTileArea`); on `/main`, a sidebar
// that is another page's (`remoteSidebar`); on `/sidebar`, a Containers section that is another
// page's (`remoteContainers`), and on `/containers`, an In use that is another page's
// (`remoteInUse`). The server relays between pages with the same view id (`VIEW_ID`) as
// `view_state`, `view_intent`, `sidebar_intent`, `containers_intent` and `inuse_intent`
// messages (`/sidebar`'s and `/containers`' toasts too, shown by `/main`); see `.plans/archived/devc-web-sidebar-main-routes.md` and
// `.plans/archived/devc-web-containers-module.md`. `/` wires the halves in-process and never
// loads this.

import {
  MAIN_ID,
  onServerMessage,
  send,
  socketOpen,
  VIEW_ID,
} from './client.js';
import { setToastRelay, showToast } from './ui.js';
import {
  CONTAINERS_INTENT_NAMES,
  DRAG_MIME,
  emptyViewState,
  encodeDrag,
  INUSE_INTENT_NAMES,
  PRIMARY_MAIN,
  relayedIntent,
  relayedState,
  SIDEBAR_INTENT_NAMES,
  VIEW_INTENT_NAMES,
} from './lib/view.js';

/** @typedef {import('./lib/view.js').ViewState} ViewState */
/** @typedef {import('./lib/view.js').TileArea} TileArea */
/** @typedef {import('./lib/view.js').SidebarIntents} SidebarIntents */
/** @typedef {import('./lib/view.js').ContainersIntents} ContainersIntents */
/** @typedef {import('./lib/view.js').InUseLink} InUseLink */

// ---------------------------------------------------------------------------------------------
// `/main`: the tiling area here, its sidebar elsewhere
// ---------------------------------------------------------------------------------------------

/**
 * The sidebar as the `/main` page's tiling area holds it: each call goes to the view's sidebars
 * as a `sidebar_intent` (nowhere, while none is open).
 *
 * @returns {SidebarIntents}
 */
export function remoteSidebar() {
  /** @param {string} name @param {unknown[]} args */
  const intent = (name, args) =>
    send({ type: 'sidebar_intent', view: VIEW_ID, name, args });
  return {
    revealInContainers: (ref) => intent('revealInContainers', [ref]),
    prViewed: (diff, viewed) => intent('prViewed', [diff, viewed]),
  };
}

/** Sends the tiling area's state to the view's sidebars: `mountTiles`'s `onViewChange`. */
export function sendViewState(/** @type {ViewState} */ state) {
  send({ type: 'view_state', view: VIEW_ID, state });
}

/**
 * Joins the view as its tiling area (as main `MAIN_ID`) on every `hello` (a connect or a
 * reconnect), sending the state as it is, and `view_focus` while the page has the focus and each
 * time it gets it; carries out the sidebars' `view_intent`s on `tileArea`, calling `onIntent`
 * with each one's name after.
 *
 * @param {TileArea} tileArea
 * @param {(name: string) => void} [onIntent]
 */
export function serveTileArea(tileArea, onIntent) {
  const focus = () => send({ type: 'view_focus', view: VIEW_ID });
  window.addEventListener('focus', focus);
  onServerMessage((msg) => {
    if (msg.type === 'hello') {
      send({
        type: 'view_join',
        view: VIEW_ID,
        role: 'tiles',
        ...(MAIN_ID !== PRIMARY_MAIN ? { main: MAIN_ID } : {}),
      });
      sendViewState(tileArea.state());
      if (document.hasFocus()) focus();
      return;
    }
    const intent = relayedIntent(
      msg,
      'view_intent',
      VIEW_ID,
      VIEW_INTENT_NAMES,
    );
    if (intent?.name === 'toast') showRelayedToast(intent.args);
    else if (intent) {
      /** @type {any} */ (tileArea)[intent.name](...intent.args);
      onIntent?.(intent.name);
    }
  });
}

/** The longest toast text relayed; the rest is cut, well under the server's message cap. */
const MAX_TOAST = 2000;

/**
 * Sends this page's toasts to the view's tiling area (`view_intent` `toast`), so they show in its
 * corner, the app's, rather than over this page's part of the window; the server sends one back
 * while no tiling area is there, and {@link onToastBack} shows it here. Shown here while the
 * socket is down.
 */
function relayToasts() {
  setToastRelay((message, error) => {
    if (!socketOpen()) return false;
    send({
      type: 'view_intent',
      view: VIEW_ID,
      name: 'toast',
      args: [message.slice(0, MAX_TOAST), error],
    });
    return true;
  });
}

/** A relayed toast, `[message, error]`, shown on this page. @param {unknown[]} args */
function showRelayedToast(args) {
  showToast(String(args[0] ?? ''), undefined, args[1] === true);
}

/** Whether `msg` is this page's own toast sent back (no tiling area took it): shows it if so. */
function onToastBack(/** @type {any} */ msg) {
  const intent = relayedIntent(msg, 'view_intent', VIEW_ID, VIEW_INTENT_NAMES);
  if (intent?.name !== 'toast') return false;
  showRelayedToast(intent.args);
  return true;
}

// ---------------------------------------------------------------------------------------------
// `/sidebar`: the sidebar here, its tiling area elsewhere
// ---------------------------------------------------------------------------------------------

/**
 * The tiling area as the `/sidebar` page's sidebar holds it: its state is the last `view_state`
 * relayed (no tiles before any), and each intent goes to the view's tiling areas as a
 * `view_intent`. Rows are native drag sources (`DRAG_MIME`), dropped on another page's tiling
 * area: Golden Layout's drag can't leave its page.
 *
 * @returns {{tileArea: TileArea, setState: (state: ViewState) => void}}
 *   `setState` keeps a relayed state
 */
export function remoteTileArea() {
  let state = emptyViewState();
  /** @param {string} name @param {unknown[]} args */
  const intent = (name, args) =>
    send({ type: 'view_intent', view: VIEW_ID, name, args });
  /** @type {TileArea} */
  const tileArea = {
    state: () => state,
    openPane: (ref, opts) => intent('openPane', opts ? [ref, opts] : [ref]),
    openFile: (file, where) => intent('openFile', [file, where]),
    openDiff: (diff, where, opts) =>
      intent('openDiff', opts ? [diff, where, opts] : [diff, where]),
    reveal: (id) => intent('reveal', [id]),
    close: (id) => intent('close', [id]),
    keepOpen: (id) => intent('keepOpen', [id]),
    save: (id) => intent('save', [id]),
    reload: (id) => intent('reload', [id]),
    prViewed: (diff, viewed) => intent('prViewed', [diff, viewed]),
    restartLanguage: (id) => intent('restartLanguage', [id]),
    languageSettings: (id) => intent('languageSettings', [id]),
    revealLine: (id, line, endLine) =>
      intent(
        'revealLine',
        endLine === undefined ? [id, line] : [id, line, endLine],
      ),
    dragSource: nativeDragSource,
  };
  return {
    tileArea,
    setState: (s) => state = s,
  };
}

/**
 * Makes `el` a native drag source of the tile content `ref()` names, for a tiling area in another
 * page; returns a remover that undoes it.
 *
 * @type {TileArea['dragSource']}
 */
function nativeDragSource(el, ref, title) {
  /** @param {DragEvent} e */
  const start = (e) => {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(DRAG_MIME, encodeDrag(ref()));
    e.dataTransfer.setData('text/plain', title());
    e.dataTransfer.effectAllowed = 'copy';
  };
  el.draggable = true;
  el.addEventListener('dragstart', start);
  return () => {
    el.draggable = false;
    el.removeEventListener('dragstart', start);
  };
}

/**
 * Joins the view as a sidebar on every `hello` (telling it In use's cards again), keeps each
 * relayed `view_state` (handing it to `sidebar.onViewState`), carries out the tiling areas'
 * `sidebar_intent`s and the Containers sections' `inuse_intent`s.
 *
 * @param {ReturnType<typeof remoteTileArea>} remote
 * @param {{intents: SidebarIntents, onViewState: (state: ViewState) => void,
 *   inUse: {revealInUse: (key: string) => void, pin: (key: string, pinned: boolean) => void,
 *   state: () => {inUse: string[], pinned: string[]}}}} sidebar
 */
export function serveSidebar(remote, sidebar) {
  relayToasts();
  onServerMessage((msg) => {
    if (onToastBack(msg)) return;
    if (msg.type === 'hello') {
      send({ type: 'view_join', view: VIEW_ID, role: 'sidebar' });
      sendInUse(sidebar.inUse.state());
      return;
    }
    const inUse = relayedIntent(
      msg,
      'inuse_intent',
      VIEW_ID,
      INUSE_INTENT_NAMES,
    );
    if (inUse) {
      if (inUse.name === 'revealInUse') {
        sidebar.inUse.revealInUse(String(inUse.args[0]));
      } else sidebar.inUse.pin(String(inUse.args[0]), inUse.args[1] === true);
      return;
    }
    const state = relayedState(msg, VIEW_ID);
    if (state) {
      remote.setState(state);
      sidebar.onViewState(state);
      return;
    }
    const intent = relayedIntent(
      msg,
      'sidebar_intent',
      VIEW_ID,
      SIDEBAR_INTENT_NAMES,
    );
    if (intent) {
      /** @type {any} */ (sidebar.intents)[intent.name](...intent.args);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// `/sidebar` and `/containers`: In use on one page, the Containers section on another
// ---------------------------------------------------------------------------------------------

/**
 * The Containers section as the `/sidebar` page's In use holds it, beside its own: each intent
 * goes to the view's Containers sections as a `containers_intent` (nowhere, while none is open).
 *
 * @returns {ContainersIntents}
 */
export function remoteContainers() {
  /** @param {string} name @param {unknown[]} args */
  const intent = (name, args) =>
    send({ type: 'containers_intent', view: VIEW_ID, name, args });
  return {
    reveal: (ref) => intent('reveal', [ref]),
    setFold: (part, key, open) => intent('setFold', [part, key, open]),
  };
}

/**
 * Tells the view's Containers sections In use's cards and pins, and the filter box's text:
 * `mountSidebar`'s `onInUse`.
 */
export function sendInUse(
  /** @type {{inUse: string[], pinned: string[], filter: string}} */ state,
) {
  send({ type: 'view_state', view: VIEW_ID, state });
}

/**
 * In use as the `/containers` page's Containers section holds it (see `InUseLink`): its cards,
 * pins and filter are the last relayed `view_state`'s (none before any), and each call goes to the
 * view's sidebars as an `inuse_intent`.
 *
 * @returns {{link: InUseLink, setState: (state: ViewState) => void}}
 *   `setState` keeps a relayed state's cards, telling `onInUseChange` when they changed
 */
export function remoteInUse() {
  let keys = new Set();
  let pinned = new Set();
  let filter = '';
  let shown = '';
  /** @type {(() => void)[]} */
  const listeners = [];
  /** @param {string} name @param {unknown[]} args */
  const intent = (name, args) =>
    send({ type: 'inuse_intent', view: VIEW_ID, name, args });
  return {
    link: {
      revealInUse: (key) => intent('revealInUse', [key]),
      inUseKeys: () => keys,
      pinned: (key) => pinned.has(key),
      pin: (key, on) => intent('pin', [key, on]),
      onInUseChange: (cb) => listeners.push(cb),
      filterQuery: () => filter,
    },
    setState: (state) => {
      const next = JSON.stringify([
        state.inUse ?? [],
        state.pinned ?? [],
        state.filter ?? '',
      ]);
      if (next === shown) return;
      shown = next;
      keys = new Set(state.inUse ?? []);
      pinned = new Set(state.pinned ?? []);
      filter = state.filter ?? '';
      for (const cb of listeners) cb();
    },
  };
}

/**
 * Joins the view as its Containers section on every `hello`, keeps each relayed `view_state`
 * (the tiling area's, and In use's cards: handing it to `section.onViewState`), and carries out
 * In use's `containers_intent`s.
 *
 * @param {ReturnType<typeof remoteTileArea>} remote
 * @param {ReturnType<typeof remoteInUse>} inUse
 * @param {ContainersIntents & {onViewState: (state: ViewState) => void}} section
 */
export function serveContainers(remote, inUse, section) {
  relayToasts();
  onServerMessage((msg) => {
    if (onToastBack(msg)) return;
    if (msg.type === 'hello') {
      send({ type: 'view_join', view: VIEW_ID, role: 'containers' });
      return;
    }
    const state = relayedState(msg, VIEW_ID);
    if (state) {
      remote.setState(state);
      inUse.setState(state);
      section.onViewState(state);
      return;
    }
    const intent = relayedIntent(
      msg,
      'containers_intent',
      VIEW_ID,
      CONTAINERS_INTENT_NAMES,
    );
    if (intent) {
      /** @type {any} */ (section)[intent.name](...intent.args);
    }
  });
}
