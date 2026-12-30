// The `devc web` page's DOM helpers and widgets, shared by the sidebar (`sidebar.js`) and the
// tiling area (`tiles.js`): `h`, toasts, menus, the confirm and prompt dialogs (never the
// browser's), icons and row parts, the labels the page shows (`LABELS`), and the release of
// `boot.js`'s guard.

import { agentStatus, statusShort } from './lib/sidebar.js';
import { AGENT_MARKS, terminalIconKind } from './lib/agent_icons.js';
import { trimDividers } from './lib/menu.js';
import { splitMarkers } from './lib/pr_tree.js';
import {
  canPushPlan,
  pushPlanText,
  pushPlanWarnings,
  refusalWarning,
} from './lib/push_plan.js';
import { hostOs } from './client.js';

/** Set once the first `containers` has rendered: `client_ready` sent, boot guard released. */
export let booted = false;
const $menu = /** @type {HTMLElement} */ (document.getElementById('menu'));
const $toasts = /** @type {HTMLElement} */ (document.getElementById('toasts'));

/** @param {string} tag @param {Record<string, any>} [attrs] @param {...(Node|string)} children */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.setAttribute('style', v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children);
  return el;
}

/**
 * Where a page whose tiling area is another page's (`/sidebar`, `/containers`) sends its toasts,
 * so they show in the app's corner rather than over its own part of the window: returns false
 * when none can take it, and the toast shows here. Set by {@link setToastRelay}.
 *
 * @type {((message: string, error: boolean) => boolean) | null}
 */
let toastRelay = null;

/** Sends this page's toasts (those without an action) to `relay` while it takes them. */
export function setToastRelay(
  /** @type {(message: string, error: boolean) => boolean} */ relay,
) {
  toastRelay = relay;
}

/**
 * A message in the corner for a few seconds, with a close button that dismisses it. With `action`, it
 * carries a button that runs it (and dismisses the toast), and stays a little longer. A page
 * with a {@link setToastRelay} sends one without an action there instead.
 *
 * @param {string} message @param {{label: string, run: () => void}} [action]
 */
export function toast(message, action) {
  if (!action && toastRelay?.(message, false)) return;
  showToast(message, action, false);
}

/** A {@link toast} for a failure: outlined as an error. @param {string} message */
export function errorToast(message) {
  if (toastRelay?.(message, true)) return;
  showToast(message, undefined, true);
}

/**
 * A toast on this page, whatever the relay: `/main` shows those relayed to it with this.
 *
 * @param {string} message @param {{label: string, run: () => void} | undefined} action
 * @param {boolean} error
 */
export function showToast(message, action, error) {
  const el = h(
    'div',
    {
      class: error ? 'toast error' : 'toast',
      role: error ? 'alert' : 'status',
    },
    h('span', { class: 'toast-text' }, message),
  );
  if (action) {
    el.append(h('button', {
      type: 'button',
      class: 'toast-action',
      onclick: () => {
        el.remove();
        action.run();
      },
    }, action.label));
  }
  el.append(h('button', {
    type: 'button',
    class: 'toast-close',
    title: 'Dismiss',
    'aria-label': 'Dismiss',
    onclick: () => el.remove(),
  }, svgIcon('close')));
  $toasts.append(el);
  setTimeout(() => el.remove(), action ? 12000 : 6000);
}

/** Releases `boot.js`'s guard: from here on, errors are toasts, not its overlay. */
export function markBooted() {
  if (booted) return;
  booted = true;
  /** @type {any} */ (window).__devcBooted?.();
}

/**
 * The endless animations (`style.css`'s `spin` and `pulse`) and the elements that may run one.
 * A render draws its rows anew, and a new element's animation starts from the beginning: a
 * spinner drawn again while it spins would jump back. Each one is started at the document
 * timeline's origin instead, so every copy is at the same point of its turn as the one it
 * replaces, whatever drew it.
 */
const ENDLESS = new Set(['spin', 'pulse']);
const ENDLESS_SELECTOR = '.spinner, .badge';

/** Puts `el`'s endless animations, its pseudo-elements' and its descendants', in phase. */
function phaseLock(/** @type {Element} */ el) {
  for (const a of el.getAnimations({ subtree: true })) {
    if (
      a instanceof CSSAnimation && ENDLESS.has(a.animationName) &&
      a.startTime !== 0
    ) {
      a.startTime = 0;
    }
  }
}

// Run before the next paint (a microtask after the change), so no frame shows a fresh start.
new MutationObserver((records) => {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (!(n instanceof Element) || !n.isConnected) continue;
      if (n.matches(ENDLESS_SELECTOR) || n.querySelector(ENDLESS_SELECTOR)) {
        phaseLock(n);
      }
    }
    // A class or attribute that starts one on an element already there (`data-status`).
    if (
      r.type === 'attributes' && r.target instanceof Element &&
      r.target.matches(ENDLESS_SELECTOR)
    ) {
      phaseLock(r.target);
    }
  }
}).observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['class', 'data-status'],
});

window.addEventListener('error', (e) => {
  if (booted && e.message) errorToast(e.message);
});
window.addEventListener('unhandledrejection', (e) => {
  if (booted) errorToast(String(e.reason?.message ?? e.reason));
});

/** A pane's agent status as a dot and its short word; the agent's name and full status are in the tooltip. */
export function badge(pane) {
  if (!pane?.agent) return '';
  const status = agentStatus(pane);
  return h(
    'span',
    {
      class: 'badge',
      'data-status': status,
      title: `${pane.agent}: ${status}`,
    },
    statusShort(status),
  );
}
/**
 * User-visible names for what the sidebar lists under a container. A *terminal* is a Herdr
 * pane: code and protocol keep saying `pane`, the page says "terminal". Kept here so a rename
 * is one edit.
 */
export const LABELS = {
  files: 'Files',
  fetch: 'Fetch',
  requestPush: 'Push…',
  /** A repo card's menu: devc-desktop opens a host terminal there, once the user confirms it. */
  openHostTerminal: 'Open Host Terminal…',
  /** The same for a remote sandbox: on the machine it is on, over ssh, with nothing to confirm. */
  openSshHostTerminal: 'Open Host Terminal',
  /** A host tile's tab while devc web knows nothing of its shell (a browser, `--live`). */
  hostTile: 'host',
  /** The muted end of a host tile's tab, where a terminal tile's names its container. */
  hostTileWhere: 'host',
  /** A host tile's tooltip, first line. */
  hostTileTooltip: 'Host terminal (devc-desktop)',
  /** In use's box of host tiles, under the cards. */
  hostTerminals: 'Host terminals',
  /** A primary repo card's menu, when `<repo>.worktrees` is in its environment. */
  newWorktree: 'Create Worktree…',
  /** A linked worktree card's menu: `git worktree remove`; the branch stays. */
  deleteWorktree: 'Delete Worktree…',
  /** Why a worktree card's Create Worktree… is greyed out: its main repo isn't listed here. */
  worktreeNoPrimary: (name) =>
    `${name} isn't mounted here: worktrees are made from it`,
  /** Why a worktree item is greyed out while its environment is down. */
  worktreeNotRunning: 'Start the project first: git runs in its environment',
  /** The menu item and the ↑N click: the container's own `gh-push`, the page's push dialog, or devc-desktop's confirmation. */
  push: 'Push',
  /** A clickable ↑N's tooltip: `target` is `<remote>/<branch>`; `creates` when it isn't there yet. */
  pushAhead: (target, creates) =>
    `Push to ${target}${creates ? ' (creates the branch)' : ''}`,
  /** A read-only ↑N's tooltip line. */
  pushUnavailable: (reason) => `Push unavailable: ${reason}`,
  /** A push the server sent to devc-desktop for the user's confirmation. */
  pushAsked: (problem) => `needs your confirmation in devc-desktop: ${problem}`,
  pull: 'Pull',
  /** A PR branch's menu item (`upstream` its `<remote>/<branch>` or `<owner>/<name>:<branch>`). */
  resetTo: (upstream) => `Reset to ${upstream}`,
  /** Its toast's name when it fails. */
  reset: 'Reset',
  /** Its confirmation: `ahead` is how many of the branch's commits the upstream lacks. */
  resetConfirm: (branch, upstream, ahead) =>
    `Reset ${branch} to ${upstream}? Moves ${branch} to the PR's latest commit.` +
    (ahead > 0
      ? ` Drops ${ahead} commit${
        ahead === 1 ? '' : 's'
      } not in it (a rebase leaves the old ones here; git's reflog keeps them).`
      : '') +
    ' Uncommitted changes stay; git stops if one is in the way.',
  /** A faded ↓N / +N's tooltip: `upstream` is `<remote>/<branch>`. */
  fetchUnfetched: (n, upstream) =>
    `Fetch: bring ${n} new commit${n === 1 ? '' : 's'} into ${upstream}`,
  /** A ↓N's tooltip when it pulls. */
  pullBehind: (upstream) => `Pull: fast-forward to ${upstream}`,
  newFile: 'New file…',
  newDraft: 'New untitled file',
  newFolder: 'New folder…',
  renameEntry: 'Rename…',
  deleteEntry: 'Delete…',
  copyPath: 'Copy path',
  /** A terminal's menu: its last copy again, with the rows an app wrapped joined. */
  copyOneLine: 'Copy as one line',
  /** A terminal's menu: its last copy again, without a quote's bar down the left. */
  copyWithoutBars: 'Copy without quote bars',
  /** An agent's terminal menu: its last copy, a quote it copied without bars, as drawn. */
  copyWithBars: 'Copy with quote bars',
  copyContainerPath: 'Copy container path',
  openInCode: 'Open in Code',
  openInJira: (key) => `Open ${key} in Jira`,
  /** Renders a file in a media view; not a preview tile (`keepOpen`), whatever the name. */
  preview: 'Preview',
  previewRight: 'Preview to the right',
  openAsText: 'Open as text',
  /** A rendered diff tile (`DiffRef.view: 'media'`) back to its diff. */
  openAsDiff: 'Open as diff',
  /** A rendered diff that can't be drawn. */
  cantPreview: (/** @type {string} */ why) => `Can't preview: ${why}`,
  /** Read when a menu opens: named for the host's file manager. */
  get reveal() {
    return hostOs === 'darwin'
      ? 'Reveal in Finder'
      : hostOs === 'windows'
      ? 'Reveal in File Explorer'
      : 'Open containing folder';
  },
  /** Pinned files; never "pin" alone, which a project and a preview tile also use. */
  pinned: 'Pinned',
  pinFile: 'Pin file',
  unpinFile: 'Unpin file',
  useAsDashboard: 'Use as dashboard',
  stopDashboard: 'Stop using as dashboard',
  // The header's card-details picker, and its checkboxes (see `CARD_TOKENS`).
  cardTokens: 'Repo card details',
  cardTokenNames: {
    name: 'Repo name',
    branch: 'Branch',
    container: 'Container',
    tag: 'Tag',
  },
  openDashboard: (/** @type {string} */ name) => `Open dashboard (${name})`,
  noDashboard: 'Dashboard: right-click a repo file → Use as dashboard',
  newNote: 'New note…',
  /** The sidebar's filter box. */
  filter: 'Filter',
  tasks: 'Tasks',
  newTask: 'New task…',
  newTaskHere: 'New task here…',
  pinTaskDefault: 'Make these the default for new tasks',
  unpinTaskDefault: 'Default for new tasks: click to clear',
  collapseAll: 'Collapse all',
  noTasks: 'No tasks',
  sentTasks: 'Sent',
  notRouted: 'not routed',
  notRunning: 'The container is not running',
  plainTerminal: 'Terminal',
  /** The phone page's repo menu: a terminal in the sandbox's workspace folder. */
  terminalIn: (/** @type {string} */ folder) => `Terminal in ${folder}`,
  /** The + menu's agents (ids from `lib/agent_icons.js`). */
  agents: {
    claude: 'Claude',
    copilot: 'Copilot',
    pi: 'Pi',
    opencode: 'OpenCode',
  },
  refreshSessions: 'Refresh sessions',
  refreshContainers: 'Refresh containers and repos',
  resumeSession: 'Resume session',
  askAgent: 'Ask agent…',
  showPastSessions: (n) => `Show past sessions (${n})`,
  hidePastSessions: 'Hide past sessions',
  inUse: 'In use',
  showInUse: 'Show in In use',
  pinCard: 'Pin to In use',
  unpinCard: 'Unpin from In use',
  tagCard: 'Tag…',
  changeTag: 'Change tag…',
  removeTag: 'Remove tag',
  tagAs: (tag) => `Tag “${tag}”`,
  taggedAs: (tag) => `Tag: ${tag}`,
  tagPrompt: (name) => `Tag for ${name} (In use can group cards by tag)`,
  repoColor: 'Color…',
  autoRepoColor: 'Auto',
  noRepoColor: 'No color',
  repoColorNames: {
    red: 'Red',
    orange: 'Orange',
    yellow: 'Yellow',
    green: 'Green',
    teal: 'Teal',
    blue: 'Blue',
    purple: 'Purple',
    pink: 'Pink',
  },
  showCommits: 'Show commits and uncommitted changes',
  cardsHidden: (/** @type {number} */ n) =>
    `${n} ${n === 1 ? 'card' : 'cards'} with nothing running hidden`,
  worktreesHidden: (n) => `${n} worktree${n === 1 ? '' : 's'} hidden`,
  copySessionId: 'Copy session id',
  pullRequest: 'Pull request',
  commits: 'Commits',
  hideViewed: 'Hide viewed files',
  showViewed: (n) => `Show viewed files (${n} hidden)`,
  allViewedHidden: (n) => `All ${n} file${n === 1 ? '' : 's'} viewed`,
  flatBySize: 'List files flat, most changed lines first',
  flatBySizeFewest: 'List files flat, fewest changed lines first',
  flatOff: 'List files as a tree',
  sinceViewedOn: 'Show only changes since viewed',
  sinceViewedOff: 'Show all PR changes',
  comparingSince: (n) =>
    `Comparing ${n} file${n === 1 ? '' : 's'} since viewed…`,
  noSinceRecord: (n) =>
    `${n} file${
      n === 1 ? '' : 's'
    } never viewed in devc web or reviewed: left out`,
  noChangesSince: 'No changes since viewed',
  linesSinceViewed: 'Lines changed since viewed',
  testsApart: 'List test files apart',
  testsTogether: 'List test files with the rest',
  tests: 'Tests',
  otherFiles: 'Files',
  otherFilesTitle: 'The files that are not tests',
  testFiles:
    'Test files: in a test/, tests/, __tests__/ or testdata/ folder, or named *.test.*, ' +
    '*.spec.*, *_test.*, *_spec.*, test_*.py, conftest.py, or *Test / *Tests / *Spec ' +
    '(Java, Kotlin, Scala, C#, Swift, Groovy)',
  viewedPercent: (percent, viewed, total) =>
    `${percent}% of the change viewed (${viewed} of ${total} changed line${
      total === 1 ? '' : 's'
    })`,
  /** A diff tile's review threads: where a thread is, and what it is. */
  fileComment: 'File comment',
  line: (n) => `Line ${n}`,
  lines: (a, b) => `Lines ${a}–${b}`,
  wasLine: (n) => `Was line ${n}`,
  wasLines: (a, b) => `Was lines ${a}–${b}`,
  outdated: 'outdated',
  pending: 'pending',
  /** A diff tile's Compare: the PR's patch, or the file since it was marked Viewed or reviewed. */
  compare: 'Compare',
  prChanges: 'PR changes',
  sinceViewed: (age, sha) => `Since viewed ${age} · ${sha}`,
  sinceReview: (age, sha) => `Since your review ${age} · ${sha}`,
  noChangesSinceViewed: 'No changes since you viewed this file',
  noChangesSinceReview: 'No changes since your review',
  changedSinceViewed: 'Changed since you viewed it',
  showChanges: 'Show changes',
  noViewedRecord: 'No record of when you viewed it in devc web',
  tooLargeToCompare: 'Too large to compare',
  wholeFile: 'Whole file',
  wholeFileLoading: 'Loading the whole file…',
  wholeFileUnavailable: (why) => `Whole file unavailable: ${why}`,
  wholeFileMismatch: "the file at the head doesn't match the diff",
  wholeFileTooLarge: (max) => `Too large to show whole (over ${max} lines)`,
  /** A commit diff past the server's patch limit (`git_commit.ts`'s MAX_COMMIT_PATCH). */
  diffTooLarge: 'This diff is too large to show',
  /** A split diff's separator. */
  resizeSplit: 'Drag to resize the sides; double-click to even them',
  /** A commit diff tile's short sha: its tooltip. */
  commitTitle: (author, date, subject) => `${author}, ${date}\n${subject}`,
  comparedWith: (parent) => `Compared with ${parent}`,
  openChangesSinceViewed: 'Open changes since viewed',
  /** A pending review: comments and replies held until it is submitted. */
  commentOnLine: (n) => `Comment on line ${n}`,
  addToReview: 'Add to review',
  addingToReview: 'Adding to review…',
  outsideDiffRefused:
    '(GitHub takes comments on lines outside the diff only where it has turned them on for the repository.)',
  reply: 'Reply',
  posting: 'Posting…',
  edit: 'Edit',
  save: 'Save',
  saving: 'Saving…',
  cancel: 'Cancel',
  deleteComment: 'Delete…',
  deleteCommentConfirm: 'Delete this pending comment?',
  reviewPending: (n) => `Review · ${n} pending`,
  submitReview: 'Submit review…',
  discardReview: 'Discard review…',
  discardReviewConfirm:
    'Discard your pending review and every comment in it? This cannot be undone.',
  discard: 'Discard',
  submitComments: 'Submit comments',
  reviewSummary: 'Review summary (optional)',
  approveOnGitHub: 'Approve or request changes on GitHub',
  openHere: 'Open terminal here',
  revealInProjects: 'Reveal in Projects',
  revealInLayout: 'Reveal in Layout',
  newTerminal: 'New terminal',
  splitRight: 'Split vertically',
  splitBelow: 'Split horizontally',
  newInStack: 'Open terminal in this stack',
  newAtEnd: 'New terminal at end',
  close: 'Close terminal…',
  keepOpen: 'Keep open',
  moveToNewWindow: 'Move to New Window',
  zenOn: 'Zen mode',
  zenOff: 'Leave zen mode',
  closeRequest: 'Close terminal',
  rename: 'Rename terminal',
  renamePrompt: 'Terminal name',
  closed: 'Terminal closed',
  clickToOpen: 'Click a terminal in the sidebar to open it here.',
  dragHere: 'Drag a terminal here, or click one in the sidebar.',
};

export function chevron() {
  return h('span', { class: 'chevron', 'aria-hidden': 'true' });
}

/** A row's right-hand side: its badge, then buttons shown on hover. */
export function rowTrail(...children) {
  return h('span', { class: 'row-trail' }, ...children);
}

/**
 * A row's hover buttons. They show over the row's right end rather than beside its badge, so
 * nothing on the row moves when they appear.
 */
export function hoverActions(...buttons) {
  return h('span', { class: 'row-hover' }, ...buttons);
}

const ICON_PATHS = {
  close: 'M4 4l8 8M12 4l-8 8',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  pin: 'M5.5 2.5h5M6.5 2.5v4L4.5 9h7l-2-2.5v-4M8 9v4.5',
  play: 'M5.5 3.5v9l7-4.5z',
  stop: 'M4.5 4.5h7v7h-7z',
  project: 'M8 2.5l5 2.75v5.5L8 13.5l-5-2.75v-5.5zM3 5.25L8 8l5-2.75M8 8v5.5',
  // Four corners: zen mode, the focused tile filling the tiling area.
  zen: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  // A window with a `>_` prompt: a shell.
  terminal: 'M2 3h12v10H2zM4.5 6.5L6.5 8l-2 1.5M8 10.5h3',
  // A robot head: an agent without a mark of its own.
  agent: 'M3 6h10v7H3zM8 3v3M6 9.5v.01M10 9.5v.01M1.5 9v1.5M14.5 9v1.5',
  // A page with a folded corner: a file tile.
  file: 'M4 1.5h5l3 3v10H4zM9 1.5v3h3',
  // A page with an arrow through its side: open a changed file as it is now.
  openFile: 'M10.5 7.5V4.5l-3-3h-5v13h8v-2M7.5 1.5v3h3M6 10h8.5M12.5 8l2 2-2 2',
  // A page of lines: send a task for a plan.
  plan: 'M4 2h8v12H4zM6 5h4M6 7.5h4M6 10h2.5',
  // `</>`: send a task to be implemented.
  implement: 'M5.5 5L2.5 8l3 3M10.5 5l3 3-3 3M9 3.5l-2 9',
  // A checklist: a new task.
  task: 'M3 4l1.2 1.2L6.5 3M8.5 4.5H13M3 9l1.2 1.2L6.5 8M8.5 9.5H13',
  // « and »: hide or show the sidebar (the corner toggle, as `index.html`'s).
  sidebarHide: 'M12 4l-4 4 4 4M7.5 4l-4 4 4 4',
  sidebarShow: 'M4 4l4 4-4 4M8.5 4l4 4-4 4',
  // Two stacked squares, a minus on the front one: a section's Collapse all (VS Code's).
  collapseAll: 'M5.5 2.5h8v8M2.5 5.5h8v8h-8zM4.5 9.5h4',
  // A circular arrow: list again.
  refresh: 'M13 8a5 5 0 1 1-1.5-3.55M13 2.5v3h-3',
  // A commit on its line: a repo card's commits.
  commits:
    'M8 1.5v3.75M8 10.75v3.75M5.25 8a2.75 2.75 0 1 0 5.5 0a2.75 2.75 0 1 0-5.5 0',
  // A clock, its rim an arrow turning back: past sessions.
  history: 'M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.5H5M8 5v3l2 1.5',
  // An arrow out of a box: open on github.com.
  external: 'M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4',
  // Two commits on a line, a third's line curving back into it: a repo card's pull request.
  pullRequest:
    'M3 3.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M3 12.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0' +
    'M10 12.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7.5' +
    'M9 3L7.5 4.5L9 6',
  // An eye: a PR's Hide viewed files.
  viewed: 'M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z' +
    'M6 8a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  // A clock face: a PR's files as changed since viewed.
  sinceViewed: 'M2.5 8a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0-11 0M8 4.5V8h2.5',
  // Bars, longest first: a PR's files flat, by size.
  flatBySize: 'M2.5 4h11M2.5 8h7.5M2.5 12h4',
  // A flask: a PR's test files apart.
  tests: 'M6 2.5h4M6.5 2.5v4L3 13.5h10L9.5 6.5v-4M4.5 10.5h7',
  // The same bars, shortest first: fewest changed lines first.
  flatBySizeFewest: 'M2.5 4h4M2.5 8h7.5M2.5 12h11',
  // A speech bubble holding a question mark: ask an agent about a file.
  ask:
    'M2.5 2.5h11v8H8l-3 3v-3H2.5zM6.5 5.25a1.5 1.5 0 1 1 2.1 1.4c-.4.2-.6.5-.6.85M8 8.6v.01',
  // A folder with a tab: a repo card's files.
  folder: 'M1.5 3.5h5L8 5h6.5v8h-13z',
  // A laptop: a project on this machine (the `project` cube marks one in a container).
  machine: 'M3 3.5h10v7H3zM1.5 12.5h13',
};

/**
 * A 14px leading icon for a terminal (its pane's `agent`: that agent's mark, a generic agent
 * glyph, or a shell's) or, with `kind` 'file', for a file tile.
 *
 * @param {{agent?: string | null, kind?: 'file', empty?: boolean}} what
 */
export function rowIcon({ agent, kind, empty }) {
  const which = kind ?? terminalIconKind(agent);
  let svg;
  if (which === 'terminal' || which === 'agent' || which === 'file') {
    svg = svgIcon(which);
    svg.setAttribute('data-stroked', '');
  } else {
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of AGENT_MARKS[which].paths) {
      const path = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'path',
      );
      path.setAttribute('d', d);
      svg.append(path);
    }
  }
  return h(
    'span',
    {
      class: 'term-icon',
      'data-kind': which,
      'data-empty': empty || undefined,
    },
    svg,
  );
}

/** @param {keyof ICON_PATHS} icon */
export function svgIcon(icon) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICON_PATHS[icon]);
  svg.append(path);
  return svg;
}

/**
 * A small icon button for a sidebar row, shown on hover. It stops its clicks (and the
 * mousedown that would start a Golden Layout drag) from reaching the row.
 *
 * @param {keyof ICON_PATHS} icon @param {string} title @param {() => void} action
 */
export function iconButton(icon, title, action) {
  const svg = svgIcon(icon);
  const stop = (e) => e.stopPropagation();
  return h('button', {
    type: 'button',
    class: 'icon-btn',
    'data-icon': icon,
    title,
    'aria-label': title,
    onmousedown: stop,
    onpointerdown: stop,
    onclick: (e) => {
      e.stopPropagation();
      action();
    },
  }, svg);
}

/**
 * Shows `button` busy while what it started is in flight (`on`), or not again: disabled, with a
 * spinner before its label, in place of an {@link iconButton}'s icon. Returns `button`.
 *
 * @template {HTMLElement} B @param {B} button @param {boolean} on @returns {B}
 */
export function setButtonBusy(button, on) {
  /** @type {HTMLButtonElement} */ (/** @type {unknown} */ (button)).disabled =
    on;
  if (on) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
  const spinner = button.querySelector(':scope > .spinner');
  if (on && !spinner) {
    button.prepend(h('span', { class: 'spinner', 'aria-hidden': 'true' }));
  } else if (!on) spinner?.remove();
  return button;
}

/** `text` with its bidi controls and zero-width characters shown as markers (`splitMarkers`). */
export function markedText(text) {
  return splitMarkers(String(text ?? '')).map((part) =>
    typeof part === 'string' ? part : h('span', {
      class: 'invisible-mark',
      title: 'An invisible or direction-changing character',
    }, part.marker)
  );
}

/** `+a −d`. */
export function diffStat(file) {
  return `+${file.additions} −${file.deletions}`;
}

// ---------------------------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------------------------

/**
 * Asks a yes/no question in a modal `<dialog>`, never the browser's `confirm()`: the desktop app
 * shows devc web with native dialogs turned off, where `confirm()` would answer no unasked.
 * Resolves true on the OK button (or Enter on it), false on Cancel or Escape.
 *
 * @param {string} message
 * @param {{okLabel?: string, danger?: boolean}} [opts]
 * @returns {Promise<boolean>}
 */
export function confirmDialog(
  message,
  { okLabel = 'OK', danger = false } = {},
) {
  return askDialog(message, null, okLabel, danger).then((v) => v !== null);
}

/**
 * Asks for a line of text in a modal `<dialog>`, never the browser's `prompt()` (see
 * {@link confirmDialog}). Resolves the text on OK or Enter, `null` on Cancel or Escape.
 *
 * @param {string} message
 * @param {string} [defaultValue]
 * @returns {Promise<string | null>}
 */
export function promptDialog(message, defaultValue = '') {
  return askDialog(message, defaultValue, 'OK', false);
}

/**
 * Asks for a pending review's summary before it is submitted as a Comment: a textarea, **Submit
 * comments**, and a link to the PR's Files tab on GitHub, where approving or requesting changes
 * is done (devc web never does either). Resolves the summary (`''` for none) on Submit, `null`
 * on Cancel or Escape.
 *
 * @param {string} prUrl
 * @returns {Promise<string | null>}
 */
export function reviewDialog(prUrl) {
  return new Promise((resolve) => {
    let answer = null;
    const $body = /** @type {HTMLTextAreaElement} */ (h('textarea', {
      class: 'review-body',
      rows: '6',
      'aria-label': LABELS.reviewSummary,
      placeholder: LABELS.reviewSummary,
      onkeydown: (e) => {
        if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        ok();
      },
    }));
    const ok = () => {
      answer = $body.value;
      el.close();
    };
    const el = /** @type {HTMLDialogElement} */ (h(
      'dialog',
      {
        class: 'dialog ask review-dialog',
        'aria-label': LABELS.submitReview,
        onclose: () => {
          el.remove();
          resolve(answer);
        },
      },
      h(
        'div',
        { class: 'ask-body' },
        h('p', { class: 'ask-message' }, LABELS.submitReview.replace(/…$/, '')),
        $body,
        h('a', {
          class: 'review-github',
          href: `${prUrl}/files`,
          target: '_blank',
          rel: 'noopener',
        }, LABELS.approveOnGitHub),
      ),
      h(
        'footer',
        { class: 'dialog-footer ask-footer' },
        h(
          'button',
          { type: 'button', onclick: () => el.close() },
          LABELS.cancel,
        ),
        h(
          'button',
          { type: 'button', class: 'primary', onclick: ok },
          LABELS.submitComments,
        ),
      ),
    ));
    document.body.append(el);
    el.showModal();
    $body.focus();
  });
}

/**
 * A trusted page's Push (`push: 'user'`): what the push would send (`push_plan`'s answer) and
 * its warnings, `refused` (the container's own `gh-push` refusal this push would waive, when
 * there is one) among them as what the push does (`refusalWarning`). **Push** is offered only when the recipe would take it. Resolves true on Push,
 * false on Cancel or Escape. Everything from the repo is text, never markup.
 *
 * @param {Extract<import('./lib/push_plan.js').PushPlan, {ok: true}>} plan
 * @param {string | null} refused
 * @returns {Promise<boolean>}
 */
export function pushDialog(plan, refused) {
  return new Promise((resolve) => {
    let answer = false;
    const { heading, commits } = pushPlanText(plan);
    const waived = refused ? refusalWarning(refused, plan) : null;
    const warnings = [
      ...(waived ? [waived] : []),
      ...pushPlanWarnings(plan),
    ];
    const pushable = canPushPlan(plan);
    const $ok = /** @type {HTMLButtonElement} */ (h('button', {
      type: 'button',
      class: 'primary',
      onclick: () => {
        answer = true;
        el.close();
      },
    }, LABELS.push));
    $ok.disabled = !pushable;
    const el = /** @type {HTMLDialogElement} */ (h(
      'dialog',
      {
        class: 'dialog ask push-dialog',
        'aria-label': heading,
        onclose: () => {
          el.remove();
          resolve(answer);
        },
      },
      h(
        'div',
        { class: 'ask-body' },
        h('p', { class: 'ask-message' }, heading),
        ...(warnings.length > 0
          ? [h(
            'ul',
            { class: 'push-warnings' },
            ...warnings.map((w) => h('li', {}, w)),
          )]
          : []),
        ...(commits.length > 0
          ? [h(
            'ul',
            { class: 'push-commits' },
            ...commits.map((c) => h('li', {}, c)),
          )]
          : []),
      ),
      h(
        'footer',
        { class: 'dialog-footer ask-footer' },
        h(
          'button',
          { type: 'button', onclick: () => el.close() },
          LABELS.cancel,
        ),
        $ok,
      ),
    ));
    document.body.append(el);
    el.showModal();
    if (pushable) $ok.focus();
  });
}

/**
 * The one dialog behind {@link confirmDialog} and {@link promptDialog}: with `value` (a string)
 * it has a text field. Resolves the field's text (`''` without one) on OK, `null` otherwise. The
 * message is text, never markup.
 *
 * @param {string} message @param {string | null} value
 * @param {string} okLabel @param {boolean} danger
 * @returns {Promise<string | null>}
 */
function askDialog(message, value, okLabel, danger) {
  return new Promise((resolve) => {
    let answer = null;
    const $input = value === null ? null : /** @type {HTMLInputElement} */ (h(
      'input',
      {
        type: 'text',
        class: 'ask-input',
        spellcheck: 'false',
        autocomplete: 'off',
        'aria-label': message,
        onkeydown: (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          ok();
        },
      },
    ));
    if ($input) $input.value = value ?? '';
    const ok = () => {
      answer = $input ? $input.value : '';
      el.close();
    };
    const $ok = /** @type {HTMLButtonElement} */ (h('button', {
      type: 'button',
      class: danger ? 'primary danger' : 'primary',
      onclick: ok,
    }, okLabel));
    const el = /** @type {HTMLDialogElement} */ (h(
      'dialog',
      {
        class: 'dialog ask',
        'aria-label': message,
        onclose: () => {
          el.remove();
          resolve(answer);
        },
      },
      h(
        'div',
        { class: 'ask-body' },
        h('p', { class: 'ask-message' }, message),
        // `append` would write out a null as text.
        ...($input ? [$input] : []),
      ),
      h(
        'footer',
        { class: 'dialog-footer ask-footer' },
        h('button', { type: 'button', onclick: () => el.close() }, 'Cancel'),
        $ok,
      ),
    ));
    document.body.append(el);
    el.showModal();
    if ($input) {
      $input.focus();
      $input.select();
    } else {
      $ok.focus();
    }
  });
}

export function copyText(text) {
  navigator.clipboard?.writeText(text).then(
    () => toast(`Copied ${text}`),
    (e) => errorToast(`Copy failed: ${e?.message ?? e}`),
  );
}

/**
 * A menu item: its label, action, whether it is `danger` (red), an icon, and `opts`:
 * `disabled` greys it out and takes no click, `title` is its tooltip (why it is disabled), and
 * `checked` makes it a checkbox: a check mark when on, and its click toggles it without closing the
 * menu, so several can be set in one go. `null`: a divider.
 *
 * @typedef {[string, () => void, boolean?, Node?, {disabled?: boolean, title?: string,
 *   checked?: boolean}?] | null} MenuItem
 */

/** @param {MouseEvent} e @param {MenuItem[]} items */
export function openMenu(e, items) {
  e.preventDefault();
  openMenuAt(e.clientX, e.clientY, items);
}

/**
 * The menu at (`x`, `y`), kept inside the window. An item may carry an icon (a fourth element)
 * shown before its label, and be disabled with a tooltip (the fifth); a `null` item is a divider
 * between groups (see {@link trimDividers}).
 *
 * @param {number} x @param {number} y
 * @param {MenuItem[]} items
 */
export function openMenuAt(x, y, items) {
  lastMenuAt = { x, y };
  if (menuHost) {
    menuHost(x, y, trimDividers(items));
    return;
  }
  $menu.replaceChildren(
    ...trimDividers(items).map((item) => {
      if (item === null) {
        return h('div', { class: 'menu-sep', role: 'separator' });
      }
      const [label, action, danger, icon, opts] = item;
      // Not the `disabled` attribute: a disabled button shows no tooltip in some browsers.
      const off = opts?.disabled === true;
      const check = typeof opts?.checked === 'boolean';
      return h(
        'button',
        {
          class: [danger ? 'danger' : '', off ? 'disabled' : ''].filter((c) =>
            c
          )
            .join(' ') || undefined,
          role: check ? 'menuitemcheckbox' : undefined,
          'aria-checked': check ? String(opts.checked) : undefined,
          'aria-disabled': off ? 'true' : undefined,
          title: opts?.title,
          onclick: (/** @type {MouseEvent} */ e) => {
            if (off) return;
            if (check) {
              const b = /** @type {HTMLElement} */ (e.currentTarget);
              b.setAttribute(
                'aria-checked',
                String(b.getAttribute('aria-checked') !== 'true'),
              );
            } else {
              closeMenu();
            }
            action();
          },
        },
        check ? h('span', { class: 'menu-check', 'aria-hidden': 'true' }) : '',
        icon ?? '',
        label,
      );
    }),
  );
  $menu.hidden = false;
  $menu.scrollTop = 0;
  const { innerWidth, innerHeight } = window;
  // Taller than the window, it scrolls (style.css caps it at the window less 8px), and its head
  // stays in sight: never above or left of 4px, as in a split view's short page.
  const rect = $menu.getBoundingClientRect();
  $menu.style.left = `${
    Math.max(4, Math.min(x, innerWidth - rect.width - 4))
  }px`;
  $menu.style.top = `${
    Math.max(4, Math.min(y, innerHeight - rect.height - 4))
  }px`;
}

/** Where the last menu opened ({@link openMenuAt}). */
let lastMenuAt = { x: 0, y: 0 };

/**
 * A menu where the last one opened: an item's next choices (**Color…**'s colors), in place of the
 * menu it closed.
 *
 * @param {MenuItem[]} items
 */
export function openMenuAgain(items) {
  const { x, y } = lastMenuAt;
  // After the click that closed the last menu has run its course: its mousedown closes menus.
  setTimeout(() => openMenuAt(x, y, items));
}

/**
 * Where this page's menus go instead of `#menu`: devc-desktop's Containers pane hands them to the
 * app's overlay menu, a view of its own that may spread past the pane. `null` in a page devc web
 * serves: its menus never leave it.
 *
 * @type {((x: number, y: number, items: MenuItem[]) => void) | null}
 */
let menuHost = null;

/** Sends this page's menus to `host`: see {@link menuHost}. */
export function useMenuHost(/** @type {typeof menuHost} */ host) {
  menuHost = host;
}

function closeMenu() {
  $menu.hidden = true;
  menuOpener?.setAttribute('aria-expanded', 'false');
  menuOpener = null;
}

/** The button whose menu is open ({@link toggleMenuUnder}); `null` for any other menu. */
let menuOpener = /** @type {HTMLElement | null} */ (null);
/** The opener whose open menu the current press closed, so that press's click doesn't reopen it. */
let closedByOpener = /** @type {HTMLElement | null} */ (null);

/**
 * A button's menu, under it: opens it, or closes it when it is already open, as a click on the
 * button again (or Enter or Space on it) would be expected to.
 *
 * @param {HTMLElement} opener @param {() => MenuItem[]} items
 */
export function toggleMenuUnder(opener, items) {
  const wasOpen = closedByOpener === opener ||
    (!$menu.hidden && menuOpener === opener);
  closedByOpener = null;
  if (wasOpen) {
    closeMenu();
    return;
  }
  const { left, bottom } = opener.getBoundingClientRect();
  openMenuAt(left, bottom + 2, items());
  menuOpener = opener;
  opener.setAttribute('aria-expanded', 'true');
}

// Capture phase: a terminal stops its own mousedowns and keys from bubbling.
document.addEventListener('mousedown', (e) => {
  const target = /** @type {Node} */ (e.target);
  closedByOpener = null;
  if (!$menu.hidden && !$menu.contains(target)) {
    if (menuOpener?.contains(target)) closedByOpener = menuOpener;
    closeMenu();
  }
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu();
}, true);
// A click in another view of a split layout (another page, or the app around it) takes the focus
// from this one, and closes the menu as a click here would.
window.addEventListener('blur', closeMenu);

/**
 * Writes text that is still on its way to the clipboard. The write starts now, inside the
 * mouseup, with a promise-valued `ClipboardItem`: Safari and Firefox would drop the user
 * activation across the wait for the server. Empty text copies nothing.
 *
 * @param {Promise<string>} text
 */
export async function writeClipboard(text) {
  const clipboard = navigator.clipboard;
  if (!clipboard) throw new Error('clipboard unavailable');
  if (typeof ClipboardItem === 'undefined') {
    const t = await text;
    if (t) await clipboard.writeText(t);
    return;
  }
  const blob = text.then((t) => {
    if (!t) throw new Error('empty');
    return new Blob([t], { type: 'text/plain' });
  });
  try {
    await clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
  } catch (e) {
    // The reply's own error wins; an empty selection is not a failure.
    if (await text) throw e;
  }
}

/** Mac's link modifier is Cmd; elsewhere it is Ctrl (as in VS Code's terminal). */
export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
