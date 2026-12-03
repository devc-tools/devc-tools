// The `devc web` tiling area: browser-owned window management on Golden Layout. The only module
// that imports Golden Layout, so replacing it is a change to this file alone (the same boundary
// `renderer.js` draws around xterm.js). See `.plans/devc-web-golden-layout.md`.
//
// Vocabulary: a *tile* is one Golden Layout component showing at most one Herdr pane (a pane
// tile) or one project file (a file tile, see `viewer.js`); tiles sit in *stacks* (Golden Layout's tab groups), inside rows and columns. None of this is Herdr's
// layout — a Herdr tab is a different thing, and nothing here ever changes it.

import {
  GoldenLayout,
  Header,
  ItemConfig,
  LayoutConfig,
  ResolvedItemConfig,
  Stack,
} from './vendor/golden-layout/golden-layout.mjs';
import {
  diffRefFromState,
  fileRefFromState,
  hostSlotFromState,
  paneRefFromState,
  previewFromState,
  tileContent,
} from './lib/layout_state.js';
import { draftRefFromState } from './lib/drafts.js';

/**
 * The component types: `pane`, whose state is a PaneRef (or `{}` for an empty tile), `file`,
 * whose state is a FileRef, `diff`, whose state is a DiffRef (a pull request file), and `host`,
 * whose state is `{hostSlot}` (a devc-desktop host shell); any but `host` with
 * `preview: true` on a preview tile.
 */
const COMPONENT_TYPES = /** @type {const} */ (['pane', 'file', 'diff', 'host']);

/** @typedef {import('./lib/layout_state.js').PaneRef} PaneRef */
/** @typedef {import('./lib/layout_state.js').FileRef} FileRef */
/** @typedef {import('./lib/layout_state.js').DiffRef} DiffRef */
/** What a new tile shows: a pane, a file, a PR file's diff, or nothing (an empty pane tile). */
/** @typedef {import('./lib/drafts.js').DraftRef} DraftRef */
/** @typedef {PaneRef | {file: FileRef} | {diff: DiffRef} | {draft: DraftRef} | {host: string} | null} TileRef */
/** @typedef {import('./lib/layout_state.js').LayoutNode} LayoutNode */

/**
 * @typedef {object} Tile
 * @property {string} id                 stable for the tile's lifetime
 * @property {'pane' | 'file' | 'diff' | 'host'} kind  a pane tile (a terminal), a file tile (a
 *   viewer), a diff tile (a pull request file) or a host tile (devc-desktop's host terminal)
 * @property {PaneRef | null} ref        the pane this tile shows; always null on other tiles
 * @property {FileRef | null} file       the file a file tile shows; null on other tiles
 * @property {DiffRef | null} diff       the PR file a diff tile shows; null on other tiles
 * @property {DraftRef | null} draft     a file tile's unsaved new file (its `file` is null); null
 *   on other tiles
 * @property {string | null} host        a host tile's slot id; null on other tiles
 * @property {HTMLElement} element       where app.js mounts the renderer and overlay
 * @property {(ref: PaneRef | null) => void} setRef   persists into the component state (pane tiles)
 * @property {boolean} preview           a preview tile: the next sidebar click replaces what it
 *   shows; its tab title is italic. Saved with the layout.
 * @property {(on: boolean) => void} setPreview  persists into the component state
 * @property {(title: string, muted?: string) => void} setTitle  `muted` follows the title, muted
 * @property {(text: string) => void} setTooltip  the tab's tooltip (default: the title)
 * @property {(el: Node | null) => void} setBadge     agent badge shown in the tile's tab
 * @property {(el: Node | null) => void} setActions   buttons last in the tile's tab, left of its ×
 * @property {(el: Node | null) => void} setContext   where the tile is (repo, branch, container),
 *   after its title in the tab
 * @property {string | null} color      the color of the repo it is in (`lib/repo_colors.js`),
 *   which tints its tab; null for none
 * @property {(color: string | null) => void} setColor
 * @property {() => void} focus
 */

/**
 * @typedef {object} TilingHooks
 * @property {(tile: Tile) => void} mount     a tile was created (also on restore)
 * @property {(tile: Tile) => void} unmount   a tile is about to be destroyed
 * @property {(tile: Tile, visible: boolean) => void} visibility  its stack tab was hidden/shown
 * @property {(tile: Tile | null) => void} focused
 * @property {() => void} changed             the layout changed: persist it
 * @property {(tile: Tile, e: MouseEvent) => void} tileMenu   right-click on a tile's header tab
 * @property {(stackId: string, e: MouseEvent) => void} stackMenu  right-click on a stack
 *   header's empty area
 * @property {(tile: Tile) => void} tabDoubleClick  double-click on a tile's header tab
 */

/**
 * A stack's tabs all stay in its header, which scrolls sideways when they don't fit (as VS
 * Code's do), in place of Golden Layout's list of the tabs it has no room for. Its layout is
 * given unlimited width, so every tab is placed in the header; the header's height is set as
 * Golden Layout sets it. Golden Layout puts a new tab at its index but one back from its list
 * with `appendChild`, so the tabs are also put back in the stack's order after each layout
 * (not while a tab is dragged over the header: its drop placeholder is in there). The active
 * tab is then scrolled into view.
 */
Header.prototype.updateTabSizes = function () {
  if (this._tabsContainer.tabCount > 0) {
    const height = this._show
      ? this._layoutManager.layoutConfig.dimensions.headerHeight
      : 0;
    this._element.style.width = '';
    this._element.style.height = `${height}px`;
    this._tabsContainer.updateTabSizes(
      Infinity,
      this._getActiveComponentItemEvent(),
    );
  }
  keepTabOrder(this);
  revealActiveTab(this);
};

const showActiveTab = Header.prototype.processActiveComponentChanged;
Header.prototype.processActiveComponentChanged = function (item) {
  showActiveTab.call(this, item);
  revealActiveTab(this);
};

/** Scrolls a header's tabs so its active one shows whole (its left end when it is wider). */
function revealActiveTab(/** @type {any} */ header) {
  const bar = header.tabsContainerElement;
  const tab = bar.querySelector(':scope > .lm_tab.lm_active');
  if (!tab || bar.scrollWidth <= bar.clientWidth) return;
  const box = bar.getBoundingClientRect();
  const r = tab.getBoundingClientRect();
  if (r.left < box.left || r.width > bar.clientWidth) {
    bar.scrollLeft += r.left - box.left;
  } else if (r.right > box.left + bar.clientWidth) {
    bar.scrollLeft += r.right - (box.left + bar.clientWidth);
  }
}

/**
 * A wheel's vertical turn over a header's tabs scrolls them sideways (a trackpad's sideways
 * swipe already does); a header whose tabs fit lets it through.
 */
function wheelTabs(/** @type {WheelEvent} */ ev) {
  const target = /** @type {HTMLElement} */ (ev.target);
  const bar = /** @type {HTMLElement | null} */ (target.closest?.(
    '.lm_header > .lm_tabs',
  ));
  if (!bar || bar.scrollWidth <= bar.clientWidth) return;
  if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
  ev.preventDefault();
  const step = ev.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
  bar.scrollLeft += ev.deltaY * step;
}

/** How near a header's tabs' end a held drag scrolls them, and how often it steps, in ms. */
const DRAG_EDGE_PX = 40;
const DRAG_STEP_MS = 280;

/**
 * While a tab (or a sidebar row) is dragged, holding it near either end of a header whose tabs
 * scroll brings the next hidden tab that way into view, one tab a step. Golden Layout places its
 * drop placeholder from the pointer on each `pointermove`, so each step sends one at the same
 * point (untrusted, so this ignores it). Whole-tab steps rather than a continuous scroll: a
 * placeholder re-placed every frame slid with the tabs, then jumped back a tab each time one
 * passed under the pointer.
 *
 * @param {Document} doc
 */
function scrollTabsWhileDragging(doc) {
  /** @type {{x: number, y: number, pointerId: number} | null} */
  let at = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** The header's tabs and the way they would scroll for the pointer at `p`, if any. */
  const edgeAt = (/** @type {{x: number, y: number}} */ p) => {
    for (const bar of doc.querySelectorAll('.lm_header > .lm_tabs')) {
      const r = bar.getBoundingClientRect();
      if (p.x < r.left || p.x >= r.right || p.y < r.top || p.y >= r.bottom) {
        continue;
      }
      if (bar.scrollWidth <= bar.clientWidth) return null;
      const edge = Math.min(DRAG_EDGE_PX, r.width / 4);
      const way = p.x < r.left + edge ? -1 : p.x >= r.right - edge ? 1 : 0;
      return way ? { bar: /** @type {HTMLElement} */ (bar), way } : null;
    }
    return null;
  };
  const step = () => {
    timer = undefined;
    if (!at || !doc.body.classList.contains('lm_dragging')) return;
    const hit = edgeAt(at);
    if (!hit) return;
    const { bar, way } = hit;
    const left = bar.getBoundingClientRect().left;
    const right = left + bar.clientWidth;
    const rects = [...bar.children].map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0);
    const next = way < 0
      ? rects.findLast((r) => r.left < left - 0.5)
      : rects.find((r) => r.right > right + 0.5);
    if (!next) return;
    bar.scrollLeft += way < 0 ? next.left - left : next.right - right;
    doc.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: at.x,
        clientY: at.y,
        pointerId: at.pointerId,
        bubbles: true,
      }),
    );
    timer = setTimeout(step, DRAG_STEP_MS);
  };
  doc.addEventListener('pointermove', (ev) => {
    if (!ev.isTrusted) return;
    if (!doc.body.classList.contains('lm_dragging')) {
      at = null;
      return;
    }
    at = { x: ev.clientX, y: ev.clientY, pointerId: ev.pointerId };
    if (!edgeAt(at)) {
      clearTimeout(timer);
      timer = undefined;
    } else if (timer === undefined) {
      timer = setTimeout(step, DRAG_STEP_MS);
    }
  }, true);
  doc.addEventListener('pointerup', () => {
    at = null;
    clearTimeout(timer);
    timer = undefined;
  }, true);
}

/**
 * Golden Layout draws its drop indicator over a header's drop placeholder, which can sit in the
 * part of a scrolled header that is out of view: the indicator is clipped to the header's tabs,
 * so it never shows over a neighbouring tile.
 */
const highlightHeader = Stack.prototype.highlightHeaderDropZone;
Stack.prototype.highlightHeaderDropZone = function (x) {
  highlightHeader.call(this, x);
  const el = this.layoutManager.dropTargetIndicator?._element;
  if (!el || el.style.display === 'none') return;
  // Golden Layout's own values (page coordinates): the drawn box is still moving to them (a
  // CSS transition).
  const bar = this._header.tabsContainerElement.getBoundingClientRect();
  const barLeft = bar.left + globalThis.scrollX;
  const barRight = barLeft + bar.width;
  const left = parseFloat(el.style.left);
  const right = left + parseFloat(el.style.width);
  const l = Math.min(Math.max(left, barLeft), barRight);
  el.style.left = `${l}px`;
  el.style.width = `${Math.max(0, Math.min(right, barRight) - l)}px`;
};

/** @param {any} header a Golden Layout `Header` */
function keepTabOrder(header) {
  const bar = header.tabsContainerElement;
  if (bar.querySelector(':scope > .lm_drop_tab_placeholder')) return;
  /** @type {Map<Element, HTMLElement[]>} each parent's tabs, in the stack's order */
  const byParent = new Map();
  for (const tab of header.tabs) {
    const el = tab.element;
    const parent = el.parentElement;
    if (!parent) continue;
    const els = byParent.get(parent) ?? [];
    els.push(el);
    byParent.set(parent, els);
  }
  for (const [parent, els] of byParent) {
    const shown = [...parent.children].filter((c) => els.includes(c));
    if (shown.every((el, i) => el === els[i])) continue;
    // Each in turn after the one before it: the others in that parent keep their places.
    let after = null;
    for (const el of els) {
      const next = after === null
        ? parent.firstElementChild
        : after.nextElementSibling;
      if (next !== el) parent.insertBefore(el, next);
      after = el;
    }
  }
}

/** Settings and header controls: no popouts (each window would need its own WebSocket). */
const SETTINGS = {
  constrainDragToContainer: true,
  reorderEnabled: true,
  // Golden Layout otherwise moves a tab made active while it has no room in the header (a new
  // tile in a full stack, a pick from its tab list) to the front of the header: tabs keep their
  // order here, and the active one shows in its place (see keepTabOrder).
  reorderOnTabMenuClick: false,
  showPopoutIcon: false,
  showMaximiseIcon: true,
  showCloseIcon: true,
};
const HEADER = { popout: false, tabDropdown: false };
/** A tile header's height in px, whatever a saved layout says (style.css lays the header out for it). */
const HEADER_HEIGHT = 29;

/**
 * The header buttons' icons, drawn as SVG (style.css's `.header-icon`) rather than as text: a
 * glyph sits wherever its font puts it, so ⤢ and × sat higher than the zen button's icon. The
 * maximise button holds both of its own, its stack's `lm_maximised` showing one.
 */
const HEADER_ICONS = {
  maximise: 'M9.5 2.5h4v4M13.5 2.5l-11 11M2.5 9.5v4h4',
  restore: 'M2.5 6.5v-4h4M2.5 2.5l11 11M13.5 9.5v4h-4',
  close: 'M4 4l8 8M12 4l-8 8',
};

/** @param {keyof HEADER_ICONS} name */
function headerIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `header-icon header-icon-${name}`);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', HEADER_ICONS[name]);
  svg.append(path);
  return svg;
}

/**
 * Gives the header buttons and tab closes under `el` their icons, once each: Golden Layout
 * builds them empty, a stack's with the stack and a tab's with the tab.
 *
 * @param {Element} el
 */
function addHeaderIcons(el) {
  /** @type {[string, (keyof HEADER_ICONS)[]][]} */
  const buttons = [
    ['.lm_maximise', ['maximise', 'restore']],
    ['.lm_controls .lm_close', ['close']],
    ['.lm_close_tab', ['close']],
  ];
  for (const [selector, names] of buttons) {
    for (const button of el.querySelectorAll(selector)) {
      if (!button.querySelector('.header-icon')) {
        button.append(...names.map(headerIcon));
      }
    }
  }
}

/**
 * The page's custom property `name` (style.css's `:root`) in px, or `fallback` when it is unset
 * or not a px length.
 *
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 */
function cssPx(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(
    name,
  ).trim();
  const px = /^(\d+(?:\.\d+)?)px$/.exec(value);
  return px ? Number(px[1]) : fallback;
}

/** The gap between tiles in px: style.css's `--tile-gap`, whatever a saved layout says. */
function borderWidth() {
  return cssPx('--tile-gap', 10);
}

/** An empty layout carrying our settings. */
function emptyConfig() {
  return {
    settings: SETTINGS,
    header: HEADER,
    dimensions: { headerHeight: HEADER_HEIGHT, borderWidth: borderWidth() },
    root: undefined,
  };
}

let nextTileId = 0;
let nextNodeId = 0;

/**
 * Mounts the tiling area into `root`.
 *
 * @param {HTMLElement} root
 * @param {TilingHooks} hooks
 */
export function createTiling(root, hooks) {
  const layout = new GoldenLayout(root);
  layout.resizeWithContainerAutomatically = true;

  /** @type {Map<object, Tile>} by ComponentContainer */
  const byContainer = new Map();
  /** @type {Map<Tile, Node | null>} each tile's badge, re-applied when its tab is rebuilt */
  const badges = new Map();
  /** @type {Map<Tile, Node | null>} */
  const contexts = new Map();
  /** @type {Map<Tile, Node | null>} each tile's tab buttons, the same way */
  const actions = new Map();
  /** @type {Map<Tile, string>} each tile's tooltip, re-applied the same way */
  const tooltips = new Map();
  /** @type {Map<Tile, {title: string, muted: string}>} titles with a muted part, the same way */
  const splitTitles = new Map();
  /** @type {Map<string, any>} ComponentContainer by Tile.id */
  const containerById = new Map();
  /**
   * Runtime ids of rows, columns and stacks, by content item. Not Golden Layout's own `id`
   * config field: that one is saved with the layout.
   * @type {WeakMap<object, string>}
   */
  const nodeIds = new WeakMap();

  /** @returns {string} */
  const nodeId = (item) => {
    let id = nodeIds.get(item);
    if (id === undefined) {
      id = `n${++nextNodeId}`;
      nodeIds.set(item, id);
    }
    return id;
  };

  /**
   * Puts `tile`'s context, badge, tooltip, muted title part and preview styling into its current tab
   * element (tabs are recreated on moves, and a title change resets the tooltip).
   */
  const applyBadge = (container, tile) => {
    const tab = container.tab;
    if (!tab) return;
    // app.js finds the tile a tab's × closes by it.
    tab.element.dataset.tile = tile.id;
    tab.element.classList.toggle('tile-preview', tile.preview);
    if (tile.color) tab.element.dataset.repoColor = tile.color;
    else delete tab.element.dataset.repoColor;
    // Golden Layout writes the title as plain text, muted part and all: the title element keeps
    // the label, and after it come the context, the muted part (the first to give way when the
    // tab is short of room) and the badge.
    const split = splitTitles.get(tile);
    if (split) tab.titleElement.textContent = split.title;
    for (
      const old of tab.element.querySelectorAll(
        ':scope > :is(.tile-context, .tile-title-muted, .tile-badge, .tile-actions)',
      )
    ) old.remove();
    const tooltip = tooltips.get(tile);
    if (tooltip !== undefined) tab.element.title = tooltip;
    /** @type {HTMLElement} */
    let last = tab.titleElement;
    const place = (className, content) => {
      const el = document.createElement('span');
      el.className = className;
      el.append(content);
      last.after(el);
      last = el;
    };
    const context = contexts.get(tile);
    if (context) place('tile-context', context);
    if (split) place('tile-title-muted', split.muted);
    const badge = badges.get(tile);
    if (badge) place('tile-badge', badge);
    const buttons = actions.get(tile);
    if (buttons) place('tile-actions', buttons);
  };

  for (const type of COMPONENT_TYPES) {
    layout.registerComponentFactoryFunction(type, (container, state) => {
      const file = type === 'file' ? fileRefFromState(state) : null;
      const diff = type === 'diff' ? diffRefFromState(state) : null;
      /** @type {Tile} */
      const tile = {
        id: `t${++nextTileId}`,
        kind: type,
        ref: type === 'pane' ? paneRefFromState(state) : null,
        file,
        diff,
        draft: type === 'file' ? draftRefFromState(state) : null,
        host: type === 'host' ? hostSlotFromState(state) : null,
        preview: type !== 'host' && previewFromState(state),
        element: container.element,
        setRef(ref) {
          if (tile.kind !== 'pane') return;
          tile.ref = ref;
          container.setState(tileContent(ref, tile.preview).state);
        },
        setPreview(on) {
          if (tile.preview === on || tile.kind === 'host') return;
          tile.preview = on;
          container.setState(
            tileContent(
              tile.file
                ? { file: tile.file }
                : tile.diff
                ? { diff: tile.diff }
                : tile.draft
                ? { draft: tile.draft }
                : tile.ref,
              on,
            ).state,
          );
          applyBadge(container, tile);
        },
        setTitle(title, muted = '') {
          if (muted) splitTitles.set(tile, { title, muted });
          else splitTitles.delete(tile);
          const text = muted ? `${title} · ${muted}` : title;
          if (container.title !== text) {
            container.setTitle(text);
            applyBadge(container, tile);
          }
        },
        setTooltip(text) {
          tooltips.set(tile, text);
          applyBadge(container, tile);
        },
        setBadge(el) {
          badges.set(tile, el);
          applyBadge(container, tile);
        },
        setActions(el) {
          if (actions.get(tile) === el) return;
          actions.set(tile, el);
          applyBadge(container, tile);
          container.parent?.parentItem?.header?.updateTabSizes();
        },
        setContext(el) {
          const changed = contexts.get(tile)?.textContent !== el?.textContent;
          contexts.set(tile, el);
          applyBadge(container, tile);
          // A new context widens or narrows the tab: the active one is scrolled back into view.
          if (changed) container.parent?.parentItem?.header?.updateTabSizes();
        },
        color: null,
        setColor(color) {
          if (tile.color === color) return;
          tile.color = color;
          applyBadge(container, tile);
        },
        focus() {
          container.focus();
        },
      };
      byContainer.set(container, tile);
      containerById.set(tile.id, container);
      container.on('show', () => hooks.visibility(tile, true));
      container.on('hide', () => hooks.visibility(tile, false));
      container.on('beforeComponentRelease', () => {
        byContainer.delete(container);
        containerById.delete(tile.id);
        badges.delete(tile);
        contexts.delete(tile);
        actions.delete(tile);
        tooltips.delete(tile);
        splitTitles.delete(tile);
        hooks.unmount(tile);
      });
      hooks.mount(tile);
      return undefined;
    });
  }

  layout.on('tabCreated', (tab) => {
    const container = tab.componentItem?.container;
    const tile = container && byContainer.get(container);
    addHeaderIcons(tab.element);
    if (!tile) return;
    queueMicrotask(() => applyBadge(container, tile));
    // Tabs are rebuilt on every move, and each new one fires this again.
    tab.element.addEventListener(
      'contextmenu',
      (/** @type {MouseEvent} */ e) => {
        e.preventDefault();
        hooks.tileMenu(tile, e);
      },
    );
    tab.element.addEventListener('dblclick', () => hooks.tabDoubleClick(tile));
  });
  // A tile dragged to a new place (its tab, or a sidebar row) was placed on purpose: it stays.
  layout.on('itemDropped', (item) => {
    const tile = item?.container && byContainer.get(item.container);
    tile?.setPreview(false);
    // Golden Layout's drop zones include the stacks under zen mode's: the dropped tile is shown.
    if (tile && zenOn) item.focus();
  });
  root.addEventListener('wheel', wheelTabs, { passive: false });
  scrollTabsWhileDragging(root.ownerDocument);
  // A right-click on a stack header outside its tabs (tabs handle their own, above).
  root.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    const target = /** @type {HTMLElement} */ (e.target);
    const header = target.closest?.('.lm_header');
    if (!header || target.closest('.lm_tab')) return;
    const stack = allItems().find((item) =>
      item.isStack && item.header?.element === header
    );
    if (!stack) return;
    e.preventDefault();
    hooks.stackMenu(nodeId(stack), e);
  });
  layout.on('focus', () => {
    syncZen();
    hooks.focused(focusedTile());
  });
  layout.on('stateChanged', () => {
    // A new stack's header buttons.
    addHeaderIcons(root);
    // A drop, a close or a new tile may have moved the focused tile out of the zen stack.
    if (zenOn) queueMicrotask(syncZen);
    hooks.changed();
  });

  /*
   * Zen mode: the focused tile's stack maximised, its header hidden, so the focused tile fills
   * the tiling area alone with no chrome. It follows the focus to another stack.
   */
  let zenOn = false;
  /** The stack zen mode maximised; null when none. */
  let zenStack = null;

  /**
   * Golden Layout can't hide a stack's header once it is built: its header's own flag, which
   * the stack's sizing reads (the header takes no height while it is off), is set directly.
   */
  const showHeader = (stack, show) => {
    stack.header._show = show;
    stack.element.classList.toggle('tile-zen', !show);
  };

  const leaveZenStack = () => {
    const stack = zenStack;
    if (!stack) return;
    zenStack = null;
    showHeader(stack, true);
    if (stack.isMaximised) stack.minimise();
    else if (stack.element.isConnected) stack.updateSize(false);
  };

  /** Puts zen mode on the focused tile's stack (or off, while it is off). */
  function syncZen() {
    if (!zenOn) {
      leaveZenStack();
      return;
    }
    const component = layout.focusedComponentItem ??
      layout.maximisedStack?.getActiveComponentItem() ??
      allItems().find((item) => item.isComponent);
    const stack = component?.parentItem;
    if (!stack?.isStack) {
      leaveZenStack();
      return;
    }
    if (stack === zenStack && stack.isMaximised) return;
    leaveZenStack();
    zenStack = stack;
    showHeader(stack, false);
    if (stack.isMaximised) stack.updateSize(true);
    else stack.maximise();
  }

  /** @returns {Tile | null} */
  function focusedTile() {
    const item = layout.focusedComponentItem;
    return (item && byContainer.get(item.container)) ?? null;
  }

  /** Every row, column, stack and component in the layout, depth first. */
  function allItems() {
    const out = [];
    const walk = (item) => {
      out.push(item);
      for (const child of item.contentItems ?? []) walk(child);
    };
    if (layout.rootItem) walk(layout.rootItem);
    return out;
  }

  /** The row, column or stack with runtime id `id`, or the component showing tile `id`. */
  function itemById(id) {
    const container = containerById.get(id);
    if (container) return container.parent;
    return allItems().find((item) => nodeIds.get(item) === id) ?? null;
  }

  /** @returns {LayoutNode | null} */
  function toNode(item) {
    if (item.isComponent) {
      const tile = byContainer.get(item.container);
      if (!tile) return null;
      return {
        kind: 'tile',
        id: tile.id,
        active: item.parentItem?.getActiveComponentItem?.() === item,
      };
    }
    if (!item.isStack && !item.isRow && !item.isColumn) return null;
    return {
      kind: item.isStack ? 'stack' : item.isRow ? 'row' : 'column',
      id: nodeId(item),
      children: item.contentItems.map(toNode).filter((n) => n !== null),
    };
  }

  /** @param {TileRef} ref @param {string} title @param {boolean} [preview] */
  const itemConfig = (ref, title, preview = false) => {
    const { type, state } = tileContent(ref, preview);
    return {
      type: 'component',
      componentType: type,
      componentState: state,
      title,
    };
  };

  layout.loadLayout(emptyConfig());

  return {
    /**
     * A new tile, in the focused stack when there is one, else wherever Golden Layout's default
     * location selectors put it (the root, for an empty layout).
     *
     * @param {TileRef} ref
     * @param {{preview?: boolean}} [opts]  create it as a preview tile
     * @returns {Tile}
     */
    add(ref, opts = {}) {
      const { type, state } = tileContent(ref, opts.preview);
      const item = layout.newComponent(type, state, '');
      const tile = byContainer.get(item.container);
      item.focus();
      return /** @type {Tile} */ (tile);
    },

    /**
     * Makes `el` draggable into the layout; a drop creates a tile for `ref()` (a pane, or
     * `{file}` for a file tile). `title()` names the drag preview (app.js keeps the tile's title
     * current once it is placed).
     *
     * @param {HTMLElement} el
     * @param {() => PaneRef | {file: FileRef}} ref
     * @param {() => string} [title]
     * @returns {() => void} unregisters the drag source
     */
    dragSource(el, ref, title = () => '') {
      const source = layout.newDragSource(
        el,
        () => itemConfig(ref(), title()),
      );
      return () => layout.removeDragSource(source);
    },

    /**
     * A new tile showing `ref` (a pane, `{file}`, or null for an empty tile), placed relative to the item with id `id`:
     * - a tile: 'right' / 'below' split beside its stack (inserting into the parent row or
     *   column when its direction matches, else wrapping the stack in a new one, as a drop on
     *   the stack's edge would); 'stack' adds it to the tile's stack;
     * - a stack: the same, relative to that stack;
     * - a row or column: a new stack at its end (`where` ignored).
     * `id` null (or unknown) behaves like `add(ref)`. The new tile is focused.
     *
     * @param {string | null} id
     * @param {TileRef} ref
     * @param {'right' | 'below' | 'stack'} where
     * @param {{preview?: boolean}} [opts]  create it as a preview tile
     * @returns {Tile}
     */
    addBeside(id, ref, where, opts = {}) {
      const target = id === null ? null : itemById(id);
      if (!target) return this.add(ref, opts);
      // A maximised stack sits outside its place in the tree: put it back before moving things.
      leaveZenStack();
      const config = itemConfig(ref, '', opts.preview);
      let component;
      if (target.isRow || target.isColumn) {
        const index = target.addItem(
          { type: 'stack', content: [config] },
          undefined,
        );
        component = target.contentItems[index].contentItems[0];
      } else {
        const stack = target.isStack ? target : target.parentItem;
        if (where === 'stack') {
          component = stack.newComponent(
            config.componentType,
            config.componentState,
            '',
          );
        } else {
          const type = where === 'right' ? 'row' : 'column';
          const parent = stack.parent;
          const newStack = layout.createAndInitContentItem(
            ItemConfig.resolve({ type: 'stack', content: [config] }, false),
            parent,
          );
          if (parent.type === type) {
            const index = parent.contentItems.indexOf(stack);
            parent.addChild(newStack, index + 1);
          } else {
            const rowOrColumn = layout.createContentItem(
              ResolvedItemConfig.createDefault(type),
              stack,
            );
            parent.replaceChild(stack, rowOrColumn);
            rowOrColumn.addChild(stack, 0, true);
            rowOrColumn.addChild(newStack, undefined, true);
            stack.size = 50;
            newStack.size = 50;
            rowOrColumn.updateSize(false);
          }
          component = newStack.contentItems[0];
        }
      }
      const tile = byContainer.get(component.container);
      component.parentItem.setActiveComponentItem(component, true);
      syncZen();
      hooks.changed();
      return /** @type {Tile} */ (tile);
    },

    /**
     * Swaps tile `tileId` for a new tile showing `ref`, in the same stack and position, keeping
     * its preview flag: for content of another kind (a pane where a file was), which a tile can't
     * switch to in place. The new tile is focused. `null` for an unknown id.
     *
     * @param {string} tileId
     * @param {TileRef} ref
     * @returns {Tile | null}
     */
    replace(tileId, ref) {
      const container = containerById.get(tileId);
      const component = container?.parent;
      const stack = component?.parentItem;
      if (!stack) return null;
      const old = byContainer.get(container);
      const index = stack.contentItems.indexOf(component);
      const config = itemConfig(ref, '', old?.preview ?? false);
      const added = stack.newComponent(
        config.componentType,
        config.componentState,
        '',
        index + 1,
      );
      component.close();
      stack.setActiveComponentItem(added, true);
      hooks.changed();
      return byContainer.get(added.container) ?? null;
    },

    /** Brings tile `tileId` to the front of its stack and focuses it. No-op for an unknown id. */
    reveal(tileId) {
      const component = containerById.get(tileId)?.parent;
      if (!component) return;
      component.parentItem.setActiveComponentItem(component, true);
    },

    /** Closes a tile, or a whole stack, row or column, by id. */
    close(id) {
      const item = itemById(id);
      if (!item) return;
      if (item.isComponent) item.close();
      else item.remove();
    },

    /** @returns {LayoutNode | null} the unfolded tree (app.js folds it) */
    tree() {
      return layout.rootItem ? toNode(layout.rootItem) : null;
    },

    /** @returns {unknown} a JSON-serializable LayoutConfig */
    save() {
      return LayoutConfig.fromResolved(layout.saveLayout());
    },

    /**
     * Replaces the layout with `saved`. `false` (and an empty layout) when it is unusable.
     *
     * @param {unknown} saved
     * @returns {boolean}
     */
    load(saved) {
      // The old layout's stacks go with it.
      zenStack = null;
      try {
        layout.loadLayout({
          .../** @type {object} */ (saved),
          settings: SETTINGS,
          header: HEADER,
          dimensions: {
            .../** @type {any} */ (saved)?.dimensions,
            headerHeight: HEADER_HEIGHT,
            borderWidth: borderWidth(),
          },
        });
        syncZen();
        return true;
      } catch {
        try {
          layout.loadLayout(emptyConfig());
        } catch { /* nothing more to try */ }
        return false;
      }
    },

    /**
     * Turns zen mode on or off: the focused tile alone, filling the tiling area with no header
     * (its stack maximised); it follows the focus. The layout under it is kept as it was.
     *
     * @param {boolean} on
     */
    setZen(on) {
      zenOn = on;
      syncZen();
    },

    /** @returns {Tile[]} */
    tiles() {
      return [...byContainer.values()];
    },

    focusedTile,

    /** Whether the layout has no tiles. */
    isEmpty() {
      return byContainer.size === 0;
    },
  };
}
