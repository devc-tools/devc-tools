// The `devc web` repo cards, as In use (`sidebar.js`) and Containers (`containers.js`) both draw
// them: the cards' model (`repoCards`), a card with its terminals, past sessions, pull request and
// file trees, the git mark and Fetch, new files and folders, and the tree rows and keys they share.
// Also what the two halves share around them: the saved sidebar state (`SIDEBAR_KEY`, its keys
// unchanged), the tiling area they reach, the filter's query, and one render pass over the page's
// cards (`renderPass`). Each page mounts it once (`mountCards`) with the render that draws its
// halves: `sidebar.js`'s on `/` and `/sidebar`, `containers.js`'s on `/containers`.

import {
  focusedTile,
  layoutSignature,
  layoutTiles,
  scopeFromSearch,
  tileMarks,
  tileShowingDiff,
  tileShowingFile,
  tileShowingPane,
} from './lib/view.js';
import {
  agentStatus,
  cardTag,
  containerLabel,
  filterMatches,
  filterOutline,
  gitSync,
  hostTilePane,
  inUseLabel,
  knownTags,
  labelText,
  paneLabel,
  paneTitle,
  projectActions,
  repoAt,
  repoCardActive,
  repoCardKey,
  repoGitItems,
  savedCardTags,
  savedCardTokens,
  savedInUseGroup,
  savedScope,
  splitRepoName,
  statusCounts,
} from './lib/sidebar.js';
import { AGENT_IDS } from './lib/agent_icons.js';
import { mediaKind } from './lib/media.js';
import { isOrchestratorPane } from './lib/orchestrator.js';
import { createPrRecheck, prRepoKey } from './lib/pr_recheck.js';
import {
  byDepth,
  childPath,
  createDirTree,
  formatSize,
  isHiddenName,
  newEntryNameError,
  opensAsDir,
  opensAsFile,
} from './lib/files.js';
import {
  commitButton,
  commitFileRows,
  commitFilesKey,
  commitGroupOpenByDefault,
  commitRows,
  fileStat,
  hasUncommitted,
  keepList,
  uncommittedRows as uncommittedListRows,
} from './lib/commits.js';
import { parseSessions, sessionAge, sessionTooltip } from './lib/sessions.js';
import {
  buildPrFlat,
  buildPrTree,
  folderOpenByDefault,
  isTestPath,
  prFileUrl,
  statusLetter,
  viewedPercent,
  withoutViewed,
} from './lib/pr_tree.js';
import { diffTexts } from './lib/diff.js';
import { latestSince, sinceStat } from './lib/since.js';
import { readSinceTexts } from './pr_since.js';
import {
  badge,
  chevron,
  confirmDialog,
  copyText,
  diffStat,
  errorToast,
  h,
  hoverActions,
  iconButton,
  LABELS,
  markedText,
  openMenu,
  openMenuAt,
  promptDialog,
  pushDialog,
  rowIcon,
  rowTrail,
  setButtonBusy,
  svgIcon,
  toast,
} from './ui.js';
import { menuOf } from './lib/menu.js';
import {
  basename,
  byNumber,
  call,
  containerByFolder,
  containers,
  desktopChannel,
  displayName,
  fileHostPath,
  hostTileFacts,
  list,
  nextId,
  onConnectionChange,
  paneKey,
  paneRepo,
  pendingRequests,
  projectRepos,
  projects,
  refLabel,
  refTooltip,
  resolveRef,
  send,
  sessionPane,
  snapshots,
  tileRepo,
} from './client.js';
import {
  busyState,
  canAskTerminal,
  containerFilePath,
  containerPathOf,
  copyPathItems,
  createPane,
  dashboardItem,
  diffPreviewItems,
  discardPendingReview,
  filePinItem,
  fileRefOf,
  hasAppActions,
  hostOpenItems,
  hostPathOf,
  jiraItems,
  keepOpen,
  killPane,
  killPaneItem,
  newShell,
  onBusyChange,
  openFileTile,
  openInBrowser,
  openInEditor,
  paneOpenItems,
  placePane,
  previewable,
  projectMenuGroups,
  renamePaneItem,
  repoColorItem,
  requestPush,
  requestTerminal,
  reviewBusyKey,
  submitPendingReview,
  tileMenuItems,
} from './menus.js';
import {
  onRepoColorsChange,
  repoCardColor,
  tileRepoColor,
} from './repo-colors.js';
import { newTaskIn } from './task-dialog.js';
import { askToEndHostSlot } from './host-slots.js';
import {
  openDeleteWorktreeDialog,
  openNewWorktreeDialog,
} from './worktree-dialog.js';

/** @typedef {import('./lib/view.js').TileArea} TileArea */
/** @typedef {import('./lib/view.js').ViewState} ViewState */
/** @typedef {import('./menus.js').FileRoot} FileRoot */

/**
 * Which half draws a repo card, and how its pin and its open parts reach In use: In use's own
 * cards pin themselves; Containers' go through the `InUseLink` (`containers.js`). `folded` says
 * a card's past sessions (`'history'`, by card key) or pull request (`'pr'`, by `prKey`) were
 * opened or closed: In use passes it on to Containers on another page, where the card goes when
 * it is no longer in use.
 *
 * @typedef {object} CardSide
 * @property {(key: string) => boolean} pinned
 * @property {(key: string, pinned: boolean) => void} pin
 * @property {(part: 'history' | 'pr', key: string, open: boolean) => void} folded
 * @property {(key: string, tag: string | null) => void} [tag] tags a card (`null` untags it):
 *   only where In use is on the same page, so a card's menu has its tag items only there
 * @property {() => boolean} [tagChips] whether a tagged card's header shows its tag (not where
 *   In use groups by tag, under the tag's heading); none without `tag`
 */

// ---------------------------------------------------------------------------------------------
// The page's cards: mounting, and one render pass
// ---------------------------------------------------------------------------------------------

/** The tiling area, as the cards reach it (see `lib/view.js`): set by {@link mountCards}. */
let tileArea = /** @type {TileArea} */ (null);
/** What every card on the page is drawn in (`#tree`, or `/containers`' section). */
let $root = /** @type {HTMLElement} */ (null);
/** The page's render: draws every half of it, each inside a {@link renderPass}. */
let render = () => {};
/** What the filter box holds ({@link applyFilter}); '' on a page without one. */
let filterQuery = '';

/**
 * Mounts the cards for the page: the tiling area they reach, the element they are all drawn in,
 * and the page's render, which {@link renderTree} runs. Once per page.
 *
 * @param {{tileArea: TileArea, root: HTMLElement, render: () => void}} opts
 */
export function mountCards(opts) {
  tileArea = opts.tileArea;
  $root = opts.root;
  render = opts.render;
  watchScrolling($root);
  // A repo marked with a color, here or in another page (a tile's tab menu on `/main`).
  onRepoColorsChange(() => renderTree());
  // A project's Stop or Remove, or a review's Submit or Discard, shows on its row while in flight.
  onBusyChange((key) => {
    if (key.startsWith('project\n') || key.startsWith('review\n')) {
      queueRender();
    }
  });
  // A dropped connection never answers a `resume_session` in flight: its row can be clicked again.
  onConnectionChange((state) => {
    if (state === 'closed') resumingSessions.clear();
  });
  // Hovering a pane's row in either section highlights its rows in the other.
  $root.addEventListener('mouseover', (e) => {
    const row = /** @type {HTMLElement} */ (e.target).closest?.(
      '[data-pane-key]',
    );
    const key = row ? /** @type {HTMLElement} */ (row).dataset.paneKey : null;
    for (const el of $root.querySelectorAll('[data-pane-key]')) {
      el.classList.toggle(
        'linked',
        key !== null && /** @type {HTMLElement} */
          (el).dataset.paneKey === key &&
          el !== row,
      );
    }
  });
  $root.addEventListener('mouseleave', () => {
    for (const el of $root.querySelectorAll('.linked')) {
      el.classList.remove('linked');
    }
  });
  $root.addEventListener('keydown', (e) =>
    treeKeydown(e, {
      activate: (row) => row.click(),
      toggle: (row) => row.click(),
    }));
}

/** The tiling area the cards reach. */
export function cardsTileArea() {
  return tileArea;
}

/** Renders the page's cards again, now. */
export function renderTree() {
  render();
}

/** How long after the last wheel or scroll in the cards a held render waits, in ms. */
const SCROLL_SETTLE_MS = 200;
/** When the cards last scrolled (`performance.now()`), and whether a scrollbar is held. */
let lastScrollAt = -Infinity;
let scrollbarHeld = false;
let heldRender = 0;
/** Whether a card section divider is being dragged: a render would end the drag (`renderSettled`). */
let sectionDragging = false;

/**
 * Notes the user scrolling anywhere in `root`: a wheel, a scroll (keys, a drag), a scrollbar
 * pressed until released. A render then waits (`renderSettled`), since it draws every section's
 * scroll box anew and a scroll in progress ends with the element it started on.
 *
 * @param {HTMLElement} root
 */
function watchScrolling(root) {
  const mark = () => {
    lastScrollAt = performance.now();
  };
  root.addEventListener('wheel', mark, { capture: true, passive: true });
  // `scroll` doesn't bubble: caught on the way down.
  root.addEventListener('scroll', mark, { capture: true, passive: true });
  root.addEventListener('pointerdown', (e) => {
    const el = /** @type {HTMLElement} */ (e.target);
    // Pressed on a scroll box itself, past its content's width: its scrollbar (rows cover the rest).
    if (
      el instanceof HTMLElement && el.scrollHeight > el.clientHeight &&
      e.offsetX >= el.clientWidth
    ) {
      scrollbarHeld = true;
      const release = () => {
        scrollbarHeld = false;
        mark();
        window.removeEventListener('pointerup', release, true);
        window.removeEventListener('pointercancel', release, true);
      };
      window.addEventListener('pointerup', release, true);
      window.addEventListener('pointercancel', release, true);
    }
  }, true);
}

/**
 * Renders the cards now, or once the user has stopped scrolling them (see `watchScrolling`):
 * for renders the user didn't ask for, a server message's or a load's. Several held renders are
 * one.
 */
export function renderSettled() {
  const wait = lastScrollAt + SCROLL_SETTLE_MS - performance.now();
  if (scrollbarHeld || sectionDragging || wait > 0) {
    if (!heldRender) {
      heldRender = setTimeout(() => {
        heldRender = 0;
        renderSettled();
      }, Math.max(wait, 50));
    }
    return;
  }
  renderTree();
}

/** The filter box's query changed (`sidebar.js`). */
export function setFilterQuery(/** @type {string} */ query) {
  filterQuery = query;
}

/**
 * One render of the page's cards: `fill(cards)` draws every half from the cards' model (and lays
 * them out); around it, what a render keeps: the scroll of each open card section, the focused
 * row (or a row just created, which takes the focus from the page's own rows only), a name being
 * typed in a new entry row, the rows kept across renders that no longer show (dropped), and the
 * focused tile's marks.
 *
 * @param {(cards: Map<string, any>) => void} fill
 */
export function renderPass(fill) {
  const generation = ++renderGeneration;
  const sectionScroll = new Map();
  for (const el of $root.querySelectorAll('.card-section')) {
    const box = /** @type {HTMLElement} */ (el);
    if (box.scrollTop > 0) {
      sectionScroll.set(box.dataset.sectionKey, box.scrollTop);
    }
  }
  const focusKey = focusedTreeKey($root);
  // A just-created row takes the focus only from the cards, never from a terminal.
  const active = document.activeElement;
  const mayFocus = !active || active === document.body ||
    $root.contains(active);
  const typing = newEntry !== null && active === newEntry.input;
  const caret = typing
    ? [newEntry.input.selectionStart, newEntry.input.selectionEnd]
    : null;
  // A commit message being typed: its textarea is kept across renders, but moving it blurs it.
  const message = active instanceof HTMLTextAreaElement &&
      active.classList.contains('commit-message') && $root.contains(active)
    ? {
      el: active,
      caret: [active.selectionStart, active.selectionEnd],
      scroll: active.scrollTop,
    }
    : null;
  // The cards list the tiles: they are rendered again when those change (`onCardsViewState`).
  const view = tileArea.state();
  shownLayout = layoutSignature(view);
  shownMarks = tileMarks(view);
  const hoverKey = hoveredTreeKey();
  fill(repoCards());
  keepHover(hoverKey);
  for (const el of $root.querySelectorAll('.card-section')) {
    const box = /** @type {HTMLElement} */ (el);
    const top = sectionScroll.get(box.dataset.sectionKey);
    if (top) box.scrollTop = top;
  }
  const created = selectTreeKey === null
    ? null
    : treeRowByKey($root, selectTreeKey);
  if (created) {
    selectTreeKey = null;
    if (mayFocus) {
      created.focus({ preventScroll: true });
      created.scrollIntoView({ block: 'nearest' });
    }
  } else refocusTreeKey($root, focusKey);
  if (newEntry !== null && newEntry.seen !== generation) newEntry = null;
  if (typing && newEntry !== null) {
    newEntry.input.focus({ preventScroll: true });
    newEntry.input.setSelectionRange(caret[0], caret[1]);
  }
  if (
    message && message.el.isConnected && document.activeElement !== message.el
  ) {
    message.el.focus({ preventScroll: true });
    message.el.setSelectionRange(message.caret[0], message.caret[1]);
    message.el.scrollTop = message.scroll;
  }
  for (const [key, rec] of paneRows) {
    if (rec.seen === generation) continue;
    rec.remove?.();
    paneRows.delete(key);
  }
  for (const [key, rec] of fileRows) {
    if (rec.seen === generation) continue;
    rec.remove();
    fileRows.delete(key);
  }
  updateCurrent();
}

/**
 * The hovered row's tree key, or that of the row a render kept hovered ({@link keepHover}) while
 * the pointer has not moved since.
 */
function hoveredTreeKey() {
  const rows = $root.querySelectorAll('[data-tree-key]:hover, .hover-kept');
  const row = /** @type {HTMLElement | undefined} */ (rows[rows.length - 1]);
  return row?.dataset.treeKey ?? null;
}

/**
 * Draws the row with tree key `key` hovered (`.hover-kept`) until the pointer moves or leaves.
 * A row drawn anew under a still pointer has no `:hover` until the pointer moves, so a render
 * (as data comes in) would otherwise blink its hover buttons and background off.
 *
 * @param {string | null} key
 */
function keepHover(key) {
  if (key === null) return;
  const row = treeRowByKey($root, key);
  if (!row || row.matches(':hover')) return;
  row.classList.add('hover-kept');
  const drop = () => {
    row.classList.remove('hover-kept');
    $root.removeEventListener('mousemove', drop);
    $root.removeEventListener('mouseleave', drop);
  };
  $root.addEventListener('mousemove', drop);
  $root.addEventListener('mouseleave', drop);
}

/**
 * The tiling area's state changed: renders the cards again as it needs. A change of layout or of
 * what a tile shows renders them now; a title or unsaved mark, soon; focus moves the current-row
 * marks.
 *
 * @param {ViewState} view
 */
export function onCardsViewState(view) {
  if (layoutSignature(view) !== shownLayout) {
    renderTree();
    return;
  }
  if (tileMarks(view) !== shownMarks) queueRender();
  updateCurrent();
}

/**
 * A server message, as the cards take it once `client.js` has applied it: what they keep about
 * it. The page's own handler renders.
 */
export function cardsMessage(msg) {
  switch (msg.type) {
    case 'hello':
      // A fetch or pull asked for before a reconnect never gets its answer.
      repoGitOps.clear();
      // Listings asked for while disconnected never got an answer.
      for (const { tree } of fileTrees.values()) tree.refresh('');
      // The server's own copy of each list may be gone (a restart): open Sessions rows list again.
      sessionLists.clear();
      prLists.clear();
      queueRender();
      break;
    case 'containers':
      relistForContainers();
      break;
    case 'projects':
      prRecheck.projects(msg.projects);
      break;
    case 'agent_status':
      if (msg.agent_status === 'done' || msg.agent_status === 'idle') {
        sessionsAfterTurn(msg.container);
      }
      break;
    case 'host_tiles':
      // The host terminals' rows name their shells from these.
      queueRender();
      break;
  }
}

// ---------------------------------------------------------------------------------------------
// The saved sidebar state, and the rows kept across renders
// ---------------------------------------------------------------------------------------------

/** The tile rows' last render: the view's `layoutSignature` and `tileMarks` then. */
let shownLayout = '';
let shownMarks = '';

/**
 * Sidebar file rows (each a Golden Layout drag source) by tree key, kept across renders for the
 * same reason as {@link paneRows}.
 *
 * @type {Map<string, {row: HTMLElement, seen: number, remove: () => void}>}
 */
const fileRows = new Map();
/**
 * Sidebar pane rows by `container\npane`, kept across renders and updated in place. Each is a
 * Golden Layout drag source, and unregistering one tears down the document listeners of a drag
 * in progress — so a row (and its drag source) lives as long as its pane, not one render.
 *
 * @type {Map<string, {row: HTMLElement, c: any, pane: any, seen: number, remove: (() => void) | null}>}
 */
export const paneRows = new Map();
let renderGeneration = 0;
/**
 * The inline name row of a **New file…** / **New folder…** in progress: under folder `dir` of
 * file root `fr`, kept across renders (so typing survives them) until Enter creates the entry or
 * Escape cancels. A render that no longer shows its folder drops it. For a **Rename…**, `rename`
 * is the entry's path, and the row stands in place of that entry's own.
 *
 * @type {{fr: FileRoot, dir: string, kind: 'file' | 'dir', rename: string | null,
 *   row: HTMLElement, input: HTMLInputElement, error: HTMLElement, busy: boolean,
 *   seen: number} | null}
 */
let newEntry = null;
/** The tree key of a row just created, focused by the first render that shows it. */
let selectTreeKey = null;

export const SIDEBAR_KEY = 'devc-web-sidebar-v1';

/**
 * Collapsed containers (by local folder), repo cards' and containers' open parts, whether "Not
 * running" is open, which of its projects are expanded, and each repo's open folders, per
 * browser. Saved under {@link SIDEBAR_KEY} with the sidebar's own width and hidden state, which
 * are the page's (`app.js`): each saves its own fields and keeps the other's.
 */
/**
 * The sidebar's scope as saved in this browser, which a save writes: the page URL's `?scope=…`
 * (`scopeFromSearch`) only sets where the page starts, and is never saved; a scope change is.
 *
 * @type {import('./lib/sidebar.js').SidebarScope}
 */
let storedScope = savedScope(null);
export const sidebarState = loadSidebarState();

/** A scope change, saved from now on (the sidebar's scope picker). */
export function setStoredScope(/** @type {any} */ scope) {
  storedScope = scope;
}

function loadSidebarState() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(SIDEBAR_KEY) ?? 'null');
  } catch { /* unavailable or corrupt: everything starts expanded */ }
  return {
    collapsed: new Set(
      Array.isArray(saved?.collapsed)
        ? saved.collapsed.filter((f) => typeof f === 'string')
        : [],
    ),
    /** Containers (by local folder) whose box is folded in In use by container; new ones are open. */
    inUseClosed: new Set(
      Array.isArray(saved?.inUseClosed)
        ? saved.inUseClosed.filter((f) => typeof f === 'string')
        : [],
    ),
    /** Repo cards (by `repoCardKey`) whose past sessions are shown; new ones start hidden. */
    cardHistoryOpen: new Set(
      Array.isArray(saved?.cardHistoryOpen)
        ? saved.cardHistoryOpen.filter((f) => typeof f === 'string')
        : [],
    ),
    /** Repo cards (by `repoCardKey`) kept in In use with nothing open (`sidebar.js` `setCardPinned`). */
    cardsPinned: new Set(
      Array.isArray(saved?.cardsPinned)
        ? saved.cardsPinned.filter((f) => typeof f === 'string')
        : [],
    ),
    /**
     * Repo cards (by `repoCardKey`) whose worktrees' cards are shown; new ones hide them. Not the
     * `worktreesClosed` saved before, which listed the hidden ones instead.
     */
    worktreesOpen: new Set(
      Array.isArray(saved?.worktreesOpen)
        ? saved.worktreesOpen.filter((f) => typeof f === 'string')
        : [],
    ),
    /** Containers (by local folder) whose Files row is open; new ones start closed. */
    containerFilesOpen: new Set(
      Array.isArray(saved?.containerFilesOpen)
        ? saved.containerFilesOpen.filter((f) => typeof f === 'string')
        : [],
    ),
    /** Repo cards (by `repoCardKey`) whose Commits section shows; new ones start closed. */
    commitsOpen: new Set(
      Array.isArray(saved?.commitsOpen)
        ? saved.commitsOpen.filter((f) => typeof f === 'string')
        : [],
    ),
    /**
     * Commits section groups opened or closed against `commitGroupOpenByDefault`, by
     * `<card key>\n<group>`; only those differing from it are kept.
     */
    commitGroups: savedCommitGroups(saved?.commitGroups),
    /** Repos (by `localFolder\nroot`) whose Pull request row is open; new ones start closed. */
    prOpen: new Set(
      Array.isArray(saved?.prOpen)
        ? saved.prOpen.filter((f) => typeof f === 'string')
        : [],
    ),
    /** PR folders opened or closed, by `prFoldersKey` then folder path. */
    prFolders: savedPrFolders(saved?.prFolders),
    /** Whether PR trees leave out Viewed files and fully viewed folders; off at first. */
    prHideViewed: saved?.prHideViewed === true,
    /**
     * PR files as one flat list by changed lines, `'most'` or `'fewest'` first, or (`null`, at
     * first) as a tree. A saved `true` is from before `'fewest'`.
     */
    prFlat: saved?.prFlat === true || saved?.prFlat === 'most'
      ? 'most'
      : saved?.prFlat === 'fewest'
      ? 'fewest'
      : null,
    /** Whether PR test files (`isTestPath`) are listed apart, under a Tests row; off at first. */
    prTestsApart: saved?.prTestsApart === true,
    /**
     * Whether PR trees list only the files changed since viewed, counted since then, and open
     * them on that comparison; off at first.
     */
    prSinceViewed: saved?.prSinceViewed === true,
    /** Open card sections' last settled heights in px, by `data-section-key` (`holdSections`). */
    sectionHeights: savedSectionHeights(saved?.sectionHeights),
    /**
     * Card sections' heights set by dragging the divider under them, in px, by
     * `data-section-key`: each caps its section, while another section is open under it, in place
     * of the stylesheet's cap.
     */
    sectionCaps: savedSectionHeights(saved?.sectionCaps),
    inactiveOpen: saved?.inactiveOpen === true,
    projectsOpen: new Set(
      Array.isArray(saved?.projectsOpen)
        ? saved.projectsOpen.filter((f) => typeof f === 'string')
        : [],
    ),
    /** @type {Record<string, string[]>} repo folder (file root) → open paths ('' is the root) */
    filesOpen: savedFilesOpen(saved?.rootsOpen),
    pinnedOpen: saved?.pinnedOpen !== false,
    tasksOpen: saved?.tasksOpen !== false,
    containersOpen: saved?.containersOpen !== false,
    /** In use's and Tasks' dragged heights, as fractions of the zones'; null: default sizing. */
    inUseSize: savedFraction(saved?.inUseSize),
    tasksSize: savedFraction(saved?.tasksSize),
    /** Whether the Outline section is open; open at first. */
    outlineOpen: saved?.outlineOpen !== false,
    /** The Outline zone's dragged height, as a fraction of the zones'; null: default sizing. */
    outlineSize: savedFraction(saved?.outlineSize),
    /** Task groups (by `groupTasks` key) that are collapsed; new ones start open. */
    taskGroupsClosed: new Set(
      Array.isArray(saved?.taskGroupsClosed)
        ? saved.taskGroupsClosed.filter((f) => typeof f === 'string')
        : [],
    ),
    sentOpen: saved?.sentOpen === true,
    /**
     * What the sidebar shows: everything (`all`), or Tasks and the focused tile's container
     * (`container`) or repo card (`repo`). The page URL's `?scope=…` overrides what was saved.
     */
    scope: startingScope(saved),
    /**
     * How In use groups its cards (the header's toggles): by container, a box each under its name
     * (at first); by tag, a box per card tag; or `none`, one box, most urgent agent first
     * whatever their container. A saved `inUseGrouped: false` is from before tags: `none`.
     *
     * @type {import('./lib/sidebar.js').InUseGroup}
     */
    inUseGroup: savedInUseGroup(saved),
    /** Each tagged repo card's tag, by card key (see `cardTag`): what In use groups by tag. */
    cardTags: savedCardTags(saved?.cardTags),
    /**
     * What repo cards' headers show (the header's card-details picker): every token at first.
     *
     * @type {Set<import('./lib/sidebar.js').CardToken>}
     */
    cardTokens: savedCardTokens(saved?.cardTokens),
  };
}

/** The scope at load: the page URL's `?scope=…` over what was saved, which {@link storedScope} keeps. */
function startingScope(saved) {
  storedScope = savedScope(saved);
  return scopeFromSearch(location.search) ?? storedScope;
}

function savedPrFolders(v) {
  /** @type {Record<string, Record<string, boolean>>} */
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [key, folders] of Object.entries(v)) {
    if (!folders || typeof folders !== 'object' || Array.isArray(folders)) {
      continue;
    }
    const kept = Object.fromEntries(
      Object.entries(folders).filter(([, open]) => typeof open === 'boolean'),
    );
    if (Object.keys(kept).length) out[key] = kept;
  }
  return out;
}

function savedCommitGroups(v) {
  /** @type {Record<string, boolean>} */
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [key, open] of Object.entries(v)) {
    if (typeof open === 'boolean') out[key] = open;
  }
  return out;
}

function savedSectionHeights(v) {
  /** @type {Record<string, number>} */
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [key, px] of Object.entries(v)) {
    if (typeof px === 'number' && px > 0) out[key] = px;
  }
  return out;
}

function savedFraction(v) {
  return typeof v === 'number' && v > 0 && v < 1 ? v : null;
}

function savedFilesOpen(v) {
  /** @type {Record<string, string[]>} */
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [folder, paths] of Object.entries(v)) {
    if (!Array.isArray(paths)) continue;
    const kept = paths.filter((p) => typeof p === 'string');
    if (kept.length) out[folder] = kept;
  }
  return out;
}

/**
 * What is saved under {@link SIDEBAR_KEY} now, as stored (null when nothing is, or it can't be
 * read): the sidebar's and the page's fields both.
 */
function storedSidebarState() {
  try {
    const saved = JSON.parse(localStorage.getItem(SIDEBAR_KEY) ?? 'null');
    return saved && typeof saved === 'object' ? saved : null;
  } catch {
    return null;
  }
}

export function saveSidebarState() {
  const saved = storedSidebarState();
  try {
    localStorage.setItem(
      SIDEBAR_KEY,
      JSON.stringify({
        collapsed: [...sidebarState.collapsed],
        // As `cardTags` below: another page's stand unless this one folded a box.
        inUseClosed: inUseClosedEdited
          ? [...sidebarState.inUseClosed]
          : saved?.inUseClosed,
        cardHistoryOpen: [...sidebarState.cardHistoryOpen],
        cardsPinned: [...sidebarState.cardsPinned],
        worktreesOpen: [...sidebarState.worktreesOpen],
        containerFilesOpen: [...sidebarState.containerFilesOpen],
        prOpen: [...sidebarState.prOpen],
        commitsOpen: [...sidebarState.commitsOpen],
        commitGroups: sidebarState.commitGroups,
        prFolders: sidebarState.prFolders,
        prHideViewed: sidebarState.prHideViewed,
        prFlat: sidebarState.prFlat,
        prTestsApart: sidebarState.prTestsApart,
        prSinceViewed: sidebarState.prSinceViewed,
        sectionHeights: sidebarState.sectionHeights,
        sectionCaps: sidebarState.sectionCaps,
        inactiveOpen: sidebarState.inactiveOpen,
        projectsOpen: [...sidebarState.projectsOpen],
        // Not `filesOpen`: entries saved under that name were keyed by project, not by repo.
        rootsOpen: sidebarState.filesOpen,
        pinnedOpen: sidebarState.pinnedOpen,
        tasksOpen: sidebarState.tasksOpen,
        containersOpen: sidebarState.containersOpen,
        inUseSize: sidebarState.inUseSize,
        tasksSize: sidebarState.tasksSize,
        outlineOpen: sidebarState.outlineOpen,
        outlineSize: sidebarState.outlineSize,
        taskGroupsClosed: [...sidebarState.taskGroupsClosed],
        sentOpen: sidebarState.sentOpen,
        width: saved?.width,
        hidden: saved?.hidden,
        scope: storedScope,
        inUseGroup: sidebarState.inUseGroup,
        cardTokens: [...sidebarState.cardTokens],
        // Another page's tags stand unless this one tagged a card: see `setCardTag`.
        cardTags: cardTagsEdited
          ? Object.fromEntries(sidebarState.cardTags)
          : saved?.cardTags,
      }),
    );
  } catch { /* storage unavailable: collapsing just won't survive a reload */ }
}

/** Whether this page folded or opened an In use box since it loaded (see {@link setInUseClosed}). */
let inUseClosedEdited = false;

/** Folds or opens a container's box in In use (by container), and saves it. */
export function setInUseClosed(
  /** @type {string} */ localFolder,
  /** @type {boolean} */ closed,
) {
  if (closed) sidebarState.inUseClosed.add(localFolder);
  else sidebarState.inUseClosed.delete(localFolder);
  inUseClosedEdited = true;
  saveSidebarState();
}

/** Whether this page tagged or untagged a card since it loaded (see {@link setCardTag}). */
let cardTagsEdited = false;

/**
 * Tags repo card `key` (`null`, or a blank tag, untags it), over the tags saved now, so a tag
 * another page saved meanwhile stays; saved with the sidebar's state.
 *
 * @param {string} key @param {string | null} text
 */
export function setCardTag(key, text) {
  sidebarState.cardTags = savedCardTags(storedSidebarState()?.cardTags);
  const tag = cardTag(text);
  if (tag) sidebarState.cardTags.set(key, tag);
  else sidebarState.cardTags.delete(key);
  cardTagsEdited = true;
  saveSidebarState();
}

/** The most tags offered as quick picks in a card's menu. */
const MAX_TAG_PICKS = 8;

/**
 * A repo card's tag items, where `side` tags (see {@link CardSide}): the tags other cards have
 * (up to {@link MAX_TAG_PICKS}), **Tag…** (or **Change tag…**) asking for one, and **Remove
 * tag** while it has one.
 *
 * @param {string} key @param {string} name the card's name, for the prompt
 * @param {CardSide} side
 * @returns {import('./ui.js').MenuItem[]}
 */
export function cardTagItems(key, name, side) {
  const setTag = side.tag;
  if (!setTag) return [];
  const current = sidebarState.cardTags.get(key) ?? null;
  return [
    ...knownTags(sidebarState.cardTags)
      .filter((t) => t !== current)
      .slice(0, MAX_TAG_PICKS)
      .map((t) => /** @type {import('./ui.js').MenuItem} */ ([
        LABELS.tagAs(t),
        () => setTag(key, t),
      ])),
    [
      current ? LABELS.changeTag : LABELS.tagCard,
      async () => {
        const text = await promptDialog(LABELS.tagPrompt(name), current ?? '');
        if (text !== null) setTag(key, text);
      },
    ],
    ...(current
      ? [
        /** @type {import('./ui.js').MenuItem} */ ([
          LABELS.removeTag,
          () => setTag(key, null),
        ]),
      ]
      : []),
  ];
}

/** The most sections whose heights are kept: the oldest is dropped. */
const MAX_SECTION_HEIGHTS = 50;

/**
 * A card section still loading (a `Loading…` note in it: a pull request not yet listed, a folder
 * not yet read, sessions not yet listed) keeps the height it last had once loaded, saved across
 * reloads, so it doesn't collapse to one row and grow back. Call before layout.
 */
export function holdSections() {
  for (const el of $root.querySelectorAll('.card-section')) {
    const box = /** @type {HTMLElement} */ (el);
    const px = sidebarState.sectionHeights[box.dataset.sectionKey ?? ''];
    if (px && sectionLoading(box)) box.style.minHeight = `${px}px`;
  }
}

/** Saves the heights of the card sections that are loaded, after layout (`holdSections`). */
export function keepSectionHeights() {
  const heights = sidebarState.sectionHeights;
  let changed = false;
  for (const el of $root.querySelectorAll('.card-section')) {
    const box = /** @type {HTMLElement} */ (el);
    const key = box.dataset.sectionKey;
    if (!key || sectionLoading(box)) continue;
    const px = box.offsetHeight;
    if (px === 0 || heights[key] === px) continue;
    delete heights[key];
    heights[key] = px;
    changed = true;
  }
  if (!changed) return;
  for (const old of Object.keys(heights).slice(0, -MAX_SECTION_HEIGHTS)) {
    delete heights[old];
  }
  saveSidebarState();
}

/** A card section's smallest height when its divider is dragged, in px. */
const MIN_SECTION_PX = 44;

/**
 * Holds a section to a dragged height, as a split pane does: that height whatever its content
 * (it scrolls past it, or leaves room under it), in place of the stylesheet's cap, and in In use
 * (where open sections shrink to fit their card) not squeezed under it, so the section below
 * gives up the room instead.
 *
 * @param {HTMLElement} section @param {number} px
 */
function holdSection(section, px) {
  section.style.height = `${px}px`;
  section.style.maxHeight = 'none';
  section.style.flexShrink = '0';
}

/**
 * The rule between two of a card's open sections: it follows the pointer, sizing the section
 * above from {@link MIN_SECTION_PX} (or its content, when less) to where the section below would
 * be left that much; the section below keeps its own sizing (in In use, it takes what the one
 * above gives up). The height is kept (`sectionCaps`); a double-click drops it.
 */
function sectionDivider() {
  const divider = h('div', {
    class: 'card-section-divider',
    role: 'separator',
    'aria-orientation': 'horizontal',
    title: 'Drag to resize; double-click to reset',
  });
  const aboveOf = () => {
    const above = /** @type {HTMLElement | null} */ (
      divider.previousElementSibling
    );
    return above?.dataset.sectionKey ? above : null;
  };
  divider.addEventListener('pointerdown', (ev) => {
    const above = aboveOf();
    if (ev.button !== 0 || !above) return;
    ev.preventDefault();
    ev.stopPropagation();
    divider.setPointerCapture(ev.pointerId);
    divider.classList.add('dragging');
    document.body.classList.add('resizing-zones');
    sectionDragging = true;
    const below = /** @type {HTMLElement | null} */ (
      divider.nextElementSibling
    );
    const a0 = above.offsetHeight;
    const b0 = below?.offsetHeight ?? 0;
    const y0 = ev.clientY;
    const min = Math.min(MIN_SECTION_PX, a0, above.scrollHeight);
    // Past its content only as far as the section below can give up.
    const max = Math.max(
      above.scrollHeight,
      a0 + b0 - Math.min(MIN_SECTION_PX, b0),
    );
    let moved = false;
    const onMove = (/** @type {PointerEvent} */ e) => {
      moved = true;
      const a = Math.round(
        Math.max(min, Math.min(a0 + e.clientY - y0, max)),
      );
      holdSection(above, a);
    };
    const onEnd = () => {
      divider.removeEventListener('pointermove', onMove);
      divider.removeEventListener('lostpointercapture', onEnd);
      divider.classList.remove('dragging');
      document.body.classList.remove('resizing-zones');
      sectionDragging = false;
      // A click (or a double-click's two) moves nothing and saves nothing.
      if (!moved) return;
      const caps = sidebarState.sectionCaps;
      const key = /** @type {string} */ (above.dataset.sectionKey);
      delete caps[key];
      caps[key] = parseInt(above.style.height, 10);
      for (const old of Object.keys(caps).slice(0, -MAX_SECTION_HEIGHTS)) {
        delete caps[old];
      }
      saveSidebarState();
      // In In use, the cards' floors (`sidebar.js`) follow the new height.
      renderTree();
    };
    divider.addEventListener('pointermove', onMove);
    divider.addEventListener('lostpointercapture', onEnd);
  });
  divider.addEventListener('dblclick', () => {
    const above = aboveOf();
    if (!above) return;
    delete sidebarState.sectionCaps[above.dataset.sectionKey ?? ''];
    saveSidebarState();
    renderTree();
  });
  return divider;
}

/** @param {HTMLElement} box */
function sectionLoading(box) {
  return box.querySelector(':scope > .tree-note[data-note="loading"]') !== null;
}

/** A section heading; collapsible when `open` is given. */
export function sectionRow(title, open, onToggle, trail = '', oncontextmenu) {
  return h(
    'div',
    {
      class: 'row section',
      style: '--depth: 0',
      'aria-expanded': open === undefined ? undefined : String(open),
      onclick: onToggle,
      oncontextmenu,
    },
    h('span', { class: 'label' }, open === undefined ? '' : chevron(), title),
    trail,
  );
}

// ---------------------------------------------------------------------------------------------
// Repo cards: the model, and a card as In use and Containers both draw it
// ---------------------------------------------------------------------------------------------

/**
 * Every repo card (see `repoCardKey`): one per repo or worktree a listed container shows, in
 * {@link cardRepoOrder}, then one wherever a tile, pane or session is outside those (a repo no
 * longer listed, or outside every repo: `repo` null). A card holds its tiles in layout order, its
 * container's panes no tile shows, and its past sessions, newest first. Agent homes are shared, so
 * every container mounting a folder lists its sessions: each is on that folder's card in each of
 * them, to resume there, unless it runs in a pane of any of them (the pane's row stands for it,
 * on its own card only). A running container's sessions are listed the first time.
 */
export function repoCards() {
  /** @type {Map<string, any>} */
  const cards = new Map();
  const cardFor = (localFolder, repo) => {
    const key = repoCardKey(localFolder, repo?.folder ?? null);
    let card = cards.get(key);
    if (!card) {
      card = {
        key,
        localFolder,
        repo,
        order: cards.size,
        firstTile: Infinity,
        tiles: [],
        panes: [],
        sessions: [],
        active: false,
      };
      cards.set(key, card);
    }
    return card;
  };
  for (const c of containers.values()) {
    for (const r of cardRepoOrder(c.localFolder)) cardFor(c.localFolder, r);
  }
  layoutTiles(tileArea.state()).forEach((t, i) => {
    const { localFolder, repo } = tileRepo(t.tile);
    if (!localFolder) return;
    const card = cardFor(localFolder, repo);
    card.tiles.push(t);
    card.firstTile = Math.min(card.firstTile, i);
  });
  /** @type {{c: any, s: any}[]} */
  const listedSessions = [];
  const running = new Set();
  for (const c of containers.values()) {
    if (!listsSessions(c)) continue;
    const snap = c.state === 'connected' ? snapshots.get(c.id) : undefined;
    const repos = projectRepos(c.localFolder);
    const spaces = paneSpaces(snap);
    for (const pane of list(snap?.panes)) {
      // The orchestrator's pane is drawn by its panel alone (`orchestrator.js`).
      if (tileShowing(c, pane) || isOrchestratorPane(pane)) continue;
      const card = cardFor(
        c.localFolder,
        repoAt(repos, pane.foreground_cwd || pane.cwd || ''),
      );
      const space = spaces.get(pane.pane_id) ?? '';
      // The repo's own workspace (the server labels it with the card's name) goes unsaid.
      card.panes.push({
        c,
        pane,
        space: space === card.repo?.name ? '' : space,
      });
    }
    const listed = sessionLists.get(c.id);
    if (!listed) {
      void loadSessions(c);
      continue;
    }
    for (const s of listed.error ? [] : listed.sessions) {
      if (sessionPane(c, s)) running.add(`${s.agent}\n${s.session}`);
      listedSessions.push({ c, s });
    }
  }
  for (const { c, s } of listedSessions) {
    if (running.has(`${s.agent}\n${s.session}`)) continue;
    const repo = projectRepos(c.localFolder).find((r) => r.folder === s.root);
    cardFor(c.localFolder, repo ?? null).sessions.push({ c, s });
  }
  for (const card of cards.values()) {
    card.sessions.sort((a, b) =>
      Date.parse(b.s.updatedAt) - Date.parse(a.s.updatedAt)
    );
    card.active = repoCardActive({
      tiles: card.tiles.length,
      agents: card.panes.filter(({ pane }) => pane.agent).length,
      pinned: sidebarState.cardsPinned.has(card.key),
    });
  }
  return cards;
}

/** A project's repos in card order: each repo, then its worktrees. */
function cardRepoOrder(localFolder) {
  const repos = shownRepos(localFolder);
  return topRepos(repos).flatMap((r) => [
    r,
    ...repos.filter((w) => w !== r && w.worktreeOf === r.folder),
  ]);
}

/** Each pane's Herdr space, by pane id, when a container has more than one; else none. */
function paneSpaces(snap) {
  const workspaces = list(snap?.workspaces).sort(byNumber);
  const out = new Map();
  if (workspaces.length < 2) return out;
  for (const ws of workspaces) {
    const space = ws.label || `space ${ws.number ?? ''}`;
    for (
      const pane of workspacePanes(ws, list(snap?.tabs), list(snap?.panes))
    ) {
      out.set(pane.pane_id, space);
    }
  }
  return out;
}

/**
 * The name an In use group goes by: its repo's sidebar name, a worktree's main repo's (its
 * branch says which worktree), split into a muted parent path and the name itself.
 */
export function repoGroupName(localFolder, repo) {
  const main = repo.primaryFolder ?? repo.worktreeOf;
  const named = main
    ? projectRepos(localFolder).find((r) => r.folder === main)
    : repo;
  return splitRepoName(named?.name ?? basename(main ?? repo.folder));
}

/** {@link repoGroupName} as one string (`tools/devc-tools`), for text such as a prompt. */
export function repoDisplayName(localFolder, repo) {
  const { prefix, base } = repoGroupName(localFolder, repo);
  return prefix + base;
}

/** A repo's name as rows show it: the parent path muted, then the name itself. */
export function repoNameParts({ prefix, base }) {
  return [
    prefix ? h('span', { class: 'repo-prefix' }, prefix) : '',
    h('span', { class: 'repo-base' }, base),
  ];
}

/** A container's name as rows show it, running or not. */
export function containerNameOf(localFolder) {
  const c = containerByFolder(localFolder);
  if (c) return displayName(c);
  const project = projects.get(localFolder);
  return project
    ? containerLabel(project, projects.values())
    : basename(localFolder);
}

/**
 * A repo card's worktree items, in the menu's `worktree` group: **Create Worktree…** on a primary
 * repo; on a linked worktree, **Create Worktree…** (its main repo's dialog: a sibling) and
 * **Delete Worktree…**. Create Worktree is greyed out, its tooltip saying why, when the server
 * found no usable `<repo>.worktrees` here (`worktreesProblem`); both are while the environment
 * isn't running. Also on a card's In use stand-in (`containers.js`).
 *
 * @param {any} card @param {boolean} running
 * @returns {{worktree?: any[]}}
 */
export function worktreeItems(card, running) {
  const { key, localFolder, repo } = card;
  if (!repo) return {};
  const notRunning = { disabled: true, title: LABELS.worktreeNotRunning };
  if (repo.worktreesFolder || repo.worktreesProblem) {
    const open = () =>
      openNewWorktreeDialog({
        localFolder,
        folder: repo.folder,
        repoName: repo.name,
        onCreated: () => {
          // The new card shows under its repo's once the server lists it.
          sidebarState.worktreesOpen.add(key);
          saveSidebarState();
          renderTree();
        },
      });
    const opts = !running
      ? notRunning
      : repo.worktreesFolder
      ? undefined
      : { disabled: true, title: repo.worktreesProblem };
    return { worktree: [[LABELS.newWorktree, open, false, undefined, opts]] };
  }
  if (repo.primaryFolder && repo.primaryFolder !== repo.folder) {
    const ch = repo.changes;
    const dirty = ch
      ? ch.staged + ch.unstaged + ch.untracked + ch.conflicted
      : 0;
    const parts = repo.folder.split('/');
    // A sibling, made from its main repo's card's dialog: only while that repo is here too.
    const primary = projectRepos(localFolder).find((r) =>
      r.folder === repo.primaryFolder
    );
    const primaryName = repo.primaryFolder.split('/').pop();
    const newOpts = !primary
      ? { disabled: true, title: LABELS.worktreeNoPrimary(primaryName) }
      : !running
      ? notRunning
      : primary.worktreesFolder
      ? undefined
      : { disabled: true, title: primary.worktreesProblem ?? '' };
    return {
      worktree: [[
        LABELS.newWorktree,
        () =>
          openNewWorktreeDialog({
            localFolder,
            folder: repo.primaryFolder,
            repoName: primary?.name ?? primaryName,
            onCreated: () => {
              const main = repoCardKey(localFolder, repo.primaryFolder);
              sidebarState.worktreesOpen.add(main);
              saveSidebarState();
              renderTree();
            },
          }),
        false,
        undefined,
        newOpts,
      ], [
        LABELS.deleteWorktree,
        () =>
          openDeleteWorktreeDialog({
            localFolder,
            folder: repo.folder,
            label: parts.slice(-2).join('/'),
            branch: repo.git?.branch ?? null,
            dirty,
          }),
        false,
        undefined,
        running ? undefined : notRunning,
      ]],
    };
  }
  return {};
}

/**
 * A repo card, in In use or in its container's card: its header (repo name, branch and sync mark;
 * the container's name for the card of what is outside every repo), its terminals (tiles, then
 * panes no tile shows, shells too), then while their toggles are on its past sessions, its pull
 * request and its files. The toggles' state is the card's wherever it is shown. The header's click
 * hides what its toggles opened; with none open, a repo's card in Containers shows or hides its
 * worktrees' cards there (see `containerRows`), and any other does nothing and doesn't look
 * clickable. `worktrees` is how many worktrees' cards follow it in Containers, hidden or not.
 * `side` is the half drawing it (see {@link CardSide}). With `container`, a repo's header also
 * names its container, after the branch (In use with its cards not grouped by container). With
 * `groupNamed` (In use grouped by repo, whose group header names the repo), a repo's header leaves
 * out the repo's name when it has a branch to show instead.
 *
 * @param {any} card @param {CardSide} side @param {number} [worktrees]
 * @param {boolean} [container] @param {boolean} [groupNamed]
 */
export function repoCard(
  card,
  side,
  worktrees = 0,
  container = false,
  groupNamed = false,
) {
  const { key, localFolder, repo } = card;
  const c = containerByFolder(localFolder);
  const fr = { localFolder, root: repo ? repo.folder : localFolder };
  const branch = repo?.git?.branch;
  // What the header shows, as the card-details picker says. Its name stands in for any token left
  // out when nothing else of the repo's would show, so a header is never blank.
  const tokens = sidebarState.cardTokens;
  const showBranch = !!branch && tokens.has('branch');
  const showContainer = container && tokens.has('container');
  const showName = !(groupNamed && showBranch) &&
    (tokens.has('name') || (!showBranch && !showContainer));
  // Opened before this page listed the container's sessions: a Loading… section holds its place.
  const listed = c ? sessionLists.get(c.id) : undefined;
  // Once listed, the toggle shows even with none, so an empty list reads as empty, not missing.
  const hasHistory = card.sessions.length > 0 ||
    (!!listed && !listed.loading && !!c && listsSessions(c));
  const historyOn = hasHistory && sidebarState.cardHistoryOpen.has(key);
  const historyLoading = !hasHistory && !!c &&
    sidebarState.cardHistoryOpen.has(key) &&
    (!listed || (listed.loading && !listed.error));
  const canPr = !!repo && !!c;
  // Fetch moves the repo's own remote-tracking ref, so it needs an upstream and its environment:
  // only while that ref lacks commits the host fetched (`unfetched`), or a fetch of it runs.
  // Pull fast-forwards: only while behind and not ahead, or a pull of it runs.
  const gitOn = !!repo && !!c && !!repo.git?.upstream;
  const gitOp = repo ? repoGitOp(repo.folder) : undefined;
  const canFetch = gitOn &&
    ((repo.git.unfetched ?? 0) > 0 || gitOp === 'fetch');
  const canPull = gitOn &&
    ((repo.git.ahead === 0 && repo.git.behind > 0) || gitOp === 'pull');
  // Reset to PR: a branch whose upstream is not `origin/<branch>` (`foreign`), with something
  // newer there; it asks first, since it drops the branch's commits not in it.
  const canReset = gitOn &&
    ((!!repo.git.foreign && repo.git.behind > 0) || gitOp === 'reset');
  // Push (the menu item and the ↑N click, one action): the server's route for this repo. It
  // needs no upstream, and `confirm` needs no running environment.
  const canPush = !!repo?.push;
  const push = !repo?.push
    ? undefined
    : repo.push === 'now'
    ? () => repoGitRequest('push', localFolder, repo.folder)
    // The Containers pane keeps the app's own push card.
    : repo.push === 'user' && !hasAppActions()
    ? () => void userPush(localFolder, repo.folder)
    : () => requestPush(localFolder, repo.folder);
  const prOn = canPr && sidebarState.prOpen.has(prKey(localFolder, fr.root));
  const tree = repo ? fileTree(fr) : null;
  const filesOn = !!tree && tree.isOpen('');
  const toggleHistory = () => {
    if (!sidebarState.cardHistoryOpen.delete(key)) {
      sidebarState.cardHistoryOpen.add(key);
    }
    saveSidebarState();
    side.folded('history', key, sidebarState.cardHistoryOpen.has(key));
    renderTree();
  };
  const worktreesHidden = worktrees > 0 &&
    !sidebarState.worktreesOpen.has(key);
  const commitsOn = !!repo && sidebarState.commitsOpen.has(key);
  const toggleCommits = () => {
    if (!sidebarState.commitsOpen.delete(key)) {
      sidebarState.commitsOpen.add(key);
    }
    saveSidebarState();
    side.folded('commits', key, sidebarState.commitsOpen.has(key));
    renderTree();
  };
  // A click on the git mark's ● N: the Commits section with its Staged and Changes groups open,
  // or, with all that open already, the section closed.
  const showChanges = () => {
    const changesOpen = commitGroupOpen(key, 'staged') &&
      commitGroupOpen(key, 'unstaged');
    if (commitsOn && changesOpen) {
      toggleCommits();
      return;
    }
    if (!commitsOn) {
      sidebarState.commitsOpen.add(key);
      side.folded('commits', key, true);
    }
    setCommitGroupOpen(key, 'staged', true);
    setCommitGroupOpen(key, 'unstaged', true);
    saveSidebarState();
    renderTree();
  };
  const anyOpen = historyOn || prOn || filesOn || commitsOn;
  const headClick = () => {
    if (anyOpen) {
      sidebarState.cardHistoryOpen.delete(key);
      sidebarState.prOpen.delete(prKey(localFolder, fr.root));
      sidebarState.commitsOpen.delete(key);
      saveSidebarState();
      side.folded('history', key, false);
      side.folded('pr', prKey(localFolder, fr.root), false);
      side.folded('commits', key, false);
      // Saves and renders again itself.
      if (filesOn) tree.collapse('');
      else renderTree();
    } else if (worktrees > 0) {
      if (!sidebarState.worktreesOpen.delete(key)) {
        sidebarState.worktreesOpen.add(key);
      }
      saveSidebarState();
      renderTree();
    }
  };
  // The sync mark sits at the row's right end, past the hover strip, so its push and pull never
  // move under the pointer.
  const syncMark = repo
    ? gitMark(
      gitSync(
        repo.git,
        repo.gitProblem,
        repo.changes,
        repo.changesProblem,
      ),
      {
        busy: gitOp !== undefined,
        upstream: repo.git?.upstream ?? '',
        fetch: gitOn
          ? () => repoGitRequest('fetch', localFolder, repo.folder)
          : undefined,
        pull: canPull
          ? () => repoGitRequest('pull', localFolder, repo.folder)
          : undefined,
        push,
        changes: showChanges,
        pushTitle: branch
          ? LABELS.pushAhead(
            repo.git?.upstream ?? `origin/${branch}`,
            !!repo.git?.pushCreates,
          )
          : LABELS.push,
        pushUnavailable: repo.pushUnavailable,
      },
    )
    : '';
  const idle = card.tiles.length === 0 && card.panes.length === 0;
  const head = treeRow(
    key,
    0,
    // A chevron on a repo's card with worktrees' cards under it, open while they show.
    worktrees > 0 ? !worktreesHidden : undefined,
    {
      // Nothing runs in it: its name is muted, so what is at work stands out.
      class: [
        'repo-card-head',
        idle ? 'idle' : '',
        anyOpen || worktrees > 0 ? '' : 'inert',
      ].filter((k) => k).join(' '),
      // Its path in the container, then where that is mounted from on the host.
      title: [
        repo?.containerFolder ?? repo?.folder ?? localFolder,
        repo?.containerFolder ? `Host: ${repo.folder}` : '',
        branch ? `Branch: ${branch}` : '',
        worktreesHidden ? LABELS.worktreesHidden(worktrees) : '',
      ].filter((t) => t).join('\n'),
      onclick: anyOpen || worktrees > 0 ? headClick : undefined,
      oncontextmenu: (e) =>
        openMenu(
          e,
          menuOf(
            // Tags and the pin first in their group: the folder's Reload after them.
            {
              organize: [
                ...cardTagItems(
                  key,
                  repo
                    ? repoDisplayName(localFolder, repo)
                    : containerNameOf(localFolder),
                  side,
                ),
                pinnedCardItem(key, side),
                ...(side.tag ? [repoColorItem(key)] : []),
              ],
            },
            repo
              ? dirMenuGroups(fr, '', { hostTerminal: true })
              : projectMenuGroups(localFolder),
            repo
              ? {
                open: jiraItems(branch),
                // Push: the container's own `gh-push` grant at once, or devc-desktop's
                // confirmation, as the server routes it; the same as a click on ↑N.
                act: repoGitItems({
                  push: canPush,
                  pull: canPull,
                  reset: canReset,
                  fetch: canFetch,
                }).map((k) => [
                  k === 'reset' ? LABELS.resetTo(repo.git.upstream) : LABELS[k],
                  k === 'push'
                    ? /** @type {() => void} */ (push)
                    : k === 'reset'
                    ? () => void confirmReset(localFolder, repo)
                    : () => repoGitRequest(k, localFolder, repo.folder),
                ]),
              }
              : null,
            // Run in the repo's environment, so only while it runs.
            worktreeItems(card, c?.state === 'connected'),
          ),
        ),
    },
    ...(repo
      ? [
        // The name and branch cut short first, so the pin after them stays in sight when the
        // hover strip takes the row's right end.
        h(
          'span',
          { class: 'repo-head-name' },
          ...(showName ? repoNameParts(repoGroupName(localFolder, repo)) : []),
          showBranch ? h('span', { class: 'repo-branch' }, branch) : '',
          showContainer
            ? h(
              'span',
              { class: 'repo-container' },
              svgIcon('project'),
              containerNameOf(localFolder),
            )
            : '',
        ),
      ]
      : [h('span', { class: 'repo-base' }, containerNameOf(localFolder))]),
    tokens.has('tag') ? cardTagChip(key, side) : '',
    cardPinMark(key, side),
  );
  /** @type {[string, string, boolean, () => void][]} */
  const toggles = [];
  if (hasHistory) {
    toggles.push([
      'history',
      historyOn
        ? LABELS.hidePastSessions
        : LABELS.showPastSessions(card.sessions.length),
      historyOn,
      toggleHistory,
    ]);
  }
  if (repo) {
    toggles.push(['commits', LABELS.commits, commitsOn, toggleCommits]);
  }
  if (canPr) {
    toggles.push([
      'pullRequest',
      LABELS.pullRequest,
      prOn,
      () => {
        togglePr(localFolder, fr.root);
        side.folded(
          'pr',
          prKey(localFolder, fr.root),
          sidebarState.prOpen.has(prKey(localFolder, fr.root)),
        );
      },
    ]);
  }
  if (tree) {
    toggles.push(['folder', LABELS.files, filesOn, () => tree.toggle('')]);
  }
  const toggleButton = ([icon, title, on, action]) => {
    const b = iconButton(icon, title, action);
    b.setAttribute('aria-pressed', String(on));
    return b;
  };
  // The toggles that are on stay in sight, where the hover strip that covers them has them: from
  // the first one on, with the toggles and new-terminal buttons after it kept as blank slots.
  const firstOn = toggles.findIndex((t) => t[2]);
  const newButtons = () => c ? newTerminalButtons(head, fr, '') : [];
  const slot = (b) => {
    b.classList.add('slot');
    return b;
  };
  head.append(
    rowTrail(
      h(
        'span',
        { class: 'row-toggles' },
        ...(firstOn < 0 ? [] : [
          ...toggles.slice(firstOn).map((t) =>
            t[2] ? toggleButton(t) : slot(toggleButton(t))
          ),
          ...newButtons().map(slot),
        ]),
      ),
      hoverActions(...toggles.map(toggleButton), ...newButtons()),
      syncMark,
    ),
  );
  const now = Date.now();
  const rows = [head];
  for (const { tile, active } of card.tiles) {
    rows.push(layoutTileRow(tile, active, 1));
  }
  for (const { c: pc, pane, space } of card.panes) {
    rows.push(paneRow(pc, pane, 1, space));
  }
  // Each open section scrolls in a box of capped height, so a long one doesn't stretch the zone.
  const section = (name, sectionRows) =>
    h('div', {
      class: 'card-section',
      'data-section-key': `${key}\n${name}`,
    }, ...sectionRows);
  if (historyOn) {
    rows.push(section(
      'history',
      card.sessions.length
        ? card.sessions.map(({ c: sc, s }) => sessionRow(sc, s, now, 1))
        : [
          h(
            'div',
            {
              class: 'row tree-note',
              style: '--depth: 1',
              'data-note': 'empty',
            },
            h(
              'span',
              { class: 'label' },
              listed?.error
                ? `Couldn't list sessions: ${listed.error}`
                : 'No past sessions',
            ),
          ),
        ],
    ));
  } else if (historyLoading) {
    rows.push(section('history', [
      h(
        'div',
        {
          class: 'row tree-note',
          style: '--depth: 1',
          'data-note': 'loading',
        },
        h('span', { class: 'label' }, 'Loading…'),
      ),
    ]));
  }
  if (commitsOn) {
    rows.push(
      section(
        'commits',
        commitSectionRows(key, localFolder, repo.folder, repo.changes),
      ),
    );
  }
  // The open Pull request row's contents, without the row: the toggle stands for it.
  if (prOn) {
    rows.push(section('pr', prRows(localFolder, fr.root, 0).slice(1)));
  }
  if (filesOn) rows.push(section('files', rootEntryRows(fr, 1)));
  // Between each two open sections, a divider that drags the line between them: the section
  // above it takes the height it was dragged to (`sectionCaps`).
  const isSection = (/** @type {Element | undefined} */ r) =>
    !!r?.classList.contains('card-section');
  // The first section under the card's terminals (its tiles and panes) gets a plain rule.
  const withDividers = rows.flatMap((r, i) => {
    if (isSection(r) && !isSection(rows[i - 1]) && i > 1) {
      return [
        h('div', { class: 'card-section-rule', 'aria-hidden': 'true' }),
        r,
      ];
    }
    if (!isSection(r) || !isSection(rows[i - 1])) return [r];
    const above = /** @type {HTMLElement} */ (rows[i - 1]);
    const px = sidebarState.sectionCaps[above.dataset.sectionKey ?? ''];
    if (px) holdSection(above, px);
    return [sectionDivider(), r];
  });
  return h(
    'div',
    {
      class: 'repo-card',
      'data-card-key': key,
      'data-repo-color': repoCardColor(key) ?? undefined,
    },
    ...withDividers,
  );
}

/** A Layout tile row's classes: `background` behind its stack's front tab, `preview` (italic). */
function tileRowClass(tile, active) {
  return [
    'row layout-node tile',
    active ? '' : 'background',
    tile.preview ? 'preview' : '',
  ].filter((s) => s).join(' ');
}

/**
 * A tile's row in its In use card: what it is doing, and its pane's Open in Code on a right-click;
 * the card names its folder and container.
 */
export function layoutTileRow(tile, active, depth) {
  if (tile.kind === 'file') return layoutFileTileRow(tile, active, depth);
  if (tile.kind === 'diff') return layoutDiffTileRow(tile, active, depth);
  if (tile.kind === 'host') return layoutHostTileRow(tile, active, depth);
  const { c, pane } = resolveRef(tile.ref);
  return h(
    'div',
    {
      class: tileRowClass(tile, active),
      style: `--depth: ${depth}`,
      'data-tile': tile.id,
      'data-pane-key': c && tile.ref
        ? paneKey(c.id, tile.ref.pane_id)
        : undefined,
      title: [...refTooltip(tile.ref), active ? '' : 'Background tab']
        .filter((s) => s).join('\n') || undefined,
      onclick: () => tileArea.reveal(tile.id),
      oncontextmenu: (e) => openMenu(e, tileMenuItems(tile)),
    },
    h(
      'span',
      { class: 'label' },
      rowIcon({ agent: pane?.agent, empty: !tile.ref }),
      inUseLabel(refLabel(tile.ref)),
    ),
    rowTrail(
      badge(pane),
      hoverActions(
        c && pane
          ? iconButton('trash', LABELS.close, () => killPane(c, pane))
          : '',
        iconButton('close', 'Close tile', () => tileArea.close(tile.id)),
      ),
    ),
  );
}

/** A file tile's Layout row: the file's name, its host path as the tooltip. */
function layoutFileTileRow(tile, active, depth) {
  return h(
    'div',
    {
      class: tileRowClass(tile, active),
      style: `--depth: ${depth}`,
      'data-tile': tile.id,
      title: [
        tile.file ? fileHostPath(tile.file) : '',
        active ? '' : 'Background tab',
      ].filter((s) => s).join('\n') || undefined,
      onclick: () => tileArea.reveal(tile.id),
      oncontextmenu: (e) => openMenu(e, tileMenuItems(tile)),
    },
    h(
      'span',
      { class: 'label' },
      rowIcon({ kind: 'file' }),
      tile.title,
    ),
    rowTrail(
      hoverActions(
        iconButton('close', 'Close tile', () => tileArea.close(tile.id)),
      ),
    ),
  );
}

/** A diff tile's Layout row: its title, the PR file's path as the tooltip. */
function layoutDiffTileRow(tile, active, depth) {
  return h(
    'div',
    {
      class: tileRowClass(tile, active),
      style: `--depth: ${depth}`,
      'data-tile': tile.id,
      title: [tile.diff?.path ?? '', active ? '' : 'Background tab']
        .filter((s) => s).join('\n') || undefined,
      onclick: () => tileArea.reveal(tile.id),
      oncontextmenu: (e) => openMenu(e, tileMenuItems(tile)),
    },
    h(
      'span',
      { class: 'label' },
      rowIcon({ kind: 'file' }),
      tile.title,
    ),
    rowTrail(
      hoverActions(
        iconButton('close', 'Close tile', () => tileArea.close(tile.id)),
      ),
    ),
  );
}

/**
 * A host tile's row: devc-desktop's host terminal, named as its tab is (devc-desktop's facts about
 * its shell, `host_tiles`), with its agent's badge. Its trash, inside the app only, asks the app to
 * end the shell (`askToEndHostSlot`); its × closes the tile and leaves the shell running. It takes
 * the color of the repo its shell's folder is in, as its tab does (`tileRepoColor`).
 */
function layoutHostTileRow(tile, active, depth) {
  const slot = tile.host ?? null;
  const facts = slot ? hostTileFacts.get(slot) : undefined;
  const pane = facts ? hostTilePane(facts) : null;
  const label = pane ? paneLabel(pane) : null;
  const path = facts ? facts.foreground_cwd || facts.cwd : '';
  return h(
    'div',
    {
      class: tileRowClass(tile, active),
      style: `--depth: ${depth}`,
      'data-tile': tile.id,
      'data-repo-color': tileRepoColor(tile) ?? undefined,
      title: [
        LABELS.hostTileTooltip,
        label ? labelText(label) : '',
        path,
        active ? '' : 'Background tab',
      ].filter((s) => s).join('\n'),
      onclick: () => tileArea.reveal(tile.id),
      oncontextmenu: (e) => openMenu(e, tileMenuItems(tile)),
    },
    h(
      'span',
      { class: 'label' },
      rowIcon({ agent: pane?.agent }),
      label ? inUseLabel(label) : tile.title,
    ),
    rowTrail(
      pane ? badge(pane) : '',
      hoverActions(
        desktopChannel && slot
          ? iconButton('trash', LABELS.close, () => askToEndHostSlot(slot))
          : '',
        iconButton('close', 'Close tile', () => tileArea.close(tile.id)),
      ),
    ),
  );
}

/**
 * In use's box of host tiles, in layout order, under the cards; none when the layout has none.
 * They belong to no repo card: a host shell may be in any repo, or none, and move between them.
 * So the box takes no repo's color, and each row takes its own shell's.
 *
 * @param {ViewState} view
 */
export function hostTerminalRows(view) {
  const tiles = layoutTiles(view).filter(({ tile }) => tile.kind === 'host');
  if (tiles.length === 0) return [];
  return [
    h(
      'div',
      { class: 'in-use-run host-terminals' },
      h(
        'div',
        { class: 'in-use-run-name' },
        h('span', { class: 'label' }, LABELS.hostTerminals),
      ),
      h(
        'div',
        { class: 'repo-card' },
        ...tiles.map(({ tile, active }) => layoutHostTileRow(tile, active, 0)),
      ),
    ),
  ];
}

/**
 * A container's agents (its row's, a folded In use box's), a colored dot and count per status (most in need of attention
 * first), shown whichever view is open. Every agent is in the tooltip.
 */
export function statusRollup(panes) {
  const counts = statusCounts(panes);
  if (counts.length === 0) return '';
  return h(
    'span',
    {
      class: 'status-rollup',
      title: panes.filter((p) => p.agent).map((p) =>
        `${paneTitle(p)}: ${p.agent} ${agentStatus(p)}`
      ).join('\n'),
    },
    ...counts.map(({ status, count }) =>
      h('span', { class: 'badge', 'data-status': status }, String(count))
    ),
  );
}

/** Marks the focused tile's rows in In use and its pane's rows in Containers. */
export function updateCurrent() {
  const tile = focusedTile(tileArea.state());
  const { c } = resolveRef(tile?.ref ?? null);
  const key = c && tile?.ref ? paneKey(c.id, tile.ref.pane_id) : null;
  for (const row of $root.querySelectorAll('[data-current]')) {
    row.removeAttribute('data-current');
  }
  if (!tile) return;
  for (const row of $root.querySelectorAll('.row')) {
    const el = /** @type {HTMLElement} */ (row);
    if (
      el.dataset.tile === tile.id ||
      (key && el.classList.contains('pane') && el.dataset.paneKey === key)
    ) {
      el.setAttribute('data-current', '');
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Repo cards: panes, pins and past sessions
// ---------------------------------------------------------------------------------------------

/** Whether some tile shows the pane. */
function isVisible(c, pane) {
  return tileShowing(c, pane) !== null;
}

/** The most recently focused tile showing the pane, if any. */
export function tileShowing(c, pane) {
  return tileShowingPane(tileArea.state(), {
    localFolder: c.localFolder,
    pane_id: pane.pane_id,
  });
}

/** A workspace's panes in Herdr's order: by tab number, then as listed within the tab. */
function workspacePanes(ws, tabs, panes) {
  const wsTabs = tabs.filter((t) => t.workspace_id === ws.workspace_id)
    .sort(byNumber);
  return wsTabs.flatMap((tab) => panes.filter((p) => p.tab_id === tab.tab_id));
}

/**
 * "Pin to In use" or "Unpin from In use" for a repo card's menus, as `side` pins (see
 * {@link CardSide}).
 *
 * @param {string} key @param {CardSide} side
 * @returns {import('./ui.js').MenuItem}
 */
export function pinnedCardItem(key, side) {
  const pinned = side.pinned(key);
  return [
    pinned ? LABELS.unpinCard : LABELS.pinCard,
    () => side.pin(key, !pinned),
  ];
}

/**
 * A tagged repo card's tag, after its name, where `side` shows it (see {@link CardSide}).
 *
 * @param {string} key @param {CardSide} side
 */
function cardTagChip(key, side) {
  const tag = sidebarState.cardTags.get(key);
  if (!tag || !side.tag || !side.tagChips?.()) return '';
  return h('span', { class: 'card-tag', title: LABELS.taggedAs(tag) }, tag);
}

/** A pin glyph after a pinned repo card's name; its click unpins the card. @param {CardSide} side */
function cardPinMark(key, side) {
  if (!side.pinned(key)) return '';
  const mark = h('span', {
    class: 'pin-mark card-pin-mark',
    title: LABELS.unpinCard,
    onclick: (e) => {
      e.stopPropagation();
      side.pin(key, false);
    },
  });
  mark.append(svgIcon('pin'));
  return mark;
}

/**
 * Each running container's last `list_sessions` answer, by container id. `sessions` stays from
 * the previous answer while a new one loads.
 *
 * @type {Map<string, {loading: boolean, sessions: import('./lib/sessions.js').AgentSession[],
 *   error: string | null}>}
 */
const sessionLists = new Map();

/**
 * Whether a container's past sessions are listed: once Herdr is up, and before its session is
 * (the server reads them with `docker exec`, and resuming one starts the session).
 */
export function listsSessions(c) {
  return c.state === 'connected';
}

/** Pending re-lists after an agent's turn, by container id: a burst of statuses lists once. */
const turnRelists = new Map();

/** Lists container `id`'s sessions again shortly after one of its agents finishes a turn. */
export function sessionsAfterTurn(id) {
  clearTimeout(turnRelists.get(id));
  turnRelists.set(
    id,
    setTimeout(() => {
      turnRelists.delete(id);
      const c = containers.get(id);
      if (c && listsSessions(c)) void loadSessions(c);
    }, 1500),
  );
}

/** Lists a container's recent agent sessions again (`list_sessions`). */
export async function loadSessions(c) {
  const prev = sessionLists.get(c.id);
  if (prev?.loading) return;
  const entry = { loading: true, sessions: prev?.sessions ?? [], error: null };
  sessionLists.set(c.id, entry);
  queueRender();
  try {
    entry.sessions = parseSessions(
      await call({ type: 'list_sessions', container: c.id }),
    );
  } catch (e) {
    entry.error = String(e?.message ?? e);
  }
  entry.loading = false;
  if (sessionLists.get(c.id) === entry) queueRender();
}

/**
 * One past session in its repo card: its agent's icon, title and age, after the status of the pane
 * running it, if one is. A click resumes it (the server reuses the pane it runs in).
 *
 * @param {import('./lib/sessions.js').AgentSession} s
 */
function sessionRow(c, s, now, depth) {
  return h(
    'div',
    {
      class: 'row agent-session',
      style: `--depth: ${depth}`,
      'data-session': s.session,
      title: sessionTooltip(s, LABELS.agents[s.agent]),
      onclick: () => void resumeSession(c, s),
      oncontextmenu: (e) =>
        openMenu(
          e,
          menuOf({
            act: [[LABELS.resumeSession, () => void resumeSession(c, s)]],
            copy: [[LABELS.copySessionId, () => copyText(s.session)]],
          }),
        ),
    },
    // In the slot a chevron would take, as a terminal's and a Sent task's. The age (and a
    // running pane's status) always shows.
    h('span', { class: 'label' }, rowIcon({ agent: s.agent }), s.title),
    rowTrail(
      resumingSessions.has(sessionKey(c, s))
        ? h('span', {
          class: 'spinner',
          role: 'status',
          'aria-label': 'Resuming…',
        })
        : '',
      badge(sessionPane(c, s)),
      h('span', { class: 'pane-title' }, sessionAge(s.updatedAt, now)),
    ),
  );
}

/** {@link resumingSessions}' key for session `s` in container `c`. */
function sessionKey(c, s) {
  return `${c.id}\n${s.agent}\n${s.session}`;
}

/**
 * Sessions with a `resume_session` in flight: a second click waits for the first, and the row
 * shows a spinner meanwhile.
 */
const resumingSessions = new Set();

/**
 * A listed session in the focused stack: the pane this server resumed it in while that is still
 * open, else resumed in a new tab at the folder it started in (`resume_session`).
 *
 * @param {import('./lib/sessions.js').AgentSession} s
 */
async function resumeSession(c, s) {
  const key = sessionKey(c, s);
  if (resumingSessions.has(key)) return;
  resumingSessions.add(key);
  queueRender();
  let result;
  try {
    result = await call({
      type: 'resume_session',
      container: c.id,
      agent: s.agent,
      session: s.session,
    });
  } catch (e) {
    if (e?.code === 'not_found') {
      // The server no longer lists it (a restart, or another window listed since): list again.
      void loadSessions(c);
      errorToast('That session is no longer listed: the list was refreshed');
    } else errorToast(`Resume failed: ${e?.message ?? e}`);
    return;
  } finally {
    resumingSessions.delete(key);
    queueRender();
  }
  if (typeof result?.pane_id !== 'string') return;
  placePane(c.localFolder, result);
  // List again once the agent has had time to start, so the list knows the pane it runs in.
  if (!result.reused) setTimeout(() => void loadSessions(c), 5000);
}

// ---------------------------------------------------------------------------------------------
// Repo cards: the git mark, Fetch and Pull
// ---------------------------------------------------------------------------------------------

/**
 * ● changes to commit, ↑ push / ↓ pull counts, or a quiet ?, from `gitSync` or `gitRollup`;
 * nothing when there is nothing to do (but the spinner, with `opts.busy`). On a repo card
 * (`opts`): a click on ↓ (`behind`) or on a faded ↓ / +N (`unfetched`) pulls when `opts.pull` is given (a pull fetches first); otherwise a click on a
 * faded mark fetches when `opts.fetch` is. A click on ↑
 * (`ahead`) pushes when `opts.push` is: exactly the menu's Push. Without it ↑ is read-only, its
 * tooltip saying why (`opts.pushUnavailable`). A click on ● N (`changes`, `conflicted`) calls
 * `opts.changes` when given: the card's Commits section with its Uncommitted row. With
 * `opts.busy`, a spinner shows over the marks (they fade under it, keeping their width, so
 * nothing on the row moves), or alone when there are none.
 *
 * @param {{fetch?: () => void, pull?: () => void, push?: () => void, changes?: () => void,
 *   pushTitle?: string,
 *   pushUnavailable?: string, busy: boolean, upstream: string}} [opts]
 */
export function gitMark(sync, opts) {
  if (!sync) {
    return opts?.busy
      ? h(
        'span',
        { class: 'git-sync' },
        h('span', {
          class: 'spinner git-fetching',
          'aria-hidden': 'true',
        }),
      )
      : '';
  }
  /** A mark a click acts on. */
  const button = (m, title, act) =>
    h('span', {
      'data-dir': m.dir,
      'data-creates': m.creates,
      class: 'git-fetch',
      role: 'button',
      title,
      onclick: (/** @type {MouseEvent} */ e) => {
        // Not the card head's own click.
        e.stopPropagation();
        act();
      },
    }, m.text);
  return h(
    'span',
    {
      class: 'git-sync',
      title: sync.title,
      'data-diverged': sync.diverged,
      'data-busy': opts?.busy || undefined,
    },
    ...sync.marks.map((m) =>
      // A pull fetches first, so while one is allowed a faded mark pulls too: one click.
      opts?.pull && (m.dir === 'behind' || m.dir === 'unfetched')
        ? button(m, LABELS.pullBehind(opts.upstream), opts.pull)
        : opts?.fetch && m.dir === 'unfetched'
        ? button(
          m,
          LABELS.fetchUnfetched(
            Number(m.text.replace(/\D/g, '')),
            opts.upstream,
          ),
          opts.fetch,
        )
        : opts?.push && m.dir === 'ahead'
        ? button(m, opts.pushTitle ?? LABELS.push, opts.push)
        : opts?.changes && (m.dir === 'changes' || m.dir === 'conflicted')
        ? button(m, `${sync.title}\n${LABELS.showCommits}`, opts.changes)
        : opts?.pushUnavailable && m.dir === 'ahead'
        ? h('span', {
          'data-dir': m.dir,
          'data-creates': m.creates,
          title: `${sync.title}\n${
            LABELS.pushUnavailable(opts.pushUnavailable)
          }`,
        }, m.text)
        : h('span', { 'data-dir': m.dir, 'data-creates': m.creates }, m.text)
    ),
    opts?.busy
      ? h('span', { class: 'spinner git-fetching', 'aria-hidden': 'true' })
      : '',
  );
}

/** Repo folders with a `fetch_repo`, `pull_repo`, `push_repo` or `push_user` in flight → its kind, request id and project. */
const repoGitOps = new Map();

/** The kind (`'fetch'`, `'pull'`, `'reset'` or `'push'`) of the git request in flight for `folder`, if any. */
function repoGitOp(folder) {
  return repoGitOps.get(folder)?.kind;
}

/**
 * Fetches (`fetch_repo`: its own remote-tracking branch moves), pulls (`pull_repo`: a fetch,
 * then a fast-forward) or pushes (`push_repo`: `devc-bridge gh-push` in the container, under its
 * own grant) a repo of a running project; its marks update once the server reads it again. A
 * second click while any runs does nothing; a problem is a toast, and so is a push's outcome.
 *
 * @param {'fetch' | 'pull' | 'reset' | 'push'} kind
 */
function repoGitRequest(kind, localFolder, folder) {
  if (repoGitOps.has(folder)) return;
  const id = nextId(
    kind === 'fetch'
      ? 'f'
      : kind === 'pull'
      ? 'p'
      : kind === 'reset'
      ? 'rs'
      : 'u',
  );
  // A refused message comes back as a `result`: `client.js` toasts it.
  pendingRequests.set(id, LABELS[kind]);
  repoGitOps.set(folder, { kind, id, localFolder });
  send({ type: `${kind}_repo`, id, localFolder, folder });
  renderTree();
}

/**
 * **Reset to …** on a PR branch's card: asks first (it drops the branch's commits not in the
 * upstream), then sends `reset_repo`.
 *
 * @param {string} localFolder @param {any} repo
 */
async function confirmReset(localFolder, repo) {
  if (repoGitOps.has(repo.folder)) return;
  const ok = await confirmDialog(
    LABELS.resetConfirm(repo.git.branch, repo.git.upstream, repo.git.ahead),
    { okLabel: LABELS.reset, danger: repo.git.ahead > 0 },
  );
  if (ok) repoGitRequest('reset', localFolder, repo.folder);
}

/**
 * A trusted page's own push (`push: 'user'`, or a granted push refused for what only the user
 * may waive, `refused`): asks the server for the plan (`push_plan`), shows it in the push dialog,
 * and on **Push** sends `push_user` with the plan's SHA. Its spinner and outcome are a
 * `push_repo`'s.
 *
 * @param {string} localFolder @param {string} folder @param {string | null} [refused]
 */
async function userPush(localFolder, folder, refused = null) {
  if (repoGitOps.has(folder)) return;
  // The plan reads the remote (several seconds at worst): the repo's spinner shows meanwhile,
  // and a second click does nothing. No request id, so no `*_result` matches it.
  const planning = { kind: 'push', id: null, localFolder };
  repoGitOps.set(folder, planning);
  renderTree();
  let plan;
  try {
    plan = await call({ type: 'push_plan', localFolder, folder });
  } catch (e) {
    errorToast(`${LABELS.push} failed: ${e?.message ?? e}`);
    return;
  } finally {
    if (repoGitOps.get(folder) === planning) repoGitOps.delete(folder);
    renderTree();
  }
  if (!plan?.ok) {
    errorToast(`${LABELS.push} failed: ${plan?.problem ?? 'no plan'}`);
    return;
  }
  if (!(await pushDialog(plan, refused)) || repoGitOps.has(folder)) return;
  const id = nextId('u');
  pendingRequests.set(id, LABELS.push);
  repoGitOps.set(folder, { kind: 'push', id, localFolder });
  send({ type: 'push_user', id, localFolder, folder, sha: plan.sha });
  renderTree();
}

/**
 * A `fetch_result`, `pull_result`, `reset_result` or `push_result`, or a `result` refusing one of
 * those requests:
 * the spinner stops. Returns whether it was one of this page's.
 */
export function onRepoGitDone(msg) {
  let ours = false;
  let localFolder = null;
  for (const [folder, op] of repoGitOps) {
    if (op.id === msg.id) {
      repoGitOps.delete(folder);
      ours = true;
      localFolder = op.localFolder;
    }
  }
  if (
    msg.type !== 'fetch_result' && msg.type !== 'pull_result' &&
    msg.type !== 'reset_result' && msg.type !== 'push_result'
  ) return ours;
  pendingRequests.delete(msg.id);
  if (
    msg.type === 'push_result' && !msg.ok && msg.confirm && ours &&
    localFolder !== null
  ) {
    // A refusal only the user may waive, on a trusted page: the push dialog asks them.
    void userPush(localFolder, msg.folder, String(msg.problem ?? ''));
  } else if (msg.type === 'push_result' && !msg.ok && msg.asked) {
    // A refusal only the user may waive: the server asked devc-desktop.
    toast(LABELS.pushAsked(String(msg.problem ?? '')));
  } else if (!msg.ok) {
    const label = msg.type === 'fetch_result'
      ? LABELS.fetch
      : msg.type === 'pull_result'
      ? LABELS.pull
      : msg.type === 'reset_result'
      ? LABELS.reset
      : LABELS.push;
    errorToast(`${label} failed: ${msg.problem ?? 'unknown problem'}`);
  } else if (msg.type === 'push_result' && ours) {
    // The bridge's own line (`pushed: …` / `up to date: …`), through the container: text only.
    toast(String(msg.message ?? 'pushed'));
  }
  return ours;
}

// ---------------------------------------------------------------------------------------------
// Repo cards: commits
// ---------------------------------------------------------------------------------------------

/**
 * Each repo card's last `git_history` answer, by card key: what its Commits section shows. A failed
 * read keeps what was shown, so a blip doesn't blank the list.
 *
 * @type {Map<string, {loading: boolean, history: any, error: string | null}>}
 */
const commitLists = new Map();

/** How often open Commits sections read again: the git mark's own pace (`GIT_POLL_MS`). */
const COMMITS_POLL_MS = 15_000;

/** The open sections' requests, by card key, for the timer. */
const commitTargets = new Map();
let commitsTimer = 0;

/** Reads a repo's commits (`git_history`), keeping what is shown until the answer. */
async function loadCommits(key, localFolder, folder) {
  const prev = commitLists.get(key);
  if (prev?.loading) return;
  const entry = {
    loading: true,
    history: prev?.history ?? null,
    error: null,
  };
  commitLists.set(key, entry);
  try {
    entry.history = await call({ type: 'git_history', localFolder, folder });
  } catch (e) {
    entry.error = String(e?.message ?? e);
  }
  entry.loading = false;
  if (commitLists.get(key) !== entry) return;
  // Unchanged answers draw nothing new, and a redraw every poll would disturb the sidebar's scroll.
  const same = JSON.stringify(prev?.history ?? null) ===
      JSON.stringify(entry.history) && (prev?.error ?? null) === entry.error;
  if (!same) queueRender();
}

/** Reads every open section again, and stops once none is open. */
function pollCommits() {
  for (const key of commitTargets.keys()) {
    if (!sidebarState.commitsOpen.has(key)) commitTargets.delete(key);
  }
  if (commitTargets.size === 0) {
    clearInterval(commitsTimer);
    commitsTimer = 0;
    return;
  }
  for (const [key, target] of commitTargets) {
    void loadCommits(key, target.localFolder, target.folder);
    if (target.uncommitted) {
      void loadUncommitted(target.localFolder, target.folder);
    }
  }
}

/** One dimmed line in the Commits section. */
function commitNote(note, text, depth = 1) {
  return h(
    'div',
    {
      class: 'row tree-note',
      style: `--depth: ${depth}`,
      'data-note': note,
      title: text,
    },
    h('span', { class: 'label' }, text),
  );
}

/**
 * The commits whose files show, by `<card key>\n<hash>`. Not saved: a rebase makes hashes stale,
 * so they last until the page reloads.
 *
 * @type {Set<string>}
 */
const commitFilesOpen = new Set();

/**
 * Each commit's file list (`commit_files`), by {@link commitFilesKey}. A commit's files never
 * change, so a list is read once; the {@link keepList} cap drops the least recently read.
 *
 * @type {Map<string, import('./lib/commits.js').CommitFileList>}
 */
const commitFileLists = new Map();

/** Reads a commit's files once, or again after a failed read. */
async function loadCommitFiles(localFolder, root, hash) {
  const key = commitFilesKey(root, hash);
  const had = commitFileLists.get(key);
  if (had && (had.loading || had.files)) return;
  /** @type {import('./lib/commits.js').CommitFileList} */
  const entry = { loading: true, files: null, truncated: false, error: null };
  keepList(commitFileLists, key, entry);
  try {
    const r = await call({
      type: 'commit_files',
      localFolder,
      root,
      sha: hash,
    });
    entry.files = list(r?.files);
    entry.truncated = r?.truncated === true;
  } catch (e) {
    entry.error = String(e?.message ?? e);
  }
  entry.loading = false;
  queueRender();
}

/** Opens or closes a commit's files. */
function toggleCommitFiles(cardKey, localFolder, root, hash) {
  const open = `${cardKey}\n${hash}`;
  if (!commitFilesOpen.delete(open)) {
    commitFilesOpen.add(open);
    void loadCommitFiles(localFolder, root, hash);
  }
  renderTree();
}

/**
 * A commit's changed file: status letter, name, dim folder and `+a −d`. A click opens its diff as
 * a PR file's row does, Ctrl/⌘-click in a new tile, a double-click keeps it open.
 *
 * @param {string} cardKey @param {FileRoot} fr @param {string} hash @param {string} state
 * @param {import('./lib/commits.js').CommitFileRow & {kind: 'file'}} r
 */
function commitFileRow(cardKey, fr, hash, state, r) {
  return changedFileRow(
    fr,
    { ...fr, path: r.file.path, sha: hash },
    `${cardKey}\ncommit\n${hash}\n${r.file.path}`,
    state,
    r,
    diffStat(r.file),
    { depth: 3 },
  );
}

/**
 * A changed file's row in the Commits section, a commit's or the working tree's: `ref` is the
 * diff it opens, `stat` what shows on the right.
 *
 * @param {FileRoot} fr @param {import('./lib/layout_state.js').DiffRef} ref
 * @param {string} treeKey @param {string} state
 * @param {import('./lib/commits.js').CommitFileRow & {kind: 'file'}} r @param {string} stat
 */
function changedFileRow(fr, ref, treeKey, state, r, stat, extra = {}) {
  const file = r.file;
  const letter = statusLetter(file.status);
  return h(
    'div',
    {
      class: 'row commit-file',
      tabindex: '-1',
      'data-tree-key': treeKey,
      'data-depth': extra.depth ?? 2,
      'data-state': state,
      title: r.title,
      onclick: (e) =>
        tileArea.openDiff(ref, e.ctrlKey || e.metaKey ? 'stack' : 'preview'),
      ondblclick: () => keepOpen(tileShowingDiff(tileArea.state(), ref)),
      oncontextmenu: (e) =>
        openMenu(
          e,
          menuOf(commitFileMenuGroups(fr, ref, file), extra.menu ?? null),
        ),
    },
    h('span', { class: 'commit-dot commit-rail', 'aria-hidden': 'true' }),
    h(
      'span',
      { class: 'label' },
      h('span', { class: 'pr-status', 'data-status': letter }, letter),
      ...markedText(r.name),
      r.dir ? h('span', { class: 'pr-file-dir' }, ...markedText(r.dir)) : '',
    ),
    h('span', { class: 'pr-stat' }, stat),
    hoverActions(
      ...(file.status === 'removed' ? [] : [openFileButton(fr, file.path)]),
      ...(extra.hover ?? []),
    ),
  );
}

/**
 * A changed file's hover button opening the file as it is now, as its menu's Open file does.
 *
 * @param {FileRoot} fr @param {string} path
 */
function openFileButton(fr, path) {
  return iconButton(
    'openFile',
    'Open file',
    () => openFileTile(fr, path, 'stack'),
  );
}

/**
 * A commit file's menu groups: its diff, and the file as it is now unless the commit removed it.
 */
function commitFileMenuGroups(fr, ref, file) {
  const exists = file.status !== 'removed';
  return {
    preview: diffPreviewItems(ref),
    open: [
      ['Open diff', () => tileArea.openDiff(ref, 'stack')],
      ['Open diff to the right', () => tileArea.openDiff(ref, 'right')],
      ...(exists
        ? [
          ['Open file', () => openFileTile(fr, file.path, 'stack')],
          [
            'Open file to the right',
            () => openFileTile(fr, file.path, 'right'),
          ],
          ...hostOpenItems(fr, file.path),
        ]
        : []),
    ],
    copy: exists ? copyPathItems(fr, file.path) : [],
  };
}

/**
 * Each repo's working-tree changes (`uncommitted_files`), staged and not, by
 * `<localFolder>\n<root>`, with the `RepoView.changes` it was read under (`seen`, JSON): a change
 * there reads it again.
 *
 * @type {Map<string, import('./lib/commits.js').UncommittedList & {seen: string}>}
 */
const uncommittedLists = new Map();

/**
 * Reads a repo's uncommitted files, keeping what is shown until the answer. `force` reads again
 * even while a read runs (after a stage or commit, whose effect that read may have missed): the
 * older answer is then dropped.
 */
async function loadUncommitted(localFolder, root, seen, force = false) {
  const key = `${localFolder}\n${root}`;
  const prev = uncommittedLists.get(key);
  if (prev?.loading && !force) return;
  const entry = {
    loading: true,
    staged: prev?.staged ?? null,
    unstaged: prev?.unstaged ?? null,
    truncated: prev?.truncated ?? false,
    error: null,
    seen: seen ?? prev?.seen ?? '',
  };
  uncommittedLists.set(key, entry);
  try {
    const r = await call({ type: 'uncommitted_files', localFolder, root });
    entry.staged = list(r?.staged);
    entry.unstaged = list(r?.unstaged);
    entry.truncated = r?.truncated === true;
  } catch (e) {
    entry.error = String(e?.message ?? e);
  }
  entry.loading = false;
  if (uncommittedLists.get(key) !== entry) return;
  const same =
    JSON.stringify([prev?.staged ?? null, prev?.unstaged ?? null]) ===
      JSON.stringify([entry.staged, entry.unstaged]) &&
    (prev?.error ?? null) === entry.error &&
    prev?.truncated === entry.truncated;
  if (!same) queueRender();
}

/**
 * What runs in each repo now, by `<localFolder>\n<root>`: a stage or unstage, or a commit. The
 * server allows one at a time per repo; the page disables the buttons meanwhile.
 *
 * @type {Map<string, 'stage' | 'commit'>}
 */
const repoStaging = new Map();

/**
 * Each repo's commit box, by `<localFolder>\n<root>`: the same elements across renders, so a
 * message being typed keeps its text, caret and focus (`renderPass` focuses it again). Kept for
 * the page's life, not saved.
 *
 * @type {Map<string, {box: HTMLElement, input: HTMLTextAreaElement, button: HTMLButtonElement,
 *   error: HTMLElement, update: () => void}>}
 */
const commitBoxes = new Map();

/** Stages or unstages `paths` (null: everything) in a repo, then reads its list again. */
async function stagePaths(localFolder, root, unstage, paths) {
  const key = `${localFolder}\n${root}`;
  if (repoStaging.has(key)) return;
  repoStaging.set(key, 'stage');
  queueRender();
  try {
    await call({
      type: unstage ? 'unstage_files' : 'stage_files',
      localFolder,
      root,
      paths,
    });
  } catch (e) {
    toast(
      `Couldn't ${unstage ? 'unstage' : 'stage'}: ${String(e?.message ?? e)}`,
    );
  }
  repoStaging.delete(key);
  await loadUncommitted(localFolder, root, undefined, true);
  queueRender();
}

/** Commits what is staged in a repo with its commit box's message. */
async function commitRepo(cardKey, localFolder, root) {
  const key = `${localFolder}\n${root}`;
  const box = commitBoxes.get(key);
  if (!box || repoStaging.has(key)) return;
  const state = commitButton(uncommittedLists.get(key), box.input.value, null);
  if (state.disabled) return;
  repoStaging.set(key, 'commit');
  box.error.hidden = true;
  box.error.textContent = '';
  box.update();
  try {
    const r = await call({
      type: 'commit_staged',
      localFolder,
      root,
      message: box.input.value,
    });
    box.input.value = '';
    sizeMessage(box.input);
    toast(`Committed ${String(r?.sha ?? '').slice(0, 7)}: ${r?.subject ?? ''}`);
  } catch (e) {
    box.error.textContent = String(e?.message ?? e);
    box.error.hidden = false;
  }
  repoStaging.delete(key);
  box.update();
  void loadCommits(cardKey, localFolder, root);
  await loadUncommitted(localFolder, root, undefined, true);
  queueRender();
}

/** A commit message box's height: its lines, from 2 to 8. */
function sizeMessage(/** @type {HTMLTextAreaElement} */ input) {
  const lines = input.value.split('\n').length;
  input.rows = Math.min(8, Math.max(2, lines));
}

/** A repo's commit box, made once and kept (see {@link commitBoxes}). */
function commitBox(cardKey, localFolder, root) {
  const key = `${localFolder}\n${root}`;
  let rec = commitBoxes.get(key);
  if (!rec) {
    const input = /** @type {HTMLTextAreaElement} */ (h('textarea', {
      class: 'commit-message',
      rows: '2',
      spellcheck: 'true',
      placeholder: 'Commit message',
      'aria-label': 'Commit message',
    }));
    const button = /** @type {HTMLButtonElement} */ (h('button', {
      type: 'button',
      class: 'commit-button',
    }, 'Commit'));
    const error = h('pre', { class: 'commit-error', hidden: '' });
    const box = h(
      'div',
      { class: 'commit-box' },
      input,
      h('div', { class: 'commit-actions' }, button),
      error,
    );
    const r = {
      box,
      input,
      button,
      error,
      cardKey,
      update: () => {
        const state = commitButton(
          uncommittedLists.get(key),
          input.value,
          repoStaging.get(key) ?? null,
        );
        button.disabled = state.disabled;
        button.textContent = state.label;
        button.title = state.title;
      },
    };
    input.addEventListener('keydown', (e) => {
      // The tree's own keys (arrows, Enter) must not act on the rows around it.
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        input.blur();
      }
    });
    input.addEventListener('input', () => {
      sizeMessage(input);
      if (!error.hidden) {
        error.hidden = true;
        error.textContent = '';
      }
      r.update();
    });
    // A click in the box is not the row's.
    box.addEventListener('click', (e) => e.stopPropagation());
    button.addEventListener(
      'click',
      () => void commitRepo(r.cardKey, localFolder, root),
    );
    commitBoxes.set(key, r);
    rec = r;
  }
  rec.cardKey = cardKey;
  rec.update();
  return rec;
}

/** The most Commits section groups whose open state is kept: the oldest is dropped. */
const MAX_COMMIT_GROUPS = 200;

/**
 * Whether a card's Commits section group is open: as the user left it, else as
 * `commitGroupOpenByDefault` says.
 *
 * @param {string} cardKey @param {import('./lib/commits.js').CommitGroup} group
 */
function commitGroupOpen(cardKey, group) {
  return sidebarState.commitGroups[`${cardKey}\n${group}`] ??
    commitGroupOpenByDefault(group);
}

/**
 * Opens or closes a card's Commits section group; the caller saves.
 *
 * @param {string} cardKey @param {import('./lib/commits.js').CommitGroup} group
 * @param {boolean} open
 */
function setCommitGroupOpen(cardKey, group, open) {
  const groups = sidebarState.commitGroups;
  const key = `${cardKey}\n${group}`;
  delete groups[key];
  if (open !== commitGroupOpenByDefault(group)) groups[key] = open;
  for (const old of Object.keys(groups).slice(0, -MAX_COMMIT_GROUPS)) {
    delete groups[old];
  }
}

/**
 * A Commits section group's heading (Staged, Changes, To pull, Local only, Pushed): a click opens
 * or closes the group under it. `state` colors it as the git mark's counts are.
 */
function commitHeading(
  cardKey,
  group,
  state,
  label,
  count,
  title,
  open,
  hover = [],
) {
  return h(
    'div',
    {
      class: 'row commit-divider',
      tabindex: '-1',
      'data-tree-key': `${cardKey}\ngroup\n${group}`,
      'data-depth': 1,
      'aria-expanded': String(open),
      'data-state': state,
      title,
      onclick: () => {
        setCommitGroupOpen(cardKey, group, !open);
        saveSidebarState();
        renderTree();
      },
    },
    chevron(),
    h('span', { class: 'label' }, label),
    h('span', { class: 'commit-hash' }, count),
    ...(hover.length ? [hoverActions(...hover)] : []),
  );
}

/**
 * The top of the Commits section while the repo's git mark counts changes (`changes`), so not
 * for a stopped environment: the commit box, then the working tree's changed files in a
 * **Staged** and a **Changes** group, beside the history's groups.
 */
function uncommittedRows(key, localFolder, folder, changes) {
  if (!hasUncommitted(changes)) return [];
  const seen = JSON.stringify(changes);
  const repoKey = `${localFolder}\n${folder}`;
  const entry = uncommittedLists.get(repoKey);
  // Not read yet, or the git mark's counts moved: the list is stale.
  if (!entry || (!entry.loading && entry.seen !== seen)) {
    void loadUncommitted(localFolder, folder, seen);
  }
  const fr = { localFolder, root: folder };
  const busy = repoStaging.has(repoKey);
  const box = commitBox(key, localFolder, folder);
  const boxRow = h(
    'div',
    {
      class: 'row commit-box-row',
      tabindex: '-1',
      'data-tree-key': `${key}\ncommit-box`,
      'data-depth': 1,
      // Enter on the row (`treeKeydown`'s activate) types the message.
      onclick: () => box.input.focus(),
    },
    box.box,
  );
  /** A hover button that stages or unstages, disabled while the repo is busy. */
  const stageButton = (unstage, paths, title) => {
    const b = iconButton(
      unstage ? 'minus' : 'plus',
      title,
      () => void stagePaths(localFolder, folder, unstage, paths),
    );
    if (busy) b.disabled = true;
    return b;
  };
  return [
    boxRow,
    ...uncommittedListRows(entry, (stage) => commitGroupOpen(key, stage)).map(
      (f) => {
        if (f.kind === 'note') return commitNote(f.note, f.text, 2);
        const unstage = f.stage === 'staged';
        if (f.kind === 'group') {
          return commitHeading(
            key,
            f.stage,
            'uncommitted',
            f.label,
            String(f.count),
            unstage
              ? 'Staged: what Commit commits'
              : 'Changes not staged yet, against the index',
            f.open,
            [stageButton(unstage, null, unstage ? 'Unstage all' : 'Stage all')],
          );
        }
        const path = f.file.path;
        return changedFileRow(
          fr,
          { ...fr, path, changes: 'HEAD', stage: f.stage },
          `${key}\nuncommitted\n${f.stage}\n${path}`,
          'uncommitted',
          f,
          fileStat(f.file),
          {
            depth: 2,
            hover: [
              stageButton(unstage, [path], unstage ? 'Unstage' : 'Stage'),
            ],
            menu: {
              act: [[
                unstage ? 'Unstage' : 'Stage',
                () => void stagePaths(localFolder, folder, unstage, [path]),
              ]],
            },
          },
        );
      },
    ),
  ];
}

/**
 * A repo card's open Commits section: starts its reads, and draws the last answer: the commit
 * box and the working tree's groups, then the history's, each group under its heading.
 */
function commitSectionRows(key, localFolder, folder, changes) {
  // Just opened: read now, as what an earlier opening kept may be old.
  if (!commitTargets.has(key)) void loadCommits(key, localFolder, folder);
  commitTargets.set(key, {
    localFolder,
    folder,
    uncommitted: hasUncommitted(changes),
  });
  if (!commitsTimer) commitsTimer = setInterval(pollCommits, COMMITS_POLL_MS);
  const uncommitted = uncommittedRows(key, localFolder, folder, changes);
  const entry = commitLists.get(key);
  if (!entry?.history) {
    return [
      ...uncommitted,
      entry?.error
        ? commitNote('error', `Couldn't read commits: ${entry.error}`)
        : commitNote('loading', 'Loading…'),
    ];
  }
  const rows = commitRows(
    entry.history,
    (state) => commitGroupOpen(key, state),
  );
  if (rows.length === 0) {
    return [...uncommitted, commitNote('empty', 'No commits yet')];
  }
  const fr = { localFolder, root: folder };
  return [
    ...uncommitted,
    ...rows.flatMap((r) => {
      if (r.kind === 'divider') {
        return [
          commitHeading(
            key,
            r.state,
            r.state,
            r.text,
            r.count,
            r.title,
            r.open,
          ),
        ];
      }
      if (r.kind === 'more') return [commitNote('more', r.text, 2)];
      const hash = r.commit.hash;
      const open = commitFilesOpen.has(`${key}\n${hash}`);
      const row = h(
        'div',
        {
          class: 'row commit-row',
          tabindex: '-1',
          'data-tree-key': `${key}\ncommit\n${hash}`,
          'data-depth': 2,
          'aria-expanded': String(open),
          title: r.title,
          'data-state': r.state,
          'data-merge': r.commit.merge,
          onclick: () => toggleCommitFiles(key, localFolder, folder, hash),
        },
        h('span', { class: 'commit-dot', 'aria-hidden': 'true' }),
        chevron(),
        h('span', { class: 'commit-subject' }, ...markedText(r.commit.subject)),
        h('span', { class: 'commit-hash' }, r.short),
      );
      if (!open) return [row];
      const list = commitFileLists.get(commitFilesKey(folder, hash));
      return [
        row,
        ...commitFileRows(list).map((f) =>
          f.kind === 'file'
            ? commitFileRow(key, fr, hash, r.state, f)
            : commitNote(f.note, f.text, 3)
        ),
      ];
    }),
  ];
}

/** The repos listed at the top of a Repos view: all but the worktrees listed under their repo. */
function topRepos(repos) {
  const folders = new Set(repos.map((r) => r.folder));
  // A worktree whose repo has no row of its own is listed as a repo.
  return repos.filter((r) => !r.worktreeOf || !folders.has(r.worktreeOf));
}

/**
 * A project's repos as its Repos view lists them: the project folder always; a later folder
 * that turned out to be no repo (`git: null` with no `gitProblem`) not. One whose status can't
 * be read stays, marked `?`.
 */
function shownRepos(localFolder) {
  return projectRepos(localFolder).filter((r, i) =>
    i === 0 || r.git !== null || !!r.gitProblem
  );
}

// ---------------------------------------------------------------------------------------------
// Repo cards: pull requests
// ---------------------------------------------------------------------------------------------

/**
 * Each repo's last `pr_files` answer, by `localFolder\nroot`: what its Pull request row shows.
 * `result` is the server's `{available, …}`; `error` a failed call's message; `review` the
 * viewer's pending review (`pr_pending_show`, read when the grants offer reviews).
 *
 * @type {Map<string, {loading: boolean, result: any, error: string | null,
 *   review: {id: string, comments: number} | null}>}
 */
const prLists = new Map();

const prKey = prRepoKey;

/**
 * PR files with a `pr_viewed` in flight, by `prKey\npath` → the state asked for: the row shows a
 * spinner in place of its checkbox, and a listing that arrives meanwhile shows the state asked for.
 *
 * @type {Map<string, 'VIEWED' | 'UNVIEWED'>}
 */
const viewedSending = new Map();

/** @param {string} localFolder @param {string} root @param {string} path */
const viewedKey = (localFolder, root, path) =>
  `${prKey(localFolder, root)}\n${path}`;

// Open Pull request rows list again on a push, a fetch, the timer and a return to the page
// (`lib/pr_recheck.js`), keeping what they show until the answer.
const prRecheck = createPrRecheck((keys) => {
  for (const key of prLists.keys()) {
    if ((keys && !keys.has(key)) || !sidebarState.prOpen.has(key)) continue;
    const at = key.indexOf('\n');
    void loadPr(key.slice(0, at), key.slice(at + 1));
  }
});

/** Lists a repo's PR files again (`pr_files`), keeping what is shown until the answer. */
async function loadPr(localFolder, root) {
  const key = prKey(localFolder, root);
  const prev = prLists.get(key);
  if (prev?.loading) return;
  const entry = {
    loading: true,
    result: prev?.result ?? null,
    error: null,
    review: prev?.review ?? null,
  };
  prLists.set(key, entry);
  queueRender();
  try {
    const result = await call({ type: 'pr_files', localFolder, root });
    entry.result = result && typeof result === 'object' ? result : null;
    for (const file of list(entry.result?.files)) {
      const asked = viewedSending.get(viewedKey(localFolder, root, file.path));
      if (asked) file.viewed = asked;
    }
  } catch (e) {
    entry.result = null;
    entry.error = String(e?.message ?? e);
  }
  entry.review = entry.result?.canReview === true
    ? await pendingReview(localFolder, root, entry.review)
    : null;
  entry.loading = false;
  if (prLists.get(key) === entry) queueRender();
}

/** The viewer's pending review on a repo's PR (`pr_pending_show`); `kept` when it can't be read. */
async function pendingReview(localFolder, root, kept) {
  try {
    const r = await call({ type: 'pr_pending_show', localFolder, root });
    return r?.available === true ? r.review ?? null : kept;
  } catch {
    return kept;
  }
}

/** Opens or closes a repo's Pull request row; opening it lists the PR's files. */
function togglePr(localFolder, root) {
  const key = prKey(localFolder, root);
  if (!sidebarState.prOpen.delete(key)) {
    sidebarState.prOpen.add(key);
    void loadPr(localFolder, root);
  }
  saveSidebarState();
  renderTree();
}

/** Lists only each PR's files changed since viewed, or all its changes again; kept per browser. */
function togglePrSinceViewed() {
  sidebarState.prSinceViewed = !sidebarState.prSinceViewed;
  saveSidebarState();
  renderTree();
}

/**
 * Each PR file's comparison since its Since point for the **Since viewed** filter, by
 * `prKey\npath\nsince sha\nhead sha`: a new head or a later mark is a new entry. `stat` is null
 * when the texts are the same.
 *
 * @type {Map<string, {state: 'loading' | 'ok' | 'error',
 *   stat: {additions: number, deletions: number} | null, message: string}>}
 */
const prSinceStats = new Map();

/** The most comparisons kept: the oldest are dropped. */
const MAX_PR_SINCE_STATS = 5000;
/** How many files are read for the filter at once, across PRs. */
const PR_SINCE_READS = 4;

/** @type {(() => Promise<void>)[]} */
const prSinceQueue = [];
let prSinceReading = 0;

function pumpPrSince() {
  while (prSinceReading < PR_SINCE_READS && prSinceQueue.length) {
    const job = /** @type {() => Promise<void>} */ (prSinceQueue.shift());
    prSinceReading++;
    void job().finally(() => {
      prSinceReading--;
      queueRender();
      pumpPrSince();
    });
  }
}

/**
 * Compares a file since `option` (`readSinceTexts`, then `diffTexts`, as its diff tile does),
 * queued behind the others.
 *
 * @param {string} key @param {FileRoot} fr @param {any} file
 * @param {import('./lib/since.js').SinceOption} option @param {string} headSha
 */
function comparePrSince(key, fr, file, option, headSha) {
  const entry = {
    state: /** @type {'loading' | 'ok' | 'error'} */ ('loading'),
    stat: /** @type {{additions: number, deletions: number} | null} */ (null),
    message: '',
  };
  prSinceStats.set(key, entry);
  while (prSinceStats.size > MAX_PR_SINCE_STATS) {
    prSinceStats.delete(prSinceStats.keys().next().value);
  }
  prSinceQueue.push(async () => {
    const got = await readSinceTexts(
      { localFolder: fr.localFolder, root: fr.root },
      file,
      option,
      headSha,
    );
    if (!got.ok) {
      entry.state = 'error';
      entry.message = got.message;
      return;
    }
    const parsed = diffTexts(...got.texts);
    if (parsed) {
      entry.state = 'ok';
      entry.stat = sinceStat(parsed);
    } else {
      entry.state = 'error';
      entry.message = LABELS.tooLargeToCompare;
    }
  });
  pumpPrSince();
}

/**
 * The **Since viewed** filter's files: each with a Since point (`latestSince`) that changed since
 * it, its `additions` and `deletions` counted since then (unknown, as `sinceError`, when it
 * can't be compared), `since` set, and `listed` the listing's own file (copies, so marking
 * Viewed reaches the listing through `listed`). Files not yet compared are counted in `pending` and
 * started; files with no Viewed mark here and no review in `unrecorded`.
 *
 * @param {FileRoot} fr @param {any} result
 * @returns {{files: any[], pending: number, unrecorded: number}}
 */
function prSinceFiles(fr, result) {
  const pr = result.pr;
  const reviewed = typeof pr?.myReview?.commit === 'string';
  const files = [];
  let pending = 0;
  let unrecorded = 0;
  for (const file of list(result.files)) {
    const option = latestSince(file.lastViewed, pr);
    if (!option) {
      if (!file.lastViewed && !reviewed) unrecorded++;
      continue;
    }
    const key = [
      prKey(fr.localFolder, fr.root),
      file.path,
      option.headSha,
      pr.headSha,
    ].join('\n');
    const entry = prSinceStats.get(key);
    if (!entry) {
      comparePrSince(key, fr, file, option, pr.headSha);
      pending++;
    } else if (entry.state === 'loading') pending++;
    else if (entry.state === 'error') {
      files.push({
        ...file,
        additions: 0,
        deletions: 0,
        since: option,
        sinceError: entry.message,
        listed: file,
      });
    } else if (entry.stat) {
      files.push({ ...file, ...entry.stat, since: option, listed: file });
    }
  }
  return { files, pending, unrecorded };
}

/** Where a PR's folder rows keep their open state: per repo and PR number. */
function prFoldersKey(localFolder, root, number) {
  return `${localFolder}\n${root}\n${number}`;
}

/**
 * Each PR folder's open-by-default state as it was when this page first drew it, by
 * `prFoldersKey\npath`: a folder whose last file is marked Viewed stays open until closed.
 */
const prFolderDefaults = new Map();

/** @param {string} key @param {import('./lib/pr_tree.js').PrDir} dir */
function prFolderOpen(key, dir) {
  const saved = sidebarState.prFolders[key]?.[dir.path];
  if (saved !== undefined) return saved;
  const id = `${key}\n${dir.path}`;
  if (!prFolderDefaults.has(id)) {
    prFolderDefaults.set(id, folderOpenByDefault(dir));
  }
  return prFolderDefaults.get(id);
}

/** The most PRs whose folders' open state is kept: the oldest is dropped. */
const MAX_PR_FOLDER_KEYS = 50;

/** @param {string} key @param {import('./lib/pr_tree.js').PrDir} dir */
function togglePrFolder(key, dir) {
  const open = prFolderOpen(key, dir);
  const folders = sidebarState.prFolders[key] ?? {};
  delete sidebarState.prFolders[key];
  sidebarState.prFolders[key] = { ...folders, [dir.path]: !open };
  const keys = Object.keys(sidebarState.prFolders);
  for (const old of keys.slice(0, -MAX_PR_FOLDER_KEYS)) {
    delete sidebarState.prFolders[old];
  }
  saveSidebarState();
  renderTree();
}

/**
 * A running container's repo's Pull request row: closed until opened. Open, the PR of the repo's
 * pinned branch (`pr_files`): a header row and its changed files as a tree, or one dimmed line
 * saying why there is none.
 */
function prRows(localFolder, root, depth) {
  const key = prKey(localFolder, root);
  const open = sidebarState.prOpen.has(key);
  const fr = { localFolder, root };
  const rows = [
    treeRow(`${treeId(fr)}\npr`, depth, open, {
      class: 'pr-row',
      title:
        "The pull request of this repo's pinned branch, through its container's devc-bridge",
      onclick: () => togglePr(localFolder, root),
    }, LABELS.pullRequest),
  ];
  if (!open) return rows;
  // Opened before this page listed it (a saved open row): list now.
  if (!prLists.has(key)) void loadPr(localFolder, root);
  const listed = prLists.get(key);
  const note = (text, kind) =>
    h(
      'div',
      {
        class: 'row tree-note',
        style: `--depth: ${depth + 1}`,
        'data-note': kind,
        title: text,
      },
      h('span', { class: 'label' }, ...markedText(text)),
    );
  const result = listed?.result;
  if (listed?.error) rows.push(note(listed.error, 'error'));
  else if (!result) rows.push(note('Loading…', 'loading'));
  else if (result.available !== true) {
    const hint = result.reason === 'no_grant' ||
      result.reason === 'not_running';
    rows.push(note(String(result.message ?? ''), hint ? 'hint' : 'error'));
  } else rows.push(...prListingRows(fr, result, depth + 1));
  return rows;
}

/**
 * A listed PR's header row, then its files as a tree (`buildPrTree`) or, with Flat, by size on,
 * as one list, most or fewest changed lines first (`buildPrFlat`). With Tests apart on, the
 * test files (`isTestPath`) are left out of that and listed the same way under a Tests row.
 */
function prListingRows(fr, result, depth) {
  const pr = result.pr;
  const review = prLists.get(prKey(fr.localFolder, fr.root))?.review ?? null;
  const sinceOn = sidebarState.prSinceViewed;
  const since = sinceOn ? prSinceFiles(fr, result) : null;
  const files = since ? since.files : list(result.files);
  const flat = sidebarState.prFlat;
  const tree = flat ? buildPrFlat(files, flat) : buildPrTree(files);
  const percent = viewedPercent(tree);
  const id = treeId(fr);
  const header = treeRow(
    `${id}\npr\n#`,
    depth,
    undefined,
    {
      class: 'pr-header',
      title: [
        `${pr.repo}#${pr.number}`,
        pr.title,
        `${pr.headRef} → ${pr.baseRef}${pr.author ? ` · ${pr.author}` : ''}`,
        `via ${result.container}'s bridge`,
      ].join('\n'),
    },
    h('span', { class: 'pr-number' }, `#${pr.number}`),
    ...markedText(
      pr.title,
    ),
  );
  const hiding = sidebarState.prHideViewed;
  const apart = sidebarState.prTestsApart;
  const buttons = () => {
    const testsToggle = iconButton(
      'tests',
      apart ? LABELS.testsTogether : LABELS.testsApart,
      togglePrTestsApart,
    );
    testsToggle.setAttribute('aria-pressed', String(apart));
    const toggle = iconButton(
      'viewed',
      hiding ? LABELS.showViewed(tree.viewed) : LABELS.hideViewed,
      togglePrHideViewed,
    );
    toggle.setAttribute('aria-pressed', String(hiding));
    // Its title says what a click does next: tree, then most first, then fewest first.
    const flatToggle = iconButton(
      flat === 'fewest' ? 'flatBySizeFewest' : 'flatBySize',
      flat === 'most'
        ? LABELS.flatBySizeFewest
        : flat === 'fewest'
        ? LABELS.flatOff
        : LABELS.flatBySize,
      togglePrFlat,
    );
    flatToggle.setAttribute('aria-pressed', String(flat !== null));
    const sinceToggle = iconButton(
      'sinceViewed',
      sinceOn ? LABELS.sinceViewedOff : LABELS.sinceViewedOn,
      togglePrSinceViewed,
    );
    sinceToggle.setAttribute('aria-pressed', String(sinceOn));
    return [
      testsToggle,
      flatToggle,
      sinceToggle,
      toggle,
      iconButton(
        'refresh',
        'Refresh',
        () => void loadPr(fr.localFolder, fr.root),
      ),
      iconButton(
        'external',
        'Open on GitHub',
        () => window.open(pr.url, '_blank', 'noopener'),
      ),
    ];
  };
  header.append(rowTrail(
    pr.state !== 'OPEN'
      ? h('span', { class: 'pr-state' }, String(pr.state).toLowerCase())
      : '',
    pr.isDraft ? h('span', { class: 'pr-state' }, 'draft') : '',
    review ? pendingReviewBar(fr, pr, review) : '',
    h('span', {
      class: 'pr-count',
      title: LABELS.viewedPercent(percent, tree.viewedLines, tree.totalLines),
    }, `${tree.viewed}/${tree.total} · ${percent}%`),
    // Flat, by size and Hide viewed, while on, stay in sight as a repo card's toggles do, the
    // other buttons kept as blank slots so each sits where hovering shows it.
    h(
      'span',
      { class: 'row-toggles' },
      ...(hiding || flat || apart || sinceOn
        ? buttons().map((b) => {
          if (b.getAttribute('aria-pressed') !== 'true') {
            b.classList.add('slot');
          }
          return b;
        })
        : []),
    ),
    hoverActions(...buttons()),
  ));
  const rows = [header];
  if (result.truncated) {
    rows.push(
      h(
        'div',
        {
          class: 'row tree-note',
          style: `--depth: ${depth}`,
          'data-note': 'truncated',
        },
        h('span', { class: 'label' }, 'GitHub lists at most 3000 files'),
      ),
    );
  }
  if (since) {
    /** @param {string} text @param {string} kind */
    const sinceNote = (text, kind) =>
      h(
        'div',
        {
          class: 'row tree-note',
          style: `--depth: ${depth}`,
          'data-note': kind,
          title: text,
        },
        h('span', { class: 'label' }, text),
      );
    if (since.pending > 0) {
      rows.push(sinceNote(LABELS.comparingSince(since.pending), 'loading'));
    } else if (files.length === 0) {
      rows.push(sinceNote(LABELS.noChangesSince, 'since-none'));
    }
    if (since.unrecorded > 0) {
      rows.push(sinceNote(LABELS.noSinceRecord(since.unrecorded), 'hint'));
    }
  }
  const foldersKey = prFoldersKey(fr.localFolder, fr.root, pr.number);
  // The Tests row's tree keeps its folders' state, and its rows' ids, apart from the Files row's:
  // a folder can be in both. The Files row's own state is its tree's root ('') under `foldersKey`.
  const testsKey = `${foldersKey}\ntests`;
  const walk = (dir, d, key = foldersKey, idPrefix = '') => {
    for (const sub of dir.dirs) {
      const open = prFolderOpen(key, sub);
      const row = treeRow(`${id}\npr\n${idPrefix}${sub.path}/`, d, open, {
        class: 'pr-dir',
        'data-dim': sub.viewed === sub.total || undefined,
        title: sub.path,
        onclick: () => togglePrFolder(key, sub),
        oncontextmenu: (e) => openMenu(e, prDirMenuItems(fr, result, sub)),
      }, ...markedText(sub.name));
      row.append(
        rowTrail(
          h('span', { class: 'pr-count' }, `${sub.viewed}/${sub.total}`),
        ),
      );
      rows.push(row);
      if (open) walk(sub, d + 1, key, idPrefix);
    }
    for (const node of dir.files) {
      rows.push(prFileRow(fr, result, node, d));
    }
  };
  const shown = (t) => hiding ? withoutViewed(t) : t;
  const build = (fs) => flat ? buildPrFlat(fs, flat) : buildPrTree(fs);
  const testFiles = apart ? files.filter((f) => isTestPath(f.path)) : [];
  if (testFiles.length === 0) walk(shown(tree), depth);
  else {
    /** @type {[string, string, string, string, any][]} */
    const groups = [
      [
        'files',
        foldersKey,
        LABELS.otherFiles,
        LABELS.otherFilesTitle,
        build(files.filter((f) => !isTestPath(f.path))),
      ],
      ['tests', testsKey, LABELS.tests, LABELS.testFiles, build(testFiles)],
    ];
    for (const [name, key, label, title, group] of groups) {
      if (group.total === 0 || (hiding && group.viewed === group.total)) {
        continue;
      }
      rows.push(
        prGroupRow(fr, result, `${id}\npr\n${name}\n`, key, group, depth, {
          label,
          title,
        }),
      );
      if (prFolderOpen(key, group)) {
        walk(shown(group), depth + 1, key, name === 'tests' ? 'tests\n' : '');
      }
    }
  }
  if (hiding && tree.total > 0 && tree.viewed === tree.total) {
    rows.push(
      h(
        'div',
        {
          class: 'row tree-note',
          style: `--depth: ${depth}`,
          'data-note': 'all-viewed',
        },
        h('span', { class: 'label' }, LABELS.allViewedHidden(tree.total)),
      ),
    );
  }
  return rows;
}

/**
 * A Files or Tests row (Tests apart): its files' Viewed count and share of their changed lines;
 * it opens and closes as a folder does (`group` the root of its tree, under `key`), and its menu
 * marks them all Viewed or not.
 *
 * @param {FileRoot} fr @param {any} result @param {string} rowId @param {string} key
 * @param {import('./lib/pr_tree.js').PrDir} group
 * @param {number} depth @param {{label: string, title: string}} text
 */
function prGroupRow(fr, result, rowId, key, group, depth, { label, title }) {
  const allViewed = group.viewed === group.total;
  const percent = viewedPercent(group);
  const row = treeRow(
    rowId,
    depth,
    prFolderOpen(key, group),
    {
      class: 'pr-dir pr-group',
      'data-dim': allViewed || undefined,
      title,
      onclick: () => togglePrFolder(key, group),
      oncontextmenu: result.canViewed
        ? (e) =>
          openMenu(e, [[
            allViewed ? 'Mark all as not viewed' : 'Mark all as viewed',
            () => void setFolderViewed(fr, group, !allViewed),
          ]])
        : undefined,
    },
    label,
  );
  row.append(rowTrail(h('span', {
    class: 'pr-count',
    title: LABELS.viewedPercent(percent, group.viewedLines, group.totalLines),
  }, `${group.viewed}/${group.total} · ${percent}%`)));
  return row;
}

/**
 * The PR header's `Review · n pending`, with **Submit review…** and **Discard review…**; either
 * lists the PR again after.
 *
 * @param {FileRoot} fr @param {any} pr @param {{comments: number}} review
 */
function pendingReviewBar(fr, pr, review) {
  const repo = { localFolder: fr.localFolder, root: fr.root };
  const stop = (e) => e.stopPropagation();
  // While either is in flight both are disabled, the one clicked with a spinner.
  const sending = busyState(reviewBusyKey(repo));
  /** @param {string} label @param {string} kind @param {() => Promise<boolean>} act */
  const button = (label, kind, act) => {
    const el = h('button', {
      type: 'button',
      class: 'pr-review-action',
      onmousedown: stop,
      ondblclick: stop,
      onclick: async (e) => {
        e.stopPropagation();
        if (await act()) void loadPr(fr.localFolder, fr.root);
      },
    }, label);
    if (sending !== null) {
      /** @type {HTMLButtonElement} */ (el).disabled = true;
      if (sending === kind) setButtonBusy(el, true);
    }
    return el;
  };
  return h(
    'span',
    { class: 'pr-pending' },
    LABELS.reviewPending(review.comments),
    button(
      LABELS.submitReview,
      'submit',
      () => submitPendingReview(repo, pr.url),
    ),
    button(
      LABELS.discardReview,
      'discard',
      () => discardPendingReview(repo),
    ),
  );
}

/** Lists every PR's test files apart, under a Tests row, or among the rest again; kept per browser. */
function togglePrTestsApart() {
  sidebarState.prTestsApart = !sidebarState.prTestsApart;
  saveSidebarState();
  renderTree();
}

/**
 * Lists every PR's files flat, most changed lines first, then fewest first, then as a tree again;
 * kept per browser.
 */
function togglePrFlat() {
  const flat = sidebarState.prFlat;
  sidebarState.prFlat = flat === null
    ? 'most'
    : flat === 'most'
    ? 'fewest'
    : null;
  saveSidebarState();
  renderTree();
}

/** Shows or hides every PR tree's Viewed files (the PR header's eye), kept per browser. */
function togglePrHideViewed() {
  sidebarState.prHideViewed = !sidebarState.prHideViewed;
  saveSidebarState();
  renderTree();
}

/**
 * A PR file's row: its Viewed checkbox (GitHub's own state; disabled without `canViewed`), its
 * status letter, name and `+a −d`. A click opens its diff tile as a Files click opens a file.
 *
 * @param {FileRoot} fr @param {any} result
 * @param {import('./lib/pr_tree.js').PrFileNode} node
 */
function prFileRow(fr, result, node, depth) {
  const file = node.file;
  const letter = statusLetter(file.status);
  const dismissed = file.viewed === 'DISMISSED';
  const stop = (e) => e.stopPropagation();
  const sending = viewedSending.has(
    viewedKey(fr.localFolder, fr.root, file.path),
  );
  const checkbox = sending
    ? h('span', {
      class: 'spinner pr-viewed-busy',
      role: 'status',
      'aria-label': `Marking ${
        file.viewed === 'VIEWED' ? 'Viewed' : 'not viewed'
      }: ${file.path}`,
      title: file.viewed === 'VIEWED' ? 'Marking Viewed…' : 'Unmarking Viewed…',
    })
    : h('input', {
      type: 'checkbox',
      class: 'pr-viewed',
      'aria-label': `Viewed: ${file.path}`,
      title: !result.canViewed
        ? 'Marking Viewed needs --bridge-allow gh-pr-viewed'
        : dismissed
        ? 'Viewed, changed since viewed'
        : 'Viewed',
      disabled: !result.canViewed,
      onclick: stop,
      onmousedown: stop,
      ondblclick: stop,
      onchange: (e) =>
        void setViewed(
          fr,
          file,
          /** @type {HTMLInputElement} */ (e.target).checked,
        ),
    });
  if (!sending) {
    /** @type {HTMLInputElement} */ (checkbox).checked =
      file.viewed === 'VIEWED';
  }
  const ref = { localFolder: fr.localFolder, root: fr.root, path: file.path };
  const row = treeRow(
    `${treeId(fr)}\npr\n${file.path}`,
    depth,
    undefined,
    {
      class: 'pr-file',
      'data-viewed': file.viewed,
      title: [
        file.previousPath ? `${file.previousPath} → ${file.path}` : file.path,
        dismissed ? 'changed since viewed' : '',
      ].filter((s) => s).join('\n'),
      // With Since viewed on, it opens on the file's changes since then.
      onclick: (e) =>
        tileArea.openDiff(
          ref,
          e.ctrlKey || e.metaKey ? 'stack' : 'preview',
          file.since ? { compare: 'viewed' } : undefined,
        ),
      ondblclick: () => keepOpen(tileShowingDiff(tileArea.state(), ref)),
      oncontextmenu: (e) => openMenu(e, prFileMenuItems(fr, result, file)),
    },
    checkbox,
    h('span', {
      class: 'pr-status',
      'data-status': letter,
    }, letter),
    ...markedText(node.name),
    node.dir
      ? h('span', { class: 'pr-file-dir' }, ...markedText(node.dir))
      : '',
  );
  row.append(rowTrail(
    file.sinceError !== undefined
      ? h('span', { class: 'pr-stat', title: file.sinceError }, '?')
      : h('span', {
        class: 'pr-stat',
        title: file.since ? LABELS.linesSinceViewed : undefined,
      }, diffStat(file)),
  ));
  if (file.status !== 'removed') {
    row.append(hoverActions(openFileButton(fr, file.path)));
  }
  return row;
}

/**
 * A PR file's menu: its diff, the file itself as the Files tree opens it (not for a deleted
 * file, which is no longer in the checkout), GitHub, and the file's paths and pin. Viewed is
 * the row's checkbox.
 *
 * @param {FileRoot} fr @param {any} result @param {any} file
 */
function prFileMenuItems(fr, result, file) {
  const ref = { localFolder: fr.localFolder, root: fr.root, path: file.path };
  const path = file.path;
  const exists = file.status !== 'removed';
  return menuOf({
    preview: diffPreviewItems(ref),
    open: [
      ['Open diff', () => tileArea.openDiff(ref, 'stack')],
      ['Open diff to the right', () => tileArea.openDiff(ref, 'right')],
      ...(file.viewed === 'DISMISSED' || file.since
        ? [[
          LABELS.openChangesSinceViewed,
          () => tileArea.openDiff(ref, 'stack', { compare: 'viewed' }),
        ]]
        : []),
      ...(exists
        ? [
          ['Open file', () => openFileTile(fr, path, 'stack')],
          ['Open file to the right', () => openFileTile(fr, path, 'right')],
          ['Open in editor', () => openInEditor(fr, path, 'stack')],
          ...hostOpenItems(fr, path),
        ]
        : []),
      [
        'Open on GitHub',
        () =>
          void prFileUrl(result.pr.url, path).then((url) =>
            window.open(url, '_blank', 'noopener')
          ),
      ],
    ],
    copy: copyPathItems(fr, path),
    organize: exists && !fr.container
      ? [filePinItem(fr, path), dashboardItem(fr, path)]
      : [],
  });
}

/**
 * A PR folder's menu: every file under it marked Viewed (or, when all are, not), the folder in
 * Code or the file manager, and its paths.
 *
 * @param {FileRoot} fr @param {any} result
 * @param {import('./lib/pr_tree.js').PrDir} dir
 */
function prDirMenuItems(fr, result, dir) {
  const allViewed = dir.viewed === dir.total;
  return menuOf({
    open: hostOpenItems(fr, dir.path),
    act: result.canViewed
      ? [[
        allViewed ? 'Mark all as not viewed' : 'Mark all as viewed',
        () => void setFolderViewed(fr, dir, !allViewed),
      ]]
      : [],
    copy: copyPathItems(fr, dir.path),
  });
}

/**
 * Marks every file under `dir` Viewed or not, one `pr_viewed` at a time (GitHub has one file per
 * call), skipping those already so. The first failure stops the rest, with its toast.
 *
 * @param {FileRoot} fr @param {import('./lib/pr_tree.js').PrDir} dir @param {boolean} viewed
 */
async function setFolderViewed(fr, dir, viewed) {
  /** @param {import('./lib/pr_tree.js').PrDir} d @returns {any[]} */
  const filesOf = (d) => [
    ...d.files.map((n) => n.file),
    ...d.dirs.flatMap(filesOf),
  ];
  for (const file of filesOf(dir)) {
    if ((file.viewed === 'VIEWED') === viewed) continue;
    if (!await setViewed(fr, file, viewed)) return;
  }
}

/**
 * A diff tile marked a PR file Viewed or not (`SidebarIntents.prViewed`): the PR tree's listing
 * of that repo, if it has one, shows it.
 *
 * @param {{localFolder: string, root: string, path: string}} ref
 * @param {'VIEWED' | 'UNVIEWED'} viewed
 */
export function prViewed(ref, viewed) {
  if (viewed !== 'VIEWED' && viewed !== 'UNVIEWED') return;
  const result = prLists.get(prKey(ref?.localFolder, ref?.root))?.result;
  const file = list(result?.files).find((f) => f.path === ref?.path);
  if (!file) return;
  file.viewed = viewed;
  if (viewed === 'VIEWED') markedViewedHere(result, file);
  queueRender();
}

/**
 * A file just marked Viewed here, as the server recorded it at the PR's head: the **Since
 * viewed** filter leaves it out at once, not at the next listing.
 *
 * @param {any} result @param {any} file
 */
function markedViewedHere(result, file) {
  if (typeof result?.pr?.headSha !== 'string') return;
  file.lastViewed = {
    path: file.path,
    viewed: 'VIEWED',
    headSha: result.pr.headSha,
    at: new Date().toISOString(),
  };
}

/**
 * Marks a PR file Viewed or not (`pr_viewed`): the counts change at once, a spinner stands in
 * for the checkbox until the answer, and a failure puts the checkbox back with a toast. Its diff
 * tiles hear of a success (`ViewIntents.prViewed`). Resolves whether it worked; a second mark of
 * the same file while one is in flight does nothing and resolves true.
 *
 * @param {FileRoot} fr @param {any} file @param {boolean} viewed
 * @returns {Promise<boolean>}
 */
async function setViewed(fr, shown, viewed) {
  const file = shown.listed ?? shown;
  const key = viewedKey(fr.localFolder, fr.root, file.path);
  if (viewedSending.has(key)) return true;
  const before = file.viewed;
  file.viewed = viewed ? 'VIEWED' : 'UNVIEWED';
  viewedSending.set(key, file.viewed);
  queueRender();
  let message = null;
  try {
    const r = await call({
      type: 'pr_viewed',
      localFolder: fr.localFolder,
      root: fr.root,
      path: file.path,
      viewed,
    });
    if (r?.available === false) message = String(r.message ?? 'failed');
    else if (r?.viewed === 'VIEWED' || r?.viewed === 'UNVIEWED') {
      file.viewed = r.viewed;
    }
  } catch (e) {
    message = String(e?.message ?? e);
  }
  viewedSending.delete(key);
  if (message !== null) {
    file.viewed = before;
    errorToast(`Marking Viewed failed: ${message}`);
  }
  // A listing that arrived meanwhile holds other file objects: they show the outcome too.
  const result = prLists.get(prKey(fr.localFolder, fr.root))?.result;
  const listed = list(result?.files).find((f) => f.path === file.path);
  if (listed && listed !== file) listed.viewed = file.viewed;
  queueRender();
  if (message !== null) return false;
  if (file.viewed === 'VIEWED') markedViewedHere(result, listed ?? file);
  tileArea.prViewed(
    { localFolder: fr.localFolder, root: fr.root, path: file.path },
    file.viewed,
  );
  return true;
}

// ---------------------------------------------------------------------------------------------
// Directory trees: shared by the file trees and the Add project folder picker
// ---------------------------------------------------------------------------------------------

let renderQueued = false;

/** Renders the page's cards once, after everything else that changes in this turn. */
export function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  queueMicrotask(() => {
    renderQueued = false;
    renderSettled();
  });
}

/**
 * A tree's rows under `root`: `entryRow` for each entry, and a muted note while a folder loads,
 * when it failed, or when the server cut it short.
 *
 * @param {ReturnType<typeof createDirTree>} tree
 * @param {(item: any) => HTMLElement} entryRow
 */
export function treeRows(tree, root, depth, entryRow) {
  return tree.walk(root, depth).map((item) => {
    if (item.type === 'entry') return entryRow(item);
    const text = item.type === 'loading'
      ? 'Loading…'
      : item.type === 'truncated'
      ? '… more not shown'
      : item.message;
    return h(
      'div',
      {
        class: 'row tree-note',
        'data-note': item.type,
        style: `--depth: ${item.depth}`,
      },
      h('span', { class: 'label' }, text),
    );
  });
}

/**
 * A row in a directory tree, focusable for {@link treeKeydown}: a chevron when `expanded` is
 * given, else a gap where it would be.
 *
 * @param {string} key unique within its tree's container
 * @param {number} depth
 * @param {boolean | undefined} expanded
 * @param {Record<string, any>} attrs
 * @param {...(Node|string)} label
 */
export function treeRow(key, depth, expanded, attrs, ...label) {
  return h(
    'div',
    {
      ...attrs,
      class: `row tree-row ${attrs.class ?? ''}`,
      style: `--depth: ${depth}`,
      tabindex: '-1',
      'data-tree-key': key,
      'data-depth': depth,
      'aria-expanded': expanded === undefined ? undefined : String(expanded),
    },
    h(
      'span',
      { class: 'label' },
      expanded === undefined
        ? h('span', { class: 'chevron', 'aria-hidden': 'true' })
        : chevron(),
      ...label,
    ),
  );
}

/**
 * Arrow keys and Enter on the tree rows inside `e.currentTarget`: up and down move, right
 * expands (or steps into), left collapses (or steps out), Enter activates.
 *
 * @param {KeyboardEvent} e
 * @param {{activate: (row: HTMLElement) => void, toggle: (row: HTMLElement) => void}} actions
 */
export function treeKeydown(e, actions) {
  const row = /** @type {HTMLElement | null} */ (
    /** @type {HTMLElement} */ (e.target).closest?.('[data-tree-key]')
  );
  if (!row) return;
  const rows = /** @type {HTMLElement[]} */ ([
    ...(/** @type {HTMLElement} */ (e.currentTarget)).querySelectorAll(
      '[data-tree-key]',
    ),
  ]).filter((r) => !r.closest('.filter-hidden'));
  const i = rows.indexOf(row);
  const expanded = row.getAttribute('aria-expanded');
  switch (e.key) {
    case 'ArrowDown':
      rows[i + 1]?.focus();
      break;
    case 'ArrowUp':
      rows[i - 1]?.focus();
      break;
    case 'ArrowRight':
      if (expanded === 'false') actions.toggle(row);
      else if (expanded === 'true') rows[i + 1]?.focus();
      break;
    case 'ArrowLeft': {
      if (expanded === 'true') {
        actions.toggle(row);
        break;
      }
      const depth = Number(row.dataset.depth);
      rows.slice(0, i).reverse().find((r) => Number(r.dataset.depth) < depth)
        ?.focus();
      break;
    }
    case 'Enter':
      actions.activate(row);
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
}

/** The tree key of the focused row inside `container`, to focus again after a re-render. */
export function focusedTreeKey(container) {
  const el = /** @type {HTMLElement | null} */ (document.activeElement);
  return el && container.contains(el) ? el.dataset.treeKey ?? null : null;
}

/** The row with tree key `key` inside `container`, if there is one. */
export function treeRowByKey(container, key) {
  for (const el of container.querySelectorAll('[data-tree-key]')) {
    const row = /** @type {HTMLElement} */ (el);
    if (row.dataset.treeKey === key) return row;
  }
  return null;
}

export function refocusTreeKey(container, key) {
  if (key === null) return;
  treeRowByKey(container, key)?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------------------------
// The filter (its box is the sidebar's)
// ---------------------------------------------------------------------------------------------

/** Boxes whose first child heads the rest: a repo's card, a container's, an In use run. */
const HEADED_BOXES = [
  'repo-card',
  'container-card',
  'in-use-run',
  'in-use-subrun',
];

/** @typedef {import('./lib/sidebar.js').OutlineNode & {el: Element, children?: any[]}} FilterNode */

/**
 * Filters the rows rendered: with a query in the filter box, each of `zones` shows the rows whose text
 * matches it with everything under them, and the rows above them; section headings always show.
 * A folded row's contents are not rendered, so they are not searched.
 */
export function applyFilter(/** @type {HTMLElement[]} */ zones) {
  const query = filterQuery.trim();
  for (const el of $root.querySelectorAll('.filter-hidden, .filter-match')) {
    el.classList.remove('filter-hidden', 'filter-match');
  }
  if (!query) return;
  /** @type {(el: Element) => number} */
  const depthOf = (el) =>
    Number(
      /** @type {HTMLElement} */ (el).style.getPropertyValue('--depth'),
    ) || 0;
  /** @type {(el: Element) => FilterNode} */
  const nodeOf = (el) => {
    if (
      el.classList.contains('row') || el.classList.contains('in-use-run-name')
    ) {
      const text = el.querySelector('.label')?.textContent ?? el.textContent;
      return {
        el,
        depth: depthOf(el),
        // A name being typed shows, with the rows above it.
        matches: el.classList.contains('new-entry') ||
          filterMatches(text ?? '', query),
        keep: el.classList.contains('section'),
      };
    }
    // A folded In use box is only its name.
    const first = el.querySelector('.row, .in-use-run-name');
    const depth = first ? depthOf(first) : 0;
    if (!first) return { el, depth, matches: false };
    const [head, ...rest] = [...el.children].map(nodeOf);
    // In use's ungrouped box (`in-use-run flat`) has no heading: its first child is a card.
    if (
      head && HEADED_BOXES.some((k) => el.classList.contains(k)) &&
      !el.classList.contains('flat')
    ) {
      head.children = rest;
      return { el, depth, matches: false, children: [head] };
    }
    return {
      el,
      depth,
      matches: false,
      children: head ? [head, ...rest] : [],
    };
  };
  /** @type {(nodes: FilterNode[]) => void} */
  const mark = (nodes) => {
    for (const node of nodes) {
      node.el.classList.toggle('filter-hidden', !node.shown);
      node.el.classList.toggle('filter-match', node.matches && !node.keep);
      mark(node.children ?? []);
    }
  };
  for (const zone of zones) {
    const nodes = [...zone.children].map(nodeOf);
    filterOutline(nodes);
    mark(nodes);
  }
}

/** Whether the filter has a query, and `text` matches it. */
export function filterHas(text) {
  return filterQuery.trim() !== '' && filterMatches(text, filterQuery);
}

/**
 * Whether the filter matches a repo card's header (its repo's name and branch, or for the card of
 * what is outside every repo, its container's name), so a folded row it is under opens.
 */
export function cardMatchesFilter(card) {
  if (!card.repo) return filterHas(containerNameOf(card.localFolder));
  const { prefix, base } = repoGroupName(card.localFolder, card.repo);
  return filterHas(`${prefix}${base} ${card.repo.git?.branch ?? ''}`);
}

// ---------------------------------------------------------------------------------------------
// File trees
// ---------------------------------------------------------------------------------------------

/**
 * A file root's key: a repo mounted by two projects has a tree in each (container paths differ).
 * A container root's never matches a repo's: those are absolute.
 */
export function treeId(fr) {
  if (!fr.container) return `${fr.localFolder}\n${fr.root}`;
  return `${fr.localFolder}\ncontainer${fr.root === '/' ? '' : `:${fr.root}`}`;
}

/** Where a file root's open folders are saved in `sidebarState.filesOpen`. */
function openKey(fr) {
  if (!fr.container) return fr.root;
  return `container:${fr.localFolder}${fr.root === '/' ? '' : `\n${fr.root}`}`;
}

/** Each file root's tree, by {@link treeId}: made when its row is first drawn. */
export const fileTrees = new Map();
/** Saved open folders of each tree still listing after a reload: one that fails is dropped. */
export const restoringFiles = new Map();
/** The container each tree was last listed for, so a container start lists it again. */
const filesListedFor = new Map();

/**
 * @param {FileRoot} fr
 * @returns {ReturnType<typeof createDirTree>}
 */
export function fileTree(fr) {
  const id = treeId(fr);
  const entry = fileTrees.get(id);
  if (entry) return entry.tree;
  const { localFolder, root } = fr;
  const tree = createDirTree({
    list: (path) => {
      if (!fr.container) {
        return call({ type: 'list_dir', localFolder, root, path });
      }
      const c = containerByFolder(localFolder);
      return c
        ? call({
          type: 'list_container_dir',
          container: c.id,
          path: containerFilePath(fr, path),
        })
        : Promise.reject(new Error(LABELS.notRunning));
    },
    onChange: () => onFilesChange(fr),
  });
  fileTrees.set(id, { fr: { ...fr }, tree });
  filesListedFor.set(id, containerByFolder(localFolder)?.id ?? null);
  const saved = byDepth(sidebarState.filesOpen[openKey(fr)] ?? []);
  restoringFiles.set(id, new Set(saved));
  for (const p of saved) tree.expand(p);
  return tree;
}

function onFilesChange(fr) {
  const id = treeId(fr);
  const tree = fileTrees.get(id)?.tree;
  if (!tree) return;
  const restoring = restoringFiles.get(id);
  for (const p of [...(restoring ?? [])]) {
    const state = tree.listing(p)?.state;
    if (state === 'loading') continue;
    restoring.delete(p);
    if (state !== 'ok' && tree.isOpen(p)) tree.collapse(p);
  }
  const open = tree.openPaths();
  if (open.length) sidebarState.filesOpen[openKey(fr)] = open;
  else delete sidebarState.filesOpen[openKey(fr)];
  saveSidebarState();
  queueRender();
}

/**
 * Lists a tree again when its project's container came or went: the listing says where each
 * folder is in the container, which only a running one knows.
 */
export function relistForContainers() {
  for (const [id, { fr, tree }] of fileTrees) {
    const cid = containerByFolder(fr.localFolder)?.id ?? null;
    if (filesListedFor.get(id) === cid) continue;
    filesListedFor.set(id, cid);
    tree.refresh('');
  }
}

/**
 * A file or folder's tooltip lines for its path: the host path, then for a container's own file
 * its container path (alone when no bind mount covers it, as for a sandbox volume's repo).
 */
export function pathTitle(fr, path) {
  const host = hostPathOf(fr, path);
  if (!fr.container) return host ?? containerPathOf(fr, path) ?? '';
  const inContainer = containerFilePath(fr, path);
  return host === null ? inContainer : `${host}\n${inContainer}`;
}

/**
 * A Herdr tab at a repo folder (`open_tab`), shown in the focused stack: with `reuse`, a shell
 * already there (its tile focused if it has one), else a new tab. Starts Herdr in a running
 * container that has no session; never starts the container.
 */
function openHerdrTab(fr, path, reuse, agent) {
  const c = containerByFolder(fr.localFolder);
  if (!c) {
    toast(projectActions(projects.get(fr.localFolder)?.environment).notRunning);
    return;
  }
  createPane(
    c,
    {
      type: 'open_tab',
      root: fr.root,
      path,
      reuse,
      ...(agent ? { agent } : {}),
    },
    {},
    agent ? LABELS.agents[agent] : reuse ? LABELS.openHere : LABELS.newTerminal,
  );
}

/**
 * A row's + (the Terminals row, or a folder's in a running container): opens
 * {@link newTerminalMenuItems} for folder `path` under the row's right end. Before it, a button
 * for a new task routed to the folder's project and repo.
 *
 * @param {HTMLElement} row @param {FileRoot} fr @param {string} path
 */
function newTerminalButton(row, fr, path) {
  return hoverActions(...newTerminalButtons(row, fr, path));
}

/** {@link newTerminalButton}'s two buttons, for a row with more hover buttons of its own. */
function newTerminalButtons(row, fr, path) {
  return [
    iconButton('task', LABELS.newTaskHere, () => newTaskIn(fr)),
    iconButton('plus', LABELS.newTerminal, () => {
      // Under the + at the row's right end. The row, not the button: hover buttons can be
      // hidden (zero-sized) by the time the click lands.
      const r = row.getBoundingClientRect();
      openMenuAt(r.right - 20, r.bottom + 2, newTerminalMenuItems(fr, path));
    }),
  ];
}

/** Gives a folder's row a {@link newTerminalButton} while its container is running. */
function folderTerminalButton(row, fr, path) {
  if (!fr.container && containerByFolder(fr.localFolder)) {
    row.append(rowTrail(newTerminalButton(row, fr, path)));
  }
}

/**
 * The + menu: a shell or one of the agents, each in a new terminal at folder `path` (`open_tab`,
 * which starts Herdr first when the container has no session).
 */
export function newTerminalMenuItems(fr, path) {
  return [
    [
      LABELS.plainTerminal,
      () => openHerdrTab(fr, path, false),
      false,
      rowIcon({}),
    ],
    ...AGENT_IDS.map((id) => [
      LABELS.agents[id],
      () => openHerdrTab(fr, path, false, id),
      false,
      rowIcon({ agent: id }),
    ]),
  ];
}

/** A new terminal at a container folder (`new_shell`), shown in the focused stack. */
function newShellIn(fr, path) {
  const c = containerByFolder(fr.localFolder);
  if (!c || c.state !== 'connected') {
    toast(
      c
        ? `Start Herdr ${
          c.kind === 'host'
            ? 'on this machine'
            : c.kind === 'sandbox'
            ? 'in this sandbox'
            : 'in this container'
        } first`
        : projectActions(projects.get(fr.localFolder)?.environment).notRunning,
    );
    return;
  }
  newShell(c, { cwd: containerFilePath(fr, path) });
}

/** A folder's menu: the root itself (`path` '', its repo or Files row) or a directory under it. */
export function dirMenuItems(fr, path) {
  return menuOf(dirMenuGroups(fr, path));
}

/**
 * {@link dirMenuItems}' groups (see `menuOf`). With `hostTerminal` (a repo card's root),
 * **Open Host Terminal…** follows **Open terminal here** where devc-desktop can open one.
 *
 * @param {FileRoot} fr @param {string} path @param {{hostTerminal?: boolean}} [opts]
 */
export function dirMenuGroups(fr, path, opts = {}) {
  return {
    open: [
      fr.container
        ? [LABELS.openHere, () => newShellIn(fr, path)]
        : [LABELS.openHere, () => openHerdrTab(fr, path, true)],
      // devc-desktop opens it, once the user confirms it there; never in a browser.
      ...(opts.hostTerminal && !fr.container && canAskTerminal(fr.root)
        ? [[
          LABELS.openHostTerminal,
          () => requestTerminal(fr.localFolder, fr.root),
        ]]
        : []),
      ...hostOpenItems(fr, path),
    ],
    create: [
      ...(fr.container ? [] : [[LABELS.newTaskHere, () => newTaskIn(fr)]]),
      [LABELS.newFile, () => startNewEntry(fr, path, 'file')],
      [LABELS.newFolder, () => startNewEntry(fr, path, 'dir')],
    ],
    copy: copyPathItems(fr, path),
    organize: [['Reload', () => fileTree(fr).refresh(path)]],
    // Not a root: it is the project's repo, or the container's `/`.
    ...(path === '' ? {} : changeEntryGroups(fr, path, 'dir')),
  };
}

/**
 * A container's menu, wherever its own row is (Containers' container and project rows, In use's
 * container header): its project's Start, Stop and Remove, then its folder's (the repo it mounts
 * as its workspace) as a repo card's root has them, **Open Host Terminal…** included.
 *
 * @param {string} localFolder
 */
export function containerMenuItems(localFolder) {
  return menuOf(
    projectMenuGroups(localFolder),
    dirMenuGroups({ localFolder, root: localFolder }, '', {
      hostTerminal: true,
    }),
  );
}

/** **Rename…** and **Delete…** for an entry (not a root) of `fr`, as menu groups. */
function changeEntryGroups(fr, path, kind) {
  return {
    rename: [[
      LABELS.renameEntry,
      () => startNewEntry(fr, treeParent(path), kind, path),
    ]],
    close: [[LABELS.deleteEntry, () => void deleteEntry(fr, path, kind)]],
  };
}

/** The folder a tree path is in: `''` for the root's own entries. */
function treeParent(path) {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

// ---------------------------------------------------------------------------------------------
// New files and folders
// ---------------------------------------------------------------------------------------------

/**
 * Opens the inline name row under folder `path` of `fr`, expanding the folder. Creating needs a
 * running container: the entry is made inside it, as the remote user (`create_file`). With
 * `rename` (an entry of `path`), the row takes that entry's place with its name to edit
 * (`rename_file`).
 *
 * @param {FileRoot} fr @param {string} path @param {'file' | 'dir'} kind
 * @param {string | null} [rename]
 */
function startNewEntry(fr, path, kind, rename = null) {
  if (!containerByFolder(fr.localFolder)) {
    toast(projectActions(projects.get(fr.localFolder)?.environment).notRunning);
    return;
  }
  const input = /** @type {HTMLInputElement} */ (h('input', {
    type: 'text',
    class: 'new-entry-input',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': rename !== null
      ? 'New name'
      : kind === 'file'
      ? 'New file name'
      : 'New folder name',
    placeholder: kind === 'file' ? 'File name' : 'Folder name',
  }));
  const oldName = rename === null
    ? ''
    : rename.slice(rename.lastIndexOf('/') + 1);
  input.value = oldName;
  const error = h('div', { class: 'new-entry-error', hidden: '' });
  const row = h(
    'div',
    { class: 'row new-entry', 'data-kind': kind },
    h(
      'span',
      { class: 'label' },
      h('span', { class: 'chevron', 'aria-hidden': 'true' }),
      input,
    ),
    error,
  );
  const entry = {
    fr,
    dir: path,
    kind,
    rename,
    row,
    input,
    error,
    busy: false,
    seen: 0,
  };
  input.addEventListener('keydown', (e) => {
    // The tree's own keys (arrows, Enter) must not act on the rows behind it.
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      void submitNewEntry(entry);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelNewEntry(entry);
    }
  });
  input.addEventListener('input', () => showNewEntryError(entry, null));
  newEntry = entry;
  const tree = fileTree(fr);
  if (!tree.isOpen(path)) tree.expand(path);
  renderTree();
  input.focus();
  // A file's name without its extension, ready to retype, as a desktop rename selects it.
  const dot = oldName.lastIndexOf('.');
  input.setSelectionRange(0, kind === 'file' && dot > 0 ? dot : oldName.length);
}

function cancelNewEntry(entry) {
  if (newEntry !== entry) return;
  newEntry = null;
  renderTree();
}

/**
 * Marks the inline row's create or rename in flight, or not again: its name can't be edited
 * meanwhile, and a spinner follows it.
 */
function setNewEntryBusy(entry, on) {
  entry.busy = on;
  entry.input.readOnly = on;
  const label = entry.input.parentElement;
  const spinner = label?.querySelector(':scope > .spinner');
  if (on && !spinner) {
    entry.input.after(h('span', {
      class: 'spinner',
      role: 'status',
      'aria-label': entry.rename !== null ? 'Renaming…' : 'Creating…',
    }));
  } else if (!on) spinner?.remove();
}

/** Shows `message` under the inline row, or hides it with `null`. */
function showNewEntryError(entry, message) {
  entry.error.textContent = message ?? '';
  entry.error.hidden = message === null;
}

/**
 * Creates the entry named in the inline row. On success the folder is listed again with the new
 * row selected, and a file opens in the editor (as **Open in editor** places it). On failure
 * (`exists` among them) the row stays open with the reason under it.
 */
async function submitNewEntry(entry) {
  if (newEntry !== entry || entry.busy) return;
  const name = entry.input.value;
  const invalid = newEntryNameError(name);
  if (invalid !== null) {
    showNewEntryError(entry, invalid);
    return;
  }
  const { fr, dir, kind } = entry;
  const c = containerByFolder(fr.localFolder);
  if (!c) {
    toast(projectActions(projects.get(fr.localFolder)?.environment).notRunning);
    return;
  }
  const path = childPath(dir, name);
  const where = (p) =>
    fr.container
      ? { path: containerFilePath(fr, p) }
      : { root: fr.root, path: p };
  if (entry.rename === path) {
    cancelNewEntry(entry);
    return;
  }
  setNewEntryBusy(entry, true);
  try {
    await call(
      entry.rename !== null
        ? {
          type: 'rename_file',
          container: c.id,
          ...where(entry.rename),
          to: name,
        }
        : { type: 'create_file', container: c.id, ...where(path), kind },
    );
  } catch (e) {
    setNewEntryBusy(entry, false);
    showNewEntryError(
      entry,
      e?.code === 'exists' ? `${name} already exists` : String(e?.message ?? e),
    );
    return;
  }
  if (newEntry === entry) newEntry = null;
  selectTreeKey = `${treeId(fr)}\n${path}`;
  fileTree(fr).refresh(dir);
  if (kind === 'file' && entry.rename === null) openInEditor(fr, path, 'stack');
}

/**
 * Deletes an entry of `fr` in the container (`delete_file`), once confirmed: a folder with
 * everything in it. Its folder is listed again; a failure is a toast.
 *
 * @param {FileRoot} fr @param {string} path @param {'file' | 'dir'} kind
 */
async function deleteEntry(fr, path, kind) {
  const c = containerByFolder(fr.localFolder);
  if (!c) {
    toast(projectActions(projects.get(fr.localFolder)?.environment).notRunning);
    return;
  }
  const name = path.slice(path.lastIndexOf('/') + 1);
  const question = kind === 'dir'
    ? `Delete the folder "${name}" and everything in it? This can't be undone.`
    : `Delete "${name}"? This can't be undone.`;
  if (!await confirmDialog(question, { okLabel: 'Delete', danger: true })) {
    return;
  }
  try {
    await call({
      type: 'delete_file',
      container: c.id,
      ...(fr.container
        ? { path: containerFilePath(fr, path) }
        : { root: fr.root, path }),
    });
  } catch (e) {
    errorToast(`Delete failed: ${e?.message ?? e}`);
    return;
  }
  fileTree(fr).refresh(treeParent(path));
}

/**
 * `rows` (a root's entry rows, at `depth`) with the inline name row in place when it belongs to
 * this root: first under its folder's row, or first of all for the root itself.
 *
 * @param {FileRoot} fr @param {number} depth @param {HTMLElement[]} rows
 */
function withNewEntryRow(fr, depth, rows) {
  const entry = newEntry;
  if (entry === null || treeId(entry.fr) !== treeId(fr)) return rows;
  if (!fileTree(fr).isOpen(entry.dir)) return rows;
  if (entry.rename !== null) {
    const key = `${treeId(fr)}\n${entry.rename}`;
    const at = rows.findIndex((r) => r.dataset.treeKey === key);
    if (at === -1) return rows;
    entry.row.style.setProperty(
      '--depth',
      rows[at].dataset.depth ?? String(depth),
    );
    entry.seen = renderGeneration;
    return [...rows.slice(0, at), entry.row, ...rows.slice(at + 1)];
  }
  let at = 0;
  let rowDepth = depth;
  if (entry.dir !== '') {
    const key = `${treeId(fr)}\n${entry.dir}`;
    at = rows.findIndex((r) => r.dataset.treeKey === key) + 1;
    if (at === 0) return rows;
    rowDepth = Number(rows[at - 1].dataset.depth) + 1;
  }
  entry.row.style.setProperty('--depth', String(rowDepth));
  entry.seen = renderGeneration;
  return [...rows.slice(0, at), entry.row, ...rows.slice(at)];
}

function fileMenuItems(fr, path) {
  return menuOf({
    preview: previewable(path)
      ? [
        [LABELS.preview, () => openFileTile(fr, path, 'stack', 'media')],
        [LABELS.previewRight, () => openFileTile(fr, path, 'right', 'media')],
      ]
      : [],
    open: [
      ['Open', () => openFileTile(fr, path, 'stack')],
      ['Open to the right', () => openFileTile(fr, path, 'right')],
      ['Open in editor', () => openInEditor(fr, path, 'stack')],
      [
        'Open in editor to the right',
        () => openInEditor(fr, path, 'right'),
      ],
      ...hostOpenItems(fr, path),
      ...(mediaKind(path) === 'html'
        ? [['Open in browser', () => openInBrowser(fr, path)]]
        : []),
    ],
    copy: copyPathItems(fr, path),
    // A repo file only: the container's own files are outside the bind mount.
    organize: fr.container
      ? []
      : [filePinItem(fr, path), dashboardItem(fr, path)],
  }, changeEntryGroups(fr, path, 'file'));
}

/** The folders and files of an open root, at `depth`, and an inline name row if it has one. */
export function rootEntryRows(fr, depth) {
  const tree = fileTree(fr);
  return withNewEntryRow(
    fr,
    depth,
    treeRows(tree, '', depth, (item) => fileEntryRow(fr, tree, item)),
  );
}

function fileEntryRow(fr, tree, item) {
  const { entry, path } = item;
  const dir = opensAsDir(entry);
  const file = opensAsFile(entry);
  const key = `${treeId(fr)}\n${path}`;
  const row = treeRow(
    key,
    item.depth,
    dir ? item.open : undefined,
    {
      class: file ? 'file-entry file-drag' : 'file-entry',
      'data-kind': entry.kind,
      'data-dim': isHiddenName(entry.name) || (!dir && !file) || undefined,
      title: [
        pathTitle(fr, path),
        entry.size !== undefined ? formatSize(entry.size) : '',
        entry.kind === 'symlink'
          ? entry.to ? 'Symbolic link' : 'Broken symbolic link'
          : '',
      ].filter((s) => s).join('\n'),
      onclick: dir
        ? () => tree.toggle(path)
        : file
        ? () => openFileTile(fr, path, 'preview')
        : undefined,
      ondblclick: file
        ? () => keepOpen(tileShowingFile(tileArea.state(), fileRefOf(fr, path)))
        : undefined,
      oncontextmenu: (e) =>
        openMenu(
          e,
          dir
            ? dirMenuItems(fr, path)
            : file
            ? fileMenuItems(fr, path)
            : menuOf(
              { open: hostOpenItems(fr, path), copy: copyPathItems(fr, path) },
              changeEntryGroups(fr, path, 'file'),
            ),
        ),
    },
    entry.name,
    entry.kind === 'symlink' ? h('span', { class: 'link-mark' }, '→') : '',
  );
  if (dir) folderTerminalButton(row, fr, path);
  return file ? keptFileRow(key, row, fr, path) : row;
}

/**
 * A file row that is a drag source into the layout (a drop opens a file tile there). The first
 * row made for `key` is kept and brought up to date from `fresh` on each render, so its drag
 * source lives as long as the row is shown (see {@link paneRows}). Its listeners stay the first
 * row's: they act on the same root and path, which is what `key` names.
 *
 * @param {string} key @param {HTMLElement} fresh @param {FileRoot} fr @param {string} path
 */
function keptFileRow(key, fresh, fr, path) {
  const rec = fileRows.get(key);
  if (!rec) {
    const ref = fileRefOf(fr, path);
    fileRows.set(key, {
      row: fresh,
      seen: renderGeneration,
      remove: tileArea.dragSource(
        fresh,
        () => ({ file: ref }),
        () => basename(path),
      ),
    });
    return fresh;
  }
  rec.seen = renderGeneration;
  const { row } = rec;
  for (const { name } of [...row.attributes]) {
    if (!fresh.hasAttribute(name)) row.removeAttribute(name);
  }
  for (const { name, value } of [...fresh.attributes]) {
    if (row.getAttribute(name) !== value) row.setAttribute(name, value);
  }
  row.replaceChildren(...fresh.childNodes);
  return row;
}

function paneMenu(rec) {
  const { c, pane } = rec;
  const repo = paneRepo(c.localFolder, pane);
  const tile = tileShowing(c, pane);
  return menuOf({
    open: [
      [
        'Open in new tile',
        () =>
          tileArea.openPane({
            localFolder: c.localFolder,
            pane_id: pane.pane_id,
          }),
      ],
      ...paneOpenItems(c, repo?.folder, repo?.git?.branch),
    ],
    organize: tile
      ? [[LABELS.revealInLayout, () => tileArea.reveal(tile.id)]]
      : [],
    rename: [renamePaneItem(c, pane)],
    close: [killPaneItem(c, pane)],
  });
}

/**
 * Click: show the pane where it already is, else open it in the focused stack's preview tile.
 * Ctrl/Cmd-click: a new tile that stays.
 */
function onPaneClick(rec, e) {
  const ref = { localFolder: rec.c.localFolder, pane_id: rec.pane.pane_id };
  if (e.ctrlKey || e.metaKey) {
    tileArea.openPane(ref);
    return;
  }
  const tile = tileShowing(rec.c, rec.pane);
  if (tile) tileArea.reveal(tile.id);
  else tileArea.openPane(ref, { where: 'preview' });
}

/**
 * A pane no tile shows, in its repo card: the kept row for this pane (see {@link paneRows}),
 * brought up to date. It says what it is doing, as In use rows do; its card names its folder and
 * container. `space` names its Herdr space in the tooltip; '' when the container has just one.
 */
export function paneRow(c, pane, depth, space = '') {
  const key = paneKey(c.id, pane.pane_id);
  let rec = paneRows.get(key);
  if (!rec) {
    const row = h('div', {
      class: 'row pane',
      onclick: (e) => onPaneClick(rec, e),
      // The two clicks opened it (as a preview); a double-click also keeps it.
      ondblclick: () => keepOpen(tileShowing(rec.c, rec.pane)),
      oncontextmenu: (e) => openMenu(e, paneMenu(rec)),
    });
    rec = { row, c, pane, seen: 0, remove: null };
    paneRows.set(key, rec);
  }
  Object.assign(rec, { c, pane, seen: renderGeneration });
  // Dragging the row into the tiling area opens the pane in a new tile where it lands. Golden
  // Layout only starts a drag on the row itself, so its children ignore the pointer (CSS).
  if (!rec.remove) {
    const r = rec;
    rec.remove = tileArea.dragSource(
      r.row,
      () => ({ localFolder: r.c.localFolder, pane_id: r.pane.pane_id }),
      () => labelText(paneLabel(r.pane)),
    );
  }
  const { row } = rec;
  const visible = isVisible(c, pane);
  row.style.setProperty('--depth', String(depth));
  row.dataset.paneKey = key;
  row.classList.toggle('visible', visible);
  // The children ignore the pointer, so the badge's tooltip lives here.
  row.title = [
    paneTitle(pane),
    pane.foreground_cwd || pane.cwd || '',
    space ? `Space: ${space}` : '',
    pane.agent ? `${pane.agent}: ${agentStatus(pane)}` : '',
    visible ? 'Shown in a tile' : '',
  ].filter((s) => s).join('\n');
  row.replaceChildren(
    h(
      'span',
      { class: 'label' },
      // In the slot a chevron would take, so terminals line up with the tree rows at their depth.
      // Shown in a tile, it turns the accent color (the row's `visible` class).
      rowIcon({ agent: pane.agent }),
      inUseLabel(paneLabel(pane)),
    ),
    rowTrail(
      badge(pane),
      hoverActions(
        iconButton('trash', LABELS.close, () => killPane(rec.c, rec.pane)),
      ),
    ),
  );
  return row;
}
