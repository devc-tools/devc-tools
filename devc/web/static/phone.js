// The phone page (`/phone`): repo cards with their agents and terminals, one terminal at a time
// with a message box and a key bar, and a repo's commit, push and pull. It speaks the same `/ws`
// protocol as the other pages, through `client.js`; the rules it follows are `lib/phone.js`'s.
// The design is `.plans/design/devc-web-phone/index.html`.
//
// A screen is an entry in the browser's history (`history.state`), so the phone's own Back works;
// the URL stays the token's link.

import './phone-token.js';
import {
  applyTheme,
  call,
  connect,
  containers,
  displayName,
  findPane,
  list,
  nextId,
  onConnectionChange,
  onServerMessage,
  projectRepos,
  reconnect,
  reportVisibleRepos,
  send,
  snapshots,
  socketOpen,
} from './client.js';
import { errorToast, h, LABELS, toast } from './ui.js';
import { AGENT_IDS, AGENT_MARKS, terminalIconKind } from './lib/agent_icons.js';
import { parsePatch } from './lib/diff.js';
import {
  decodeBase64,
  encodeInput,
  pastePaths,
  wrapPaste,
} from './lib/input.js';
import {
  changedFiles,
  count,
  holdOrder,
  keyInput,
  KEYS,
  phoneCards,
} from './lib/phone.js';
import {
  canPushPlan,
  pushPlanText,
  pushPlanWarnings,
  refusalWarning,
} from './lib/push_plan.js';
import { parseSessions, sessionAge } from './lib/sessions.js';
import { agentStatus, gitSync, inUseLabel, paneLabel } from './lib/sidebar.js';
import { createRenderer } from './renderer.js';
import { cellAt } from './term_mouse.js';

const $app = /** @type {HTMLElement} */ (document.getElementById('app'));
const $view = /** @type {HTMLElement} */ (document.getElementById('view'));
const $sheet = /** @type {HTMLElement} */ (document.getElementById('sheet'));

const STATUS = {
  blocked: 'Needs you',
  done: 'Done',
  working: 'Working',
  unknown: 'Unknown',
  idle: 'Idle',
};
/** The list re-sorts once it has been left alone this long. */
const HOLD_ORDER_MS = 4000;
/** Hidden longer than this, the socket is not trusted: a sleeping phone's looks open but isn't. */
const STALE_MS = 10_000;
const RESIZE_MS = 150;
/** A message's Enter comes this long after its text: together, agents read both as one paste. */
const ENTER_MS = 150;
/** "Computer width", in columns. */
const WIDE_COLS = 120;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------------------------

const PATHS = {
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  plus: 'M12 5v14M5 12h14',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  send: 'M12 19V5M6 11l6-6 6 6',
  tick: 'M5 12.5l4.5 4.5L19 7.5',
  part: 'M6 12h12',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.7L20 8.5M20 4v4.5h-4.5',
  sun:
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 1 1 9.5 4 7 7 0 0 0 20 14.5z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9h.01',
  past: 'M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5M12 8v4.5l3 1.5',
  terminal: 'M5 7l5 5-5 5M12 17h7',
  agent: 'M12 4v3M6 7h12v11H6zM10 12h.01M14 12h.01',
};

/** @param {string[]} paths @param {string} cls */
function svg(paths, cls) {
  const ns = 'http://www.w3.org/2000/svg';
  const el = document.createElementNS(ns, 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('class', cls);
  el.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    el.append(p);
  }
  return el;
}

const icon = (/** @type {keyof PATHS} */ name) => svg([PATHS[name]], 'stroke');

/** A terminal's icon: its agent's mark, or a prompt for a shell. */
function mark(agent) {
  const kind = terminalIconKind(agent);
  return kind === 'terminal' || kind === 'agent'
    ? icon(kind)
    : svg(AGENT_MARKS[kind].paths, 'mark');
}

function iconButton(name, label, onclick, cls = 'icon') {
  return h(
    'button',
    { type: 'button', class: cls, 'aria-label': label, onclick },
    icon(name),
  );
}

/** A title over a quieter line; the parts of the second are strings or elements. */
function title(text, ...sub) {
  return h(
    'div',
    { class: 'title' },
    h('b', {}, text),
    h('span', {}, ...sub),
  );
}

const message = (/** @type {any} */ e) => String(e?.message ?? e);
const repoName = (repo) => repo.name;
const branchOf = (repo) => repo?.git?.branch ?? repo?.gitProblem ?? '';
const paneName = (pane) => inUseLabel(paneLabel(pane));

/** A sheet from the bottom edge, closed by a tap outside it. */
function openSheet(...children) {
  $sheet.replaceChildren(h('div', { role: 'dialog' }, ...children));
  $sheet.hidden = false;
}

function closeSheet() {
  $sheet.hidden = true;
  $sheet.replaceChildren();
}

$sheet.addEventListener('click', (e) => {
  if (e.target === $sheet) closeSheet();
});

/** A sheet's row: it closes the sheet, then acts. */
function item(image, text, action, trail = '', cls = '') {
  return h(
    'button',
    {
      type: 'button',
      class: `item ${cls}`,
      onclick: () => {
        closeSheet();
        action();
      },
    },
    ...(image ? [image] : []),
    h('span', { class: 'label' }, text),
    h('small', {}, trail),
  );
}

function goButton(text, action, cls = 'go') {
  return h('button', { type: 'button', class: cls, onclick: action }, text);
}

// ---------------------------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {{v: 'home'} | {v: 'term', container: string, pane_id: string} |
 *   {v: 'commit', localFolder: string, folder: string} |
 *   {v: 'diff', localFolder: string, folder: string, path: string}} Screen
 */

/** @type {{update: () => void, message?: (msg: any) => void, leave?: () => void}} */
let screen = { update() {} };
/** @type {Screen} */
let at = { v: 'home' };

function show(/** @type {Screen} */ next) {
  screen.leave?.();
  closeSheet();
  at = next;
  $view.replaceChildren();
  screen = next.v === 'term'
    ? termScreen(next)
    : next.v === 'commit'
    ? commitScreen(next)
    : next.v === 'diff'
    ? diffScreen(next)
    : homeScreen();
  screen.update();
}

/** Opens a screen over this one; `replace` puts it in this one's place. */
function go(/** @type {Screen} */ next, replace = false) {
  const depth = (history.state?.depth ?? 0) + (replace ? 0 : 1);
  history[replace ? 'replaceState' : 'pushState']({ at: next, depth }, '');
  show(next);
}

function back() {
  if ((history.state?.depth ?? 0) > 0) history.back();
  else go({ v: 'home' }, true);
}

addEventListener('popstate', () => show(history.state?.at ?? { v: 'home' }));

/** A repo of a project as the server last told it, or null. */
function repoOf(localFolder, folder) {
  return projectRepos(localFolder).find((r) => r.folder === folder) ?? null;
}

// ---------------------------------------------------------------------------------------------
// What the server told
// ---------------------------------------------------------------------------------------------

let online = false;
let noToken = false;
/** Connections that ended without ever opening, in a row. */
let failures = 0;
let containersTold = false;
let projectsTold = false;
let toldAt = 0;

/** Whether there is enough to draw: a reconnect tells it in pieces, which would flicker. */
function told() {
  if (!containersTold || !projectsTold) return false;
  return Date.now() - toldAt > 2000 ||
    [...containers.values()].every((c) =>
      c.state !== 'connected' || snapshots.has(c.id)
    );
}

function cards() {
  return phoneCards(
    containers.values(),
    (id) => list(snapshots.get(id)?.panes),
    projectRepos,
  );
}

/** Each container's past agent sessions (`list_sessions`), by its id. */
const pastSessions = new Map();

async function loadPast(container) {
  try {
    pastSessions.set(
      container,
      parseSessions(await call({ type: 'list_sessions', container })),
    );
  } catch { /* its cards just have no clock */ }
  screen.update();
}

/** A card's past sessions, without those open in a terminal now. */
function pastOf(card) {
  if (!card.repo) return [];
  return (pastSessions.get(card.container.id) ?? []).filter((s) =>
    s.root === card.repo.folder &&
    !(s.pane_id && findPane(card.container.id, s.pane_id)?.agent)
  );
}

// ---------------------------------------------------------------------------------------------
// Home: the repo cards
// ---------------------------------------------------------------------------------------------

/** A repo's git marks as buttons: ● commits, ↑ pushes, ↓ pulls. `not` leaves some out. */
function gitButtons(localFolder, repo, not = []) {
  const sync = repo
    ? gitSync(repo.git, repo.gitProblem, repo.changes, repo.changesProblem)
    : null;
  return (sync?.marks ?? []).filter((m) => !not.includes(m.dir)).map((m) =>
    h('button', {
      type: 'button',
      class: `git ${m.dir}`,
      'aria-label': `${m.text} ${repoName(repo)}: ${sync?.title}`,
      onclick: () => {
        if (m.dir === 'changes' || m.dir === 'conflicted') {
          go({ v: 'commit', localFolder, folder: repo.folder });
        } else if (m.dir === 'ahead') void pushSheet(localFolder, repo);
        else if (m.dir === 'behind' || m.dir === 'unfetched') {
          void pullSheet(localFolder, repo);
        } else toast(sync?.title ?? '');
      },
    }, m.text)
  );
}

/** A new terminal on the machine devc web runs on, in its default herdr-core session. */
async function openOnThisMachine(container) {
  try {
    const r = await call({ type: 'new_shell', container });
    go({ v: 'term', container, pane_id: r.pane_id });
  } catch (e) {
    errorToast(`Could not start it: ${message(e)}`);
  }
}

/**
 * The + menu, a repo's or a sandbox's workspace folder's: devc web's, item for item, and from a
 * repo a terminal in that folder.
 */
function addSheet(card) {
  const { id: container, host, hostShell } = card.container;
  const start = async (msg) => {
    try {
      const r = await call({ ...msg, container });
      go({ v: 'term', container, pane_id: r.pane_id });
    } catch (e) {
      errorToast(`Could not start it: ${message(e)}`);
    }
  };
  const open = (agent) =>
    start({
      ...(card.repo
        ? { type: 'open_tab', root: card.repo.folder, path: '', reuse: false }
        : { type: 'new_shell', cwd: card.opens }),
      ...(agent ? { agent } : {}),
    });
  const above = card.repo &&
    cards().find((c) => c.container.id === container && c.opens)?.opens;
  openSheet(
    h(
      'p',
      { class: 'head' },
      card.repo
        ? repoName(card.repo)
        : `${displayName(card.container)}: ${card.opens}`,
    ),
    item(mark(null), LABELS.plainTerminal, () => void open(null)),
    ...(above
      ? [item(
        mark(null),
        LABELS.terminalIn(above),
        () => void start({ type: 'new_shell', cwd: above }),
      )]
      : []),
    ...(host && hostShell
      ? [item(
        mark(null),
        LABELS.openSshHostTerminal,
        () => void start({ type: 'new_host_shell' }),
      )]
      : []),
    ...AGENT_IDS.map((id) =>
      item(mark(id), LABELS.agents[id], () => void open(id))
    ),
  );
}

function pastSheet(card) {
  const resume = async (s) => {
    try {
      const r = await call({
        type: 'resume_session',
        container: card.container.id,
        agent: s.agent,
        session: s.session,
      });
      go({ v: 'term', container: card.container.id, pane_id: r.pane_id });
    } catch (e) {
      errorToast(`Could not resume it: ${message(e)}`);
      void loadPast(card.container.id);
    }
  };
  openSheet(
    h('p', { class: 'head' }, `Past sessions in ${repoName(card.repo)}`),
    ...pastOf(card).map((s) =>
      item(
        mark(s.agent),
        s.title,
        () => void resume(s),
        sessionAge(s.updatedAt, Date.now()),
      )
    ),
  );
}

function cardHead(card, many) {
  const { container: c, repo } = card;
  const name = displayName(c);
  if (c.thisMachine) {
    return h(
      'div',
      { class: 'card-head' },
      title(name, LABELS.hostTerminals),
      iconButton(
        'plus',
        `New terminal on ${name}`,
        () => void openOnThisMachine(c.id),
        'icon add',
      ),
    );
  }
  if (card.opens) {
    return h(
      'div',
      { class: 'card-head' },
      title(name, card.opens),
      iconButton(
        'plus',
        `New terminal or agent in ${card.opens} of ${name}`,
        () => addSheet(card),
        'icon add',
      ),
    );
  }
  const where = !repo || (many && name !== repoName(repo)) ? name : '';
  return h(
    'div',
    { class: 'card-head' },
    title(
      repo ? repoName(repo) : 'Outside any repo',
      [repo ? branchOf(repo) : '', where].filter((s) => s).join(' · '),
    ),
    ...gitButtons(c.localFolder, repo),
    ...(pastOf(card).length > 0
      ? [
        iconButton(
          'past',
          `Past sessions in ${repoName(repo)}`,
          () => pastSheet(card),
        ),
      ]
      : []),
    ...(repo
      ? [iconButton(
        'plus',
        `New terminal or agent in ${repoName(repo)}`,
        () => addSheet(card),
        'icon add',
      )]
      : []),
  );
}

function paneRow(card, pane) {
  const status = pane.agent ? agentStatus(pane) : null;
  return h(
    'button',
    {
      type: 'button',
      class: `row ${status ?? ''}`,
      onclick: () =>
        go({
          v: 'term',
          container: card.container.id,
          pane_id: pane.pane_id,
        }),
    },
    mark(pane.agent),
    h('span', { class: 'label' }, paneName(pane)),
    h(
      'span',
      { class: `end s-${status}` },
      status ? STATUS[status] : '',
    ),
  );
}

/** Where Home was scrolled to, for coming back to it. */
let homeScroll = 0;

/** A `refresh_containers` is on its way. */
let refreshing = false;

/**
 * Looks for containers, projects and their repos again (a repo just cloned, say). Without a
 * connection, tries that again now.
 */
async function refresh() {
  if (!online) {
    reconnect();
    return;
  }
  if (refreshing) return;
  refreshing = true;
  screen.update();
  try {
    await call({ type: 'refresh_containers' });
  } catch (e) {
    errorToast(`Could not refresh: ${message(e)}`);
  } finally {
    refreshing = false;
    screen.update();
  }
}

// ---------------------------------------------------------------------------------------------
// Light and dark
// ---------------------------------------------------------------------------------------------

const $root = document.documentElement;
/** Also read by `phone-mode.js`. */
const MODE_KEY = 'devc-web-phone-mode';
const OS_LIGHT = matchMedia('(prefers-color-scheme: light)');

/** The browser's bars: `phone.html`'s color for the chosen mode, or for the phone's own. */
function colorBars() {
  const chosen = $root.dataset.chosenMode;
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  ['light', 'dark'].forEach((mode, i) => {
    metas[i].setAttribute(
      'media',
      !chosen
        ? `(prefers-color-scheme: ${mode})`
        : chosen === mode
        ? 'all'
        : 'not all',
    );
  });
}
colorBars();

/** Switches light and dark. Back at the phone's own setting, the page follows it again. */
function switchMode() {
  const mode = $root.dataset.mode === 'light' ? 'dark' : 'light';
  const own = mode === (OS_LIGHT.matches ? 'light' : 'dark');
  if (own) delete $root.dataset.chosenMode;
  else $root.dataset.chosenMode = mode;
  try {
    if (own) localStorage.removeItem(MODE_KEY);
    else localStorage.setItem(MODE_KEY, mode);
  } catch { /* storage unavailable: until the page is reloaded */ }
  colorBars();
  applyTheme();
}

function homeScreen() {
  const $offline = h('span', { class: 'offline', role: 'status' });
  const $list = h('div', { class: 'scroll' });
  const $refresh = iconButton('refresh', 'Refresh', () => void refresh());
  const $mode = iconButton('moon', '', switchMode);
  let mode = '';
  $view.append(
    h('header', {}, h('h1', {}, 'Repos'), $offline, $mode, $refresh),
    $list,
  );
  /** @type {string[]} */
  let order = [];
  let touchedAt = 0;
  let down = false;
  let missed = false;
  let drawn = '';
  let timer = /** @type {ReturnType<typeof setTimeout> | undefined} */ (
    undefined
  );
  // Nothing is redrawn under a finger: the tap would land on what replaced the row.
  const onTouch = (isDown) => {
    down = isDown;
    touchedAt = Date.now();
    clearTimeout(timer);
    // After the click a release makes.
    if (!down && missed) setTimeout(update, 50);
    timer = setTimeout(update, HOLD_ORDER_MS + 50);
  };
  $list.addEventListener('pointerdown', () => onTouch(true));
  const release = () => down && onTouch(false);
  addEventListener('pointerup', release);
  addEventListener('pointercancel', release);
  $list.addEventListener('scroll', () => {
    homeScroll = $list.scrollTop;
    if (order.length > 0) onTouch(down);
  }, { passive: true });

  function problem() {
    if (noToken) {
      return 'Open the phone link that devc web prints on the computer.';
    }
    if (failures > 2) {
      return "Can't reach devc web. If it is running, open its phone link again.";
    }
    return 'Connecting…';
  }

  function update() {
    missed = down;
    if (mode !== $root.dataset.mode) {
      mode = $root.dataset.mode ?? 'dark';
      const other = mode === 'light' ? 'dark' : 'light';
      $mode.replaceChildren(icon(other === 'light' ? 'sun' : 'moon'));
      $mode.setAttribute('aria-label', `Switch to ${other} mode`);
    }
    $refresh.classList.toggle('busy', refreshing);
    $refresh.setAttribute('aria-busy', String(refreshing));
    $offline.textContent = online || drawn === '' ? '' : 'Reconnecting…';
    if (down) return;
    if (!online || !told()) {
      if (drawn === '') {
        $list.replaceChildren(h('p', { class: 'note' }, problem()));
      }
      return;
    }
    let shown = cards();
    const held = Date.now() - touchedAt < HOLD_ORDER_MS;
    if (held) shown = holdOrder(shown, order);
    order = shown.map((c) => c.key);
    const others = [...containers.values()].filter((c) =>
      c.state !== 'connected'
    );
    const key = JSON.stringify([
      shown.map((c) => [
        c.key,
        c.repo,
        c.opens,
        c.panes.map((p) => [
          p.pane_id,
          p.agent,
          p.agent_status,
          paneName(p),
        ]),
        pastOf(c).length > 0,
      ]),
      others,
    ]);
    if (key === drawn) return;
    drawn = key;
    const many = new Set(shown.map((c) => c.container.id)).size > 1;
    const busy = shown.filter((c) => c.panes.length > 0);
    const quiet = shown.filter((c) => c.panes.length === 0);
    const top = homeScroll;
    $list.replaceChildren(
      ...busy.map((c) =>
        h(
          'section',
          { class: 'card' },
          cardHead(c, many),
          ...c.panes.map((p) => paneRow(c, p)),
        )
      ),
      ...(quiet.length > 0
        ? [
          h('h2', {}, 'Nothing running'),
          h(
            'section',
            { class: 'card quiet' },
            ...quiet.map((c) => cardHead(c, many)),
          ),
        ]
        : []),
      ...others.map((c) =>
        h(
          'p',
          { class: 'note' },
          `${displayName(c)}: ${c.error ?? c.state}`,
        )
      ),
      ...(shown.length + others.length === 0
        ? [h('p', { class: 'note' }, 'No sandbox or container is running.')]
        : []),
    );
    $list.scrollTop = top;
  }

  return {
    update,
    leave() {
      clearTimeout(timer);
      removeEventListener('pointerup', release);
      removeEventListener('pointercancel', release);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// A terminal
// ---------------------------------------------------------------------------------------------

/** Unsent messages, by container and terminal. */
const drafts = new Map();
let wide = false;

/** Copies `text` where browsers have no `navigator.clipboard`: a page over plain HTTP (`webLan`). */
function copyWithoutClipboard(/** @type {string} */ text) {
  const focused = document.activeElement;
  // Read-only and off screen: selecting it brings up no keyboard and scrolls nothing.
  const $copy = document.createElement('textarea');
  $copy.value = text;
  $copy.readOnly = true;
  $copy.style.cssText = 'position:fixed;top:0;left:-9999px;font-size:16px';
  document.body.append($copy);
  $copy.select();
  $copy.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch { /* refused, as it is without a tap */ }
  $copy.remove();
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  return copied;
}

function blobBase64(/** @type {Blob} */ blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Scrolls the terminal by a finger's up and down over `el`, a line at a time. A flick runs on a little. Taps and sideways
 * swipes are left alone.
 */
function touchScroll(el, renderer) {
  let last = /** @type {{x: number, y: number, t: number} | null} */ (null);
  let moving = false;
  let rest = 0;
  let speed = 0;
  let frame = 0;
  const scroll = (px, x, y) => {
    const m = renderer.metrics();
    if (!m || !m.cellHeight) return;
    rest += px;
    const lines = Math.trunc(rest / m.cellHeight);
    rest -= lines * m.cellHeight;
    if (lines !== 0) renderer.scroll(lines, x, y);
  };
  el.addEventListener('touchstart', (e) => {
    cancelAnimationFrame(frame);
    const t = e.touches[0];
    last = e.touches.length === 1
      ? { x: t.clientX, y: t.clientY, t: e.timeStamp }
      : null;
    moving = false;
    rest = 0;
    speed = 0;
  }, { capture: true, passive: true });
  el.addEventListener('touchmove', (e) => {
    // xterm.js scrolls by touch too, but only its own scrollback.
    e.stopPropagation();
    if (!last) return;
    const t = e.touches[0];
    const dy = last.y - t.clientY;
    if (
      !moving &&
      (Math.abs(dy) < 6 || Math.abs(dy) < Math.abs(last.x - t.clientX))
    ) return;
    moving = true;
    if (e.cancelable) e.preventDefault();
    const dt = Math.max(1, e.timeStamp - last.t);
    speed = 0.7 * (dy / dt) + 0.3 * speed;
    last = { x: t.clientX, y: t.clientY, t: e.timeStamp };
    scroll(dy, t.clientX, t.clientY);
  }, { capture: true, passive: false });
  el.addEventListener('touchend', (e) => {
    if (!moving || !last) return;
    // A drag is no tap: no click, so no keyboard.
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    const { x, y } = last;
    if (e.timeStamp - last.t > 60) return;
    let then = performance.now();
    const glide = (now) => {
      const dt = now - then;
      then = now;
      scroll(speed * dt, x, y);
      speed *= Math.exp(-dt / 300);
      if (Math.abs(speed) > 0.05) frame = requestAnimationFrame(glide);
    };
    frame = requestAnimationFrame(glide);
  }, { capture: true, passive: false });
  return () => cancelAnimationFrame(frame);
}

function termScreen({ container, pane_id }) {
  const target = { container, pane_id };
  const draftKey = `${container}\n${pane_id}`;
  const $head = h('header', { class: 'sub' });
  const $next = h('div', {});
  const $term = h('div', { class: 'term' });
  const $note = h('div', { class: 'term-note', role: 'status' }, 'Opening…');
  const $area = h('div', { class: 'term-area' }, $term, $note);
  const $text = /** @type {HTMLTextAreaElement} */ (h('textarea', {
    rows: '1',
    'aria-label': 'Message',
  }));
  const $send = /** @type {HTMLButtonElement} */ (iconButton(
    'send',
    'Send',
    () => void submit(),
    'icon send',
  ));
  const $file = /** @type {HTMLInputElement} */ (h('input', {
    type: 'file',
    accept: 'image/png,image/jpeg,image/gif,image/webp',
    multiple: true,
    hidden: true,
    onchange: () => void attachImages(),
  }));
  const $keys = h(
    'div',
    { class: 'keys' },
    ...KEYS.map(([label, name, key]) =>
      h('button', {
        type: 'button',
        'aria-label': name,
        onclick: () => type(keyInput(key, renderer.appCursorKeys())),
      }, label)
    ),
  );
  const $compose = h(
    'div',
    { class: 'compose' },
    iconButton('image', 'Add a photo or screenshot', () => $file.click()),
    $file,
    $text,
    $send,
  );
  $view.append($head, $next, $area, $keys, $compose);
  // The keys and Send leave the focus, and so the keyboard, where it is.
  for (const el of [$keys, $send]) {
    el.addEventListener('mousedown', (e) => e.preventDefault());
  }

  const renderer = createRenderer($term);
  // A tap on a URL opens it instead of focusing the terminal. On `click`: Safari lets no other of a
  // tap's events open a tab.
  const urlAt = (/** @type {MouseEvent} */ e) => {
    const cell = cellAt(renderer, e);
    const link = cell && renderer.linkAt(cell);
    return link?.kind === 'url' ? link.url : null;
  };
  for (const kind of ['mousedown', 'mouseup', 'click']) {
    $term.addEventListener(kind, (e) => {
      const url = urlAt(/** @type {MouseEvent} */ (e));
      if (!url) return;
      e.preventDefault();
      e.stopPropagation();
      if (kind === 'click') window.open(url, '_blank', 'noopener,noreferrer');
    }, true);
  }
  const stopScroll = touchScroll($term, renderer);
  let attached = false;
  let ended = false;
  let seen = false;
  let openId = '';
  /** @type {{cols: number, rows: number} | null} */
  let size = null;
  let timer = /** @type {ReturnType<typeof setTimeout> | undefined} */ (
    undefined
  );

  const note = (text) => {
    $note.textContent = text;
    $note.hidden = text === '';
  };

  /** Sends keys to the terminal; says so when it can't. Returns whether it did. */
  function type(data) {
    if (!attached || !socketOpen()) {
      errorToast("This terminal isn't connected");
      return false;
    }
    send({ type: 'input', ...target, bytes: encodeInput(data) });
    return true;
  }

  function submit() {
    const text = $text.value.trim();
    if (!text || !type(wrapPaste(text))) return;
    setTimeout(
      () => send({ type: 'input', ...target, bytes: encodeInput('\r') }),
      ENTER_MS,
    );
    $text.value = '';
    onText();
  }

  function onText() {
    if ($text.value) drafts.set(draftKey, $text.value);
    else drafts.delete(draftKey);
    $text.style.height = 'auto';
    $text.style.height = `${Math.min($text.scrollHeight + 2, 132)}px`;
    $send.disabled = $text.value.trim() === '';
  }

  async function attachImages() {
    const paths = [];
    const files = [...$file.files ?? []];
    $file.value = '';
    const sshHost = findPane(container, target.pane_id)?.ssh_host;
    if (sshHost) {
      errorToast(`Can't attach images to a terminal on ${sshHost}`);
      return;
    }
    if (files.length > 0) toast('Adding…');
    for (const f of files) {
      if (f.size > MAX_IMAGE_BYTES) {
        errorToast(`${f.name} is over 20 MB`);
        continue;
      }
      try {
        const r = await call({
          type: 'attach_image',
          container,
          source: 'paste',
          mime: f.type,
          data: await blobBase64(f),
        });
        paths.push(r.path);
      } catch (e) {
        errorToast(`Could not add it: ${message(e)}`);
      }
    }
    if (paths.length > 0) type(pastePaths(paths));
  }

  renderer.onData((data) => {
    if (attached) {
      send({ type: 'input', ...target, bytes: encodeInput(data) });
    }
  });
  renderer.onAutoData((data) => {
    if (attached) {
      send({ type: 'input_auto', ...target, bytes: encodeInput(data) });
    }
  });
  renderer.onFocus((focused) => {
    if (attached) send({ type: 'focus', ...target, focused });
  });
  renderer.onClipboard((text) => {
    // Browsers allow this only just after a tap; then there is nothing more to do.
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(() => toast('Copied'), () => {});
    } else if (copyWithoutClipboard(text)) toast('Copied');
  });
  $text.addEventListener('input', onText);
  $text.addEventListener('keydown', (e) => {
    // A real keyboard's Enter sends; an on-screen one's starts a new line.
    if (
      e.key === 'Enter' && !e.shiftKey && !e.isComposing &&
      matchMedia('(any-pointer: fine)').matches
    ) {
      e.preventDefault();
      submit();
    }
  });

  function measure() {
    const m = renderer.metrics();
    $term.style.width = wide && m
      ? `${Math.ceil(m.cellWidth * WIDE_COLS) + 20}px`
      : '';
    return renderer.resize();
  }

  const observer = new ResizeObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(refit, RESIZE_MS);
  });
  observer.observe($area);

  function refit() {
    const next = measure();
    if (!next || (size?.cols === next.cols && size?.rows === next.rows)) return;
    size = next;
    if (attached) send({ type: 'resize', ...target, ...next });
  }

  function menu() {
    const pane = findPane(container, pane_id);
    const what = pane?.agent ? 'session' : 'terminal';
    openSheet(
      item(null, wide ? 'Fit to phone' : 'Show at computer width', () => {
        wide = !wide;
        refit();
      }),
      item(
        null,
        `Close ${what}…`,
        () =>
          openSheet(
            h('p', {}, `Close this ${what}? What it is running ends.`),
            goButton(`Close ${what}`, async () => {
              closeSheet();
              try {
                await call({
                  type: 'request',
                  container,
                  method: 'pane.close',
                  params: { pane_id },
                });
                back();
              } catch (e) {
                errorToast(`Could not close it: ${message(e)}`);
              }
            }, 'go danger'),
          ),
        '',
        'danger-text',
      ),
    );
  }

  let headDrawn = '';
  function update() {
    const pane = findPane(container, pane_id);
    if (!online) {
      attached = false;
      if (!ended) note('Reconnecting…');
      return;
    }
    if (!pane) {
      if ((seen && told()) || (told() && !containers.has(container))) {
        ended = true;
        attached = false;
        note('This terminal has ended.');
      }
      if (headDrawn === '') {
        $head.replaceChildren(
          iconButton('back', 'Back', back),
          title('Terminal'),
        );
      }
      return;
    }
    seen = true;
    ended = false;
    if (!attached) {
      renderer.reset();
      size = measure() ?? { cols: 80, rows: 24 };
      openId = nextId('o');
      attached = true;
      send({ type: 'open', id: openId, ...target, ...size });
      note('');
    }
    const all = cards();
    const card = all.find((c) =>
      c.container.id === container && c.panes.includes(pane)
    );
    const repo = card?.repo;
    const status = pane.agent ? agentStatus(pane) : null;
    const waiting = all.flatMap((c) => c.panes.map((p) => ({ c, p })))
      .find(({ p }) => p !== pane && p.agent && agentStatus(p) === 'blocked');
    const key = JSON.stringify([
      paneName(pane),
      status,
      repo,
      waiting && [waiting.p.pane_id, paneName(waiting.p)],
    ]);
    if (key === headDrawn) return;
    headDrawn = key;
    $text.placeholder = pane.agent
      ? `Message ${LABELS.agents[pane.agent] ?? pane.agent}`
      : 'Type a command';
    // A command is no sentence.
    $text.autocapitalize = pane.agent ? 'sentences' : 'off';
    $text.setAttribute('autocorrect', pane.agent ? 'on' : 'off');
    $text.spellcheck = !!pane.agent;
    $head.replaceChildren(
      iconButton('back', 'Back', back),
      title(
        paneName(pane),
        ...(status
          ? [h('span', { class: `s-${status}` }, STATUS[status]), ' · ']
          : []),
        repo
          ? [repoName(repo), branchOf(repo)].filter((s) => s).join(' · ')
          : displayName(containers.get(container)),
      ),
      ...(repo ? gitButtons(card.container.localFolder, repo) : []),
      iconButton('more', 'More', menu),
    );
    $next.replaceChildren(
      ...(waiting
        ? [h(
          'button',
          {
            type: 'button',
            class: 'next',
            onclick: () =>
              go({
                v: 'term',
                container: waiting.c.container.id,
                pane_id: waiting.p.pane_id,
              }, true),
          },
          h('span', { class: 'label' }, `Also waiting: ${paneName(waiting.p)}`),
          icon('next'),
        )]
        : []),
    );
  }

  $text.value = drafts.get(draftKey) ?? '';
  onText();
  return {
    update,
    message(msg) {
      if (msg.type === 'result' && msg.id === openId && !msg.ok) {
        attached = false;
        ended = true;
        note(msg.error?.message ?? 'Could not open this terminal.');
      }
      if (msg.container !== container || msg.pane_id !== pane_id) return;
      if (msg.type === 'output') renderer.write(decodeBase64(msg.bytes));
      else if (msg.type === 'pane_closed') {
        attached = false;
        ended = true;
        note('This terminal has ended.');
      }
    },
    leave() {
      if (attached) send({ type: 'close', ...target });
      clearTimeout(timer);
      observer.disconnect();
      stopScroll();
      renderer.dispose();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Git: commit, push, pull
// ---------------------------------------------------------------------------------------------

/** Unfinished commit messages, by repo. */
const commitDrafts = new Map();

function commitScreen({ localFolder, folder }) {
  const key = `${localFolder}\n${folder}`;
  const where = { localFolder, root: folder };
  const $head = h('header', { class: 'sub' });
  const $list = h(
    'div',
    { class: 'scroll' },
    h('p', { class: 'note' }, 'Reading changes…'),
  );
  const $text = /** @type {HTMLTextAreaElement} */ (h('textarea', {
    rows: '2',
    placeholder: 'Commit message',
    'aria-label': 'Commit message',
  }));
  const $error = h('pre', { class: 'error', role: 'alert', hidden: true });
  const $commit = /** @type {HTMLButtonElement} */ (goButton(
    'Commit',
    () => void commit(),
  ));
  const $form = h('div', {}, $text, $error, $commit);
  const $push = h('div', {});
  $view.append($head, $list, h('div', { class: 'foot' }, $form, $push));
  $text.value = commitDrafts.get(key) ?? '';
  /** @type {any[] | null} */
  let files = null;
  let staged = 0;
  let busy = false;
  let reading = 0;
  let readFor = '';
  let gone = false;

  const enable = () => {
    $commit.disabled = busy || staged === 0 || $text.value.trim() === '';
    $commit.textContent = staged === 0
      ? 'Pick files to commit'
      : `Commit ${count(staged, 'file')}`;
  };
  $text.addEventListener('input', () => {
    commitDrafts.set(key, $text.value);
    enable();
  });

  async function read() {
    const n = ++reading;
    let r;
    try {
      r = await call({ type: 'uncommitted_files', ...where });
    } catch (e) {
      if (n !== reading || gone) return;
      if (files === null) {
        $list.replaceChildren(h('p', { class: 'note' }, message(e)));
      } else errorToast(`Could not read the changes: ${message(e)}`);
      return;
    }
    if (n !== reading || gone) return;
    files = changedFiles(list(r.staged), list(r.unstaged));
    staged = list(r.staged).length;
    draw(r.truncated === true);
  }

  async function run(work, failed) {
    if (busy) return;
    busy = true;
    enable();
    try {
      await work();
    } catch (e) {
      failed(message(e));
    }
    busy = false;
    enable();
    await read();
  }

  const stage = (f) =>
    run(
      () =>
        call({
          type: f.ticked === 'true' ? 'unstage_files' : 'stage_files',
          ...where,
          paths: [f.path],
        }),
      (why) => errorToast(why),
    );

  const commit = () =>
    run(async () => {
      $error.hidden = true;
      const r = await call({
        type: 'commit_staged',
        ...where,
        message: $text.value,
      });
      $text.value = '';
      commitDrafts.delete(key);
      toast(`Committed ${String(r?.sha ?? '').slice(0, 7)}, not pushed`);
    }, (why) => {
      $error.textContent = why;
      $error.hidden = false;
    });

  function draw(truncated) {
    const top = $list.scrollTop;
    const rows = files ?? [];
    $list.replaceChildren(
      ...(rows.length === 0
        ? [h('p', { class: 'note' }, 'Nothing to commit.')]
        : [
          h('h2', {}, `${staged} of ${count(rows.length, 'file')} staged`),
          h('div', {}, ...rows.map(fileRow)),
        ]),
      ...(truncated
        ? [h('p', { class: 'note' }, 'There are more files than fit here.')]
        : []),
    );
    $list.scrollTop = top;
    $form.hidden = rows.length === 0;
    enable();
  }

  function fileRow(f) {
    const slash = f.path.lastIndexOf('/');
    const name = f.path.slice(slash + 1);
    return h(
      'div',
      { class: 'file' },
      h(
        'button',
        {
          type: 'button',
          class: 'tick',
          role: 'checkbox',
          'aria-checked': f.ticked,
          'aria-label': `Stage ${f.path}`,
          onclick: () => void stage(f),
        },
        h(
          'span',
          {},
          ...(f.ticked === 'false'
            ? []
            : [icon(f.ticked === 'true' ? 'tick' : 'part')]),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'open',
          onclick: () => go({ v: 'diff', localFolder, folder, path: f.path }),
        },
        title(name, f.path.slice(0, Math.max(0, slash))),
        h(
          'span',
          { class: 'stat' },
          ...(f.status === 'conflicted'
            ? [h('span', { class: 'dels' }, 'conflict')]
            : f.untracked
            ? ['new']
            : f.binary
            ? ['binary']
            : [
              h('span', { class: 'adds' }, `+${f.additions}`),
              ' ',
              h('span', { class: 'dels' }, `−${f.deletions}`),
            ]),
        ),
      ),
    );
  }

  function update() {
    const repo = repoOf(localFolder, folder);
    $head.replaceChildren(
      iconButton('back', 'Back', back),
      title(
        'Commit',
        repo
          ? [repoName(repo), branchOf(repo)].filter((s) => s).join(' · ')
          : '',
      ),
      ...(repo ? gitButtons(localFolder, repo, ['changes', 'conflicted']) : []),
    );
    if (!online || !repo) return;
    const ahead = repo.git?.ahead ?? 0;
    $push.replaceChildren(
      ...(files?.length === 0 && ahead > 0
        ? [goButton(
          `Push ${count(ahead, 'commit')}…`,
          () => void pushSheet(localFolder, repo),
        )]
        : []),
    );
    // The server noticed a change: an agent's edit, or a commit from elsewhere.
    const now = JSON.stringify([repo.changes, repo.git?.ahead]);
    if (now !== readFor) {
      readFor = now;
      void read().then(() => {
        if (!gone && files?.length === 0) update();
      });
    }
  }

  enable();
  $form.hidden = true;
  return {
    update,
    message(msg) {
      // Asked before a drop, the answer never comes: ask again.
      if (msg.type === 'hello') readFor = '';
    },
    leave() {
      gone = true;
    },
  };
}

function diffScreen({ localFolder, folder, path }) {
  const $body = h(
    'div',
    { class: 'scroll' },
    h('p', { class: 'note' }, 'Reading…'),
  );
  $view.append(
    h(
      'header',
      { class: 'sub' },
      iconButton('back', 'Back', back),
      title(path.slice(path.lastIndexOf('/') + 1), path),
    ),
    $body,
  );
  let asked = false;
  async function read() {
    let r;
    try {
      r = await call({
        type: 'uncommitted_diff',
        localFolder,
        root: folder,
        path,
      });
    } catch (e) {
      r = { message: message(e) };
    }
    const file = r?.available === true ? r.file : null;
    if (!file?.patch) {
      $body.replaceChildren(
        h(
          'p',
          { class: 'note' },
          file === null
            ? r?.message ?? 'This file has no changes now.'
            : file.tooLarge
            ? 'This diff is too large to show here.'
            : 'No text changes to show.',
        ),
      );
      return;
    }
    const { hunks, rest } = parsePatch(file.patch);
    const sign = { add: '+ ', del: '- ', context: '  ', note: '' };
    $body.replaceChildren(
      h(
        'div',
        { class: 'diff' },
        ...hunks.flatMap((hunk) => [
          h('div', { class: 'hunk' }, hunk.header),
          ...hunk.rows.map((r) =>
            h('div', { class: r.kind }, sign[r.kind] + r.text)
          ),
        ]),
        ...(rest ? [h('div', { class: 'context' }, rest)] : []),
      ),
    );
  }
  return {
    update() {
      if (!online || asked || !repoOf(localFolder, folder)) return;
      asked = true;
      void read();
    },
    message(msg) {
      if (msg.type === 'hello') asked = false;
    },
  };
}

/** Git requests in flight by id: their `*_result` settles them. */
const gitCalls = new Map();

/** `push_repo`, `push_user` or `pull_repo`: resolves with its result, whatever it says. */
function gitCall(msg) {
  const id = nextId('g');
  return new Promise((resolve) => {
    gitCalls.set(id, resolve);
    send({ ...msg, id });
  });
}

function onGitResult(msg) {
  const done = gitCalls.get(msg.id);
  if (!done) return;
  gitCalls.delete(msg.id);
  done(
    msg.type === 'result'
      ? { ok: false, problem: msg.error?.message ?? msg.error?.code }
      : msg,
  );
}

const subjects = (commits) =>
  h('ul', {}, ...commits.map((c) => h('li', {}, c)));

/** The commits a push or pull would move, or why they can't be read. */
async function historyOf(localFolder, folder) {
  try {
    const r = await call({ type: 'git_history', localFolder, folder });
    return r?.problem ? { problem: String(r.problem) } : r;
  } catch (e) {
    return { problem: message(e) };
  }
}

const more = (shown, total) =>
  total > shown ? [`and ${total - shown} more`] : [];

/** Which sheet was asked for last: a slow answer never replaces a newer one. */
let sheetSeq = 0;

/** Shows `head` while `load` reads, then its sheet, unless that was closed meanwhile. */
async function loadingSheet(head, load) {
  const seq = ++sheetSeq;
  openSheet(h('p', { class: 'head' }, head), h('p', {}, 'Reading commits…'));
  const el = $sheet.firstElementChild;
  const children = await load();
  if (seq !== sheetSeq || $sheet.firstElementChild !== el) return;
  openSheet(...children);
}

async function pushSheet(localFolder, repo) {
  if (repo.push === 'user') return await planSheet(localFolder, repo, null);
  const { folder, git } = repo;
  const head = `${repoName(repo)}: ${git.branch} → origin/${git.branch}`;
  await loadingSheet(head, async () => {
    const r = await historyOf(localFolder, folder);
    const commits = list(r.local).map((c) => c.subject);
    return [
      h('p', { class: 'head' }, head),
      r.problem
        ? h('p', { class: 'warn' }, r.problem)
        : subjects([...commits, ...more(commits.length, r.localTotal)]),
      ...(repo.push
        ? [
          goButton(
            `Push ${count(git.ahead, 'commit')}`,
            () => void push(localFolder, repo),
          ),
        ]
        : [
          h(
            'p',
            { class: 'warn' },
            `Can't push here: ${repo.pushUnavailable ?? 'not offered'}`,
          ),
        ]),
    ];
  });
}

/** The user's own push, which the server's plan describes (`push_plan`, `push_user`). */
async function planSheet(localFolder, repo, refused) {
  const { folder } = repo;
  await loadingSheet(`Push ${repoName(repo)}`, async () => {
    let plan;
    try {
      plan = await call({ type: 'push_plan', localFolder, folder });
    } catch (e) {
      plan = { ok: false, problem: message(e) };
    }
    if (!plan?.ok) {
      return [h('p', { class: 'warn' }, plan?.problem ?? 'No push plan')];
    }
    const { heading, commits } = pushPlanText(plan);
    const waived = refused === null ? null : refusalWarning(refused, plan);
    const warnings = [...(waived ? [waived] : []), ...pushPlanWarnings(plan)];
    return [
      h('p', { class: 'head' }, heading),
      subjects(commits),
      ...warnings.map((w) => h('p', { class: 'warn' }, w)),
      ...(canPushPlan(plan)
        ? [goButton('Push', async () => {
          closeSheet();
          toast('Pushing…');
          const r = await gitCall({
            type: 'push_user',
            localFolder,
            folder,
            sha: plan.sha,
          });
          if (r.ok) toast(String(r.message ?? 'Pushed'));
          else errorToast(`Push failed: ${r.problem ?? 'unknown problem'}`);
        })]
        : []),
    ];
  });
}

async function push(localFolder, repo) {
  closeSheet();
  const { folder } = repo;
  if (repo.push === 'confirm') {
    try {
      await call({ type: 'request_push', localFolder, folder });
      toast('Asked devc-desktop: confirm it there');
    } catch (e) {
      errorToast(`Push failed: ${message(e)}`);
    }
    return;
  }
  toast('Pushing…');
  const r = await gitCall({ type: 'push_repo', localFolder, folder });
  if (r.ok) toast(String(r.message ?? 'Pushed'));
  else if (r.confirm) {
    // Refused for something only the user may waive: ask them, as the other pages do.
    await planSheet(localFolder, repo, String(r.problem ?? ''));
  } else if (r.asked) toast(LABELS.pushAsked(String(r.problem ?? '')));
  else errorToast(`Push failed: ${r.problem ?? 'unknown problem'}`);
}

async function pullSheet(localFolder, repo) {
  const { folder, git } = repo;
  const head = `${repoName(repo)}: ${git.branch} ← ${git.upstream}`;
  await loadingSheet(head, async () => {
    const r = await historyOf(localFolder, folder);
    const commits = list(r.incoming).map((c) => c.subject);
    return [
      h('p', { class: 'head' }, head),
      r.problem
        ? h('p', { class: 'warn' }, r.problem)
        : subjects([...commits, ...more(commits.length, r.incomingTotal)]),
      git.ahead > 0
        ? h(
          'p',
          { class: 'warn' },
          'This branch also has commits of its own. Merge or rebase in a terminal, or ask an agent to.',
        )
        : goButton(`Pull ${count(git.behind, 'commit')}`, async () => {
          closeSheet();
          toast('Pulling…');
          const p = await gitCall({ type: 'pull_repo', localFolder, folder });
          if (p.ok) toast('Pulled');
          else errorToast(`Pull failed: ${p.problem ?? 'unknown problem'}`);
        }),
    ];
  });
}

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------

let queued = false;
/** Redraws once for a burst of messages. */
function queueUpdate() {
  if (queued) return;
  queued = true;
  setTimeout(() => {
    queued = false;
    screen.update();
  }, 50);
}

onServerMessage((msg) => {
  switch (msg.type) {
    case 'hello':
      containersTold = false;
      projectsTold = false;
      send({ type: 'watch_this_machine' });
      break;
    case 'containers':
      if (!containersTold) {
        containersTold = true;
        toldAt = Date.now();
        // Past waiting for every snapshot, draw what there is.
        setTimeout(queueUpdate, 2100);
      }
      break;
    case 'projects':
      projectsTold = true;
      break;
    case 'snapshot':
      if (
        !containers.get(msg.container)?.thisMachine &&
        !pastSessions.has(msg.container)
      ) {
        pastSessions.set(msg.container, []);
        void loadPast(msg.container);
      }
      break;
    case 'result':
    case 'push_result':
    case 'pull_result':
      onGitResult(msg);
      break;
  }
  screen.message?.(msg);
  if (msg.type !== 'output') queueUpdate();
});

// The phone's own mode can change too.
addEventListener('devc-theme', () => screen.update());

onConnectionChange((state) => {
  noToken = state === 'no-token';
  if (state === 'open') failures = 0;
  if (state === 'closed') {
    // Its answer is never coming.
    refreshing = false;
    if (!online) failures++;
    for (const done of gitCalls.values()) {
      done({ ok: false, problem: 'the connection dropped; check the repo' });
    }
    gitCalls.clear();
    pastSessions.clear();
  }
  online = state === 'open';
  queueUpdate();
});

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > STALE_MS) reconnect();
});

// An iPhone's keyboard covers the page rather than resizing it: fit the page to what is left.
const viewport = window.visualViewport;
if (viewport) {
  const fit = () => {
    $app.style.height = `${viewport.height}px`;
    $app.style.top = `${viewport.offsetTop}px`;
    $app.classList.toggle('typing', innerHeight - viewport.height > 120);
  };
  viewport.addEventListener('resize', fit);
  viewport.addEventListener('scroll', fit);
  fit();
}

reportVisibleRepos(true, []);
show(history.state?.at ?? { v: 'home' });
connect();
