// The `devc web` menus and actions built from the server's data and the contracts of
// `lib/view.js`: a tile's menu (on its tab, in it, and on its sidebar row), a stack's, new panes
// and where they go, pinning files, Open in Code and the other host actions, and a project's
// Start / Stop / Remove. The sidebar, the Containers section and the tiling area all use them;
// they reach those only through what `setMenuContext` was given, never by importing `tiles.js`,
// `sidebar.js`, `containers.js` or `cards.js`.

import { diffSource, diffWithView, withView } from './lib/layout_state.js';
import { renderedKind } from './lib/rendered.js';
import { nodeById, nodeTiles } from './lib/view.js';
import {
  environmentItem,
  paneLabel,
  paneTitle,
  projectActions,
} from './lib/sidebar.js';
import {
  isAutoMark,
  isRepoColor,
  NO_REPO_COLOR,
  REPO_COLORS,
} from './lib/repo_colors.js';
import { repoMark, setRepoColor, tileRepoKey } from './repo-colors.js';
import { menuOf } from './lib/menu.js';
import { jiraKeys, jiraUrl } from './lib/jira.js';
import { defaultView, fileView, mediaKind } from './lib/media.js';
import { childPath, isWithin, onlyInSandbox } from './lib/files.js';
import { isDashboardFile } from './lib/dashboard.js';
import {
  confirmDialog,
  copyText,
  errorToast,
  h,
  LABELS,
  openMenu,
  openMenuAgain,
  promptDialog,
  reviewDialog,
  toast,
} from './ui.js';
import { askToEndHostSlot } from './host-slots.js';
import {
  activeRepo,
  basename,
  call,
  containerByFolder,
  dashboard,
  desktopChannel,
  environments,
  filePinOfTile,
  filePinPanes,
  jiraConfig,
  nextId,
  onConnectionChange,
  pendingRequests,
  pinnedFiles,
  projectOutput,
  projectRepos,
  projects,
  projectStarts,
  request,
  requestPane,
  resolveRef,
  saveFilePinPanes,
  send,
  serverOrigin,
  tileRepo,
} from './client.js';

/** @typedef {import('./lib/view.js').SidebarIntents} SidebarIntents */
/** @typedef {import('./lib/view.js').TileArea} TileArea */
/** @typedef {import('./lib/view.js').ViewIntents} ViewIntents */
/** @typedef {import('./lib/view.js').TileState} TileState */
/** @typedef {import('./lib/layout_state.js').FileRef} FileRef */
/** @typedef {import('./client.js').ContainerInfo} ContainerInfo */
/** @typedef {import('./ui.js').MenuItem} MenuItem */
/** @typedef {import('./lib/menu.js').MenuGroups<Exclude<MenuItem, null>>} MenuGroups */

// ---------------------------------------------------------------------------------------------
// Menus and actions
// ---------------------------------------------------------------------------------------------

/**
 * The tiling area the menus act on (`mountTiles` sets it; `mountSidebar` too, for a sidebar on a
 * page of its own).
 *
 * @type {TileArea | null}
 */
let tileArea = null;
/**
 * How a tile's menu reaches the sidebar (**Reveal in Containers**): null when no sidebar is on
 * the page, and that item is left out.
 *
 * @type {SidebarIntents | null}
 */
let sidebar = null;
/** The tiling area's zen mode, which a tile's zen item turns on or off; null without one. */
let zen =
  /** @type {{on: () => boolean, set: (on: boolean) => void} | null} */ (null);
/**
 * The sidebar's directory tree of a file root, whose listings say where a container file is on
 * the host and a repo file in the container; null without a sidebar.
 *
 * @type {((fr: FileRoot) => ReturnType<typeof import('./lib/files.js').createDirTree>) | null}
 */
let fileTreeOf = null;
/** What pinning a file does in the sidebar: open its Pinned section. */
let filePinned = () => {};

/**
 * Sets what the menus reach beyond the server's data (see above): each half sets its own part as
 * it mounts.
 *
 * @param {{tileArea?: TileArea, sidebar?: SidebarIntents | null,
 *   zen?: {on: () => boolean, set: (on: boolean) => void},
 *   fileTreeOf?: (fr: FileRoot) => ReturnType<typeof import('./lib/files.js').createDirTree>,
 *   filePinned?: () => void}} parts
 */
export function setMenuContext(parts) {
  if (parts.tileArea !== undefined) tileArea = parts.tileArea;
  if (parts.sidebar !== undefined) sidebar = parts.sidebar;
  if (parts.zen !== undefined) zen = parts.zen;
  if (parts.fileTreeOf !== undefined) fileTreeOf = parts.fileTreeOf;
  if (parts.filePinned !== undefined) filePinned = parts.filePinned;
}

/**
 * Actions started here still in flight, by key ({@link projectBusyKey}, {@link reviewBusyKey},
 * or a pane's or host action's own) → what the row or button that shows it says meanwhile. A
 * second one with the same key does nothing until the first settles. While any is in flight the
 * page's pointer shows progress (`html[data-busy]`), for those started from a menu that closed.
 *
 * @type {Map<string, string>}
 */
const busy = new Map();
/** @type {((key: string) => void)[]} */
const busyListeners = [];

/** What `key`'s action in flight shows ({@link busy}), or null when none is. */
export function busyState(key) {
  return busy.get(key) ?? null;
}

/** Calls `fn(key)` each time an action in flight ({@link busy}) starts or settles. */
export function onBusyChange(fn) {
  busyListeners.push(fn);
}

/** A project's Stop or Remove in flight: `stopping…` / `removing…`. */
export function projectBusyKey(localFolder) {
  return `project\n${localFolder}`;
}

/** A repo's pending review being submitted or discarded: `submit` / `discard`. */
export function reviewBusyKey(repo) {
  return `review\n${repo.localFolder}\n${repo.root}`;
}

/**
 * Runs `run` as `key`'s action in flight, showing `state`; nothing when one already is. Resolves
 * with `run`'s result, or undefined when skipped.
 *
 * @template T @param {string} key @param {string} state @param {() => Promise<T>} run
 * @returns {Promise<T | undefined>}
 */
async function whileBusy(key, state, run) {
  if (busy.has(key)) return undefined;
  setBusy(key, state);
  try {
    return await run();
  } finally {
    setBusy(key, null);
  }
}

// A dropped connection never answers what was in flight (`call` leaves it unsettled): forget it.
onConnectionChange((state) => {
  if (state !== 'closed') return;
  for (const key of [...busy.keys()]) setBusy(key, null);
});

/** @param {string} key @param {string | null} state */
function setBusy(key, state) {
  if (state === null) busy.delete(key);
  else busy.set(key, state);
  document.documentElement.toggleAttribute('data-busy', busy.size > 0);
  for (const fn of busyListeners) fn(key);
}

/**
 * Where a pane a message answered with goes (see `ViewIntents.openPane`): by default, a new tile
 * in the focused stack.
 *
 * @typedef {{where?: import('./lib/view.js').Where, at?: string | null}} Placement
 */

/**
 * Creates a terminal and shows it as `placement` says. The tile is placed as
 * soon as the server answers, before the next snapshot lists the pane, so its overlay waits out
 * {@link NEW_PANE_GRACE_MS} instead of saying `LABELS.closed`.
 *
 * @param {ContainerInfo} c
 * @param {{cwd?: string}} opts
 * @param {Placement} [placement]
 */
export function newShell(c, opts, placement = {}) {
  return createPane(
    c,
    { type: 'new_shell', ...opts },
    placement,
    LABELS.newTerminal,
  );
}

/**
 * Sends `msg` (`new_shell`, `open_file` or `open_tab`: a message that answers with a pane) for
 * container `c`, then places the pane as {@link newShell} does. A reused pane (`open_tab`'s
 * `reused`) already shown in a tile focuses that tile instead. Placement goes by `c`'s folder
 * only, never its state: an `open_tab` that started Herdr can answer before this page has seen
 * the container connect. A failure is a toast naming `what`. While it is on its way the same
 * message again does nothing ({@link whileBusy}).
 *
 * @param {ContainerInfo} c
 * @param {Record<string, unknown> & {type: string}} msg
 * @param {Placement} placement
 * @param {string} what
 */
export async function createPane(c, msg, placement, what) {
  // The same message again while the first is on its way (a second click) makes no second pane.
  const result = await whileBusy(
    `pane\n${c.id}\n${JSON.stringify(msg)}`,
    what,
    () =>
      requestPane({ ...msg, container: c.id }).catch((e) => {
        errorToast(`${what} failed: ${e?.message ?? e}`);
        return null;
      }),
  );
  if (result) placePane(c.localFolder, result, placement);
}

/**
 * Shows a pane a message answered with (see {@link createPane}), in the project at
 * `localFolder`. A reused pane already shown in a tile focuses that tile instead.
 *
 * @param {string} localFolder
 * @param {{pane_id: string, reused?: boolean}} result
 * @param {Placement} [placement]
 */
export function placePane(localFolder, result, placement = {}) {
  tileArea.openPane({ localFolder, pane_id: result.pane_id }, {
    ...placement,
    created: result.reused ? 'reused' : 'new',
  });
}

/**
 * Opens a terminal on the machine remote sandbox `c` is on (`new_host_shell`), beside the
 * sandbox rather than in it. @param {ContainerInfo} c @param {Placement} [placement]
 */
export function newHostShell(c, placement = {}) {
  return createPane(
    c,
    { type: 'new_host_shell' },
    placement,
    LABELS.openSshHostTerminal,
  );
}

/**
 * **Open Host Terminal** for a remote sandbox's menus; none for anything else, or where
 * the server gives no host shells (`--live`).
 *
 * @param {ContainerInfo | null | undefined} c @returns {MenuItem[]}
 */
export function hostShellItems(c) {
  return c?.hostShell && c.host && c.state === 'connected'
    ? [[LABELS.openSshHostTerminal, () => void newHostShell(c)]]
    : [];
}

/** A new shell beside `pane`: on its machine when it is one on the sandbox's host. */
function newShellNear(c, pane, placement) {
  return pane?.ssh_host
    ? newHostShell(c, placement)
    : newShell(c, shellOptsNear(pane), placement);
}

/** `new_shell` options for a shell next to `pane`: its current folder. */
function shellOptsNear(pane) {
  const cwd = pane?.foreground_cwd || pane?.cwd;
  return cwd ? { cwd } : {};
}

/** The first tile in `tiles` whose pane is in a connected container, for a new shell's origin. */
function shellOrigin(tiles) {
  for (const tile of tiles) {
    const { c, pane } = resolveRef(tile.ref);
    if (c && c.state === 'connected') return { c, pane };
  }
  return null;
}

/**
 * Ends a pane's process (and closes its Herdr tab), after asking. Once Herdr confirms, every tile
 * showing the pane closes too, rather than staying behind with "Pane gone".
 */
export async function killPane(c, pane) {
  if (
    !await confirmDialog(
      `Close terminal "${paneLabel(pane).name}"? Its process ends.`,
      { okLabel: 'Close terminal', danger: true },
    )
  ) {
    return;
  }
  call({
    type: 'request',
    container: c.id,
    method: 'pane.close',
    params: { pane_id: pane.pane_id },
  }).then(
    () => {
      const shown = tileArea.state().tiles.filter((t) =>
        t.kind !== 'file' && t.ref?.localFolder === c.localFolder &&
        t.ref.pane_id === pane.pane_id
      );
      for (const t of shown) tileArea.close(t.id);
    },
    (err) => errorToast(`${LABELS.closeRequest} failed: ${err.message}`),
  );
}

export function killPaneItem(c, pane) {
  return [LABELS.close, () => killPane(c, pane), true];
}

/** **Rename…** for a terminal: its Herdr label, asked for. */
export function renamePaneItem(c, pane) {
  return [LABELS.renameEntry, async () => {
    const label = await promptDialog(LABELS.renamePrompt, paneTitle(pane));
    if (label) {
      request(
        c.id,
        'pane.rename',
        { pane_id: pane.pane_id, label },
        LABELS.rename,
      );
    }
  }];
}

/**
 * A terminal's "Open" items outside this page, by the repo it is in (`folder`, a host folder, or
 * null outside every repo) and that repo's branch: **Open Host Terminal** (a remote
 * sandbox's, on its machine) or **Open Host Terminal…** (devc-desktop only),
 * **Open in Code**, then **Open `<KEY>` in Jira**.
 *
 * @param {ContainerInfo} c @param {string | null | undefined} folder
 * @param {string | null | undefined} branch
 * @returns {MenuItem[]}
 */
export function paneOpenItems(c, folder, branch) {
  /** @type {MenuItem[]} */
  const items = [...hostShellItems(c)];
  if (folder) {
    // devc-desktop opens it in the repo the pane is in, once the user confirms it there.
    if (canAskTerminal(folder)) {
      items.push([
        LABELS.openHostTerminal,
        () => requestTerminal(c.localFolder, folder),
      ]);
    }
    const fr = { localFolder: c.localFolder, root: folder };
    if (!onlyInSandbox(folder)) {
      items.push([LABELS.openInCode, () => void openInCode(fr, '')]);
    }
  }
  items.push(...jiraItems(branch));
  return items;
}

/**
 * A tile's menu, on its tab, in it, and on its sidebar row.
 *
 * @param {TileState} tile @returns {MenuItem[]}
 */
export function tileMenuItems(tile) {
  return menuOf(tileMenuGroups(tile), { organize: tileColorItems(tile) });
}

/**
 * {@link tileMenuItems}' groups (see `menuOf`).
 *
 * @param {TileState} tile @returns {MenuGroups}
 */
function tileMenuGroups(tile) {
  if (tile.kind === 'file') return fileTileMenuGroups(tile);
  if (tile.kind === 'diff') return diffTileMenuGroups(tile);
  // devc-desktop's host terminal: nothing here acts on it. Closing the tab leaves its shell
  // running; **Close terminal…** only asks the app, whose own confirm ends it.
  if (tile.kind === 'host') {
    const slot = tile.host;
    return {
      close: [
        ['Close', () => tileArea.close(tile.id)],
        ...(desktopChannel && slot
          ? [
            /** @type {MenuItem} */ ([
              LABELS.close,
              () => askToEndHostSlot(slot),
            ]),
          ]
          : []),
      ],
    };
  }
  const { c, pane } = resolveRef(tile.ref);
  /** @type {Required<MenuGroups>} */
  const g = {
    preview: [],
    open: [],
    act: [],
    create: [],
    copy: [],
    organize: [],
    rename: [],
    close: [],
  };
  if (c && c.state === 'connected') {
    g.create.push(
      [
        LABELS.splitRight,
        () => newShellNear(c, pane, { at: tile.id, where: 'right' }),
      ],
      [
        LABELS.splitBelow,
        () => newShellNear(c, pane, { at: tile.id, where: 'below' }),
      ],
    );
    g.open.push([
      LABELS.newInStack,
      () => newShellNear(c, pane, { at: tile.id, where: 'stack' }),
    ]);
  }
  if (c && pane) {
    g.open.push(
      ...paneOpenItems(c, tileRepo(tile).repo?.folder, activeRepo(tile).branch),
    );
    if (sidebar) {
      const ref = { localFolder: c.localFolder, pane_id: pane.pane_id };
      g.organize.push([
        LABELS.revealInProjects,
        () => sidebar.revealInContainers(ref),
      ]);
    }
    g.rename.push(renamePaneItem(c, pane));
  }
  if (tile.preview) g.organize.push(keepOpenItem(tile));
  const filePin = filePinOfTile(tile);
  if (filePin) g.close.push([LABELS.unpinFile, () => unpinFile(filePin)]);
  g.close.push(['Close', () => tileArea.close(tile.id)]);
  if (c && pane) g.close.push(killPaneItem(c, pane));
  return g;
}

/**
 * The menu of a tile's tab and body (not of its sidebar row): the tile's, with **New untitled
 * file** and zen mode.
 *
 * @param {TileState} tile
 */
export function tileOwnMenuItems(tile) {
  return menuOf(tileMenuGroups(tile), {
    create: [newDraftItem()],
    organize: [
      ...tileColorItems(tile),
      ...moveToWindowItems(tile),
      ...zenItems(),
    ],
  });
}

/**
 * **Color…** for a tile in a repo: it marks the repo, whose card and tiles' tabs all take the
 * color (a host tile's: the repo its shell's folder is in). None for a tile in no repo.
 *
 * @param {TileState} tile @returns {MenuItem[]}
 */
function tileColorItems(tile) {
  const key = tileRepoKey(tile);
  return key ? [repoColorItem(key)] : [];
}

/**
 * **Color…**: opens a menu of the colors repo card `key` can be marked with (the one chosen for it
 * left out), then **Auto** (the default: a color picked for it while it has a tile) unless it is
 * on Auto, and **No color** unless it has that.
 *
 * @param {string} key @returns {MenuItem}
 */
export function repoColorItem(key) {
  return [LABELS.repoColor, () => openMenuAgain(repoColorChoices(key))];
}

/** @param {string} key @returns {MenuItem[]} */
function repoColorChoices(key) {
  const mark = repoMark(key);
  const chosen = isRepoColor(mark) ? mark : null;
  const auto = mark === null || isAutoMark(mark);
  return [
    ...REPO_COLORS.filter((c) => c !== chosen).map((
      c,
    ) => /** @type {MenuItem} */ ([
      LABELS.repoColorNames[c],
      () => setRepoColor(key, c),
      false,
      h('span', {
        class: 'repo-color-swatch',
        'data-repo-color': c,
        'aria-hidden': 'true',
      }),
    ])),
    null,
    ...(auto ? [] : [
      /** @type {MenuItem} */ ([
        LABELS.autoRepoColor,
        () => setRepoColor(key, null),
      ]),
    ]),
    ...(mark === NO_REPO_COLOR ? [] : [
      /** @type {MenuItem} */ ([
        LABELS.noRepoColor,
        () => setRepoColor(key, NO_REPO_COLOR),
      ]),
    ]),
  ];
}

/**
 * **Move to New Window**, while devc-desktop offers tile windows and the tile can move (see
 * `tiles.js`'s tile windows).
 *
 * @param {TileState} tile @returns {MenuItem[]}
 */
function moveToWindowItems(tile) {
  if (!tileArea.canMoveToNewWindow?.(tile.id)) return [];
  return [[
    LABELS.moveToNewWindow,
    () => tileArea.moveToNewWindow?.(tile.id),
  ]];
}

/** **New untitled file**: a draft in the focused stack (Cmd+N). */
function newDraftItem() {
  return [LABELS.newDraft, () => tileArea.newDraft()];
}

/**
 * Pins a preview tile: the next sidebar click opens a new preview instead of replacing it.
 *
 * @param {TileState | null} tile
 */
export function keepOpen(tile) {
  if (tile?.preview) tileArea.keepOpen(tile.id);
}

function keepOpenItem(tile) {
  return [LABELS.keepOpen, () => keepOpen(tile)];
}

/** A stack, row or column's menu groups. @returns {MenuGroups} */
function nodeMenuGroups(node, tiles) {
  const origin = shellOrigin(tiles);
  /** @type {MenuItem[]} */
  const open = [];
  /** @type {MenuItem[]} */
  const create = [];
  if (origin) {
    (node.kind === 'stack' ? open : create).push([
      node.kind === 'stack' ? LABELS.newInStack : LABELS.newAtEnd,
      () =>
        newShellNear(origin.c, origin.pane, { at: node.id, where: 'stack' }),
    ]);
  }
  create.push(newDraftItem());
  return {
    open,
    create,
    close: node.kind === 'stack'
      ? [['Close stack', () => tileArea.close(node.id)]]
      : [],
  };
}

/** A right-click on a stack header's empty area. */
export function stackMenu(stackId, e) {
  const view = tileArea.state();
  // The unfolded tree: the folded one has no node for a stack holding one tile.
  const stack = nodeById(view, stackId);
  if (!stack) return;
  openMenu(e, menuOf(nodeMenuGroups(stack, nodeTiles(view, stack))));
}

/**
 * A file root: `root` is one of the repo folders (`repos[].folder`) of the project at
 * `localFolder`. Paths in a tree are relative to `root`; `localFolder` finds the container. With
 * `container`, `root` is `/` inside that running container (its Files row), not a host folder.
 *
 * @typedef {{localFolder: string, root: string, container?: true}} FileRoot
 */

/**
 * The file root of a project's container's own filesystem: `/` (the Files row), or a folder in it
 * (the `/workspaces` and home rows under it). @returns {FileRoot}
 */
export function containerRoot(localFolder, root = '/') {
  return { localFolder, root, container: true };
}

/** `path` under container root `fr` as an absolute container path; the root itself for `''`. */
export function containerFilePath(fr, path) {
  return path === '' ? fr.root : childPath(fr.root, path);
}

/**
 * A file under `fr`, as a file tile names it, shown as `view` (by default, its default). A
 * container file is always under `/`, whichever row it was opened from, so it is one file to
 * tiles and saved layouts. @returns {FileRef}
 */
export function fileRefOf(fr, path, view) {
  if (fr.container) {
    return withView({
      localFolder: fr.localFolder,
      root: '/',
      path: containerFilePath(fr, path).slice(1),
      container: true,
    }, view);
  }
  return withView({ localFolder: fr.localFolder, root: fr.root, path }, view);
}

/**
 * The dashboard's file as a file tile names it: rendered when it can be (HTML, SVG, Markdown,
 * images), else as text. Always the host-side viewer.
 *
 * @param {import('./lib/dashboard.js').DashboardFile} d @returns {FileRef}
 */
export function dashboardFileRef(d) {
  return fileRefOf(
    { localFolder: d.localFolder, root: d.root },
    d.path,
    previewable(d.path) ? 'media' : undefined,
  );
}

/**
 * Makes a repo file the dashboard (`set_dashboard`), or with `file` null, stops using one.
 *
 * @param {import('./lib/dashboard.js').DashboardFile | null} file
 */
export function setDashboard(file) {
  call({ type: 'set_dashboard', file }).catch((e) =>
    errorToast(
      `${file ? LABELS.useAsDashboard : LABELS.stopDashboard} failed: ${
        e?.message ?? e
      }`,
    )
  );
}

/**
 * "Use as dashboard", or "Stop using as dashboard" on the dashboard itself, for a repo file's
 * menus (beside **Pin file**). @param {FileRoot} fr @param {string} path
 */
export function dashboardItem(fr, path) {
  const file = { localFolder: fr.localFolder, root: fr.root, path };
  return isDashboardFile(dashboard, file)
    ? [LABELS.stopDashboard, () => setDashboard(null)]
    : [LABELS.useAsDashboard, () => setDashboard(file)];
}

/** The file root a file tile's file is under. @returns {FileRoot} */
export function fileRootOf(file) {
  return file.container
    ? containerRoot(file.localFolder)
    : { localFolder: file.localFolder, root: file.root };
}

/**
 * A tile's menu item for zen mode: on or off.
 *
 * @returns {MenuItem[]}
 */
function zenItems() {
  if (!zen) return [];
  const on = zen.on();
  return [[on ? LABELS.zenOff : LABELS.zenOn, () => zen.set(!on)]];
}

/**
 * An **Open `<KEY>` in Jira** item for each Jira key in `branch` (none without one, or without
 * `"jira"` in devc's config). Read when a menu opens, so it follows the branch.
 *
 * @param {string | null | undefined} branch
 * @returns {MenuItem[]}
 */
export function jiraItems(branch) {
  const jira = jiraConfig;
  const keys = jiraKeys(branch, jira);
  if (!jira || keys.length === 0) return [];
  return [
    ...keys.map((key) => [
      LABELS.openInJira(key),
      () =>
        void window.open(jiraUrl(jira, key), '_blank', 'noopener,noreferrer'),
    ]),
  ];
}

/** Sends a project message; a failure is a toast naming `what`. */
export function projectRequest(type, localFolder, what, extra = {}) {
  const id = nextId('r');
  pendingRequests.set(id, what);
  send({ type, id, localFolder, ...extra });
}

/**
 * Whether this page can start a project: the server does it (not `--live`), or devc-desktop is
 * asked to (`--desktop-channel`).
 */
export function canStartProjects() {
  return projectStarts || desktopChannel;
}

/**
 * devc-desktop's Containers pane (this code bundled into the app): a push, start, stop, removal
 * or host terminal goes to the app, which shows it in the pane with its own checks and an armed
 * confirm, instead of to the server or a dialog here. `null` in a page devc web serves.
 *
 * @type {{push: (localFolder: string, folder: string) => void,
 *   project: (action: 'start' | 'stop' | 'down', localFolder: string) => void,
 *   terminal: (localFolder: string, folder: string) => void} | null}
 */
let appActions = null;

/** Sends this page's pushes and container actions to devc-desktop: see {@link appActions}. */
export function useAppActions(/** @type {typeof appActions} */ actions) {
  appActions = actions;
}

/**
 * Asks devc-desktop (`request_push`, `request_project`, `request_terminal`): the request shows
 * in the app's HOST drawer, where the user confirms it. The page never can; the toast says
 * where to look.
 *
 * @param {Record<string, unknown> & {type: string}} msg
 * @param {string} what
 */
function askDesktop(msg, what) {
  call(msg).then(
    (r) => toast(`${what}: ${r?.message ?? 'asked devc-desktop'}`),
    (e) => errorToast(`${what} failed: ${e?.message ?? e}`),
  );
}

/** Asks devc-desktop to push a repo of a project: it shows its own push plan to confirm. */
export function requestPush(localFolder, folder) {
  if (appActions) {
    appActions.push(localFolder, folder);
    return;
  }
  askDesktop(
    { type: 'request_push', localFolder, folder },
    LABELS.requestPush,
  );
}

/** Whether this page is devc-desktop's Containers pane, whose pushes the app shows and runs. */
export function hasAppActions() {
  return appActions !== null;
}

/**
 * Whether this page can ask devc-desktop for anything: it is the app's Containers pane, or devc
 * web runs with `--desktop-channel`. In a plain browser it can't.
 */
export function canAskDesktop() {
  return appActions !== null || desktopChannel;
}

/**
 * Whether a host terminal can be asked for in repo `folder`: not one in a sandbox's volume, which
 * is nowhere on the host.
 *
 * @param {string} folder
 */
export function canAskTerminal(folder) {
  return canAskDesktop() && !onlyInSandbox(folder);
}

/**
 * Asks devc-desktop to open a host terminal in `folder`, a repo of the project at `localFolder`:
 * the app checks the folder itself and opens a host tile there once the user confirms it.
 */
export function requestTerminal(localFolder, folder) {
  if (appActions) {
    appActions.terminal(localFolder, folder);
    return;
  }
  askDesktop(
    { type: 'request_terminal', localFolder, folder },
    LABELS.openHostTerminal,
  );
}

export function startProject(localFolder) {
  if (appActions) {
    appActions.project('start', localFolder);
    return;
  }
  const what = projectActions(projects.get(localFolder)?.environment).start;
  // Under --live the server starts nothing for this page: devc-desktop is asked instead.
  if (!projectStarts && desktopChannel) {
    askDesktop(
      { type: 'request_project', action: 'start', localFolder },
      what,
    );
    return;
  }
  projectOutput.set(localFolder, []);
  projectRequest('start_project', localFolder, what);
}

/** "Pin file" or "Unpin file" for a repo file's menus. @param {FileRoot} fr @param {string} path */
export function filePinItem(fr, path) {
  const pin = pinnedFiles.find((p) => p.root === fr.root && p.path === path);
  return pin
    ? [LABELS.unpinFile, () => unpinFile(pin)]
    : [LABELS.pinFile, () => pinFile(fr, path)];
}

/** @param {FileRoot} fr @param {string} path */
function pinFile(fr, path) {
  call({
    type: 'pin_file',
    localFolder: fr.localFolder,
    root: fr.root,
    path,
  }).then(
    () => filePinned(),
    (e) => errorToast(`${LABELS.pinFile} failed: ${e?.message ?? e}`),
  );
}

/** Unpins a file; its editor pane, and any tile showing it, stay. */
export function unpinFile(pin) {
  call({ type: 'unpin_file', pin: pin.id }).then(
    () => {
      if (filePinPanes.delete(pin.id)) saveFilePinPanes();
    },
    (e) => errorToast(`${LABELS.unpinFile} failed: ${e?.message ?? e}`),
  );
}

/**
 * `path`'s container path: for a repo, from the nearest listed folder at or above it, else from
 * where the container mounts the repo; null if neither knows.
 */
export function containerPathOf(fr, path) {
  // On this machine the container path is the host path: Copy path has it.
  if (containerByFolder(fr.localFolder)?.kind === 'host') return null;
  if (fr.container) return containerFilePath(fr, path);
  const parts = path === '' ? [] : path.split('/');
  const tree = containerByFolder(fr.localFolder) ? fileTreeOf?.(fr) : null;
  if (tree) {
    for (let n = parts.length; n >= 0; n--) {
      const l = tree.listing(parts.slice(0, n).join('/'));
      if (l?.state === 'ok' && typeof l.containerPath === 'string') {
        return parts.slice(n).reduce(childPath, l.containerPath);
      }
    }
  }
  const mounted = projectRepos(fr.localFolder).find((r) => r.folder === fr.root)
    ?.containerFolder;
  return typeof mounted === 'string' ? parts.reduce(childPath, mounted) : null;
}

/**
 * `path`'s host path: a repo's is under its folder; a container's is known from the nearest
 * listed folder at or above it that a bind mount covers (`hostPath`), or that lists a mount
 * (`mounted`). Null if none does, or if it is in a sandbox's volume.
 */
export function hostPathOf(fr, path) {
  const host = mappedHostPath(fr, path);
  return host !== null && onlyInSandbox(host) ? null : host;
}

/** {@link hostPathOf}, a volume's stand-in path included. */
function mappedHostPath(fr, path) {
  if (!fr.container) return path === '' ? fr.root : childPath(fr.root, path);
  const tree = fileTreeOf?.(fr);
  if (!tree) return null;
  const parts = path === '' ? [] : path.split('/');
  for (let n = parts.length; n >= 0; n--) {
    const l = tree.listing(parts.slice(0, n).join('/'));
    if (l?.state !== 'ok') continue;
    if (typeof l.hostPath === 'string') {
      return parts.slice(n).reduce(childPath, l.hostPath);
    }
    const at = n < parts.length ? l.mounted?.[parts[n]] : undefined;
    if (typeof at === 'string') return parts.slice(n + 1).reduce(childPath, at);
  }
  return null;
}

/**
 * **Copy path** (the host path) and **Copy container path** for a file or folder, each when its
 * path is known.
 */
export function copyPathItems(fr, path) {
  const host = hostPathOf(fr, path);
  const inContainer = containerPathOf(fr, path);
  return [
    ...(host !== null ? [[LABELS.copyPath, () => copyText(host)]] : []),
    ...(inContainer !== null
      ? [[LABELS.copyContainerPath, () => copyText(inContainer)]]
      : []),
  ];
}

/**
 * **Open in Code** and the reveal item for a file or folder: both need the host path in one of
 * the project's repos, as the server does.
 */
export function hostOpenItems(fr, path) {
  const host = hostPathOf(fr, path);
  const inRepo = host !== null &&
    (!fr.container ||
      projectRepos(fr.localFolder).some((r) => isWithin(r.folder, host)));
  return inRepo
    ? [
      [LABELS.openInCode, () => void openInCode(fr, path)],
      [LABELS.reveal, () => void revealPath(fr, path)],
    ]
    : [];
}

/** Opens a file or folder in VS Code on the host (`open_in_code`). */
async function openInCode(fr, path) {
  const c = fr.container ? containerByFolder(fr.localFolder) : null;
  if (fr.container && !c) {
    toast(projectActions(projects.get(fr.localFolder)?.environment).notRunning);
    return;
  }
  await whileBusy(
    hostActionKey('open_in_code', fr, path),
    LABELS.openInCode,
    () => openInCodeCall(c, fr, path),
  );
}

/** A host action's {@link busy} key: the same one again waits for the first. */
function hostActionKey(type, fr, path) {
  return `${type}\n${fr.localFolder}\n${fr.root}\n${path}`;
}

/** {@link openInCode}'s `open_in_code`; a failure is a toast. */
async function openInCodeCall(c, fr, path) {
  try {
    await call(
      c
        ? {
          type: 'open_in_code',
          container: c.id,
          path: containerFilePath(fr, path),
        }
        : {
          type: 'open_in_code',
          localFolder: fr.localFolder,
          root: fr.root,
          path,
        },
    );
  } catch (e) {
    errorToast(`Open in Code failed: ${e?.message ?? e}`);
  }
}

/** Shows a file or folder selected in the host's file manager (`reveal_path`). */
async function revealPath(fr, path) {
  const c = fr.container ? containerByFolder(fr.localFolder) : null;
  if (fr.container && !c) {
    toast(projectActions(projects.get(fr.localFolder)?.environment).notRunning);
    return;
  }
  await whileBusy(
    hostActionKey('reveal_path', fr, path),
    LABELS.reveal,
    () => revealPathCall(c, fr, path),
  );
}

/** {@link revealPath}'s `reveal_path`; a failure is a toast. */
async function revealPathCall(c, fr, path) {
  const label = LABELS.reveal;
  try {
    await call(
      c
        ? {
          type: 'reveal_path',
          container: c.id,
          path: containerFilePath(fr, path),
        }
        : {
          type: 'reveal_path',
          localFolder: fr.localFolder,
          root: fr.root,
          path,
        },
    );
  } catch (e) {
    errorToast(`${label} failed: ${e?.message ?? e}`);
  }
}

/** Opens a repo file in a new pane running the container's editor. */
export function openInEditor(fr, path, where) {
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
  createPane(
    c,
    fr.container
      ? { type: 'open_file', path: containerFilePath(fr, path) }
      : { type: 'open_file', root: fr.root, path },
    { where },
    'Open in editor',
  );
}

/**
 * A one-off `/preview/…` URL serving a file, and the files beside it (`preview_file`,
 * `preview_container_file`). `c` is the running container of a container file. The server keeps
 * only so many, so each use mints its own.
 *
 * @param {ContainerInfo | null} c @param {FileRoot} fr @param {string} path @returns {Promise<string>}
 */
export async function mintPreviewUrl(c, fr, path) {
  const result = await call(
    c
      ? {
        type: 'preview_container_file',
        container: c.id,
        path: containerFilePath(fr, path),
      }
      : {
        type: 'preview_file',
        localFolder: fr.localFolder,
        root: fr.root,
        path,
      },
  );
  return new URL(String(result?.path ?? ''), serverOrigin()).href;
}

/**
 * Opens an HTML file in a new browser tab, with the files beside it: the server serves it at a
 * one-off `/preview/…` URL (`preview_file`, `preview_container_file`), sandboxed so the page's own
 * scripts can't reach this one. A container file needs the container running.
 */
export async function openInBrowser(fr, path) {
  const c = fr.container ? containerByFolder(fr.localFolder) : null;
  if (fr.container && !c) {
    toast(projectActions(projects.get(fr.localFolder)?.environment).notRunning);
    return;
  }
  // Opened now, inside the click, so a popup blocker lets it through; navigated once answered.
  const win = window.open('about:blank', '_blank');
  if (win) win.opener = null;
  let url;
  try {
    url = await mintPreviewUrl(c, fr, path);
  } catch (e) {
    win?.close();
    errorToast(`Open in browser failed: ${e?.message ?? e}`);
    return;
  }
  if (win) win.location.href = url;
  else window.open(url, '_blank', 'noopener,noreferrer');
}

/** Whether a file opens as text but can also be shown as media: HTML, and SVG. */
export function previewable(path) {
  return mediaKind(path) !== null && defaultView(path) === 'text';
}

/**
 * Opens a repo file in a file tile (see `ViewIntents.openFile`). Works whether or not the
 * container runs: the server reads the host side of the mount. `view` shows it as text or as
 * media; by default, as its kind of file opens.
 *
 * @param {FileRoot} fr @param {string} path @param {'preview' | 'stack' | 'right'} where
 * @param {'text' | 'media'} [view]
 */
export function openFileTile(fr, path, where, view) {
  tileArea.openFile(fileRefOf(fr, path, view), where);
}

/**
 * **Preview** / **Preview to the right** for a diff whose file has a rendered view
 * (`renderedKind`): the diff rendered, in a tile of its own. None for other files.
 *
 * @param {import('./lib/layout_state.js').DiffRef} ref
 * @returns {MenuItem[]}
 */
export function diffPreviewItems(ref) {
  if (!tileArea || renderedKind(ref.path) === null) return [];
  const area = tileArea;
  const rendered = diffWithView(ref, 'media');
  return [
    [LABELS.preview, () => area.openDiff(rendered, 'stack')],
    [LABELS.previewRight, () => area.openDiff(rendered, 'right')],
  ];
}

/**
 * A file tile's menu groups (its tab, its Layout row, and a right-click in it).
 *
 * @param {TileState} tile @returns {MenuGroups}
 */
function fileTileMenuGroups(tile) {
  /** @type {Required<MenuGroups>} */
  const g = {
    preview: [],
    open: [],
    act: [],
    create: [],
    copy: [],
    organize: [],
    rename: [],
    close: [],
  };
  const file = tile.file;
  if (tile.draft) g.act.push(['Save…', () => tileArea.save(tile.id)]);
  if (file) {
    const fr = fileRootOf(file);
    const asMedia = fileView(file) === 'media';
    if (previewable(file.path)) {
      g.preview.push(
        asMedia
          ? [
            LABELS.openAsText,
            () => openFileTile(fr, file.path, 'stack', 'text'),
          ]
          : [
            LABELS.preview,
            () => openFileTile(fr, file.path, 'stack', 'media'),
          ],
      );
    }
    g.open.push(['Open in editor', () => openInEditor(fr, file.path, 'stack')]);
    if (mediaKind(file.path) === 'html') {
      g.open.push(['Open in browser', () => openInBrowser(fr, file.path)]);
    }
    // In the file's repo; devc-desktop opens it once the user confirms it there.
    if (!file.container && canAskTerminal(fr.root)) {
      g.open.push([
        LABELS.openHostTerminal,
        () => requestTerminal(fr.localFolder, fr.root),
      ]);
    }
    g.open.push(...hostOpenItems(fr, file.path));
    g.open.push(...jiraItems(activeRepo(tile).branch));
    if (tile.saveable) g.act.push(['Save', () => tileArea.save(tile.id)]);
    g.act.push(['Reload', () => tileArea.reload(tile.id)]);
    if (tile.lsp?.restart) {
      g.act.push([
        'Restart language server',
        () => tileArea.restartLanguage(tile.id),
      ]);
    }
    if (tile.lsp?.settings) {
      g.act.push([
        'Language server settings…',
        () => tileArea.languageSettings(tile.id),
      ]);
    }
    g.act.push([LABELS.askAgent, () => tileArea.askAgent(tile.id)]);
    g.copy.push(...copyPathItems(fr, file.path));
    if (!file.container) {
      g.organize.push(
        filePinItem(fr, file.path),
        dashboardItem(fr, file.path),
      );
    }
  }
  if (tile.preview) g.organize.push(keepOpenItem(tile));
  g.close.push(['Close', () => tileArea.close(tile.id)]);
  return g;
}

/**
 * A diff tile's menu groups (its tab, its Layout row, and a right-click in it).
 *
 * @param {TileState} tile @returns {MenuGroups}
 */
function diffTileMenuGroups(tile) {
  /** @type {Required<MenuGroups>} */
  const g = {
    preview: [],
    open: [],
    act: [],
    create: [],
    copy: [],
    organize: [],
    rename: [],
    close: [],
  };
  // The file itself, as the PR tree's menu opens it: not for a file the PR deletes. A commit
  // diff's opens today's copy, not the commit's.
  const diff = tile.diff;
  if (diff) {
    g.preview.push(
      ...(diff.view === 'media'
        ? [[
          LABELS.openAsDiff,
          () => tileArea?.openDiff(diffWithView(diff), 'stack'),
        ]]
        : diffPreviewItems(diff).slice(0, 1)),
    );
  }
  if (diff && !tile.removed) {
    const fr = { localFolder: diff.localFolder, root: diff.root };
    g.open.push(
      ['Open file', () => openFileTile(fr, diff.path, 'stack')],
      ['Open file to the right', () => openFileTile(fr, diff.path, 'right')],
      // In the diff's repo; devc-desktop opens it once the user confirms it there.
      ...(canAskTerminal(fr.root)
        ? [
          /** @type {MenuItem} */ ([
            LABELS.openHostTerminal,
            () => requestTerminal(fr.localFolder, fr.root),
          ]),
        ]
        : []),
      ...hostOpenItems(fr, diff.path),
    );
    g.copy.push(...copyPathItems(fr, diff.path));
  }
  const url = tile.url;
  if (url) {
    g.open.push([
      'Open on GitHub',
      () => window.open(url, '_blank', 'noopener'),
    ]);
  }
  g.act.push(['Reload', () => tileArea.reload(tile.id)]);
  // The agent's diff context is the PR's: a commit diff isn't offered it.
  if (
    tile.diff && diffSource(tile.diff) === 'pr' && tile.diff.view !== 'media'
  ) {
    g.act.push([LABELS.askAgent, () => tileArea.askAgent(tile.id)]);
  }
  if (tile.preview) g.organize.push(keepOpenItem(tile));
  g.close.push(['Close', () => tileArea.close(tile.id)]);
  return g;
}

/**
 * A repo's pending review, submitted as a Comment (`pr_pending_submit`) after its summary is
 * asked for (`reviewDialog`, which links to GitHub for approving). Resolves whether it was sent,
 * failed or not, so the caller lists the threads and the review again. While it is in flight its
 * repo is busy ({@link reviewBusyKey}) and another submit or discard does nothing.
 *
 * @param {{localFolder: string, root: string}} repo @param {string} prUrl
 * @returns {Promise<boolean>}
 */
export async function submitPendingReview(repo, prUrl) {
  const key = reviewBusyKey(repo);
  if (busy.has(key)) return false;
  const body = await reviewDialog(prUrl);
  if (body === null || busy.has(key)) return false;
  await whileBusy(key, 'submit', () =>
    pendingReviewCall(
      { type: 'pr_pending_submit', ...repo, body },
      'Submitting the review',
      'Review submitted',
    ));
  return true;
}

/**
 * A repo's pending review discarded (`pr_pending_discard`), asked first. Resolves whether it
 * was sent.
 *
 * @param {{localFolder: string, root: string}} repo
 * @returns {Promise<boolean>}
 */
export async function discardPendingReview(repo) {
  const key = reviewBusyKey(repo);
  if (busy.has(key)) return false;
  const ok = await confirmDialog(LABELS.discardReviewConfirm, {
    okLabel: LABELS.discard,
    danger: true,
  });
  if (!ok || busy.has(key)) return false;
  await whileBusy(key, 'discard', () =>
    pendingReviewCall(
      { type: 'pr_pending_discard', ...repo },
      'Discarding the review',
      'Review discarded',
    ));
  return true;
}

/** @param {Record<string, unknown>} msg @param {string} what @param {string} done */
async function pendingReviewCall(msg, what, done) {
  try {
    const r = await call(msg);
    if (r?.available === false) errorToast(`${what} failed: ${r.message}`);
    else toast(done);
  } catch (e) {
    errorToast(`${what} failed: ${e?.message ?? e}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Starting, stopping and removing projects: a project's menu items (on its Containers row, and
// on the menu of a repo card of what is outside every repo), and its start output
// ---------------------------------------------------------------------------------------------

/**
 * Container actions for a project (by folder), whichever row its menu is on, as menu groups
 * (see `menuOf`): Start or Stop and the move in `act`, Show output in `organize`, Remove
 * container and Remove project in `close`.
 *
 * @param {string} localFolder @returns {MenuGroups}
 */
export function projectMenuGroups(localFolder) {
  const p = projects.get(localFolder);
  if (!p) return {};
  /** @type {MenuItem[]} */
  const act = [];
  /** @type {MenuItem[]} */
  const close = [];
  const actions = projectActions(p.environment);
  if (p.container === 'running') {
    act.push([actions.stop, () => stopProject(p)]);
  } else if (!p.starting && canStartProjects()) {
    act.push([actions.start, () => startProject(localFolder)]);
  }
  const move = projectStarts ? environmentItem(p, environments) : null;
  if (move !== null && !p.starting) {
    act.push(
      p.container === 'running'
        ? [
          move.label,
          () =>
            projectRequest('set_project_environment', localFolder, move.label, {
              environment: move.environment,
            }),
        ]
        : [
          move.start,
          () => void startIn(localFolder, move.environment, move.start),
        ],
    );
  }
  if (p.container !== 'missing' && !p.starting && actions.remove !== null) {
    close.push([actions.remove, () => downProject(p), true]);
  }
  // Only with nothing left to list it: no container (remove that first), no running session.
  const removable = p.environment === 'host'
    ? p.container !== 'running'
    : p.container === 'missing';
  if (removable && !p.starting) {
    close.push([
      'Remove project',
      () => projectRequest('remove_project', localFolder, 'Remove project'),
    ]);
  }
  return {
    act,
    organize: projectOutput.get(localFolder)?.length
      ? [['Show output', () => showOutput(localFolder)]]
      : [],
    close,
  };
}

/** Moves a project to `environment`, then starts it there once the move is saved. */
async function startIn(localFolder, environment, what) {
  try {
    await call({ type: 'set_project_environment', localFolder, environment });
  } catch (e) {
    errorToast(`${what} failed: ${e?.message ?? e}`);
    return;
  }
  startProject(localFolder);
}

export async function stopProject(p) {
  if (appActions) {
    appActions.project('stop', p.localFolder);
    return;
  }
  if (busy.has(projectBusyKey(p.localFolder))) return;
  const actions = projectActions(p.environment);
  if (
    await confirmDialog(
      actions.stopBody(p.name),
      { okLabel: actions.stopOk, danger: true },
    )
  ) {
    await projectBusyRequest('stop_project', p.localFolder, actions.stopOk);
  }
}

/** `devc down`: the container is stopped and deleted; the project stays listed. */
export async function downProject(p) {
  if (appActions) {
    appActions.project('down', p.localFolder);
    return;
  }
  if (busy.has(projectBusyKey(p.localFolder))) return;
  if (
    await confirmDialog(
      `Remove the container for ${p.name}? Like devc down, it is stopped and deleted: its panes end, and anything outside its mounted folders and volumes is lost.`,
      { okLabel: 'Remove container', danger: true },
    )
  ) {
    await projectBusyRequest('down_project', p.localFolder, 'Remove container');
  }
}

/**
 * A project's Stop or Remove (`stop_project`, `down_project`), its row busy
 * ({@link projectBusyKey}) until the server answers; a failure is a toast naming `what`.
 *
 * @param {'stop_project' | 'down_project'} type @param {string} localFolder @param {string} what
 */
function projectBusyRequest(type, localFolder, what) {
  return whileBusy(
    projectBusyKey(localFolder),
    type === 'stop_project' ? 'stopping…' : 'removing…',
    () =>
      call({ type, localFolder }).catch((e) =>
        errorToast(`${what} failed: ${e?.message ?? e}`)
      ),
  );
}

/** @type {{localFolder: string, pre: HTMLElement, el: HTMLElement} | null} */
let outputDialog = null;

/** A new line of a project's start output (kept by `client.js`): an open output dialog follows it. */
export function followOutput(localFolder) {
  if (outputDialog?.localFolder !== localFolder) return;
  const pre = outputDialog.pre;
  const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4;
  pre.textContent = (projectOutput.get(localFolder) ?? []).join('\n');
  if (atEnd) pre.scrollTop = pre.scrollHeight;
}

/** A dialog with a project's start output, following it while it runs. */
function showOutput(localFolder) {
  closeOutput();
  const pre = h(
    'pre',
    { class: 'dialog-output' },
    (projectOutput.get(localFolder) ?? []).join('\n'),
  );
  const el = h(
    'div',
    {
      class: 'dialog-backdrop',
      onmousedown: (e) => {
        if (e.target === el) closeOutput();
      },
    },
    h(
      'div',
      { class: 'dialog', role: 'dialog', 'aria-label': 'Start output' },
      h(
        'header',
        { class: 'dialog-header' },
        h('span', {}, `Start output · ${basename(localFolder)}`),
        h('button', { type: 'button', onclick: closeOutput }, 'Close'),
      ),
      pre,
    ),
  );
  document.body.append(el);
  pre.scrollTop = pre.scrollHeight;
  outputDialog = { localFolder, pre, el };
}

export function closeOutput() {
  outputDialog?.el.remove();
  outputDialog = null;
}
