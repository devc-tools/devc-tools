// The phone page's pure half (`phone.js`), shared with the Deno tests
// (`devc/tests/web_phone_test.ts`): its repo cards and their order, the commit screen's files, and
// what its keys send. No DOM.

import { agentStatus, cardRank, repoAt, STATUS_ORDER } from './sidebar.js';
import { isOrchestratorPane } from './orchestrator.js';

/**
 * A repo's card: its terminals in {@link paneRank} order. `repo` null: terminals outside every
 * repo of their container. `opens`: the folder of a sandbox that this card opens terminals in,
 * its workspace folder.
 *
 * @typedef {{key: string, container: any, repo: any, panes: any[], needsGit: boolean,
 *   opens?: string}} PhoneCard
 */

/** Where a terminal's row sorts in its card: agents by urgency, shells after them. */
export function paneRank(pane) {
  return pane.agent
    ? STATUS_ORDER.indexOf(agentStatus(pane))
    : STATUS_ORDER.length;
}

const isRepo = (/** @type {any} */ repo) =>
  !!repo && (!!repo.git || !!repo.gitProblem);

/**
 * The connected containers' repos as cards, most urgent first ({@link cardRank}), ties in the
 * order given. A folder that turned out to be no repo has a card only while a terminal is in it.
 * A sandbox has a card for its workspace folder too, before every other card with no terminal;
 * not when that folder is itself a repo, whose card opens terminals there.
 *
 * @param {Iterable<any>} containers
 * @param {(id: string) => any[]} panesOf @param {(localFolder: string) => any[]} reposOf
 * @returns {PhoneCard[]}
 */
export function phoneCards(containers, panesOf, reposOf) {
  /** @type {PhoneCard[]} */
  const cards = [];
  for (const c of containers) {
    if (c.state !== 'connected') continue;
    const repos = reposOf(c.localFolder);
    /** @type {Map<string, any[]>} */
    const byFolder = new Map();
    for (const pane of panesOf(c.id)) {
      if (isOrchestratorPane(pane)) continue;
      const repo = repoAt(repos, pane.foreground_cwd || pane.cwd || '');
      const folder = repo?.folder ?? '';
      byFolder.set(folder, [...byFolder.get(folder) ?? [], pane]);
    }
    const trim = (/** @type {string | null | undefined} */ dir) =>
      dir?.replace(/\/+$/, '');
    const top = trim(c.workspaceFolder);
    const ofRepo = repos.some((r) =>
      isRepo(r) && trim(r.containerFolder) === top
    );
    const opens = top && !ofRepo ? top : undefined;
    for (const repo of [...repos, null]) {
      const panes = byFolder.get(repo?.folder ?? '') ?? [];
      // This machine's own card and a sandbox's are there without a terminal: they open one.
      const opener = !repo && (c.thisMachine || opens);
      if (!isRepo(repo) && panes.length === 0 && !opener) continue;
      panes.sort((a, b) => paneRank(a) - paneRank(b));
      const ch = repo?.changes;
      cards.push({
        key: `${c.localFolder}\n${repo?.folder ?? ''}`,
        container: c,
        repo,
        panes,
        ...(!repo && opens ? { opens } : {}),
        needsGit: (repo?.git?.ahead ?? 0) > 0 ||
          (!!ch && ch.staged + ch.unstaged + ch.untracked + ch.conflicted > 0),
      });
    }
  }
  const rank = (/** @type {PhoneCard} */ c) =>
    cardRank({
      panes: c.panes,
      tiles: c.panes.length,
      needsGit: c.needsGit,
    });
  const behind = (/** @type {PhoneCard} */ c) => c.opens ? 0 : 1;
  return cards.sort((a, b) =>
    a.panes.length + b.panes.length === 0
      ? behind(a) - behind(b) || rank(a) - rank(b)
      : rank(a) - rank(b)
  );
}

/**
 * `cards` in the order `keys` last showed them, new ones after: the list holds still under a
 * finger while statuses change.
 *
 * @param {PhoneCard[]} cards @param {string[]} keys
 */
export function holdOrder(cards, keys) {
  const at = (/** @type {PhoneCard} */ c) => {
    const i = keys.indexOf(c.key);
    return i === -1 ? keys.length : i;
  };
  return [...cards].sort((a, b) => at(a) - at(b));
}

/**
 * `uncommitted_files`' two lists as one row per file, in path order: `ticked` `'true'` when all of
 * its changes are staged, `'mixed'` when some are. Line counts are both sides' together.
 *
 * @param {any[]} staged @param {any[]} unstaged
 */
export function changedFiles(staged, unstaged) {
  /** @type {Map<string, any>} */
  const rows = new Map();
  const add = (f, isStaged) => {
    const row = rows.get(f.path) ??
      { path: f.path, status: f.status, additions: 0, deletions: 0 };
    row.additions += f.additions ?? 0;
    row.deletions += f.deletions ?? 0;
    if (f.status === 'conflicted') row.status = 'conflicted';
    if (f.untracked) row.untracked = true;
    if (f.binary) row.binary = true;
    row.ticked = row.ticked === undefined || row.ticked === String(isStaged)
      ? String(isStaged)
      : 'mixed';
    rows.set(f.path, row);
  };
  for (const f of staged) add(f, true);
  for (const f of unstaged) add(f, false);
  return [...rows.values()].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  );
}

/** The key bar, in order: label, spoken name, key. */
export const KEYS = /** @type {const} */ ([
  ['Esc', 'Escape', 'esc'],
  ['↑', 'Up', 'up'],
  ['↓', 'Down', 'down'],
  ['Enter', 'Enter', 'enter'],
  ['Tab', 'Tab', 'tab'],
  ['⇧Tab', 'Shift Tab', 'backtab'],
  ['Ctrl+C', 'Control C', 'ctrl-c'],
  ['←', 'Left', 'left'],
  ['→', 'Right', 'right'],
  ['/', 'Slash', 'slash'],
]);

const ARROWS = { up: 'A', down: 'B', right: 'C', left: 'D' };

/**
 * What a {@link KEYS} key sends. `app`: the program asked for application cursor keys.
 *
 * @param {typeof KEYS[number][2]} key @param {boolean} app
 */
export function keyInput(key, app) {
  if (key in ARROWS) return `\x1b${app ? 'O' : '['}${ARROWS[key]}`;
  return {
    esc: '\x1b',
    enter: '\r',
    tab: '\t',
    backtab: '\x1b[Z',
    'ctrl-c': '\x03',
    slash: '/',
  }[key];
}

/** `1 commit`, `2 commits`. @param {number} n @param {string} word */
export function count(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
