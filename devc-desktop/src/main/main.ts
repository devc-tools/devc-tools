// devc-desktop: `devc web` in its own window, with a host terminal devc web cannot reach.
//
// One BaseWindow holds these WebContentsViews, never frames of each other:
//   - devc web's three views, `/sidebar` (top of the left column), `/main` (the right) and
//     `/host-status` (its status strip across the foot of the window), paired by a view id
//     (`devc web --no-open …` runs as a child). Locked down because an agent can
//     control those pages: sandboxed, their own partition, no preload, no dialogs, no windows, no
//     navigation off devc web's origin, no permission but copying;
//   - the Containers pane (bundled page + preload), below `/sidebar` under its HOST strip:
//     devc web's Containers section built into the app, on `/ws` with the desktop token;
//   - the rail (bundled page + preload) between the column and `/main`, dragged to resize;
//   - the status view (bundled page + preload) while devc web starts, or after it stopped;
//   - the host view (bundled page + preload): a drawer under `/main` showing panes of the app's
//     own Herdr session (`herdr.ts`), opened only from the app menu. No permission but copying
//     (copy-on-select), as its host tiles;
//   - a host tile's view (bundled page + the host preload) per New Host Tile: one shell over a
//     `host` tile in `/main`'s own layout, placed where `/main` says the tile is, and hidden
//     whenever devc web may draw over it;
//   - the title bar view (bundled page + preload): the OS's own bar is hidden, so this one draws
//     the title and drags the window; the window's buttons sit over it. The window's title is
//     still set as before, for the taskbar and anything else that reads it;
//   - the overlay menu (bundled page + preload), added last so it draws over every other view,
//     shown only while the Containers pane's right-click menu is open. A trusted view may draw
//     over devc web's, never the reverse: none of the others overlap.
// Why this shape, and what it was measured against: `.plans/devc-desktop-electron.md`.

import { randomBytes } from 'node:crypto';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import {
  app,
  BaseWindow,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  nativeTheme,
  screen,
  session,
  shell,
  WebContentsView,
} from 'electron';
import {
  appearanceNamed,
  type Theme,
  themeColors,
  themeNamed,
  THEMES,
  themeVars,
} from 'devc-web/lib/themes.js';
import {
  childEnv,
  desktopConfig,
  devcArgs,
  type DevcWeb,
  findDevc,
  type Found,
  globalConfigPath,
  livePage,
  loginEnv,
  looked,
  onPath,
  runDevcCommand,
  startDevcWeb,
} from './launch.ts';
import {
  ACTION_LINES,
  actionCard,
  type ActionState,
  appArgs,
  armed,
  AUTOHIDE_GRACE,
  autoHideAt,
  baseName,
  type CdTarget,
  cdTarget,
  cellOf,
  clampDrawer,
  containersPermission,
  debugReason,
  devcMainUrl,
  devcMayNavigate,
  devcOrigin,
  devcPermission,
  devcToken,
  dragColumn,
  dragContainers,
  DRAWER_DEFAULT_SHARE,
  externalUrl,
  FOOTER_HEIGHT,
  fromView,
  gitAt,
  type GitFs,
  HOST_SHORTCUTS,
  HOST_THEMES,
  type HostCommand,
  type HostFolder,
  hostFolder,
  hostMenuEntries,
  hostPermission,
  hostTerminalOptions,
  hostTheme,
  type HostThemeChoice,
  hostThemeOf,
  isShellId,
  type Layout,
  layout,
  MAX_REQUESTS,
  MAX_SHELLS,
  type MenuEntry,
  menuLabel,
  menuRequest,
  openFileRequest,
  type PaneNews,
  paneRequest,
  parseSlotEndLine,
  parseTileOutLine,
  placeMenu,
  pushOutcome,
  pushPlanFrom,
  type Rect,
  REQUEST_KINDS_PARAM,
  requestsAnswer,
  type SavedTileWindow,
  savedTileWindows,
  shellQuote,
  showText,
  SLOT_ID,
  swatchBitmap,
  swatchTone,
  terminalCommand,
  termSize,
  TITLEBAR_HEIGHT,
} from './policy.ts';
import { accountShell, hostShell } from './pty.ts';
import {
  bridgeSupported,
  busyWith as herdrBusyWith,
  closePane,
  controlPane,
  createShell,
  desktopSessionName,
  ensureServer,
  findHerdr,
  HerdrError,
  type HerdrTarget,
  herdrVersion,
  listPanes,
  type PaneControl,
  type PaneInfo,
  readSelection,
} from './herdr.ts';

/**
 * devc's global config folder. Its `config.jsonc`, else its `config.json`, is where
 * `desktopWebArgs` and `desktopDevc` live: {@link globalConfigPath} picks, on every start.
 */
const CONFIG_DIR = join(app.getPath('home'), '.config/devc');
/** The drawer's height and the left column's sizes, remembered across launches. */
const STATE_PATH = join(app.getPath('userData'), 'desktop-state.json');
const IS_MAC = process.platform === 'darwin';
/**
 * The host terminal's toggle, as the drawer's strip names it: Ctrl+` everywhere (VS Code's
 * terminal toggle), and on macOS Cmd+J too (VS Code's panel toggle).
 */
const TOGGLE = IS_MAC ? 'Cmd+J or Ctrl+`' : 'Ctrl+`';
/** The title bar's colour (as in titlebar.css), and its window buttons' outside macOS. */
const TITLEBAR_COLOR = '#161922';
const TITLEBAR_SYMBOL_COLOR = '#d7dae0';
/**
 * The view id that pairs devc web's `/sidebar` and `/main` views and the Containers pane
 * (`#…&view=`): the server relays between them, and between nothing else.
 */
const VIEW = 'devcd';

/** A request as the app shows it: see `actions` in {@link main}. */
/**
 * A request the app shows. `direct`: a terminal request (the page's or the Containers pane's) the
 * app opens without a confirm (its devc web is not live, see `livePage`); it shows nowhere unless
 * its check or open fails.
 */
type Shown = ActionState & {
  changedAt: number;
  where: 'drawer' | 'pane';
  direct?: boolean;
};

interface Status {
  phase: 'starting' | 'failed';
  message: string;
  stderr: string[];
}

let status: Status = { phase: 'starting', message: 'Starting…', stderr: [] };
let current: DevcWeb | null = null;
/** The child a restart is stopping, until it has exited. */
let retiring: Promise<void> | null = null;
let stopping = false;
/** devc web's origin while its page is shown; navigation off it is refused. */
let origin: string | null = null;
/** That devc web's token, for `/desktop/` requests. Never logged. */
let devcWebToken: string | null = null;
/**
 * That devc web's desktop token (`--desktop-channel`, read from its stdout), for
 * `/desktop/requests` and `/desktop/project`, and the Containers pane's `/ws`. Never logged,
 * never in a URL or an environment; the one view it is sent to is the pane, through its preload.
 */
let desktopToken: string | null = null;
/**
 * The `devc` the app last ran, for the host actions' `devc git`, and its command when it is the
 * checkout's (`devc2`): the push cards say so.
 */
let runner: { found: Found; checkout: string | null; live: boolean } | null =
  null;

/** View → Theme: devc web's colors and the app's own (not the host terminals'). */
let uiTheme: Theme = themeNamed(undefined);
/**
 * View → Appearance: Electron's `nativeTheme.themeSource`, which every page sees as
 * `prefers-color-scheme` (devc web picks its mode from that) and the app's own views follow.
 */
let appearance: 'system' | 'light' | 'dark' = appearanceNamed(undefined);
/** View → Host Terminal Color: the theme host terminals are themed with (saved as `hostColor`). */
let hostColor: HostThemeChoice = hostThemeOf(undefined);
/** The drawer's height in px, or `null` while closed; `drawerHeight` survives closing. */
let drawerOpen = false;
let drawerHeight: number | null = null;
/** The left column's width as dragged (`null`: the default), and the Containers pane's. */
let sidebarWidth: number | null = null;
/** Whether the left column (`/sidebar`, the Containers pane) shows: Layout → Sidebar. */
let columnOpen = true;
/**
 * Layout → Auto-Hide Sidebar: the column stays hidden, and shows over `/main` while the pointer is
 * at the window's left edge or over the column.
 */
let sidebarAutoHide = false;
let containersOpen = true;
let containersHeight: number | null = null;
/**
 * The Containers pane's height while its section is folded (down to its heading, as the pane
 * measured it), `null` while open. The pane says which, each time it loads.
 */
let containersFolded: number | null = null;
/** The most a folded pane may ask for: its heading, and the cards above it. */
const FOLDED_MAX = 600;

if (process.env.DEVC_DESKTOP_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration();
}

const debugging = debugReason(
  (s) => app.commandLine.hasSwitch(s),
  process.execArgv,
);

void app.whenReady().then(main);

/** Everything after Electron is ready: the window, its views, devc web and the host terminal. */
async function main(): Promise<void> {
  const win = new BaseWindow({
    title: 'brIDE',
    width: 1400,
    height: 900,
    backgroundColor: '#0d0f14',
    autoHideMenuBar: !IS_MAC,
    titleBarStyle: 'hidden',
    // macOS keeps its traffic lights, centred in the bar; elsewhere the overlay draws the buttons.
    ...(IS_MAC
      ? { trafficLightPosition: { x: 12, y: (TITLEBAR_HEIGHT - 16) / 2 } }
      : {
        titleBarOverlay: {
          color: TITLEBAR_COLOR,
          symbolColor: TITLEBAR_SYMBOL_COLOR,
          height: TITLEBAR_HEIGHT,
        },
      }),
  });

  const titleBarView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'titlebar',
      preload: join(__dirname, 'preload-titlebar.js'),
    },
  });

  const statusView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'status',
      preload: join(__dirname, 'preload-status.js'),
    },
  });
  /**
   * devc web's views: `/main` (`devcView`), `/sidebar` and `/host-status` (`footerView`, across
   * the foot of the window), one session between them.
   */
  const devcPrefs = {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    disableDialogs: true,
    partition: 'persist:devc',
  };
  /**
   * `/main`'s views (`devcView`, each tile window's): devc web's, plus the `/main`-only preload
   * (`window.devcHost`), a host tile's way to its pane. Every call is checked here
   * ({@link fromMain}); `/sidebar` and `/host-status` keep {@link devcPrefs}, with no preload.
   */
  const mainPrefs = {
    ...devcPrefs,
    preload: join(__dirname, 'preload-devc.js'),
  };
  const devcView = new WebContentsView({ webPreferences: mainPrefs });
  const sidebarView = new WebContentsView({ webPreferences: devcPrefs });
  const footerView = new WebContentsView({ webPreferences: devcPrefs });
  const containersView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'persist:containers',
      preload: join(__dirname, 'preload-containers.js'),
    },
  });
  const railView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'rail',
      preload: join(__dirname, 'preload-rail.js'),
    },
  });
  const hostView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'persist:host',
      preload: join(__dirname, 'preload-host.js'),
    },
  });
  const menuView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'menu',
      preload: join(__dirname, 'preload-menu.js'),
    },
  });
  for (
    const v of [
      statusView,
      sidebarView,
      devcView,
      footerView,
      containersView,
      hostView,
    ]
  ) {
    v.setBackgroundColor('#0d0f14');
    win.contentView.addChildView(v);
  }
  // Their pages paint their own background (the window's shows until they load): see-through,
  // they can spread over the window while a dialog is open and leave the rest of it showing. A
  // view's background set again after its page has loaded doesn't reach the page.
  for (const v of [sidebarView, devcView, containersView]) {
    v.setBackgroundColor('#00000000');
  }
  railView.setBackgroundColor('#303a49');
  win.contentView.addChildView(railView);
  titleBarView.setBackgroundColor(TITLEBAR_COLOR);
  win.contentView.addChildView(titleBarView);
  // The dimming under a devc web dialog where its view may not spread (see devc web's dialogs):
  // the dialog backdrop's black at 45%. Painted by a page of its own, script-free: a view with no
  // page draws no background.
  const dimView = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      partition: 'dim',
    },
  });
  dimView.setBackgroundColor('#00000000');
  dimView.setVisible(false);
  win.contentView.addChildView(dimView);
  void dimView.webContents.loadURL(
    'data:text/html,<html style="background:rgb(0 0 0 / 0.45);height:100%25"></html>',
  );
  dimView.webContents.on('will-navigate', (e) => e.preventDefault());
  dimView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Last, so it draws over every other view; transparent, so only its menu's box shows.
  menuView.setBackgroundColor('#00000000');
  menuView.setVisible(false);
  win.contentView.addChildView(menuView);

  const STATUS_URL = pageUrl('status.html');
  const HOST_URL = pageUrl('host.html');
  const TITLEBAR_URL = pageUrl('titlebar.html');
  const RAIL_URL = pageUrl('rail.html');
  const MENU_URL = pageUrl('menu.html');
  const CONTAINERS_URL = new URL(
    `file://${join(__dirname, 'containers', 'containers.html')}`,
  ).href;

  lockDownDevc();
  lockDownBundled(statusView, STATUS_URL);
  lockDownBundled(hostView, HOST_URL, {
    permission: hostPermission,
    external: true,
  });
  lockDownBundled(titleBarView, TITLEBAR_URL);
  lockDownBundled(railView, RAIL_URL);
  lockDownBundled(menuView, MENU_URL);
  // The pane copies (a path, say) and opens links (a pull request) in the system browser.
  lockDownBundled(containersView, CONTAINERS_URL, {
    permission: containersPermission,
    external: true,
  });

  // ---- layout -------------------------------------------------------------------------------

  /** Shows devc web (`true`) or the status view in the top area, and the drawer when open. */
  let showingDevc = false;

  /**
   * Each request the app shows, by id (see host actions below), with when its content last
   * changed and where it shows: the drawer's (devc web's page asked) or the Containers pane's (its
   * own clicks asked).
   */
  const actions = new Map<string, Shown>();
  /** How many requests the drawer shows: a closed drawer peeks while there are any. */
  const drawerActions = () =>
    [...actions.values()].filter((a) => a.where === 'drawer' && !a.direct)
      .length;

  /** The height between the title bar and devc web's host status strip, for a `height` window. */
  const areaOf = (height: number) =>
    height - TITLEBAR_HEIGHT - (showingDevc ? FOOTER_HEIGHT : 0);

  /** The drawer's height while open, before {@link layout} clamps it to the window. */
  function drawerWanted(area: number): number {
    return clampDrawer(drawerHeight ?? area * DRAWER_DEFAULT_SHARE, area);
  }

  /**
   * Whether the Containers pane is on screen: devc web shows, and the user hasn't hidden it or
   * the column.
   */
  const paneShown = () => showingDevc && columnShown() && containersOpen;

  /**
   * The overlay menu while it is open: the Containers pane's menu `seq`, its items, and the point
   * it was asked for, in window coordinates.
   */
  let menuOpen: {
    seq: number;
    items: MenuEntry[];
    at: { x: number; y: number };
  } | null = null;

  /**
   * Whether one of the pane's dialogs is open (Add project, the task dialog, a confirm): the
   * view then covers the window below the title bar, transparent, over every view but the
   * overlay menu. The pane draws its own content where the pane is, and the dialog with its
   * backdrop over the whole window, as devc web's page draws its own.
   */
  let paneDialog = false;

  /** Whether an auto-hide column shows now ({@link sidebarAutoHide}), over `/main`. */
  let peeking = false;
  /** Whether the left column shows: always while auto-hide is off and it is open. */
  const columnShown = () => sidebarAutoHide ? peeking : columnOpen;
  /** Whether the column shows beside `/main` (not auto-hidden): what `/main`'s hash says. */
  const columnPinned = () => columnOpen && !sidebarAutoHide;

  // ---- host tiles: state (the code is under "host tiles" below) ---------------------------------

  /**
   * A host tile: one host shell in a `host` tile of a `/main` page's layout, drawn by that page
   * through `window.devcHost`. See `.plans/devc-desktop-inpage-host-tiles.md`.
   */
  interface Slot {
    /** The slot id devc web's tile names; a new one on Restore Host Tiles. */
    id: string;
    /** Its pane of the app's Herdr session. */
    pane: string;
    /** Its pane exited or was ended: the slot goes once its page lets go of it. */
    ended: boolean;
    /** The `/main` page attached to its pane, or null. */
    wc: Electron.WebContents | null;
    /** When it was last let go (or made), in ms; 0 while attached. */
    detachedAt: number;
  }
  /** By slot id. */
  const slots = new Map<string, Slot>();
  /** Panes moved to the drawer before its page could hear of them: its `info` takes them. */
  const pendingAdopt: string[] = [];
  /**
   * Host tiles' panes by slot id, saved across restarts: a slot line from `/main` for a saved id
   * (its restored layout) reattaches that pane. Only ids the app issued are ever here.
   */
  const savedSlots = new Map<string, string>();
  /** The open tile windows, by main id. */
  const tileWindows = new Map<
    string,
    { win: BaseWindow; view: WebContentsView }
  >();
  /** The tile windows `desktop-state.json` names, until devc web first runs and opens them. */
  let pendingTileWindows: SavedTileWindow[] | null = [];
  /** The drawer's page has asked for its `info`: it hears `host-term:adopt` from now on. */
  let hostPageReady = false;

  /** The rectangles last applied: the overlay menu and the drags measure against them. */
  let laid = layout({
    width: 0,
    height: 0,
    sidebarWidth,
    column: columnOpen,
    containers: null,
    drawer: null,
    peek: false,
    footer: false,
  });

  // ---- devc web's dialogs ------------------------------------------------------------------------
  // `/sidebar` and `/main` are each only as big as their part of the window, so a dialog would be
  // squeezed into it. While one is open the app spreads that view over devc web's part of the
  // window (the column above the Containers pane and `/main` above the drawer, the rail between),
  // see-through, and its page is drawn in its own place by a stylesheet the app inserts. It never
  // covers an app view: the Containers pane, the drawer, the title bar. The page says a dialog
  // opened or closed in a console line (`client.js`), the one thing the app reads from it, and
  // all it can do with it is spread over devc web's own part of the window.

  /**
   * A devc web view with a dialog open, and the keys of the stylesheets the app inserted for it:
   * `spread` places its page in its own part of the spread view (`css` its text), `reveal` shows the dialog once
   * the view has spread.
   */
  const devcDialogs = new Map<
    WebContentsView,
    { spread: string | null; css: string | null; reveal: string | null }
  >();
  /**
   * The stylesheet hiding a devc web page's dialogs until its view has spread, so one never shows
   * squeezed into the view first, by view. Inserted only once the page has said it reports its
   * dialogs (`devc-desktop:dialog ready`), so a page that doesn't still shows them.
   */
  const devcDialogHidden = new Map<WebContentsView, string>();
  const DIALOGS = 'dialog[open],dialog[open]::backdrop,.dialog-backdrop';

  /** devc web's part of the window: above both the Containers pane and the drawer. */
  function devcRegion(l: Layout): Rect {
    const bottom = Math.min(
      l.sidebar === null ? Infinity : l.sidebar.y + l.sidebar.height,
      l.main.y + l.main.height,
    );
    return {
      x: 0,
      y: l.main.y,
      width: l.main.x + l.main.width,
      height: Math.max(0, bottom - l.main.y),
    };
  }

  /**
   * The app's dimming over the rest of the window below devc web's part of it (the Containers
   * pane, the drawer, the status strip) while a devc web dialog shows, so the dialog reads as
   * covering the window as the page's own does.
   */
  function placeDim(): void {
    const shown = [...devcDialogs.values()].some((d) => d.reveal !== null);
    dimView.setVisible(shown);
    if (!shown) return;
    const region = devcRegion(laid);
    const { width, height } = win.getContentBounds();
    const top = region.y + region.height;
    dimView.setBounds({
      x: 0,
      y: top,
      width,
      height: Math.max(0, height - top),
    });
  }
  // A click on the dimming leaves the keys with the dialog.
  dimView.webContents.on('focus', () => {
    const [view] = devcDialogs.keys();
    view?.webContents.focus();
  });

  /** Puts a devc web view at `own`, or with a dialog open across devc web's part of the window. */
  function placeDevc(view: WebContentsView, own: Rect): void {
    const open = devcDialogs.get(view);
    if (open === undefined) {
      view.setBounds(own);
      return;
    }
    const region = devcRegion(laid);
    const wc = view.webContents;
    const zoom = wc.getZoomFactor() || 1;
    const px = (n: number) => `${n / zoom}px`;
    const from = (n: number) => `${(n - 0.5) / zoom}px`;
    const to = (n: number) => `${(n + 0.5) / zoom}px`;
    // Only at the spread view's size: inserted before the view spreads and taken out after it is
    // back, so the page is never drawn at the other size from the view's corner (its terminals
    // would refit, and the page jump, for a frame). A see-through root whose background is not
    // quite none, so the body's background is not painted across the whole view instead, as CSS
    // does for a root without one.
    const css = `@media (min-width:${from(region.width)}) and ` +
      `(max-width:${to(region.width)}) and ` +
      `(min-height:${from(region.height)}) and ` +
      `(max-height:${to(region.height)}){` +
      `html{background:linear-gradient(transparent,transparent)!important}` +
      `body{position:absolute!important;margin:0!important;` +
      `left:${px(own.x - region.x)}!important;top:${
        px(own.y - region.y)
      }!important;` +
      `width:${px(own.width)}!important;height:${px(own.height)}!important}}`;
    if (css === open.css) {
      view.setBounds(region);
      return;
    }
    open.css = css;
    const old = open.spread;
    // The view spreads once the page has the stylesheet for its new size.
    void wc.insertCSS(css).then((key) => {
      if (devcDialogs.get(view) !== open || open.css !== css) {
        void wc.removeInsertedCSS(key);
        return;
      }
      open.spread = key;
      view.setBounds(region);
      // Out once the view has its new size, where the old one no longer applies.
      if (old) {
        setTimeout(() => {
          if (!wc.isDestroyed()) void wc.removeInsertedCSS(old);
        }, 250);
      }
      if (open.reveal !== null) return;
      // Shown once the page has drawn at its new size.
      setTimeout(() => {
        if (devcDialogs.get(view) !== open || open.reveal !== null) return;
        void wc.insertCSS(`${DIALOGS}{visibility:visible!important}`).then(
          (r) => {
            if (devcDialogs.get(view) !== open) {
              void wc.removeInsertedCSS(r);
              return;
            }
            open.reveal = r;
            placeDim();
          },
        ).catch(() => {});
      }, 50);
    }).catch(() => {});
  }

  function devcDialog(view: WebContentsView, open: boolean): void {
    if (open === devcDialogs.has(view)) return;
    if (open) {
      devcDialogs.set(view, { spread: null, css: null, reveal: null });
      hideMenu();
      // Raised over the other devc web view and the rail, then the dimming over what is below
      // them, all under the overlay menu.
      win.contentView.addChildView(view);
      win.contentView.addChildView(dimView);
      win.contentView.addChildView(menuView);
    } else {
      const keys = devcDialogs.get(view)!;
      devcDialogs.delete(view);
      if (keys.reveal) void view.webContents.removeInsertedCSS(keys.reveal);
      // `/main` was raised over a shown auto-hide column.
      if (peeking) raiseColumn();
      relayout();
      // Taken out once the view is back at its own size, where it no longer applies: before, the
      // page would be drawn from the spread view's corner for a frame.
      const spread = keys.spread;
      if (spread) {
        setTimeout(() => {
          if (!view.webContents.isDestroyed()) {
            void view.webContents.removeInsertedCSS(spread);
          }
        }, 250);
      }
      return;
    }
    relayout();
  }

  for (const view of [devcView, sidebarView]) {
    const wc = view.webContents;
    wc.on('console-message', (e) => {
      if (e.frame !== wc.mainFrame) return;
      if (e.message === 'devc-desktop:dialog open') devcDialog(view, true);
      if (e.message === 'devc-desktop:dialog closed') devcDialog(view, false);
      // The pages' corner toggle: `/sidebar`'s hides the column, `/main`'s shows it. Heard only
      // from a focused view: a click on the toggle focuses its view first (the `mouseDown`
      // handler below), so a page asking while the keys are elsewhere (the Containers pane, the
      // drawer) is not the user, and must not move the column or the focus out from under them.
      const toggle = wc.isFocused();
      if (e.message === 'devc-desktop:sidebar hide' && toggle) setColumn(false);
      if (e.message === 'devc-desktop:sidebar show' && toggle) setColumn(true);
      // The pointer on `/main`'s toggle shows an auto-hide column, as the window's left edge does.
      // Not while the pointer is still where the column was hidden from (its own toggle is in
      // the same place): until it has left the toggle.
      if (
        e.message === 'devc-desktop:sidebar peek' && view === devcView &&
        win.isFocused() && peekHeldAt === null && !buttonDown
      ) setPeek(true);
      if (e.message === 'devc-desktop:sidebar peek-end' && view === devcView) {
        peekHeldAt = null;
      }
      // The tile windows' lines come from `/main` only.
      if (view === devcView) tileWindowLine(win, e.message);
      // The trash on a host tile's tab (`/main`) or its sidebar row (`/sidebar`).
      const endId = parseSlotEndLine(e.message);
      if (endId !== null) slotEndAsked(endId);
      if (
        e.message === 'devc-desktop:dialog ready' && !devcDialogHidden.has(view)
      ) {
        void wc.insertCSS(`${DIALOGS}{visibility:hidden!important}`).then(
          (key) => devcDialogHidden.set(view, key),
        ).catch(() => {});
      }
    });
    // A page that navigates (a reload, devc web restarted) has no dialog open, nor the CSS. A
    // change of the hash alone (`loadMainHash`) keeps both.
    wc.on('did-start-navigation', (d) => {
      if (!d.isMainFrame || d.isSameDocument) return;
      devcDialogHidden.delete(view);
      if (devcDialogs.delete(view)) relayout();
    });
  }

  function relayout(): void {
    const { width, height } = win.getContentBounds();
    const area = areaOf(height);
    const l = layout({
      width,
      height,
      sidebarWidth,
      column: columnShown(),
      overlay: sidebarAutoHide,
      containers: !paneShown()
        ? null
        : containersFolded === null
        ? { height: containersHeight }
        : { height: containersHeight, folded: containersFolded },
      drawer: drawerOpen ? drawerWanted(area) : null,
      peek: !drawerOpen && drawerActions() > 0,
      footer: showingDevc,
    });
    laid = l;
    titleBarView.setBounds(l.bar);
    devcView.setVisible(showingDevc);
    sidebarView.setVisible(showingDevc && l.sidebar !== null);
    footerView.setVisible(l.footer !== null);
    if (l.footer !== null) footerView.setBounds(l.footer);
    railView.setVisible(showingDevc && l.rail.width > 0);
    statusView.setVisible(!showingDevc);
    if (showingDevc) {
      placeDevc(devcView, l.main);
      if (l.sidebar !== null) placeDevc(sidebarView, l.sidebar);
      railView.setBounds(l.rail);
    } else {
      // The status page across the window, above the drawer.
      statusView.setBounds({
        x: 0,
        y: l.main.y,
        width,
        height: l.main.height,
      });
    }
    containersView.setVisible(l.containers !== null);
    if (l.containers !== null) placeContainers(l.containers);
    hostView.setVisible(l.host !== null);
    if (l.host !== null) hostView.setBounds(l.host);
    placeDim();
  }
  win.on('resize', () => {
    hideMenu();
    relayout();
  });

  // The window's title is devc web's page title (the active tile's repo, branch and pane title)
  // while it shows, and `brIDE` otherwise: a BaseWindow doesn't follow its views' titles by itself.
  // The title bar view shows the same.
  let devcTitle = 'brIDE';
  function updateTitle(): void {
    const title = showingDevc ? devcTitle : 'brIDE';
    win.setTitle(title);
    titleBarView.webContents.send('titlebar:title', title);
  }
  titleBarView.webContents.on('did-finish-load', updateTitle);
  devcView.webContents.on('page-title-updated', (_e, title) => {
    devcTitle = title || 'brIDE';
    updateTitle();
  });

  async function loadState(): Promise<void> {
    try {
      const s = JSON.parse(await readFile(STATE_PATH, 'utf8'));
      const num = (v: unknown) =>
        typeof v === 'number' && Number.isFinite(v) ? v : null;
      drawerHeight = num(s?.drawerHeight);
      sidebarWidth = num(s?.sidebarWidth);
      if (typeof s?.columnOpen === 'boolean') columnOpen = s.columnOpen;
      if (typeof s?.sidebarAutoHide === 'boolean') {
        sidebarAutoHide = s.sidebarAutoHide;
      }
      containersHeight = num(s?.containersHeight);
      if (typeof s?.containersOpen === 'boolean') {
        containersOpen = s.containersOpen;
      }
      hostColor = hostThemeOf(s?.hostColor);
      uiTheme = themeNamed(s?.uiTheme);
      appearance = appearanceNamed(s?.appearance);
      pendingTileWindows = savedTileWindows(s?.tileWindows);
      const saved = s?.hostSlots;
      if (typeof saved === 'object' && saved !== null) {
        for (const [id, pane] of Object.entries(saved)) {
          if (SLOT_ID.test(id) && isShellId(pane)) savedSlots.set(id, pane);
        }
      }
    } catch { /* first launch */ }
  }

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  function saveState(): void {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void import('node:fs/promises').then((fs) =>
        fs.writeFile(
          STATE_PATH,
          JSON.stringify({
            drawerHeight,
            sidebarWidth,
            columnOpen,
            sidebarAutoHide,
            containersHeight,
            containersOpen,
            hostColor: hostColor.value,
            uiTheme: uiTheme.name,
            appearance,
            hostSlots: Object.fromEntries(savedSlots),
            tileWindows: tileWindowsNow(),
          }),
        )
      ).catch(() => {});
    }, 300);
  }

  // ---- the devc view ----------------------------------------------------------------------------

  /**
   * devc web's views get no way out: no preload (set above), no dialogs, no windows (http(s)
   * goes to the system browser instead), no navigation off its own origin, no webviews, and no
   * permission but copying. Nothing in the main process listens to them, and they never reach
   * the overlay menu.
   */
  function lockDownDevc(): void {
    for (const view of [devcView, sidebarView, footerView]) {
      lockDownDevcView(view);
    }
    const ses = session.fromPartition('persist:devc');
    // The permission's name only: its details carry the page URL, token included.
    ses.setPermissionRequestHandler((_wc, permission, cb) =>
      cb(devcPermission(permission))
    );
    ses.setPermissionCheckHandler((_wc, permission) =>
      devcPermission(permission)
    );
    ses.setDevicePermissionHandler(() => false);
  }

  /** One devc web view's part of {@link lockDownDevc}: also each tile window's, as it is made. */
  function lockDownDevcView(view: WebContentsView): void {
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      const ext = externalUrl(url);
      if (ext !== null) void shell.openExternal(ext);
      return { action: 'deny' };
    });
    const guard = (e: { preventDefault(): void }, url: string) => {
      if (origin === null || !devcMayNavigate(url, origin)) {
        e.preventDefault();
      }
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('will-frame-navigate', (e) => {
      if (e.isMainFrame) guard(e, e.url);
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
  }

  /**
   * A bundled page's view: it stays on its page, opens nothing, and is granted nothing, unless
   * `opts` says: `permission` names what it is granted, and `external` sends its `window.open`
   * of an http(s) URL to the system browser.
   */
  function lockDownBundled(
    view: WebContentsView,
    url: string,
    opts: { permission?: (p: string) => boolean; external?: boolean } = {},
  ): void {
    const wc = view.webContents;
    const allow = opts.permission ?? (() => false);
    wc.setWindowOpenHandler(({ url: to }) => {
      const ext = opts.external ? externalUrl(to) : null;
      if (ext !== null) void shell.openExternal(ext);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, to) => {
      if (to !== url) e.preventDefault();
    });
    wc.on('will-redirect', (e) => e.preventDefault());
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.session.setPermissionRequestHandler((_wc, p, cb) => cb(allow(p)));
    wc.session.setPermissionCheckHandler((_wc, p) => allow(p));
    wc.session.setDevicePermissionHandler(() => false);
  }

  function pageUrl(name: string): string {
    return new URL(`file://${join(__dirname, 'renderer', name)}`).href;
  }

  // ---- devc web, the child ---------------------------------------------------------------------

  function setStatus(next: Status): void {
    status = next;
    console.error(`devc-desktop: ${next.message}`);
    statusView.webContents.send('status:update', status);
  }
  const fail = (message: string, stderr: string[] = []) =>
    setStatus({ phase: 'failed', message, stderr });

  function showStatus(): void {
    showingDevc = false;
    origin = null;
    devcWebToken = null;
    desktopToken = null;
    // Requests belonged to that devc web; a push or start already running carries on.
    for (const [id, a] of actions) {
      if (a.phase !== 'running' && a.phase !== 'done') actions.delete(id);
    }
    actionsChanged();
    devcTitle = 'brIDE';
    hideMenu();
    void containersView.webContents.loadURL('about:blank');
    for (const t of tileWindows.values()) {
      void t.view.webContents.loadURL('about:blank').catch(() => {});
    }
    relayout();
    updateTitle();
  }

  /** devc web's page at `path` (`/main`, `/sidebar`, `/host-status`), with its token and the app's view id. */
  function devcPage(path: string, extra = ''): string | null {
    if (origin === null || devcWebToken === null) return null;
    return `${origin}${path}#token=${devcWebToken}&view=${VIEW}&theme=${uiTheme.name}${extra}`;
  }

  /**
   * `/main`'s address: the app draws the host status strip (`status=external`), and the page the
   * corner toggle that shows a hidden column (`sidebar=hidden`).
   */
  function mainPage(): string | null {
    return devcPage(
      '/main',
      `&status=external&sidebar=${
        columnPinned() ? 'shown' : 'hidden'
      }&windows=1`,
    );
  }

  /**
   * Tells `/main` whether the column shows, by its hash alone, which reloads nothing: the page
   * follows it (`hashchange`).
   */
  function loadMainHash(): void {
    if (origin === null || !showingDevc) return;
    // The page's own address with only `sidebar` changed: it may be `/safe/main`, say.
    const now = devcView.webContents.getURL();
    if (!now.startsWith(`${origin}/`)) return;
    const url = new URL(now);
    const hash = new URLSearchParams(url.hash.slice(1));
    const want = columnPinned() ? 'shown' : 'hidden';
    if (hash.get('sidebar') === want) return;
    hash.set('sidebar', want);
    url.hash = hash.toString();
    void devcView.webContents.loadURL(url.toString()).catch(() => {});
  }

  /**
   * Loads `/sidebar`: with the Containers pane showing, without its own Containers section
   * (`containers=external`), and with it hidden, with it, so the column always has one. Its
   * header has the corner toggle that hides the column (`sidebar=shown`).
   */
  function loadSidebar(): void {
    const url = devcPage(
      '/sidebar',
      `${containersOpen ? '&containers=external' : ''}&sidebar=shown`,
    );
    if (url === null) return;
    // Through a blank page: a load that only changes the hash would not reload it.
    void sidebarView.webContents.loadURL('about:blank').then(
      () => sidebarView.webContents.loadURL(url),
    ).catch(() => {});
  }

  /** Loads the Containers pane, which then asks for devc web's address and the desktop token. */
  function loadContainers(): void {
    hideMenu();
    void containersView.webContents.loadURL(`${CONTAINERS_URL}#view=${VIEW}`);
  }

  /** The global config file in use, and its text (`null`: no file). */
  async function readConfig(): Promise<{ path: string; text: string | null }> {
    const path = await globalConfigPath(CONFIG_DIR);
    try {
      return { path, text: await readFile(path, 'utf8') };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        return { path, text: null };
      }
      throw e;
    }
  }

  /** Starts `devc web`, unless one is running. Every outcome lands in `status`. */
  async function start(): Promise<void> {
    if (current !== null || retiring !== null || stopping) return;
    setStatus({ phase: 'starting', message: 'Looking for devc…', stderr: [] });
    let config;
    let configPath = join(CONFIG_DIR, 'config.json');
    try {
      const read = await readConfig();
      configPath = read.path;
      config = desktopConfig(read.text);
    } catch (e) {
      return fail(`${configPath}: ${e instanceof Error ? e.message : e}`);
    }
    const found = await findDevc({
      env: (k) => process.env[k],
      onPath,
      loginEnv: () => loginEnv(),
    }, config.devc);
    if (found === null) {
      return fail(
        `devc not found. Looked in ${looked(config.devc).join(', ')}.`,
      );
    }
    const args = devcArgs(
      appArgs(process.argv, app.isPackaged),
      config.webArgs,
    );
    runner = {
      found,
      checkout: config.devc.kind === 'devc2' && !process.env.DEVC_DESKTOP_DEVC
        ? found.cmd.join(' ')
        : null,
      live: livePage(args),
    };
    if (current !== null || stopping) return;
    let child: DevcWeb;
    try {
      child = startDevcWeb(found.cmd, args, childEnv(process.env, found.path));
    } catch (e) {
      return fail(
        `cannot run ${found.cmd[0]}: ${e instanceof Error ? e.message : e}`,
      );
    }
    current = child;
    setStatus({
      phase: 'starting',
      message: `Running ${[...found.cmd, ...args].join(' ')}…`,
      stderr: [],
    });
    void child.ready.then((url) => {
      if (current !== child || stopping) return;
      origin = devcOrigin(url);
      devcWebToken = devcToken(url);
      showingDevc = true;
      devcTitle = 'brIDE';
      relayout();
      updateTitle();
      void devcView.webContents.loadURL(mainPage()!);
      void footerView.webContents.loadURL(devcPage('/host-status')!);
      loadTileWindows();
      loadSidebar();
      const at = origin;
      void child.desktop.then((token) => {
        if (current !== child || stopping) return;
        desktopToken = token;
        tileFactsSent = '';
        loadContainers();
        void pollRequests(child, at, token);
      });
    });
    void child.exited.then((code) => {
      if (current !== child) return;
      current = null;
      if (stopping) return;
      fail(`devc web exited (${code})`, child.stderr());
      showStatus();
    });
  }

  /**
   * Stops `devc web` and starts it again, a new token and all, in the same window. The child is
   * dropped from `current` first, so its exit is not reported as a failure, and the next one
   * starts only once it has exited: under `--live` devc's port is fixed. The host terminal is
   * left alone.
   */
  async function restart(): Promise<void> {
    if (retiring !== null || stopping) return;
    const child = current;
    if (child !== null) {
      current = null;
      setStatus({
        phase: 'starting',
        message: 'Restarting devc web…',
        stderr: [],
      });
      showStatus();
      void devcView.webContents.loadURL('about:blank');
      void sidebarView.webContents.loadURL('about:blank');
      void footerView.webContents.loadURL('about:blank');
      retiring = child.stop();
      await retiring;
      retiring = null;
    }
    await start();
  }

  // ---- the host terminal -----------------------------------------------------------------------

  // Panes of the app's own Herdr session (`herdr.ts`): nothing here runs a shell itself, and
  // devc web never connects to this session (`desktopSessionName`). One view at a time controls
  // a pane (`attachments`). See `.plans/archived/host-terminal-herdr.md`.

  const hostShellPath = hostShell(
    process.env,
    process.platform,
    accountShell(),
  );
  const herdrEnv = childEnv(process.env, undefined);
  let herdr: HerdrTarget | null = null;
  /** Why the host terminal is off, as its pages show it, or null. */
  let refusal: string | null = debugging === null
    ? null
    : `The host terminal is off: ${debugging}.`;
  /** Settles once Herdr is found and its server runs, or `refusal` says why not (D2). */
  const herdrReady: Promise<void> = refusal !== null
    ? Promise.resolve()
    : (async () => {
      const path = await findHerdr(hostShellPath, herdrEnv);
      if (path === null) {
        refusal =
          "The host terminal needs Herdr: herdr was not found on your login shell's PATH";
        return;
      }
      const t: HerdrTarget = {
        herdrPath: path,
        session: desktopSessionName(app.getPath('userData')),
        env: herdrEnv,
      };
      if (!(await bridgeSupported(t))) {
        refusal = `The host terminal needs Herdr: ${await herdrVersion(
          t,
        )} has no remote-api-bridge`;
        return;
      }
      try {
        await ensureServer(t, hostShellPath, app.getPath('home'));
      } catch (e) {
        refusal = `The host terminal needs Herdr: ${
          e instanceof Error ? e.message : String(e)
        }`;
        return;
      }
      herdr = t;
      // Saved host tiles whose panes Herdr no longer has: nothing to reattach.
      const panes = await refreshPanes();
      for (const [id, pane] of [...savedSlots]) {
        if (!panes.has(pane)) forgetSlot(id);
      }
      updateRestoreItem();
    })();

  /** Which view controls each pane now, by pane id. */
  const attachments = new Map<
    string,
    { wc: Electron.WebContents; ctl: PaneControl }
  >();
  /** The session's panes as last listed, by id. */
  let paneList = new Map<string, PaneInfo>();

  async function refreshPanes(): Promise<Map<string, PaneInfo>> {
    if (herdr === null) return paneList;
    try {
      paneList = new Map((await listPanes(herdr)).map((p) => [p.pane_id, p]));
    } catch { /* keep the last list */ }
    return paneList;
  }

  // ---- host tiles' tabs ---------------------------------------------------------------------
  // What each host tile's tab shows in devc web: its shell's folder, title and agent status, read
  // from this app's own Herdr session and posted with the desktop token (`POST
  // /desktop/host-tiles`), keyed by slot id. Never the session or a pane id. Only while devc web
  // is not live (`livePage`): a page a container could have written learns nothing of a host
  // shell. See `.plans/archived/devc-web-host-tile-tabs.md`.

  /** How often the host tiles' facts are read again. */
  const TILE_FACTS_MS = 2000;
  /** The body last posted to this devc web, so only a change is sent; `''` before one. */
  let tileFactsSent = '';
  let tileFactsBusy = false;

  async function postTileFacts(): Promise<void> {
    const at = origin;
    const token = desktopToken;
    if (
      tileFactsBusy || runner === null || runner.live || at === null ||
      token === null || herdr === null
    ) return;
    tileFactsBusy = true;
    try {
      const live = [...slots.values()].filter((s) => !s.ended);
      const tiles: Record<string, unknown> = {};
      if (live.length > 0) {
        const panes = await refreshPanes();
        for (const s of live) {
          const p = panes.get(s.pane);
          if (p === undefined) continue;
          tiles[s.id] = {
            cwd: p.cwd,
            foreground_cwd: p.foreground_cwd,
            title: p.title,
            agent: p.agent,
            agent_status: p.agent_status,
          };
        }
      }
      const body = JSON.stringify({ tiles });
      if (body === tileFactsSent) return;
      const res = await fetch(`${at}/desktop/host-tiles`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (res.status === 204 && desktopToken === token) tileFactsSent = body;
    } catch {
      /* the next tick tries again */
    } finally {
      tileFactsBusy = false;
    }
  }
  setInterval(() => void postTileFacts(), TILE_FACTS_MS);

  /** Lets go of a pane: it keeps running in Herdr. */
  function releasePane(id: string): void {
    const a = attachments.get(id);
    if (a === undefined) return;
    attachments.delete(id);
    a.ctl.release();
  }

  /** A new pane in `folder` (the home folder by default): its id. */
  async function newPane(folder?: string): Promise<string> {
    await herdrReady;
    if (refusal !== null || herdr === null) throw new Error(refusal ?? 'off');
    if ((await refreshPanes()).size >= MAX_SHELLS) {
      throw new Error('too many host shells');
    }
    const cwd = folder ?? app.getPath('home');
    const t = herdr;
    // The session's server can be stopped under the app (its Herdr session closed by hand):
    // start it again, once, and retry.
    const id = await createShell(t, cwd).catch(async (e) => {
      if (!(e instanceof HerdrError && e.code === 'no_session')) throw e;
      await ensureServer(t, hostShellPath, app.getPath('home'));
      return await createShell(t, cwd);
    });
    paneList.set(id, {
      pane_id: id,
      cwd,
      foreground_cwd: cwd,
      title: '',
      agent: '',
      agent_status: '',
    });
    return id;
  }

  /** The session's panes no drawer tile and no host tile shows, newest first. */
  async function unshownPanes(): Promise<string[]> {
    await herdrReady;
    if (herdr === null) return [];
    const list = await refreshPanes();
    const shown = new Set([
      ...attachments.keys(),
      ...[...slots.values()].map((s) => s.pane),
    ]);
    return [...list.keys()].filter((id) => !shown.has(id)).reverse();
  }

  /** `user@host`, and the shell's title when Herdr has one: what Close terminal… names. */
  function paneLabel(id: string): string {
    const who = `${userInfo().username}@${hostname().replace(/\.local$/, '')}`;
    const title = paneList.get(id)?.title ?? '';
    return title ? `${who} ${title}` : who;
  }

  /** {@link gitAt}'s files, the first 4 KiB of each: a `.git` or `HEAD` is far less. */
  const gitFs: GitFs = {
    async readFile(path) {
      const f = await open(path, 'r');
      try {
        const buf = Buffer.alloc(4096);
        const { bytesRead } = await f.read(buf, 0, buf.length, 0);
        return buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        await f.close();
      }
    },
  };

  // The panes' folders, titles and agents, and the repo and branch they are in, for links and
  // tab titles, while any is shown. Only the drawer's tabs use the repo: devc web names a host
  // tile's from its own projects.
  setInterval(() => {
    if (attachments.size === 0 || herdr === null) return;
    void refreshPanes().then(async (list) => {
      const byView = new Map<Electron.WebContents, PaneNews[]>();
      for (const [id, a] of attachments) {
        const p = list.get(id);
        if (p === undefined) continue;
        const git = a.wc === hostView.webContents
          ? await gitAt(p.foreground_cwd || p.cwd, gitFs).catch(() => null)
          : null;
        const panes = byView.get(a.wc) ?? [];
        panes.push({
          paneId: id,
          cwd: p.foreground_cwd,
          shellCwd: p.cwd,
          title: p.title,
          agent: p.agent,
          agentStatus: p.agent_status,
          repo: git?.repo ?? '',
          branch: git?.branch ?? '',
        });
        byView.set(a.wc, panes);
      }
      for (const [wc, panes] of byView) {
        if (!wc.isDestroyed()) wc.send('host-term:panes', panes);
      }
    });
  }, 2000);

  let hostLoaded = false;
  /** The drawer was last opened by the user (not a request): an empty one makes a pane. */
  let drawerByUser = false;

  /** Opens or closes the drawer. Only the app menu calls this: no page can. */
  function toggleHost(): void {
    setDrawer(!drawerOpen, true);
  }

  /**
   * Opens or closes the drawer. `focus`: an open drawer takes the focus (the user opened it); a
   * closing one always hands it back. A new host action opens it without (`false`).
   */
  function setDrawer(open: boolean, focus: boolean): void {
    drawerOpen = open;
    drawerByUser = open && focus;
    if (drawerOpen && !hostLoaded) {
      hostLoaded = true;
      void hostView.webContents.loadURL(HOST_URL);
    }
    relayout();
    hostView.webContents.send('host-term:shown', drawerOpen, drawerByUser);
    if (drawerOpen) {
      if (focus) hostView.webContents.focus();
    } else (showingDevc ? devcView : statusView).webContents.focus();
  }

  /**
   * **New File**: the key press `/main` takes for a new draft (Cmd+N, Alt+Shift+N), sent to it
   * whichever view has the focus. `/main` has no way to hear from the app but its keys.
   */
  function newFile(): void {
    if (!showingDevc) return;
    devcView.webContents.focus();
    const modifiers: ('meta' | 'alt' | 'shift')[] = IS_MAC
      ? ['meta']
      : ['alt', 'shift'];
    devcView.webContents.sendInputEvent({
      type: 'keyDown',
      keyCode: 'n',
      modifiers,
    });
    devcView.webContents.sendInputEvent({
      type: 'keyUp',
      keyCode: 'n',
      modifiers,
    });
  }

  /**
   * Shows or hides the left column, `/sidebar` and the Containers pane, leaving `/main` the
   * window, as devc web's own page hides its sidebar: the rail goes too.
   */
  function setColumn(open: boolean): void {
    // Hidden while auto-hiding: a shown column hides. Shown: it stays, and auto-hide is off.
    if (sidebarAutoHide && !open) {
      if (peeking) {
        const cursor = screen.getCursorScreenPoint();
        const content = win.getContentBounds();
        peekHeldAt = { x: cursor.x - content.x, y: cursor.y - content.y };
      }
      setPeek(false);
      return;
    }
    if (open === columnPinned()) return;
    columnOpen = open;
    if (sidebarAutoHide) {
      sidebarAutoHide = false;
      peeking = false;
      stopAutoHideWatch();
    }
    checkColumnItems();
    hideMenu();
    // The keys go to /main rather than to a view that is no longer on screen.
    const focused = [sidebarView, containersView].some((v) =>
      v.webContents.isFocused()
    );
    relayout();
    saveState();
    loadMainHash();
    if (!open && focused && showingDevc) devcView.webContents.focus();
  }

  /** Shows or hides the Containers pane. Hidden, `/sidebar` draws its own Containers section. */
  function toggleContainers(): void {
    containersOpen = !containersOpen;
    hideMenu();
    // Shown into a hidden column, the column shows too (an auto-hide one stays hidden).
    if (containersOpen && !sidebarAutoHide) setColumn(true);
    relayout();
    saveState();
    loadSidebar();
    if (containersOpen && paneShown()) containersView.webContents.focus();
  }

  /** Layout → Sidebar and Layout → Auto-Hide Sidebar, checked as the column is now. */
  function checkColumnItems(): void {
    const menu = Menu.getApplicationMenu();
    const pinned = menu?.getMenuItemById('sidebar');
    if (pinned) pinned.checked = columnPinned();
    const auto = menu?.getMenuItemById('sidebar-auto-hide');
    if (auto) auto.checked = sidebarAutoHide;
  }

  // ---- auto-hide sidebar ---------------------------------------------------------------------------
  // While Layout → Auto-Hide Sidebar is on, `/main` keeps the window's full width and the column is
  // hidden. The pointer at the window's left edge, or on `/main`'s corner toggle (the page says
  // so: `devc-desktop:sidebar peek`), shows the column (and its rail) over `/main`;
  // it hides again once the pointer has been off it for AUTOHIDE_GRACE. The views report no
  // pointer leaving them, nor the pointer outside the window, so the app polls the cursor while
  // the window is focused. A dialog or overlay menu open from the column, or a rail or pane
  // drag under way, keeps it shown.

  const AUTOHIDE_POLL = 50;
  let autoHideTimer: ReturnType<typeof setInterval> | null = null;
  /** When the pointer was last on the shown column, or a drag in it last moved, in ms. */
  let autoHideKeptAt = 0;
  /**
   * Where the pointer was when the column was hidden from under it (its toggle, Cmd+B): `/main`'s
   * toggle, in the same place, doesn't show it again until the pointer has left it (the page's
   * `peek-end`, or the pointer {@link PEEK_HOLD_MOVE} away, in case `/main` never saw it there).
   */
  let peekHeldAt: { x: number; y: number } | null = null;
  const PEEK_HOLD_MOVE = 40;
  /**
   * Whether a mouse button is down in one of the window's views ({@link watchPresses}): a text
   * selection dragged toward the window's left edge, or onto `/main`'s toggle, shows no column.
   */
  let buttonDown = false;
  /** The pointer reached the left edge with a button down: no column until it has left the edge. */
  let edgeHeld = false;

  /** Layout → Auto-Hide Sidebar. */
  function setAutoHide(on: boolean): void {
    if (on === sidebarAutoHide) return;
    sidebarAutoHide = on;
    peeking = false;
    // Off: the column shows beside `/main` again.
    if (!on) columnOpen = true;
    const focused = [sidebarView, containersView].some((v) =>
      v.webContents.isFocused()
    );
    checkColumnItems();
    hideMenu();
    relayout();
    saveState();
    loadMainHash();
    if (on) {
      if (win.isFocused()) startAutoHideWatch();
      if (focused && showingDevc) devcView.webContents.focus();
    } else {
      stopAutoHideWatch();
    }
  }

  /** Shows or hides an auto-hide column over `/main`. */
  function setPeek(show: boolean): void {
    if (!sidebarAutoHide || show === peeking) return;
    // Never over a dialog of `/main`'s.
    if (show && (!showingDevc || devcDialogs.has(devcView))) return;
    const focused = !show &&
      [sidebarView, containersView].some((v) => v.webContents.isFocused());
    peeking = show;
    hideMenu();
    if (show) {
      autoHideKeptAt = Date.now();
      raiseColumn();
    }
    relayout();
    if (focused && showingDevc) devcView.webContents.focus();
  }

  /** Raises the column over `/main` and the drawer, under the dimming and the overlay menu. */
  function raiseColumn(): void {
    for (
      const v of [sidebarView, containersView, railView, dimView, menuView]
    ) {
      win.contentView.addChildView(v);
    }
  }

  /** Whether something in the column must keep it shown, wherever the pointer is. */
  const columnBusy = () =>
    devcDialogs.has(sidebarView) || paneDialog || menuOpen !== null;

  function autoHideTick(): void {
    if (!sidebarAutoHide || !showingDevc || !win.isFocused()) return;
    const cursor = screen.getCursorScreenPoint();
    const content = win.getContentBounds();
    const p = { x: cursor.x - content.x, y: cursor.y - content.y };
    if (
      peekHeldAt !== null &&
      Math.hypot(p.x - peekHeldAt.x, p.y - peekHeldAt.y) > PEEK_HOLD_MOVE
    ) peekHeldAt = null;
    const at = autoHideAt(p, laid);
    if (at !== 'peek') edgeHeld = false;
    else if (buttonDown) edgeHeld = true;
    const now = Date.now();
    if (at === 'peek' || at === 'keep' || columnBusy()) {
      autoHideKeptAt = now;
      if (at === 'peek' && !edgeHeld) setPeek(true);
      return;
    }
    if (peeking && now - autoHideKeptAt >= AUTOHIDE_GRACE) setPeek(false);
  }

  function startAutoHideWatch(): void {
    if (autoHideTimer !== null || !sidebarAutoHide) return;
    autoHideTimer = setInterval(autoHideTick, AUTOHIDE_POLL);
  }

  function stopAutoHideWatch(): void {
    if (autoHideTimer === null) return;
    clearInterval(autoHideTimer);
    autoHideTimer = null;
  }

  win.on('focus', startAutoHideWatch);
  win.on('blur', () => {
    buttonDown = false;
    stopAutoHideWatch();
    // The pointer is wherever the other window is: the column hides, unless it is busy.
    if (!columnBusy()) setPeek(false);
  });
  win.on('closed', stopAutoHideWatch);

  /** Every host-terminal message must come from the host page itself. */
  const fromHost = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    fromView(
      e,
      {
        webContents: hostView.webContents,
        mainFrame: hostView.webContents.mainFrame,
      },
      HOST_URL,
    );

  /**
   * Whether the sender may use shell `id`: the drawer's page any but a host tile's, a `/main`
   * page a live host tile's alone.
   */
  function mayUse(
    e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
    id: unknown,
  ): id is string {
    if (!isShellId(id)) return false;
    if (fromMain(e)) {
      const slot = slotOfPane(id);
      return slot !== undefined && !slot.ended;
    }
    return fromHost(e) && slotOfPane(id) === undefined;
  }

  ipcMain.handle('host-term:create', async (e) => {
    if (!fromHost(e)) throw new Error('refused');
    return await newPane();
  });
  ipcMain.handle('host-term:unshown', async (e) => {
    if (!fromHost(e)) throw new Error('refused');
    return await unshownPanes();
  });
  ipcMain.handle(
    'host-term:attach',
    async (e, id: unknown, cols: unknown, rows: unknown) => {
      if (!mayUse(e, id)) throw new Error('refused');
      await herdrReady;
      const t = herdr;
      if (t === null) throw new Error(refusal ?? 'off');
      const info = paneList.get(id) ?? (await refreshPanes()).get(id);
      if (info === undefined) throw new Error('pane gone');
      const wc = e.sender;
      // One view controls a pane: a takeover replaces the last one.
      releasePane(id);
      const ctl: PaneControl = controlPane(
        t,
        id,
        termSize(cols, 80),
        termSize(rows, 24),
        {
          frame: (f) => {
            if (!wc.isDestroyed()) wc.send('host-term:frame', id, f);
          },
          closed: (reason) => {
            if (attachments.get(id)?.ctl !== ctl) return;
            attachments.delete(id);
            if (!wc.isDestroyed()) wc.send('host-term:closed', id, reason);
            const slot = slotOfPane(id);
            if (slot !== undefined && slot.wc === wc) slotEnded(slot);
          },
        },
      );
      attachments.set(id, { wc, ctl });
      // A host tile's page: the slot is shown there now (a takeover replaces the last page).
      const slot = slotOfPane(id);
      if (slot !== undefined && fromMain(e)) {
        slot.wc = wc;
        slot.detachedAt = 0;
        updateRestoreItem();
      }
      return { paneId: id, cwd: info.foreground_cwd };
    },
  );
  ipcMain.on('host-term:pane-command', (e, id: unknown, cmd: unknown) => {
    if (!mayUse(e, id)) return;
    const a = attachments.get(id);
    if (a === undefined || a.wc !== e.sender) return;
    const c = terminalCommand(cmd);
    if (c !== null) a.ctl.send(c);
  });
  ipcMain.handle(
    'host-term:read-selection',
    async (e, id: unknown, anchor: unknown, cursor: unknown) => {
      const a = cellOf(anchor);
      const c = cellOf(cursor);
      if (!mayUse(e, id) || herdr === null || a === null || c === null) {
        throw new Error('refused');
      }
      return await readSelection(herdr, id, a, c);
    },
  );
  ipcMain.on('host-term:release', (e, id: unknown) => {
    if (!isShellId(id)) return;
    if (attachments.get(id)?.wc === e.sender) releasePane(id);
    // A host tile's page lets go of its slot, its pane still running or over (no attachment then).
    const slot = slotOfPane(id);
    if (slot !== undefined && slot.wc === e.sender) slotDetached(slot);
  });
  // The drawer tab's trash button: the app asks first (the pages are granted no dialogs).
  ipcMain.on('host-term:end', (e, id: unknown) => {
    if (mayUse(e, id)) void closeTerminal(id);
  });
  ipcMain.on('host-term:open-file', (e, file: unknown) => {
    const main = fromMain(e);
    if (!fromHost(e) && !main) return;
    const f = openFileRequest(file);
    if (f === null) return;
    // A host tile's file opens in its own page's layout; the drawer's in the primary's.
    setHashOf(main ? e.sender : null, {
      'open-host-file': f.path,
      ...(f.line !== undefined ? { 'open-line': String(f.line) } : {}),
      ...(f.column !== undefined ? { 'open-column': String(f.column) } : {}),
    });
  });

  /**
   * **Close terminal…**: asks, in devc web's words, then ends the pane in Herdr; its tile goes
   * (a host tile's in devc web too). See `.plans/archived/host-terminal-herdr.md` (D6).
   */
  async function closeTerminal(id: string): Promise<void> {
    if (herdr === null) return;
    const ok = await confirmClose(
      `Close terminal "${paneLabel(id)}"? Its process ends.`,
      'Close terminal',
    );
    if (ok) await endPane(id);
  }

  /** A close confirm is showing: another ask (a page's, say) is dropped until it is answered. */
  let closeAsking = false;

  /** The app's own confirm for ending terminals; Cancel is the default. */
  async function confirmClose(
    message: string,
    button: string,
  ): Promise<boolean> {
    if (closeAsking) return false;
    closeAsking = true;
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message,
        buttons: [button, 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      return response === 0;
    } finally {
      closeAsking = false;
    }
  }

  /** Ends a pane in Herdr, and takes its tile away, the drawer's or its host tile. */
  async function endPane(id: string): Promise<void> {
    const t = herdr;
    if (t === null) return;
    releasePane(id);
    try {
      await closePane(t, id);
    } catch { /* gone already */ }
    paneList.delete(id);
    const slot = slotOfPane(id);
    if (slot !== undefined) {
      askToClose(slot);
      dropSlot(slot);
    } else hostView.webContents.send('host-term:remove', id);
  }

  /** **Close all terminals…** (the drawer's right-click menu): asks once, then ends each. */
  async function closeAllTerminals(): Promise<void> {
    if (herdr === null) return;
    const ids = [...attachments].filter(([, a]) =>
      a.wc === hostView.webContents
    ).map(([id]) => id);
    if (ids.length === 0) {
      shell.beep();
      return;
    }
    const ok = await confirmClose(
      ids.length === 1
        ? `Close the terminal "${
          paneLabel(ids[0])
        }" in the bottom panel? Its process ends.`
        : `Close all ${ids.length} terminals in the bottom panel? Their processes end.`,
      ids.length === 1 ? 'Close terminal' : 'Close all',
    );
    if (!ok) return;
    // Only those still in the drawer: one may have moved while the confirm showed.
    for (const id of ids) {
      if (attachments.get(id)?.wc === hostView.webContents) await endPane(id);
    }
  }

  /**
   * A devc web page's trash button on a host tile (`devc-desktop:slot-end <id>`): a live shell is
   * ended only once the user confirms here, as **Close terminal…**; one already over just closes.
   * An id the app did not issue, or retired, is nothing.
   */
  function slotEndAsked(id: string): void {
    const slot = slots.get(id);
    if (slot === undefined) return;
    if (slot.ended) closeSlot(slot);
    else void closeTerminal(slot.pane);
  }

  // The page's last tile closed: the drawer goes with it, and opening it again starts a new one.
  ipcMain.on('host-term:hide', (e) => {
    if (fromHost(e) && drawerOpen) toggleHost();
  });
  ipcMain.on('host-term:drag', (e, dy: unknown) => {
    if (
      !fromHost(e) || !drawerOpen || typeof dy !== 'number' ||
      !Number.isFinite(dy)
    ) return;
    const area = areaOf(win.getContentBounds().height);
    drawerHeight = clampDrawer(
      (drawerHeight ?? area * DRAWER_DEFAULT_SHARE) - dy,
      area,
    );
    relayout();
    saveState();
  });
  // Whether a multi-line paste is shown before it goes in: while devc web runs `--live` (or the
  // app has not run it yet), when the page writing the clipboard is code agents can edit.
  ipcMain.handle('host-term:paste-guard', (e) => {
    if (!fromHost(e) && !fromMain(e)) throw new Error('refused');
    return runner === null || runner.live;
  });
  /** Who the host shells run as, why they are off, and their colors: each host page's header. */
  const hostWho = () => ({
    user: userInfo().username,
    host: hostname().replace(/\.local$/, ''),
    refused: refusal,
    color: hostTerminalOptions(hostThemeNow(), uiMode()),
  });
  ipcMain.handle('host-term:info', async (e) => {
    await herdrReady;
    const who = hostWho();
    if (!fromHost(e)) throw new Error('refused');
    hostPageReady = true;
    return {
      ...who,
      toggle: TOGGLE,
      open: drawerOpen,
      byUser: drawerByUser,
      adopt: pendingAdopt.splice(0),
    };
  });

  // The right-click item: `cd` to the host folder behind devc web's active terminal pane. The
  // folder comes from devc web's server, never from its page directly, and is checked by
  // `cdTarget` before it is shown, and again before it is typed.

  /**
   * The checked folders: the pane's (or the reason there is none, as the item's label says it),
   * and its container's primary repo, `null` when devc web names none or it fails the checks.
   */
  async function activeCd(id: string): Promise<
    { pane: CdTarget; primary: CdTarget | null }
  > {
    const none = (label: string) => ({
      pane: { ok: false as const, label },
      primary: null,
    });
    if (origin === null || devcWebToken === null) {
      return none("devc web isn't running");
    }
    if (!attachments.has(id)) {
      return none("The host shell isn't running");
    }
    let answer: unknown;
    try {
      // Node's fetch, not Electron's `net`: Chromium's stack may add an Origin, which the
      // server refuses on `/desktop/`.
      const res = await fetch(`${origin}/desktop/active-folder`, {
        headers: { Authorization: `Bearer ${devcWebToken}` },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status !== 200) throw new Error(String(res.status));
      answer = await res.json();
    } catch {
      return none('devc web gave no folder');
    }
    const fs = { realpath, stat };
    const p = (answer as { primary?: { folder?: unknown; mount?: unknown } })
      ?.primary;
    const primary = typeof p === 'object' && p !== null
      ? await cdTarget({ ok: true, folder: p.folder, mount: p.mount }, fs)
      : null;
    return {
      pane: await cdTarget(answer, fs),
      primary: primary?.ok ? primary : null,
    };
  }

  /** Whether the pane's shell is at its prompt (null); otherwise the busy program's name. */
  async function busyWith(id: string): Promise<string | null> {
    return herdr === null ? null : await herdrBusyWith(herdr, id);
  }

  /** A shell's `cd` items: the active pane's folder, and its container's primary one. */
  async function cdItems(id: string): Promise<MenuItemConstructorOptions[]> {
    const { pane, primary } = await activeCd(id);
    const busy = await busyWith(id);
    const busySuffix = busy !== null ? ` (busy: ${busy})` : '';
    const item = (
      which: 'pane' | 'primary',
      target: CdTarget,
      suffix: string,
    ): MenuItemConstructorOptions => {
      if (!target.ok) return { label: target.label, enabled: false };
      const label = menuLabel(
        target,
        app.getPath('home'),
        process.platform,
        suffix + busySuffix,
      );
      return label === null
        ? { label: "The folder's name is too long to show", enabled: false }
        : {
          label,
          enabled: busy === null,
          click: () => void cdTo(id, which, target.path),
        };
    };
    const items = [item('pane', pane, '')];
    // The primary repo, unless the pane's item already goes there.
    if (primary?.ok && !(pane.ok && pane.path === primary.path)) {
      items.push(item('primary', primary, ' (primary)'));
    }
    return items;
  }

  let menuPending = false;
  ipcMain.on('host-term:context-menu', (e, id: unknown) => {
    if (menuPending || !isShellId(id)) return;
    let slot: Slot | null = null;
    if (fromMain(e)) {
      slot = slotOfPane(id) ?? null;
      if (slot === null) return;
    } else if (!fromHost(e) || !drawerOpen || slotOfPane(id) !== undefined) {
      return;
    }
    menuPending = true;
    void hostMenu(slot, id, windowOf(e.sender)).finally(() =>
      menuPending = false
    );
  });

  /**
   * A host terminal's right-click menu, the drawer's or a host tile's (`hostMenuEntries`): splits,
   * the `cd` items, the move, **Close** (lets go of the pane) and **Close terminal…** (ends it).
   */
  async function hostMenu(
    slot: Slot | null,
    id: string,
    at: BaseWindow,
  ): Promise<void> {
    const cd = slot?.ended ? [] : await cdItems(id);
    const keys = (name: HostCommand): MenuItemConstructorOptions => ({
      accelerator: HOST_SHORTCUTS[name][IS_MAC ? 'mac' : 'other'],
      registerAccelerator: false,
    });
    /** A split or a new tab: the drawer's page makes it, or a new host tile beside this one. */
    const run = (name: Exclude<HostCommand, 'close'>) => {
      if (slot !== null) {
        slotCommand(slot, name, slot.wc);
        return;
      }
      hostView.webContents.focus();
      hostView.webContents.send('host-term:command', name, id);
    };
    const items: MenuItemConstructorOptions[] = [];
    for (const entry of hostMenuEntries(slot === null ? 'drawer' : 'slot')) {
      switch (entry) {
        case 'split-right':
          items.push({
            label: 'Split vertically',
            ...keys('split-right'),
            click: () => run('split-right'),
          });
          break;
        case 'split-below':
          items.push({
            label: 'Split horizontally',
            ...keys('split-below'),
            click: () => run('split-below'),
          });
          break;
        case 'new-tab':
          items.push({
            label: 'New terminal in this stack',
            ...keys('new-tab'),
            click: () => run('new-tab'),
          });
          break;
        case 'separator':
          items.push({ type: 'separator' });
          break;
        case 'cd':
          items.push(...cd);
          break;
        case 'move':
          items.push(
            slot === null
              ? {
                label: 'Move to Main Area',
                enabled: showingDevc && refusal === null && attachments.has(id),
                click: () => void moveToMain(id),
              }
              : {
                label: 'Move to Bottom Panel',
                enabled: !slot.ended && refusal === null,
                click: () => moveToDrawer(slot),
              },
          );
          break;
        case 'close':
          items.push(
            slot === null
              ? {
                label: 'Close',
                ...keys('close'),
                click: () => {
                  hostView.webContents.focus();
                  hostView.webContents.send('host-term:command', 'close', id);
                },
              }
              : { label: 'Close', click: () => closeSlot(slot) },
          );
          break;
        case 'close-terminal':
          items.push({
            label: 'Close terminal…',
            enabled: !slot?.ended,
            click: () => void closeTerminal(id),
          });
          break;
        case 'close-all':
          items.push({
            label: 'Close all terminals…',
            click: () => void closeAllTerminals(),
          });
          break;
      }
    }
    // No separator first, last or twice in a row (no `cd` items, say).
    const trimmed = items.filter((it, i) =>
      it.type !== 'separator' ||
      (i > 0 && i < items.length - 1 && items[i - 1].type !== 'separator')
    );
    Menu.buildFromTemplate(trimmed).popup({ window: at });
  }

  /** Checks again, and types the `cd` only if it still names the folder the item showed. */
  async function cdTo(
    id: string,
    which: 'pane' | 'primary',
    shown: string,
  ): Promise<void> {
    const target = (await activeCd(id))[which];
    if (!target?.ok || target.path !== shown || (await busyWith(id)) !== null) {
      shell.beep();
      return;
    }
    // Ctrl+E, Ctrl+U: whatever was typed on the prompt goes first.
    attachments.get(id)?.ctl.send({
      type: 'terminal.input',
      bytes: Buffer.from(`\x05\x15cd ${shellQuote(target.path)}\r`).toString(
        'base64',
      ),
    });
    (slotOfPane(id)?.wc ?? hostView.webContents).focus();
  }

  // ---- host tiles --------------------------------------------------------------------------------
  // Host shells in a `/main` page's own layout: the app menu's New Host Tile issues a slot id and
  // asks `/main` (its hash) for a `host` tile, which the page draws itself through its preload
  // (`window.devcHost`): it asks for its slot's pane (`host-term:slot-info`) and attaches it. The
  // page cannot make a slot, end its shell or reach any pane but a live host tile's; every call is
  // checked here ({@link fromMain}, {@link mayUse}), and host shell I/O never goes through devc
  // web's server. See `.plans/devc-desktop-inpage-host-tiles.md`.

  function slotOfPane(paneId: string): Slot | undefined {
    for (const slot of slots.values()) if (slot.pane === paneId) return slot;
    return undefined;
  }

  /** The `/main` views: the primary's and each tile window's. */
  function mainViews(): WebContentsView[] {
    return [devcView, ...[...tileWindows.values()].map((t) => t.view)];
  }

  /**
   * Whether `e` comes from a `/main` page: sent by a `/main` view's own webContents, from its main
   * frame, at devc web's `/main` (or `/safe/main`) on its current origin, read now.
   */
  function fromMain(
    e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
  ): boolean {
    if (origin === null) return false;
    const wc = e.sender;
    if (!mainViews().some((v) => v.webContents === wc)) return false;
    const frame = e.senderFrame;
    return frame !== null && frame === wc.mainFrame &&
      devcMainUrl(frame.url, origin);
  }

  /** The window that shows `wc`'s view: a tile window's, else the primary. */
  function windowOf(wc: Electron.WebContents): BaseWindow {
    for (const t of tileWindows.values()) {
      if (t.view.webContents === wc) return t.win;
    }
    return win;
  }

  /**
   * Sets `params` in the hash of the `/main` view whose webContents is `wc`: the primary's by
   * {@link setMainHash} (also with `wc` null or not a `/main` view's), a tile window's by
   * {@link setViewHash}.
   */
  function setHashOf(
    wc: Electron.WebContents | null,
    params: Record<string, string>,
  ): void {
    for (const t of tileWindows.values()) {
      if (wc !== null && t.view.webContents === wc) {
        setViewHash(t.view, params);
        return;
      }
    }
    setMainHash(params);
  }

  // A host tile's page asks for its slot's pane. A slot `/main` restored from its saved layout is
  // made here, if the app saved that id and no slot has its pane yet.
  ipcMain.handle('host-term:slot-info', async (e, id: unknown) => {
    if (!fromMain(e)) throw new Error('refused');
    await herdrReady;
    const who = hostWho();
    if (typeof id !== 'string' || !SLOT_ID.test(id)) {
      return { ...who, pane: null };
    }
    let slot = slots.get(id);
    const saved = savedSlots.get(id);
    if (
      slot === undefined && saved !== undefined && refusal === null &&
      slotOfPane(saved) === undefined
    ) {
      slot = makeSlot(id, saved);
    }
    return {
      ...who,
      pane: slot === undefined || slot.ended ? null : slot.pane,
    };
  });

  /** A slot's page let go of it: lost after 2 s with none, and gone if its pane is over. */
  function slotDetached(slot: Slot): void {
    slot.wc = null;
    slot.detachedAt = Date.now();
    if (slot.ended) dropSlot(slot);
    else updateRestoreItem();
  }

  /**
   * `/main` view `wc` is loading a new document or is gone: its panes are let go, and its slots
   * are no longer shown there.
   */
  function mainPageGone(wc: Electron.WebContents): void {
    for (const [id, a] of [...attachments]) {
      if (a.wc === wc) releasePane(id);
    }
    for (const slot of [...slots.values()]) {
      if (slot.wc === wc) slotDetached(slot);
    }
  }

  /** Watches `/main` view `view` for {@link mainPageGone}. */
  function watchMainPage(view: WebContentsView): void {
    const wc = view.webContents;
    wc.on('did-start-navigation', (d) => {
      if (d.isMainFrame && !d.isSameDocument) mainPageGone(wc);
    });
    wc.on('destroyed', () => mainPageGone(wc));
  }
  watchMainPage(devcView);

  /**
   * Asks a `/main` page for a `host` tile for slot `id`, by its hash alone (nothing reloads):
   * beside the host tile of slot `place.at`, when given and still in the layout. `wc` names the
   * page (the primary by default).
   */
  function askForTile(
    id: string,
    place?: { at: string; where: 'right' | 'below' | 'stack' },
    wc: Electron.WebContents | null = null,
  ): void {
    setHashOf(wc, {
      'host-slot': id,
      ...(place ? { 'host-at': place.at, 'host-where': place.where } : {}),
    });
  }

  /** Asks the page that shows `slot` (the primary when none) to close its host tile. */
  function askToClose(slot: Slot): void {
    setHashOf(slot.wc, { 'host-gone': slot.id });
  }

  /**
   * `/main`'s hash with these host-tile (or orchestrator) parameters and no others, nothing else
   * changed.
   */
  function setMainHash(params: Record<string, string>): void {
    if (origin === null || !showingDevc) return;
    const now = devcView.webContents.getURL();
    if (!now.startsWith(`${origin}/`)) return;
    const url = new URL(now);
    const hash = new URLSearchParams(url.hash.slice(1));
    for (
      const k of [
        'host-slot',
        'host-at',
        'host-where',
        'host-gone',
        'open-host-file',
        'open-line',
        'open-column',
        'orchestrator',
        'open-tile',
        'open-tile-at',
      ]
    ) {
      hash.delete(k);
    }
    for (const [k, v] of Object.entries(params)) hash.set(k, v);
    url.hash = hash.toString();
    void devcView.webContents.loadURL(url.toString()).catch(() => {});
  }

  // ---- tile windows ------------------------------------------------------------------------------
  // A tile moved out of `/main` (its **Move to New Window**, or its tab let go outside the window)
  // opens in a window of its own: a `/main` alone with its own main id (`#…&main=`), the sidebar
  // staying in this window. See `.plans/devc-desktop-tile-windows.md`.

  /** The size a new tile window opens at. */
  const TILE_WINDOW_SIZE = { width: 1000, height: 700 };

  /** `bounds` moved (not resized) to lie in the work area of the display nearest its corner. */
  function onScreen(bounds: Rect): Rect {
    const area = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y })
      .workArea;
    const width = Math.min(bounds.width, area.width);
    const height = Math.min(bounds.height, area.height);
    return {
      x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
      width,
      height,
    };
  }

  /**
   * A tile window's `/main` address, at the primary's path prefix (`/safe` while it is on
   * `/safe/main`): no status strip, no corner toggle, its main id, and the tile it opens with.
   */
  function tileWindowPage(id: string, payload?: string): string | null {
    let prefix = '';
    try {
      const path = new URL(devcView.webContents.getURL()).pathname;
      if (path.endsWith('/main')) prefix = path.slice(0, -'/main'.length);
    } catch { /* not loaded: no prefix */ }
    return devcPage(
      `${prefix}/main`,
      `&status=external&windows=1&main=${id}${
        payload === undefined ? '' : `&open-tile=${encodeURIComponent(payload)}`
      }`,
    );
  }

  /** What `desktop-state.json` keeps: the open tile windows, or the saved ones not yet restored. */
  function tileWindowsNow(): SavedTileWindow[] {
    if (pendingTileWindows !== null) return pendingTileWindows;
    return [...tileWindows].map(([id, t]) => ({ id, ...t.win.getBounds() }));
  }

  /**
   * Opens tile window `id` at `bounds` (kept on screen), loading its page now when devc web runs;
   * `payload` is the tile it opens with.
   */
  function openTileWindow(id: string, bounds: Rect, payload?: string): void {
    const c = themeColors(uiTheme, uiMode());
    const tw = new BaseWindow({
      title: 'brIDE',
      ...onScreen(bounds),
      backgroundColor: c.bg,
      autoHideMenuBar: !IS_MAC,
    });
    const view = new WebContentsView({ webPreferences: mainPrefs });
    view.setBackgroundColor(c.bg);
    tw.contentView.addChildView(view);
    const fit = () => {
      const { width, height } = tw.getContentBounds();
      view.setBounds({ x: 0, y: 0, width, height });
    };
    fit();
    tw.on('resize', fit);
    // The keys go to the page with the window, so its `focus` (its `view_focus`) follows.
    tw.on('focus', () => {
      focused(tw);
      view.webContents.focus();
    });
    tw.on('resized', saveState);
    tw.on('moved', saveState);
    lockDownDevcView(view);
    tileWindows.set(id, { win: tw, view });
    watchMainPage(view);
    const wc = view.webContents;
    wc.on('console-message', (e) => {
      if (e.frame === wc.mainFrame) tileWindowLine(tw, e.message, id);
    });
    // Closed: the page is asked first (`beforeunload`), so unsaved edits are not lost unasked.
    let closing = false;
    tw.on('close', (e) => {
      if (closing || wc.isDestroyed()) return;
      e.preventDefault();
      wc.close({ waitForBeforeUnload: true });
    });
    wc.on('will-prevent-unload', (e) => {
      const answer = dialog.showMessageBoxSync(tw, {
        type: 'warning',
        message: 'This window has unsaved edits.',
        buttons: ['Discard and Close', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      if (answer === 0) e.preventDefault();
    });
    wc.on('destroyed', () => {
      closing = true;
      if (tileWindows.get(id)?.view === view) tileWindows.delete(id);
      const order = focusOrder.indexOf(tw);
      if (order >= 0) focusOrder.splice(order, 1);
      if (!tw.isDestroyed()) tw.destroy();
      if (stopping) return;
      saveState();
      // Its layout goes with it: removed through the primary, the same origin and storage.
      if (showingDevc && !devcView.webContents.isDestroyed()) {
        void devcView.webContents.executeJavaScript(
          `localStorage.removeItem(${
            JSON.stringify(`devc-web-layout-v2:${id}`)
          })`,
        ).catch(() => {});
      }
    });
    const url = showingDevc ? tileWindowPage(id, payload) : null;
    void wc.loadURL(url ?? 'about:blank').catch(() => {});
    saveState();
  }

  /**
   * devc web is (again) running: each tile window loads its page anew, and the saved ones open
   * the first time.
   */
  function loadTileWindows(): void {
    for (const [id, t] of tileWindows) {
      const url = tileWindowPage(id);
      if (url !== null) void t.view.webContents.loadURL(url).catch(() => {});
    }
    const pending = pendingTileWindows;
    pendingTileWindows = null;
    for (const saved of pending ?? []) {
      if (tileWindows.has(saved.id)) continue;
      const { id, ...bounds } = saved;
      openTileWindow(id, bounds);
    }
  }

  /** Sets `params` in a devc web view's hash: a hash-only load, which nothing reloads. */
  function setViewHash(view: WebContentsView, params: Record<string, string>) {
    if (origin === null || !showingDevc) return;
    const now = view.webContents.getURL();
    if (!now.startsWith(`${origin}/`)) return;
    const url = new URL(now);
    const hash = new URLSearchParams(url.hash.slice(1));
    for (const [k, v] of Object.entries(params)) hash.set(k, v);
    url.hash = hash.toString();
    void view.webContents.loadURL(url.toString()).catch(() => {});
  }

  /** Whether screen point `p` is inside `r`. */
  const within = (p: { x: number; y: number }, r: Rect) =>
    p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;

  /** The app's windows, the most recently focused first: the best guess at their stacking. */
  const focusOrder: BaseWindow[] = [win];
  function focused(w: BaseWindow): void {
    const i = focusOrder.indexOf(w);
    if (i >= 0) focusOrder.splice(i, 1);
    focusOrder.unshift(w);
  }
  win.on('focus', () => focused(win));

  /**
   * The `/main` view of the app's window at screen point `p`, and its owner: of those that hold
   * it, the most recently focused, which is most likely the one on top.
   */
  function mainViewAt(
    p: { x: number; y: number },
  ): { win: BaseWindow; view: WebContentsView } | null {
    const all = [
      { win, view: devcView },
      ...tileWindows.values(),
    ].filter((t) =>
      !t.win.isDestroyed() && t.win.isVisible() && !t.win.isMinimized() &&
      within(p, t.win.getBounds())
    );
    const rank = (w: BaseWindow) => {
      const i = focusOrder.indexOf(w);
      return i < 0 ? focusOrder.length : i;
    };
    all.sort((a, b) => rank(a.win) - rank(b.win));
    return all[0] ?? null;
  }

  /** Screen point `p` in `view`'s page, in CSS pixels; outside its viewport off the view. */
  function pagePoint(
    owner: BaseWindow,
    view: WebContentsView,
    p: { x: number; y: number },
  ): { x: number; y: number } {
    const content = owner.getContentBounds();
    const at = view.getBounds();
    const zoom = view.webContents.getZoomFactor() || 1;
    return {
      x: Math.round((p.x - content.x - at.x) / zoom),
      y: Math.round((p.y - content.y - at.y) / zoom),
    };
  }

  /**
   * A tab dragged out of a `/main` page (`tile-drag out`, until `tile-drag end` or its
   * `tile-out drop`): the pointer is followed, and the `/main` page of the window under it hears
   * where (`tile-drag:over`), to show where the tile would land. The page that sent it hears
   * nothing of the drag inside its own viewport: Golden Layout shows that.
   */
  let tileDrag: {
    timer: ReturnType<typeof setInterval>;
    over: Electron.WebContents | null;
    last: string;
    since: number;
  } | null = null;
  /** A drag the page never ended (a lost `end`) stops being followed after this long. */
  const TILE_DRAG_LIMIT_MS = 5 * 60_000;

  function tellTileDrag(
    wc: Electron.WebContents | null,
    at: { x: number; y: number } | null,
  ): void {
    if (wc !== null && !wc.isDestroyed()) wc.send('tile-drag:over', at);
  }

  function followTileDrag(): void {
    const d = tileDrag;
    if (d === null) return;
    if (!showingDevc || Date.now() - d.since > TILE_DRAG_LIMIT_MS) {
      endTileDrag();
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const under = mainViewAt(cursor);
    const wc = under?.view.webContents ?? null;
    if (wc !== d.over) {
      tellTileDrag(d.over, null);
      d.over = wc;
      d.last = '';
    }
    if (under === null) return;
    const at = pagePoint(under.win, under.view, cursor);
    const key = `${at.x},${at.y}`;
    if (key === d.last) return;
    d.last = key;
    tellTileDrag(wc, at);
  }

  function startTileDrag(): void {
    if (tileDrag !== null || !showingDevc) return;
    tileDrag = {
      timer: setInterval(followTileDrag, 30),
      over: null,
      last: '',
      since: Date.now(),
    };
    followTileDrag();
  }

  function endTileDrag(): void {
    const d = tileDrag;
    if (d === null) return;
    tileDrag = null;
    clearInterval(d.timer);
    tellTileDrag(d.over, null);
  }

  /**
   * A tile moved out of window `from`: `drop` goes to the app's window under the pointer, if any;
   * else, and for `new`, a new tile window opens with it, at the pointer for a drop, just below and
   * right of `from` for a menu's move.
   */
  function tileOut(from: BaseWindow, how: 'new' | 'drop', payload: string) {
    endTileDrag();
    if (!showingDevc) return;
    const cursor = screen.getCursorScreenPoint();
    if (how === 'drop') {
      // Over one of the app's windows: that one takes it where the pointer let it go, as its
      // page showed while it was dragged over (`open-tile-at`). The sender's own included (let go
      // over its sidebar or its title bar), the tile then coming back into its focused stack.
      const under = mainViewAt(cursor);
      if (under !== null) {
        const at = pagePoint(under.win, under.view, cursor);
        const params = {
          'open-tile': payload,
          'open-tile-at': `${at.x},${at.y}`,
        };
        if (under.view === devcView) setMainHash(params);
        else setViewHash(under.view, params);
        under.win.focus();
        return;
      }
    }
    const id = `w${randomBytes(4).toString('hex')}`;
    const at = how === 'drop'
      ? { x: cursor.x - 40, y: cursor.y - 15 }
      : { x: from.getBounds().x + 30, y: from.getBounds().y + 30 };
    openTileWindow(id, { ...at, ...TILE_WINDOW_SIZE }, payload);
  }

  /**
   * A `/main` console line about tile windows, from window `from` (tile window `id`'s, or the
   * primary's without one): a tile moved out, a window to raise, or a tile window left empty.
   */
  function tileWindowLine(from: BaseWindow, message: string, id?: string) {
    const out = parseTileOutLine(message);
    if (out !== null) {
      tileOut(from, out.how, out.payload);
      return;
    }
    if (message === 'devc-desktop:tile-drag out') {
      startTileDrag();
      return;
    }
    if (message === 'devc-desktop:tile-drag end') {
      endTileDrag();
      return;
    }
    if (message === 'devc-desktop:window raise') {
      if (!from.isFocused()) from.focus();
      return;
    }
    if (message === 'devc-desktop:window empty' && id !== undefined) {
      tileWindows.get(id)?.win.close();
    }
  }

  /**
   * **New Host Tile** (the app menu, or a host tile's own split): a new pane (or `pane`, moved from
   * the drawer) in a `/main` page's layout (`wc`'s, the primary's by default), beside the host
   * tile `place.at` names when given.
   */
  async function newHostTile(
    place?: { at: string; where: 'right' | 'below' | 'stack' },
    pane?: string,
    wc: Electron.WebContents | null = null,
  ): Promise<void> {
    if (!showingDevc || refusal !== null) {
      shell.beep();
      return;
    }
    let id = pane;
    if (id === undefined) {
      try {
        id = await newPane();
      } catch {
        shell.beep();
        return;
      }
    }
    const slot = makeSlot(randomBytes(16).toString('hex'), id);
    askForTile(slot.id, place, wc);
  }

  /** Host tile slot `id` on pane `pane`: shown once a `/main` page attaches it. */
  function makeSlot(id: string, pane: string): Slot {
    const slot: Slot = {
      id,
      pane,
      ended: false,
      wc: null,
      detachedAt: Date.now(),
    };
    slots.set(slot.id, slot);
    savedSlots.set(slot.id, slot.pane);
    saveState();
    updateRestoreItem();
    return slot;
  }

  /** Slot `id` is retired (its tile went, or its pane did): no restart brings it back. */
  function forgetSlot(id: string): void {
    if (savedSlots.delete(id)) saveState();
  }

  /**
   * Live host tiles no `/main` page shows: none has had the slot attached for 2 s (a page reload,
   * or a tile moving between windows, takes less).
   */
  function lostSlots(now: number): Slot[] {
    return [...slots.values()].filter((s) =>
      !s.ended && s.wc === null && now - s.detachedAt >= 2000
    );
  }

  /**
   * **Restore Host Tiles**: each lost host tile back in `/main`'s layout, under a new slot id (the
   * old one is retired), one hash change per tile; and every pane of the session no view shows,
   * as drawer tiles.
   */
  async function restoreHostTiles(): Promise<void> {
    const now = Date.now();
    const lost = lostSlots(now);
    lost.forEach((slot, i) => {
      slots.delete(slot.id);
      forgetSlot(slot.id);
      slot.id = randomBytes(16).toString('hex');
      slot.detachedAt = now;
      savedSlots.set(slot.id, slot.pane);
      slots.set(slot.id, slot);
      setTimeout(() => askForTile(slot.id), i * 100);
    });
    if (lost.length > 0) saveState();
    const unshown = await unshownPanes();
    for (const id of unshown) deliverToDrawer(id);
    if (lost.length === 0 && unshown.length === 0) shell.beep();
  }

  function updateRestoreItem(): void {
    const item = Menu.getApplicationMenu()?.getMenuItemById(
      'restore-host-tiles',
    );
    if (item) {
      // Unshown panes are only known by asking Herdr: with it running, the item is on.
      item.enabled = herdr !== null ||
        [...slots.values()].some((s) => !s.ended && s.wc === null);
    }
  }

  /** A host tile's pane is over: the slot stays, its page saying so, until the page lets go. */
  function slotEnded(slot: Slot): void {
    slot.ended = true;
    forgetSlot(slot.id);
    if (slot.wc === null) dropSlot(slot);
  }

  /** Takes a host tile's slot away; its pane, if any, keeps running (it is let go). */
  function dropSlot(slot: Slot): void {
    if (slot.wc !== null && attachments.get(slot.pane)?.wc === slot.wc) {
      releasePane(slot.pane);
    }
    slots.delete(slot.id);
    forgetSlot(slot.id);
    updateRestoreItem();
  }

  /** A host tile's **Close**: its tab closes in devc web, and its pane is let go. */
  function closeSlot(slot: Slot): void {
    askToClose(slot);
    dropSlot(slot);
  }

  /**
   * A split or a new tab from a host tile (its menu, or its page's shortcut): a new host tile,
   * which the page `wc` places beside this one (`host-at`, `host-where`).
   */
  function slotCommand(
    slot: Slot,
    name: HostCommand,
    wc: Electron.WebContents | null,
  ): void {
    const where = name === 'split-right'
      ? 'right'
      : name === 'split-below'
      ? 'below'
      : name === 'new-tab'
      ? 'stack'
      : null;
    if (where === null) return;
    void newHostTile({ at: slot.id, where }, undefined, wc);
  }
  ipcMain.on('host-term:slot-command', (e, id: unknown, name: unknown) => {
    if (!fromMain(e) || typeof id !== 'string') return;
    const slot = slots.get(id);
    if (
      slot !== undefined && !slot.ended &&
      (name === 'split-right' || name === 'split-below' || name === 'new-tab')
    ) slotCommand(slot, name, e.sender);
  });

  // ---- moving a pane between the drawer and `/main`'s layout --------------------------------------
  // The pane never stops: the view that has it lets go, and the view taking it attaches it, with
  // its screen as Herdr has it. Only the app moves a pane, from its own menus.

  /** **Move to Main Area** (the drawer's right-click menu): the pane to a new host tile. */
  async function moveToMain(id: string): Promise<void> {
    if (
      !showingDevc || refusal !== null || !attachments.has(id) ||
      slotOfPane(id) !== undefined
    ) {
      shell.beep();
      return;
    }
    releasePane(id);
    hostView.webContents.send('host-term:remove', id);
    await newHostTile(undefined, id);
  }

  /** **Move to Bottom Panel** (a host tile's right-click menu): the pane to the drawer. */
  function moveToDrawer(slot: Slot): void {
    if (slot.ended || refusal !== null) {
      shell.beep();
      return;
    }
    const id = slot.pane;
    askToClose(slot);
    dropSlot(slot);
    deliverToDrawer(id);
  }

  /** A pane's tile in the drawer, which opens if it is closed. */
  function deliverToDrawer(id: string): void {
    if (!hostPageReady) pendingAdopt.push(id);
    else hostView.webContents.send('host-term:adopt', id);
    if (!drawerOpen) toggleHost();
    else hostView.webContents.focus();
  }

  /**
   * Presses and focus, for every view: any press focuses the view it lands in, and a view taking
   * the focus closes the overlay menu.
   */
  function watchPresses(wc: Electron.WebContents): void {
    wc.on('focus', () => hideMenu());
    // As for the other views (see their loop below): any press focuses the view it lands in.
    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseDown' && !wc.isFocused()) wc.focus();
      // Held buttons, for the auto-hide column: a move says which are down, in case the release
      // was never seen (outside the window).
      if (input.type === 'mouseDown') buttonDown = true;
      else if (input.type === 'mouseUp') buttonDown = false;
      else if (input.type === 'mouseMove') {
        buttonDown = input.modifiers?.some((m) => m.endsWith('buttondown')) ??
          false;
      }
    });
  }

  /** View → Host Terminal Color: the host terminals' theme, never devc web's business. */
  function setHostColor(c: HostThemeChoice): void {
    hostColor = c;
    saveState();
    rethemeHost();
  }

  // ---- host actions ------------------------------------------------------------------------------
  // devc web's page asks (`request_push`, `request_project`, `request_terminal`); the app reads
  // the requests from its server with the desktop token, works out what would happen itself, and
  // the user confirms it in the drawer's Actions column. A new request opens a closed drawer but never takes focus; a
  // drawer the user closes again shows only its HOST strip, badged, while requests wait. Why:
  // `.plans/devc-desktop-host-actions.md`. The
  // Containers pane's own Push…, Start, Stop and Remove take the same path (`where: 'pane'`),
  // shown and confirmed in the pane instead.

  function sendActions(): void {
    const cards = (where: Shown['where']) =>
      [...actions.values()].filter((a) => a.where === where && !a.direct).map((
        a,
      ) => actionCard(a, runner?.checkout ?? null));
    if (hostLoaded) {
      hostView.webContents.send('host-actions:list', cards('drawer'));
    }
    if (paneLoaded()) {
      containersView.webContents.send('containers:actions', cards('pane'));
    }
  }

  /** Redraws the column and the strip, loading the host page if a closed drawer must peek. */
  function actionsChanged(): void {
    if (drawerActions() > 0 && !hostLoaded) {
      hostLoaded = true;
      void hostView.webContents.loadURL(HOST_URL);
    }
    relayout();
    sendActions();
  }

  /** Applies `change` to `a`, if it is still shown. A content change re-arms its confirm. */
  function update(a: Shown, change: () => void): void {
    if (actions.get(a.req.id) !== a) return;
    change();
    a.changedAt = Date.now();
    actionsChanged();
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const desktopAuth = (token: string) => ({ Authorization: `Bearer ${token}` });

  /**
   * Long-polls `child`'s `GET /desktop/requests` while it is the running devc web. Node's fetch,
   * not Electron's `net`, as for the `cd` item: no Origin.
   */
  async function pollRequests(
    child: DevcWeb,
    at: string,
    token: string,
  ): Promise<void> {
    let seq = -1;
    while (current === child && !stopping) {
      try {
        const res = await fetch(
          `${at}/desktop/requests?after=${seq}&kinds=${REQUEST_KINDS_PARAM}`,
          {
            headers: desktopAuth(token),
            signal: AbortSignal.timeout(35_000),
          },
        );
        if (res.status !== 200) throw new Error(String(res.status));
        const answer = requestsAnswer(await res.json());
        if (answer === null) throw new Error('malformed');
        if (current !== child) return;
        seq = answer.seq;
        reconcile(answer.requests);
      } catch {
        await sleep(2000);
      }
    }
  }

  /** New requests get a card and their checks; ones the server dropped go, unless confirmed. */
  function reconcile(requests: ActionState['req'][]): void {
    const ids = new Set(requests.map((r) => r.id));
    for (const [id, a] of actions) {
      if (
        a.where === 'drawer' && !ids.has(id) && a.phase !== 'running' &&
        a.phase !== 'done'
      ) {
        actions.delete(id);
      }
    }
    let added = false;
    for (const req of requests) {
      if (actions.has(req.id)) continue;
      // A terminal the page asked for while devc web is not live opens unasked (`check`).
      if (!add(req, 'drawer').direct) added = true;
    }
    // A new request opens a closed drawer so its card shows, but never takes focus: a key meant
    // for devc web can't reach the card, whose confirm also waits 1 s after any change.
    if (added && !drawerOpen) setDrawer(true, false);
    actionsChanged();
  }

  /** Shows a new request `where`, and starts its checks. */
  function add(req: ActionState['req'], where: Shown['where']): Shown {
    const a: Shown = {
      req,
      phase: 'checking',
      target: null,
      plan: null,
      lines: [],
      outcome: null,
      changedAt: Date.now(),
      where,
      direct: req.kind === 'terminal' && runner !== null && !runner.live,
    };
    actions.set(req.id, a);
    void check(a);
    return a;
  }

  /**
   * A `direct` terminal request, checked: opened at once, its card gone and a page's request
   * dismissed on the server. A refused check or a failed open shows its card where it was asked
   * instead: the Containers pane, or the drawer, opened (never focused), as any request's.
   */
  async function openDirect(a: Shown): Promise<void> {
    if (actions.get(a.req.id) !== a) return;
    let outcome: { ok: boolean; text: string } | null = null;
    if (a.phase === 'ready') {
      update(a, () => {
        a.phase = 'running';
      });
      outcome = await openTerminal(a);
      if (outcome.ok) {
        if (actions.get(a.req.id) === a) actions.delete(a.req.id);
        actionsChanged();
        if (a.where === 'drawer') void dismissOnServer(a.req.id);
        return;
      }
    }
    if (actions.get(a.req.id) !== a) return;
    update(a, () => {
      a.direct = false;
      if (outcome !== null) {
        a.phase = 'done';
        a.outcome = outcome;
      }
    });
    if (a.where === 'pane') return;
    if (outcome !== null) void dismissOnServer(a.req.id);
    if (!drawerOpen) setDrawer(true, false);
  }

  /** The env `devc git` runs with: the app's, with the login shell's `PATH` when it gave one. */
  const devcEnv = (found: Found) => childEnv(process.env, found.path);

  /**
   * Checks the request's folder, and for a push runs `devc git push-plan` there. A terminal is
   * refused first when the host terminal is off (no Herdr).
   */
  async function check(a: Shown): Promise<void> {
    const { req } = a;
    if (req.kind === 'terminal') await herdrReady;
    const target: HostFolder = req.kind === 'terminal' && refusal !== null
      ? { ok: false, label: refusal }
      : await hostFolder(
        req.kind === 'push' || req.kind === 'terminal'
          ? req.folder
          : req.localFolder,
        { realpath, stat },
      );
    if (!target.ok || req.kind !== 'push') {
      update(a, () => {
        a.target = target;
        a.phase = target.ok ? 'ready' : 'refused';
      });
      if (a.direct) await openDirect(a);
      return;
    }
    update(a, () => {
      a.target = target;
      a.phase = 'planning';
    });
    const r = runner;
    const out = r === null
      ? { code: 'no devc', stdout: '' }
      : await runDevcCommand(
        r.found.cmd,
        ['git', 'push-plan', target.path],
        devcEnv(r.found),
        { timeoutMs: 120_000 },
      );
    const plan = out.code === '0' ? pushPlanFrom(out.stdout) : {
      ok: false as const,
      problem: `devc git push-plan failed (${out.code})`,
    };
    update(a, () => {
      a.plan = plan;
      a.phase = plan.ok ? 'ready' : 'refused';
    });
  }

  function progress(a: Shown, line: string): void {
    a.lines.push(line);
    if (a.lines.length > ACTION_LINES) a.lines.shift();
    if (a.where === 'drawer' && hostLoaded) {
      hostView.webContents.send(
        'host-actions:progress',
        a.req.id,
        showText(line, 300),
      );
    } else if (a.where === 'pane' && paneLoaded()) {
      containersView.webContents.send(
        'containers:action-progress',
        a.req.id,
        showText(line, 300),
      );
    }
  }

  /** Runs a confirmed request: the push of the plan's exact SHA, or the project action. */
  async function confirm(id: string): Promise<void> {
    const a = actions.get(id);
    // Only where the card is on screen: the open drawer, or the pane.
    const visible = a?.where === 'pane' ? paneShown() : drawerOpen;
    if (
      a === undefined || !visible || !armed(a.changedAt, Date.now()) ||
      actionCard(a, null).confirm === null
    ) {
      shell.beep();
      return;
    }
    update(a, () => {
      a.phase = 'running';
      a.lines = [];
    });
    let outcome: { ok: boolean; text: string };
    if (a.req.kind === 'push') {
      outcome = await push(a);
    } else if (a.req.kind === 'terminal') {
      outcome = await openTerminal(a);
    } else outcome = await projectAction(a);
    update(a, () => {
      a.phase = 'done';
      a.outcome = outcome;
    });
    if (a.where === 'drawer') void dismissOnServer(id);
  }

  /**
   * A confirmed terminal: a new pane in the folder checked again (a symlink swapped in since the
   * check would move it), in a new host tile in `/main`'s layout.
   */
  async function openTerminal(
    a: Shown,
  ): Promise<{ ok: boolean; text: string }> {
    const now = await hostFolder(a.req.folder, { realpath, stat });
    if (!a.target?.ok || !now.ok || now.path !== a.target.path) {
      return { ok: false, text: 'The folder moved since it was checked' };
    }
    if (!showingDevc) return { ok: false, text: "devc web isn't showing" };
    let pane: string;
    try {
      pane = await newPane(now.path);
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    const slot = makeSlot(randomBytes(16).toString('hex'), pane);
    askForTile(slot.id);
    return { ok: true, text: 'Opened' };
  }

  async function push(a: Shown): Promise<{ ok: boolean; text: string }> {
    const r = runner;
    if (r === null || !a.target?.ok || !a.plan?.ok) {
      return { ok: false, text: "devc isn't known" };
    }
    const out = await runDevcCommand(
      r.found.cmd,
      ['git', 'push', a.target.path, '--sha', a.plan.sha],
      devcEnv(r.found),
      { timeoutMs: 600_000, onLine: (line) => progress(a, line) },
    );
    return pushOutcome(out.code, a.lines.at(-1));
  }

  /** `POST /desktop/project`, its NDJSON progress streamed into the card. */
  async function projectAction(
    a: Shown,
  ): Promise<{ ok: boolean; text: string }> {
    const at = origin;
    const token = desktopToken;
    if (at === null || token === null) {
      return { ok: false, text: "devc web isn't running" };
    }
    try {
      const res = await fetch(`${at}/desktop/project`, {
        method: 'POST',
        headers: { ...desktopAuth(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: a.req.kind,
          localFolder: a.req.localFolder,
        }),
      });
      if (res.status === 409) {
        return {
          ok: false,
          text: a.where === 'pane'
            ? "devc web runs with --live-yolo: hide this pane (Layout → Containers Pane) and use devc web's own Projects section"
            : 'devc web runs with --live-yolo: start it from its page',
        };
      }
      if (res.status !== 200 || res.body === null) {
        return { ok: false, text: `devc web refused it (${res.status})` };
      }
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk as Uint8Array, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const text = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          let o: unknown;
          try {
            o = JSON.parse(text);
          } catch {
            continue;
          }
          const m = o as {
            line?: unknown;
            done?: unknown;
            ok?: unknown;
            problem?: unknown;
          };
          if (typeof m.line === 'string') progress(a, m.line);
          else if (m.done === true) {
            return m.ok === true ? { ok: true, text: 'Done' } : {
              ok: false,
              text: typeof m.problem === 'string' ? m.problem : 'it failed',
            };
          }
        }
      }
      return { ok: false, text: 'devc web stopped answering' };
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
  }

  async function dismissOnServer(id: string): Promise<void> {
    if (origin === null || desktopToken === null) return;
    try {
      await fetch(`${origin}/desktop/requests/${id}/dismiss`, {
        method: 'POST',
        headers: desktopAuth(desktopToken),
        signal: AbortSignal.timeout(3000),
      });
    } catch { /* it expires on its own */ }
  }

  /** Drops a card `where` shows, unless it is running; a drawer request also on the server. */
  function dismiss(id: string, where: Shown['where']): void {
    const a = actions.get(id);
    if (a === undefined || a.where !== where || a.phase === 'running') return;
    actions.delete(id);
    actionsChanged();
    if (where === 'drawer' && a.phase !== 'done') void dismissOnServer(id);
  }

  ipcMain.on('host-actions:confirm', (e, id: unknown) => {
    if (!fromHost(e) || typeof id !== 'string') return;
    if (actions.get(id)?.where === 'drawer') void confirm(id);
  });
  ipcMain.on('host-actions:dismiss', (e, id: unknown) => {
    if (fromHost(e) && typeof id === 'string') dismiss(id, 'drawer');
  });
  hostView.webContents.on('did-finish-load', () => {
    sendActions();
    hostView.webContents.send('host-term:shown', drawerOpen, drawerByUser);
  });

  // ---- the Containers pane -------------------------------------------------------------------------
  // devc web's Containers section, bundled into the app (`renderer/containers.ts`), below the
  // `/sidebar` view. It is the one view the desktop token is handed to, through its preload, and
  // only while it is at its own bundled page: with it, `/ws` gives the pane the server's desktop
  // role. Its pushes and container actions come here, and show in it as cards to confirm.

  /** Whether the pane is at its bundled page (not blank while devc web is down). */
  const paneLoaded = () =>
    containersView.webContents.getURL().split('#')[0] === CONTAINERS_URL;

  const fromContainers = (
    e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
  ) =>
    fromView(
      e,
      {
        webContents: containersView.webContents,
        mainFrame: containersView.webContents.mainFrame,
      },
      CONTAINERS_URL,
    );

  ipcMain.handle('containers:token', (e) => {
    if (!fromContainers(e)) throw new Error('refused');
    return origin !== null && desktopToken !== null
      ? { origin, token: desktopToken }
      : null;
  });
  containersView.webContents.on('did-finish-load', () => {
    if (paneLoaded()) sendActions();
  });
  containersView.webContents.on('did-start-navigation', (d) => {
    if (d.isMainFrame) hideMenu();
  });

  ipcMain.on('containers:drag', (e, dy: unknown) => {
    if (
      !fromContainers(e) || !paneShown() || laid.containers === null ||
      containersFolded !== null ||
      typeof dy !== 'number' || !Number.isFinite(dy)
    ) return;
    hideMenu();
    autoHideKeptAt = Date.now();
    containersHeight = dragContainers(
      containersHeight ?? laid.containers.height,
      dy,
      (laid.sidebar?.height ?? 0) + laid.containers.height,
    );
    relayout();
    saveState();
  });

  /** The pane's view while a dialog is open: the window below the title bar. */
  function spreadBounds(): Rect {
    const { width, height } = win.getContentBounds();
    const top = Math.min(TITLEBAR_HEIGHT, height);
    return { x: 0, y: top, width, height: height - top };
  }

  /** Puts the pane at `pane`, or with a dialog open across the window, telling it where it is. */
  function placeContainers(pane: Rect): void {
    if (!paneDialog) {
      containersView.setBounds(pane);
      return;
    }
    const spread = spreadBounds();
    containersView.setBounds(spread);
    containersView.webContents.send('containers:expanded', {
      x: pane.x,
      y: pane.y - spread.y,
      width: pane.width,
      height: pane.height,
    });
  }

  ipcMain.on('containers:dialog', (e, open: unknown) => {
    if (!fromContainers(e) || typeof open !== 'boolean') return;
    if (open && (!paneShown() || laid.containers === null)) return;
    if (open === paneDialog) return;
    paneDialog = open;
    hideMenu();
    if (open) {
      // Re-adding a view raises it: over the drawer and the rest, under the overlay menu.
      win.contentView.addChildView(containersView);
      win.contentView.addChildView(menuView);
    }
    relayout();
    if (!open) containersView.webContents.send('containers:expanded', null);
  });
  // A pane that navigates away (devc web stopped, the pane reloaded) has no dialog open.
  containersView.webContents.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || !paneDialog) return;
    paneDialog = false;
    relayout();
  });

  ipcMain.on('containers:reset', (e) => {
    if (!fromContainers(e) || !paneShown() || containersFolded !== null) return;
    containersHeight = null;
    relayout();
    saveState();
  });
  // The section folded (the pane shrinks to `height`, its heading) or opened (its own height).
  ipcMain.on('containers:fold', (e, open: unknown, height: unknown) => {
    if (!fromContainers(e) || typeof open !== 'boolean') return;
    if (open) containersFolded = null;
    else if (
      typeof height === 'number' && Number.isFinite(height) && height > 0 &&
      height <= FOLDED_MAX
    ) containersFolded = height;
    else return;
    hideMenu();
    relayout();
  });

  let paneSeq = 0;
  /** A push, start, stop or removal the pane's own click asked for: a card in the pane. */
  function paneAsks(
    kind: unknown,
    localFolder: unknown,
    folder: unknown,
  ): void {
    const req = paneRequest(
      `pane-${++paneSeq}`,
      kind,
      localFolder,
      folder,
      Date.now(),
    );
    if (req === null) return;
    const pane = [...actions.values()].filter((a) => a.where === 'pane');
    // Asking again for one that is still shown shows that one; and only so many at once.
    const same = pane.some((a) =>
      a.phase !== 'done' && a.req.kind === req.kind &&
      a.req.localFolder === req.localFolder && a.req.folder === req.folder
    );
    if (same || pane.length >= MAX_REQUESTS) {
      if (!same) shell.beep();
      sendActions();
      return;
    }
    add(req, 'pane');
    actionsChanged();
  }

  ipcMain.on('containers:push', (e, localFolder: unknown, folder: unknown) => {
    if (fromContainers(e) && paneShown()) paneAsks('push', localFolder, folder);
  });
  ipcMain.on(
    'containers:terminal',
    (e, localFolder: unknown, folder: unknown) => {
      if (fromContainers(e) && paneShown()) {
        paneAsks('terminal', localFolder, folder);
      }
    },
  );
  ipcMain.on(
    'containers:project',
    (e, action: unknown, localFolder: unknown) => {
      if (!fromContainers(e) || !paneShown()) return;
      if (action === 'start' || action === 'stop' || action === 'down') {
        paneAsks(action, localFolder, null);
      }
    },
  );
  ipcMain.on('containers:confirm', (e, id: unknown) => {
    if (!fromContainers(e) || typeof id !== 'string') return;
    if (actions.get(id)?.where === 'pane') void confirm(id);
  });
  ipcMain.on('containers:dismiss', (e, id: unknown) => {
    if (fromContainers(e) && typeof id === 'string') dismiss(id, 'pane');
  });

  // ---- the rail --------------------------------------------------------------------------------------

  const fromRail = (e: Electron.IpcMainEvent) =>
    fromView(
      e,
      {
        webContents: railView.webContents,
        mainFrame: railView.webContents.mainFrame,
      },
      RAIL_URL,
    );
  ipcMain.on('rail:drag', (e, dx: unknown) => {
    if (
      !fromRail(e) || !showingDevc || typeof dx !== 'number' ||
      !Number.isFinite(dx)
    ) return;
    hideMenu();
    autoHideKeptAt = Date.now();
    sidebarWidth = dragColumn(
      sidebarWidth ?? laid.sidebar?.width ?? null,
      dx,
      win.getContentBounds().width,
    );
    relayout();
    saveState();
  });

  // ---- the overlay menu ------------------------------------------------------------------------------
  // The Containers pane's right-click menus, drawn by a trusted view over every other one, so
  // they can spread past the pane. The pane sends the items; the overlay page measures itself;
  // the app places it against the window's edges (`placeMenu`). It closes on a pick, Escape, its
  // blur and a window resize. devc web's views never reach it: their menus stay in their pages.

  function hideMenu(): void {
    if (menuOpen === null) return;
    menuOpen = null;
    menuView.setVisible(false);
  }

  const fromMenu = (e: Electron.IpcMainEvent) =>
    fromView(
      e,
      {
        webContents: menuView.webContents,
        mainFrame: menuView.webContents.mainFrame,
      },
      MENU_URL,
    );

  ipcMain.on('containers:menu', (e, seq: unknown, req: unknown) => {
    // A menu in one of its dialogs comes from the view spread over the window.
    const pane = paneDialog && laid.containers !== null
      ? spreadBounds()
      : laid.containers;
    if (
      !fromContainers(e) || !paneShown() || pane === null ||
      !Number.isSafeInteger(seq)
    ) return;
    const m = menuRequest(req, pane);
    if (m === null) return;
    hideMenu();
    menuOpen = {
      seq: seq as number,
      items: m.items,
      at: { x: pane.x + m.x, y: pane.y + m.y },
    };
    // Laid out across the window while hidden, so the page can measure itself before it shows.
    const { width, height } = win.getContentBounds();
    menuView.setBounds({ x: 0, y: 0, width, height });
    menuView.webContents.send('menu:show', m.items);
  });
  ipcMain.on('menu:size', (e, w: unknown, h: unknown) => {
    if (
      !fromMenu(e) || menuOpen === null || typeof w !== 'number' ||
      typeof h !== 'number' || !(w > 0) || !(h > 0) || !Number.isFinite(w) ||
      !Number.isFinite(h)
    ) return;
    const { width, height } = win.getContentBounds();
    menuView.setBounds(
      placeMenu(menuOpen.at, { width: w, height: h }, { width, height }),
    );
    menuView.setVisible(true);
    menuView.webContents.focus();
  });
  ipcMain.on('menu:pick', (e, index: unknown) => {
    if (!fromMenu(e) || menuOpen === null) return;
    const { seq, items } = menuOpen;
    if (
      typeof index !== 'number' || !Number.isInteger(index) ||
      items[index] == null || items[index]!.disabled === true
    ) return;
    hideMenu();
    // Focused first: an item that copies needs its document focused (the pane waits for it).
    containersView.webContents.focus();
    containersView.webContents.send('containers:menu-pick', seq, index);
  });
  ipcMain.on('menu:dismiss', (e) => {
    if (fromMenu(e)) hideMenu();
  });
  // Any other view taking the focus closes it too, should the page's own blur not have.
  for (
    const v of [
      devcView,
      sidebarView,
      footerView,
      containersView,
      railView,
      hostView,
      titleBarView,
    ]
  ) {
    // On a Mac only a left press moves the focus to a view: a right-click opening a page's own
    // menu leaves it where it was, so a later click elsewhere blurs nothing and the menu stays.
    // Any press focuses the view it lands in, so the page's blur closes its menu. Each view's
    // focus closes the menu too, and presses mute or unmute views around host tiles.
    watchPresses(v.webContents);
  }

  // ---- the status view ---------------------------------------------------------------------------

  const fromStatus = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    fromView(
      e,
      {
        webContents: statusView.webContents,
        mainFrame: statusView.webContents.mainFrame,
      },
      STATUS_URL,
    );
  ipcMain.handle('status:get', (e) => {
    if (!fromStatus(e)) throw new Error('refused');
    return status;
  });
  ipcMain.on('status:restart', (e) => {
    if (fromStatus(e)) void restart();
  });

  // ---- the theme -----------------------------------------------------------------------------------
  // View → Theme recolors devc web (its views' hash, `theme=`; the page applies it) and the app's
  // own views (their stylesheets read the same variables, inserted here) and window. The host
  // terminals' pages take View → Host Terminal Color's theme instead, in the same mode. See
  // `.plans/archived/devc-ui-themes.md` and `.plans/archived/host-terminal-themes.md`.

  /** The mode the app shows: View → Appearance, through the OS's for System. */
  const uiMode = () => nativeTheme.shouldUseDarkColors ? 'dark' : 'light';

  /** The host terminals' theme: View → Host Terminal Color's, or `uiTheme` for Same as Theme. */
  function hostThemeNow(): Theme {
    return hostTheme(hostColor, uiTheme);
  }

  /** A host terminal's background in the current mode: its views' own color, before a paint. */
  function hostTermBg(): string {
    return themeColors(hostThemeNow(), uiMode()).termBg;
  }

  /** Whether `wc` is the host terminal's own page (the drawer), themed with the host theme. */
  function isHostPage(wc: Electron.WebContents): boolean {
    return wc === hostView.webContents;
  }

  /** A theme's variables in the current mode, over each page's own `:root`. */
  const themeCss = (theme: Theme) =>
    `html:root{${
      Object.entries(themeVars(theme, uiMode())).map(([k, v]) => `${k}:${v}`)
        .join(';')
    }}`;
  /** The stylesheet inserted into each of the app's views, by its webContents. */
  const themeKeys = new Map<Electron.WebContents, string>();

  function themeView(wc: Electron.WebContents): void {
    const css = themeCss(isHostPage(wc) ? hostThemeNow() : uiTheme);
    const old = themeKeys.get(wc);
    void wc.insertCSS(css).then((key) => {
      themeKeys.set(wc, key);
      if (old !== undefined) void wc.removeInsertedCSS(old).catch(() => {});
    }).catch(() => {});
  }

  /** One of the app's own views: themed now, and again on each page it loads. */
  function themed(view: WebContentsView): void {
    const wc = view.webContents;
    wc.on('dom-ready', () => {
      themeKeys.delete(wc);
      themeView(wc);
    });
    if (!wc.isLoading() && wc.getURL() !== '') themeView(wc);
  }

  /** `theme=` in a devc web view's hash: a hash-only load, nothing reloads. */
  function setDevcTheme(view: WebContentsView): void {
    if (origin === null) return;
    const now = view.webContents.getURL();
    if (!now.startsWith(`${origin}/`)) return;
    const url = new URL(now);
    const hash = new URLSearchParams(url.hash.slice(1));
    if (hash.get('theme') === uiTheme.name) return;
    hash.set('theme', uiTheme.name);
    url.hash = hash.toString();
    void view.webContents.loadURL(url.toString()).catch(() => {});
  }

  /** The window's and views' own colors: what shows before a page paints, and the title bar's. */
  function nativeColors(): void {
    const c = themeColors(uiTheme, uiMode());
    win.setBackgroundColor(c.bg);
    for (const t of tileWindows.values()) {
      t.win.setBackgroundColor(c.bg);
      t.view.setBackgroundColor(c.bg);
    }
    for (const v of [statusView, footerView]) v.setBackgroundColor(c.bg);
    railView.setBackgroundColor(c.border);
    titleBarView.setBackgroundColor(c.sidebarHead);
    if (!IS_MAC) {
      win.setTitleBarOverlay({
        color: c.sidebarHead,
        symbolColor: c.text,
        height: TITLEBAR_HEIGHT,
      });
    }
  }

  /**
   * The host terminals' theme or mode changed: the drawer's variables and view background, and
   * the terminals' colors (`host-term:color`, replaced outright) in the drawer and in every
   * `/main` page with a host tile attached.
   */
  function rethemeHost(): void {
    const options = hostTerminalOptions(hostThemeNow(), uiMode());
    hostView.setBackgroundColor(hostTermBg());
    if (themeKeys.has(hostView.webContents)) themeView(hostView.webContents);
    hostView.webContents.send('host-term:color', options);
    const pages = new Set<Electron.WebContents>();
    for (const slot of slots.values()) if (slot.wc !== null) pages.add(slot.wc);
    for (const wc of pages) {
      if (!wc.isDestroyed()) wc.send('host-term:color', options);
    }
  }

  /** The mode changed (View → Appearance, or the OS under System): the app's views follow. */
  function retheme(): void {
    nativeColors();
    for (const wc of themeKeys.keys()) if (!isHostPage(wc)) themeView(wc);
    rethemeHost();
  }

  /** View → Appearance: devc web's views follow `prefers-color-scheme` by themselves. */
  function setAppearance(value: typeof appearance): void {
    appearance = value;
    saveState();
    nativeTheme.themeSource = value;
  }

  function setUiTheme(theme: Theme): void {
    uiTheme = theme;
    saveState();
    nativeColors();
    for (const wc of themeKeys.keys()) if (!isHostPage(wc)) themeView(wc);
    rethemeHost();
    // Same as Theme's swatch is this theme's.
    setMenu();
    for (const v of [devcView, sidebarView, footerView]) setDevcTheme(v);
    for (const t of tileWindows.values()) setDevcTheme(t.view);
  }

  /** A menu item's color swatch. */
  function swatch(fill: string, opts: { edge?: string; inner?: string }) {
    return nativeImage.createFromBitmap(swatchBitmap(16, fill, opts), {
      width: 16,
      height: 16,
    });
  }

  // ---- menus, closing ----------------------------------------------------------------------------

  /**
   * Stops `devc web` and the host shell, waiting for both, then exits. Closing the window or
   * quitting is held until they are gone.
   */
  async function shutdown(): Promise<never> {
    stopping = true;
    // The panes keep running in Herdr: the next start reattaches them.
    for (const id of [...attachments.keys()]) releasePane(id);
    await Promise.all([current?.stop(), retiring]);
    app.exit(0);
    throw new Error('unreachable');
  }

  win.on('close', (e) => {
    e.preventDefault();
    void shutdown();
  });
  app.on('before-quit', (e) => {
    e.preventDefault();
    void shutdown();
  });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => void shutdown());
  }

  /**
   * The app menu. On macOS the Cmd shortcuts never reach a terminal. Elsewhere Ctrl+C, Ctrl+R and
   * the like belong to the terminals, so the app's own shortcuts take Ctrl+Shift, and the Edit
   * items do too. Ctrl+` (the host terminal) is taken on both: nothing in a terminal uses it.
   */
  /**
   * The app menu, built from the current state; built again when a swatch changes (View → Theme
   * changes Same as Theme's). Restore Host Tiles' enabled state is set after building.
   */
  function setMenu(): void {
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu()));
    updateRestoreItem();
  }

  function menu(): MenuItemConstructorOptions[] {
    const key = (mac: string, other: string) => (IS_MAC ? mac : other);
    return [
      {
        label: 'devc web',
        submenu: [
          {
            label: 'Restart devc web',
            accelerator: key('Cmd+R', 'Ctrl+Shift+R'),
            click: () => void restart(),
          },
          {
            label: 'Host Terminal',
            accelerator: key('Cmd+J', 'Ctrl+`'),
            click: toggleHost,
          },
          // A menu item has one shortcut, so on macOS Ctrl+` is a second, hidden item; macOS
          // fires a hidden item's shortcut (`acceleratorWorksWhenHidden`).
          ...(IS_MAC
            ? [{
              label: 'Host Terminal',
              accelerator: 'Ctrl+`',
              visible: false,
              acceleratorWorksWhenHidden: true,
              click: toggleHost,
            }]
            : []),
          {
            label: 'New Host Tile',
            accelerator: key('Cmd+Shift+J', 'Ctrl+Shift+`'),
            click: () => void newHostTile(),
          },
          {
            id: 'restore-host-tiles',
            label: 'Restore Host Tiles',
            enabled: false,
            click: restoreHostTiles,
          },
          {
            label: 'New File',
            accelerator: key('Cmd+N', 'Alt+Shift+N'),
            click: newFile,
          },
          { type: 'separator' },
          {
            label: 'Quit devc web',
            accelerator: key('Cmd+Q', 'Ctrl+Shift+Q'),
            click: () => void shutdown(),
          },
        ],
      },
      {
        label: 'Layout',
        submenu: [
          {
            id: 'sidebar',
            label: 'Sidebar',
            type: 'checkbox',
            checked: columnPinned(),
            accelerator: key('Cmd+B', 'Ctrl+Shift+B'),
            click: (item) => setColumn(item.checked),
          },
          {
            id: 'sidebar-auto-hide',
            label: 'Auto-Hide Sidebar',
            type: 'checkbox',
            checked: sidebarAutoHide,
            click: (item) => setAutoHide(item.checked),
          },
          {
            label: 'Containers Pane',
            type: 'checkbox',
            checked: containersOpen,
            accelerator: key('Cmd+Shift+E', 'Ctrl+Shift+E'),
            click: toggleContainers,
          },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo', accelerator: key('Cmd+Z', 'Ctrl+Shift+Z') },
          { role: 'redo', accelerator: key('Shift+Cmd+Z', 'Ctrl+Shift+Y') },
          { type: 'separator' },
          { role: 'cut', accelerator: key('Cmd+X', 'Ctrl+Shift+X') },
          { role: 'copy', accelerator: key('Cmd+C', 'Ctrl+Shift+C') },
          { role: 'paste', accelerator: key('Cmd+V', 'Ctrl+Shift+V') },
          { role: 'selectAll', accelerator: key('Cmd+A', 'Ctrl+Shift+A') },
        ],
      },
      {
        label: 'View',
        submenu: [
          {
            label: 'Developer Tools (devc web)',
            accelerator: key('Alt+Cmd+I', 'Ctrl+Shift+I'),
            click: () => devcView.webContents.toggleDevTools(),
          },
          {
            label: 'Developer Tools (devc web sidebar)',
            click: () => sidebarView.webContents.toggleDevTools(),
          },
          {
            label: 'Developer Tools (devc web status strip)',
            click: () => footerView.webContents.toggleDevTools(),
          },
          { type: 'separator' },
          {
            // devc web's orchestrator panel: a fresh nonce each time, so the hash changes.
            label: 'Orchestrator',
            click: () => setMainHash({ orchestrator: Date.now().toString(36) }),
          },
          {
            label: 'Appearance',
            submenu: (['system', 'light', 'dark'] as const).map((v) => ({
              label: { system: 'System', light: 'Light', dark: 'Dark' }[v],
              type: 'radio' as const,
              checked: v === appearance,
              click: () => setAppearance(v),
            })),
          },
          {
            label: 'Theme',
            submenu: THEMES.map((t) => ({
              label: t.label,
              type: 'radio' as const,
              checked: t.name === uiTheme.name,
              // Its background's hue, bright enough to tell apart in a light menu, edged in the
              // background itself.
              icon: swatch(swatchTone(t.colors.panel), {
                edge: t.colors.panel,
              }),
              click: () => setUiTheme(t),
            })),
          },
          {
            label: 'Host Terminal Color',
            // View → Theme's swatch for each choice's theme (Same as Theme: the current one's).
            submenu: HOST_THEMES.map((c) => {
              const panel = hostTheme(c, uiTheme).colors.panel;
              return {
                label: c.label,
                type: 'radio' as const,
                checked: c.value === hostColor.value,
                icon: swatch(swatchTone(panel), { edge: panel }),
                click: () => setHostColor(c),
              };
            }),
          },
        ],
      },
      {
        label: 'Window',
        submenu: [{ role: 'minimize' }],
      },
    ];
  }
  await loadState();
  nativeTheme.themeSource = appearance;
  nativeTheme.on('updated', retheme);
  setMenu();
  // The window may have been focused before the state said to auto-hide.
  if (win.isFocused()) startAutoHideWatch();
  nativeColors();
  for (
    const v of [
      titleBarView,
      statusView,
      railView,
      menuView,
      containersView,
      hostView,
    ]
  ) themed(v);
  void statusView.webContents.loadURL(STATUS_URL);
  void titleBarView.webContents.loadURL(TITLEBAR_URL);
  void railView.webContents.loadURL(RAIL_URL);
  void menuView.webContents.loadURL(MENU_URL);
  showStatus();
  void start();
}
