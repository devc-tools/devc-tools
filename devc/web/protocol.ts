// The browser ⇄ server WebSocket protocol of `devc web` (`/ws`): JSON text frames, specified in
// `.plans/devc-web.md` § "Browser ⇄ server WebSocket protocol". This module is pure — it
// validates a browser message's shape; whether its container or pane exists is the server's
// check.

import {
  type AgentId,
  isAgentId,
  isSessionAgentId,
  isSessionId,
  isTaskAction,
  type SessionAgentId,
  type TaskAction,
} from './agents.ts';
import { MAX_TASK_TEXT, taskText } from '@devc-tools/core/tasks.ts';
import type { PrMessage } from './pr_review.ts';
import { isOrchestratorMode, type OrchestratorMode } from './orchestrator.ts';
import type { WorktreeSource } from './git_worktree.ts';
import {
  IMAGE_MIMES,
  IMAGE_SOURCES,
  type ImageMime,
  type ImageSource,
} from './images.ts';

/** The only Herdr methods a browser `request` may call. */
export const REQUEST_METHODS: ReadonlySet<string> = new Set([
  'pane.rename',
  'pane.close',
]);

export type ClientMessage =
  | {
    type: 'open';
    id: string;
    container: string;
    pane_id: string;
    cols: number;
    rows: number;
  }
  | { type: 'close'; container: string; pane_id: string }
  | { type: 'input'; container: string; pane_id: string; bytes: string }
  | {
    type: 'resize';
    container: string;
    pane_id: string;
    cols: number;
    rows: number;
  }
  | {
    type: 'scroll';
    container: string;
    pane_id: string;
    direction: 'up' | 'down';
    lines: number;
  }
  | {
    type: 'mouse';
    container: string;
    pane_id: string;
    action: 'down' | 'up' | 'drag' | 'move';
    button?: 'left' | 'right' | 'middle';
    column: number;
    row: number;
  }
  | {
    type: 'request';
    id: string;
    container: string;
    method: string;
    params: Record<string, unknown>;
  }
  | {
    type: 'new_shell';
    id: string;
    container: string;
    workspace_id?: string;
    cwd?: string;
  }
  | {
    type: 'read_selection';
    id: string;
    container: string;
    pane_id: string;
    anchor: Cell;
    cursor: Cell;
  }
  | { type: 'start_session'; id: string; container: string }
  /** The page's focused terminal pane, or none: devc-desktop's host terminal `cd`s to its folder; the server focuses it in Herdr. */
  | { type: 'active_pane'; container: string; pane_id: string }
  | { type: 'active_pane' }
  /** Whether the page is visible and its window focused (activity tracking: `activity.ts`). */
  | { type: 'page_state'; visible: boolean; focused: boolean }
  /**
   * Which repos' git marks the page shows, so the server reads only those often: `all` while its
   * Projects section is open, else `folders` (In use's repo cards' host folders). Sent on each
   * change and after each `hello`. See `server.ts`'s `visibleFolders`.
   */
  | { type: 'visible_repos'; all: boolean; folders: string[] }
  /**
   * The host files the page's file tiles show, each with the hash it last read (`null`: none to
   * compare, as a rendering's), replacing what it sent before: the server sends `file_changed`
   * when one's hash differs. Sent on each change and after each `hello`. See `file_watch.ts`.
   */
  | {
    type: 'watch_files';
    files: {
      localFolder: string;
      root: string;
      path: string;
      hash: string | null;
    }[];
  }
  | {
    type:
      | 'start_project'
      | 'stop_project'
      | 'down_project'
      | 'remove_project';
    id: string;
    localFolder: string;
  }
  /** Adds (pins) a folder, with where it runs when given. */
  | {
    type: 'add_project';
    id: string;
    localFolder: string;
    environment?: 'host' | 'container';
  }
  /** Where a project with no devcontainer runs: a container, or on this machine. */
  | {
    type: 'set_project_environment';
    id: string;
    localFolder: string;
    environment: 'host' | 'container';
  }
  | {
    type: 'list_dir';
    id: string;
    localFolder: string;
    root: string;
    path: string;
  }
  /** Every file of a repo, for the page's file palette (`file_index.ts`). */
  | { type: 'find_files'; id: string; localFolder: string; root: string }
  /**
   * Fetches a repo of a running project (`git_fetch.ts`): its own `<remote>/<branch>` moves.
   * Answered with `fetch_result`.
   */
  | { type: 'fetch_repo'; id: string; localFolder: string; folder: string }
  /**
   * Pulls a repo of a running project (`git_fetch.ts`'s `pullRepo`): a Fetch, then a fast-forward
   * of its checked-out branch. Answered with `pull_result`.
   */
  | { type: 'pull_repo'; id: string; localFolder: string; folder: string }
  /**
   * **Reset to PR** for a repo of a running project whose branch tracks anything but
   * `origin/<branch>` (`git_fetch.ts`'s `resetRepo`): a Fetch, then `git reset --keep` to the
   * fetched commit. Answered with `reset_result`, shaped as `pull_result`.
   */
  | { type: 'reset_repo'; id: string; localFolder: string; folder: string }
  /**
   * Pushes a repo's pinned branch under its container's own `gh-push` grant: runs
   * `devc-bridge gh-push --repo <target>` in the container, with no confirmation. Answered with
   * `push_result`.
   */
  | { type: 'push_repo'; id: string; localFolder: string; folder: string }
  /**
   * What a user push of a repo's branch would send (`git_push.ts`'s `pushPlan`, as `devc git
   * push-plan` prints it), for the page's push dialog. Refused under `--live`. Answered with
   * `result`, the plan as `result`.
   */
  | { type: 'push_plan'; id: string; localFolder: string; folder: string }
  /**
   * The user's push of a repo's branch at `sha`, the tip the page's push dialog showed
   * (`git_push.ts`'s `userPush`, as `devc git push --sha`). Refused under `--live`. Answered
   * with `push_result`.
   */
  | {
    type: 'push_user';
    id: string;
    localFolder: string;
    folder: string;
    sha: string;
  }
  /**
   * What the New worktree dialog offers for primary repo `folder` (`git_worktree.ts`). Answered
   * with `worktree_options_result`.
   */
  | {
    type: 'worktree_options';
    id: string;
    localFolder: string;
    folder: string;
  }
  /**
   * Creates `<folder>.worktrees/<name>` on local branch `branch` from `source`. Answered with
   * `worktree_create_result`.
   */
  | {
    type: 'worktree_create';
    id: string;
    localFolder: string;
    folder: string;
    name: string;
    branch: string;
    source: WorktreeSource;
  }
  /**
   * Removes linked worktree `folder` (`git worktree remove`, `--force` with `force`); its branch
   * stays. Answered with `worktree_remove_result`.
   */
  | {
    type: 'worktree_remove';
    id: string;
    localFolder: string;
    folder: string;
    force: boolean;
  }
  /**
   * A repo's commits for its card's Commits section (`git_history.ts`), read in the host's mirror,
   * so a stopped project has them too. Answered with `result`.
   */
  | { type: 'git_history'; id: string; localFolder: string; folder: string }
  /**
   * One commit's changed files, a file's diff in it, and its text there (`git_commit.ts`), read in
   * the host's mirror like `git_history`. `sha` is a full commit id. Answered with `result`.
   */
  | {
    type: 'commit_files';
    id: string;
    localFolder: string;
    root: string;
    sha: string;
  }
  | {
    type: 'commit_diff' | 'commit_file_at';
    id: string;
    localFolder: string;
    root: string;
    sha: string;
    path: string;
  }
  /**
   * A repo's uncommitted files, a file's diff against `HEAD`, and its working-tree text
   * (`git_uncommitted.ts`), read in the project's running environment. Answered with `result`.
   */
  | { type: 'uncommitted_files'; id: string; localFolder: string; root: string }
  | {
    type: 'uncommitted_diff' | 'uncommitted_file_at';
    id: string;
    localFolder: string;
    root: string;
    path: string;
    /** Absent: the working tree against `HEAD`. See `git_uncommitted.ts`. */
    stage?: 'staged' | 'unstaged';
  }
  /**
   * Stages or unstages a repo's files (`git_stage.ts`), each in the matching list of a fresh
   * listing; `paths: null` is everything. Answered with `result: {}`.
   */
  | {
    type: 'stage_files' | 'unstage_files';
    id: string;
    localFolder: string;
    root: string;
    paths: string[] | null;
  }
  /** Commits what is staged with `message` (`git_stage.ts`). Answered with `{sha, subject}`. */
  | {
    type: 'commit_staged';
    id: string;
    localFolder: string;
    root: string;
    message: string;
  }
  /**
   * Asks devc-desktop to push a repo of a project (`folder`, one of its `repos[].folder`): the
   * app works out the push plan and the user confirms it in its HOST drawer. Needs
   * `--desktop-channel`. See `desktop_requests.ts`.
   */
  | { type: 'request_push'; id: string; localFolder: string; folder: string }
  /**
   * Asks devc-desktop to open a host terminal in a repo of a project (`folder`, one of its
   * `repos[].folder`): the app checks the folder itself and the user confirms it there.
   */
  | {
    type: 'request_terminal';
    id: string;
    localFolder: string;
    folder: string;
  }
  /** Asks devc-desktop to start, stop or remove a project's container, confirmed there too. */
  | {
    type: 'request_project';
    id: string;
    action: 'start' | 'stop' | 'down';
    localFolder: string;
  }
  | { type: 'list_host_dir'; id: string; path: string }
  /** Lists the devcontainers (`docker ps`) and reads devc's projects list again. */
  | { type: 'refresh_containers'; id: string }
  | {
    type: 'read_file';
    id: string;
    localFolder: string;
    root: string;
    path: string;
  }
  | {
    type: 'preview_file';
    id: string;
    localFolder: string;
    root: string;
    path: string;
  }
  | {
    type: 'open_file';
    id: string;
    container: string;
    /** A repo folder `path` is relative to; without one, `path` is a container path. */
    root?: string;
    path: string;
  }
  | {
    type: 'create_file';
    id: string;
    container: string;
    /** A repo folder `path` is relative to; without one, `path` is a container path. */
    root?: string;
    /** The new entry's path. Its parent must exist. */
    path: string;
    kind: 'file' | 'dir';
  }
  | {
    type: 'rename_file';
    id: string;
    container: string;
    /** A repo folder `path` is relative to; without one, `path` is a container path. */
    root?: string;
    /** The entry to rename: a file, a link or a folder, never the root itself. */
    path: string;
    /** Its new name, in the same folder: one path segment. */
    to: string;
  }
  | {
    type: 'delete_file';
    id: string;
    container: string;
    /** A repo folder `path` is relative to; without one, `path` is a container path. */
    root?: string;
    /** The entry to delete (a folder with everything in it), never the root itself. */
    path: string;
  }
  | {
    type: 'write_file';
    id: string;
    container: string;
    /** A repo folder `path` is relative to; without one, `path` is a container path. */
    root?: string;
    /** An existing file, saved in place. */
    path: string;
    text: string;
    /** The `hash` its last read returned: refused with `conflict` if the file changed since. */
    base?: string;
  }
  /**
   * An image pasted or dropped on a pane tile, written into the pane's environment
   * (`images.ts`); answered with its path there, which the page pastes into the pane.
   */
  | {
    type: 'attach_image';
    id: string;
    container: string;
    source: ImageSource;
    mime: ImageMime;
    /** The image's bytes, base64. */
    data: string;
  }
  | { type: 'locate_file'; id: string; container: string; path: string }
  /**
   * A host path a host terminal's Cmd/Ctrl+click named (devc-desktop's `open-host-file`): found
   * in a project's repos, as `locate_file` answers. Names no container.
   */
  | { type: 'locate_host_file'; id: string; path: string }
  /**
   * Starts or reuses the language server for a file in an editable tile and attaches this
   * connection to its session: addressed as `write_file` addresses its file.
   */
  | {
    type: 'lsp_attach' | 'lsp_settings_get';
    id: string;
    container: string;
    /** A repo folder `path` is relative to; without one, `path` is a container path. */
    root?: string;
    path: string;
  }
  /** One LSP message for an attached session's server: a plain object, never answered here. */
  | { type: 'lsp_send'; session: string; message: Record<string, unknown> }
  | { type: 'lsp_detach'; session: string }
  | { type: 'lsp_restart'; id: string; session: string }
  /**
   * Sets (or with `entry: null`, removes) the per-project language server settings that apply to
   * a repo file: `entry.root` is checkout-relative and must contain the file.
   */
  | {
    type: 'lsp_settings_set';
    id: string;
    container: string;
    root: string;
    path: string;
    entry: { root: string; options: Record<string, unknown> } | null;
  }
  | {
    type: 'open_in_code';
    id: string;
    localFolder: string;
    /** One of the project's repo folders; `path` is relative to it ('' is the folder). */
    root: string;
    path: string;
  }
  | {
    type: 'open_in_code';
    id: string;
    container: string;
    /** An absolute container path, in one of the project's repos as mounted. */
    path: string;
  }
  | {
    type: 'reveal_path';
    id: string;
    localFolder: string;
    /** One of the project's repo folders; `path` is relative to it ('' is the folder). */
    root: string;
    path: string;
  }
  | {
    type: 'reveal_path';
    id: string;
    container: string;
    /** An absolute container path, in one of the project's repos as mounted. */
    path: string;
  }
  | {
    type: 'pin_file';
    id: string;
    localFolder: string;
    /** One of the project's repo folders; `path` is relative to it. */
    root: string;
    path: string;
    label?: string;
  }
  | { type: 'unpin_file'; id: string; pin: string }
  | { type: 'open_pinned'; id: string; pin: string }
  | { type: 'rename_pin'; id: string; pin: string; label: string }
  /** Makes a repo file the dashboard; `file: null` clears it. */
  | {
    type: 'set_dashboard';
    id: string;
    file: { localFolder: string; root: string; path: string } | null;
  }
  | {
    type:
      | 'list_container_dir'
      | 'read_container_file'
      | 'preview_container_file';
    id: string;
    container: string;
    /** An absolute path inside the container. */
    path: string;
  }
  | {
    type: 'open_tab';
    id: string;
    container: string;
    root: string;
    path: string;
    reuse: boolean;
    /** Start this agent in the new tab (never with `reuse`). */
    agent?: AgentId;
  }
  | {
    type: 'add_task';
    id: string;
    /** Trimmed, non-empty. */
    text: string;
    /** The route: both or neither. */
    localFolder?: string;
    root?: string;
  }
  | {
    type: 'update_task';
    id: string;
    task: string;
    text: string;
    localFolder?: string;
    root?: string;
  }
  | { type: 'delete_task'; id: string; task: string }
  | { type: 'restore_task'; id: string; task: string }
  | { type: 'open_sent'; id: string; task: string }
  | {
    type: 'queue_tasks';
    id: string;
    /** Task ids, in the order they are queued. */
    tasks: string[];
    agent: SessionAgentId;
    action: TaskAction;
  }
  | { type: 'unqueue_task'; id: string; task: string }
  | {
    type: 'send_task';
    id: string;
    task: string;
    localFolder: string;
    root: string;
    agent: SessionAgentId;
    action: TaskAction;
  }
  | { type: 'list_sessions'; id: string; container: string }
  | {
    /**
     * The container's orchestrator (`orchestrator.ts`): its pane, started on first open; `restart`
     * starts Pi again on the same session, `new` on a fresh one.
     */
    type: 'orchestrator';
    id: string;
    container: string;
    mode: OrchestratorMode;
  }
  | {
    type: 'resume_session';
    id: string;
    container: string;
    agent: SessionAgentId;
    /** The agent's session id: a uuid. */
    session: string;
  }
  | {
    /**
     * A question about a file of repo `root` (one of the container's project's repos), for an
     * agent: the one running in pane `pane_id`, listed session `session` of `agent` (resumed
     * unless running), or, with `agent` alone, a new session of it at the repo.
     */
    type: 'ask_agent';
    id: string;
    container: string;
    root: string;
    /** Trimmed, non-empty, at most `MAX_TASK_TEXT` characters. */
    text: string;
    pane_id?: string;
    agent?: SessionAgentId;
    /** The agent's session id: a uuid. Only with `agent`. */
    session?: string;
  }
  /** A repo's pull request, through its container's devc-bridge (see `pr_review.ts`). */
  | PrMessage & { id: string }
  | { type: 'retry'; container: string }
  | { type: 'client_ready'; generation: string }
  /**
   * Joins a view as its sidebar, its tiling area or its Containers section (`/sidebar`, `/main`,
   * `/containers`): see `views.ts`. A tiling area's `main` is its main id (`#…&main=`); left out,
   * the primary (`main`).
   */
  | { type: 'view_join'; view: string; role: ViewRole; main?: string }
  /**
   * A tiling area's window got the focus: its main becomes the view's target, where the
   * sidebar's opens go (`views.ts`).
   */
  | { type: 'view_focus'; view: string }
  /**
   * The tiling area's `ViewState`, relayed to the view's sidebars and Containers sections; or a
   * sidebar's In use cards (`inUse`, `pinned`), relayed with it to the Containers sections.
   */
  | { type: 'view_state'; view: string; state: Record<string, unknown> }
  /** A `ViewIntents` call, relayed verbatim to the view's tiling areas. */
  | { type: 'view_intent'; view: string; name: ViewIntentName; args: unknown[] }
  /** A `SidebarIntents` call, relayed verbatim to the view's sidebars. */
  | {
    type: 'sidebar_intent';
    view: string;
    name: SidebarIntentName;
    args: unknown[];
  }
  /** A `ContainersIntents` call (In use → Containers), relayed to the view's Containers sections. */
  | {
    type: 'containers_intent';
    view: string;
    name: ContainersIntentName;
    args: unknown[];
  }
  /** An `InUseLink` call (Containers → In use), relayed verbatim to the view's sidebars. */
  | {
    type: 'inuse_intent';
    view: string;
    name: InUseIntentName;
    args: unknown[];
  };

/** A view id: the URL hash's `view`, pairing a `/sidebar` page with a `/main` page. */
export const VIEW_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** What a page joins a view as: `/sidebar` is `sidebar`, `/main` is `tiles`, `/containers` is `containers`. */
export const VIEW_ROLES = ['sidebar', 'tiles', 'containers'] as const;
export type ViewRole = typeof VIEW_ROLES[number];
/** The `ViewIntents` methods (`static/lib/view.js`) a `view_intent` may name. */
export const VIEW_INTENT_NAMES = [
  'openPane',
  'openFile',
  'openDiff',
  'reveal',
  'close',
  'keepOpen',
  'save',
  'reload',
  'prViewed',
  'askAgent',
  'restartLanguage',
  'languageSettings',
  'revealLine',
  'toast',
] as const;
export type ViewIntentName = typeof VIEW_INTENT_NAMES[number];
/** The `SidebarIntents` methods (`static/lib/view.js`) a `sidebar_intent` may name. */
export const SIDEBAR_INTENT_NAMES = [
  'revealInContainers',
  'prViewed',
] as const;
export type SidebarIntentName = typeof SIDEBAR_INTENT_NAMES[number];
/** The `ContainersIntents` methods (`static/lib/view.js`) a `containers_intent` may name. */
export const CONTAINERS_INTENT_NAMES = ['reveal', 'setFold'] as const;
export type ContainersIntentName = typeof CONTAINERS_INTENT_NAMES[number];
/** The `InUseLink` calls (`static/lib/view.js`) an `inuse_intent` may name. */
export const INUSE_INTENT_NAMES = ['revealInUse', 'pin'] as const;
export type InUseIntentName = typeof INUSE_INTENT_NAMES[number];
/** The most arguments a relayed intent carries. */
export const MAX_INTENT_ARGS = 4;
/** The most tiles a relayed `view_state` carries. */
export const MAX_VIEW_TILES = 500;
/** The most repo cards a sidebar's `view_state` names (`inUse`, `pinned`). */
export const MAX_VIEW_CARDS = 500;
/** The longest repo card key a sidebar's `view_state` carries. */
export const MAX_CARD_KEY = 4096;
/** The longest filter text a sidebar's `view_state` carries (`filter`). */
export const MAX_VIEW_FILTER = 1024;
/**
 * The most items a relayed `view_state`'s `outline` lists (`static/lib/outline.js`'s
 * `MAX_OUTLINE_ITEMS`, which a test keeps equal).
 */
export const MAX_OUTLINE_ITEMS = 1000;
/**
 * The longest `view_*` / `*_intent` frame, in UTF-16 code units of its text: room for 500 tiles and
 * an outline of {@link MAX_OUTLINE_ITEMS} items (about 205 KB of JSON).
 */
export const MAX_VIEW_MESSAGE = 512 * 1024;
/** The longest `lsp_send` frame, in UTF-16 code units of its text. */
export const MAX_LSP_MESSAGE = 8 * 1024 * 1024;
/** The longest `attach_image` frame: an image of `MAX_IMAGE_BYTES`, base64, and the rest. */
export const MAX_IMAGE_MESSAGE = 28 * 1024 * 1024;

/** A viewport cell, zero-based: the same space as `mouse`. */
export type Cell = { column: number; row: number };

/** A rejected message. `id` is set when the message carried one, so it can be answered. */
export interface Rejection {
  id?: string;
  code: 'bad_request' | 'method_not_allowed';
  message: string;
}

export type ParseResult =
  | { ok: true; msg: ClientMessage }
  | { ok: false; rejection: Rejection };

/** The `result` reply to a rejection. */
export function rejectionReply(
  r: Rejection & { id: string },
): Record<string, unknown> {
  return {
    type: 'result',
    id: r.id,
    ok: false,
    error: { code: r.code, message: r.message },
  };
}

class Invalid extends Error {}
class NotAllowed extends Invalid {}

type Obj = Record<string, unknown>;

function str(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== 'string' || v === '') {
    throw new Invalid(`'${k}' must be a non-empty string`);
  }
  return v;
}

/**
 * A full commit id (SHA-1 or SHA-256), lowercase. Keeps revision syntax (`HEAD~1`, `a..b`) and
 * options out of git's argv. The same form as `git_commit.ts`'s `COMMIT_SHA`.
 */
function commitSha(o: Obj): string {
  const v = o.sha;
  if (typeof v !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(v)) {
    throw new Invalid(`'sha' must be a full commit id (lowercase hex)`);
  }
  return v;
}

/** A string that may be empty: a path where '' means the root. */
function text(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== 'string') throw new Invalid(`'${k}' must be a string`);
  return v;
}

function bool(o: Obj, k: string): boolean {
  const v = o[k];
  if (typeof v !== 'boolean') throw new Invalid(`'${k}' must be a boolean`);
  return v;
}

function int(o: Obj, k: string, min: number): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
    throw new Invalid(`'${k}' must be an integer >= ${min}`);
  }
  return v;
}

/** Where a project can run: `add_project`'s and `set_project_environment`'s `environment`. */
const PROJECT_ENVIRONMENTS: ('host' | 'container')[] = ['host', 'container'];
/** What `request_project` asks devc-desktop to do. */
const PROJECT_ACTIONS: ('start' | 'stop' | 'down')[] = [
  'start',
  'stop',
  'down',
];

function oneOf<T extends string>(o: Obj, k: string, values: T[]): T {
  const v = o[k];
  if (typeof v !== 'string' || !values.includes(v as T)) {
    throw new Invalid(`'${k}' must be one of ${values.join(', ')}`);
  }
  return v as T;
}

/** `worktree_create`'s `source`: see `git_worktree.ts`'s `WorktreeSource`. */
function worktreeSource(o: Obj): WorktreeSource {
  const v = o.source;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new Invalid(`'source' must be an object`);
  }
  const src = v as Obj;
  const kind = oneOf(src, 'kind', ['pr', 'remote', 'local']);
  if (kind === 'pr') return { kind, number: int(src, 'number', 1) };
  if (kind === 'remote') {
    return { kind, remoteBranch: str(src, 'remoteBranch') };
  }
  return { kind, base: str(src, 'base') };
}

const MAX_CELLS = 10_000;

function viewId(o: Obj): string {
  const v = o.view;
  if (typeof v !== 'string' || !VIEW_ID.test(v)) {
    throw new Invalid(`'view' must match ${VIEW_ID.source}`);
  }
  return v;
}

function intentArgs(o: Obj): unknown[] {
  const v = o.args;
  if (!Array.isArray(v) || v.length > MAX_INTENT_ARGS) {
    throw new Invalid(`'args' must be an array of at most ${MAX_INTENT_ARGS}`);
  }
  return v;
}

/** Each of a sidebar's `view_state` card lists, when there: an array of key strings. */
function cardKeys(s: Obj, k: 'inUse' | 'pinned'): void {
  const v = s[k];
  if (v === undefined && k === 'pinned') return;
  if (
    !Array.isArray(v) || v.length > MAX_VIEW_CARDS ||
    !v.every((x) => typeof x === 'string' && x.length <= MAX_CARD_KEY)
  ) {
    throw new Invalid(
      `'state.${k}' must be an array of at most ${MAX_VIEW_CARDS} card keys`,
    );
  }
}

/**
 * A `ViewState`'s shape, as far as the server looks: `tiles` an array, `tree` an object or null;
 * or a sidebar's In use cards, `inUse` (and `pinned`) arrays of card keys, and its filter box's
 * text (`filter`, when there), with no `tiles`.
 */
function viewState(o: Obj): Record<string, unknown> {
  const v = o.state;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new Invalid(`'state' must be an object`);
  }
  const s = v as Obj;
  if (s.tiles === undefined && s.inUse !== undefined) {
    cardKeys(s, 'inUse');
    cardKeys(s, 'pinned');
    if (
      s.filter !== undefined &&
      (typeof s.filter !== 'string' || s.filter.length > MAX_VIEW_FILTER)
    ) {
      throw new Invalid(
        `'state.filter' must be a string of at most ${MAX_VIEW_FILTER}`,
      );
    }
    return s;
  }
  if (!Array.isArray(s.tiles) || s.tiles.length > MAX_VIEW_TILES) {
    throw new Invalid(
      `'state.tiles' must be an array of at most ${MAX_VIEW_TILES}`,
    );
  }
  if (
    s.tree !== null && (typeof s.tree !== 'object' || Array.isArray(s.tree))
  ) {
    throw new Invalid(`'state.tree' must be an object or null`);
  }
  const outline = s.outline;
  if (
    outline !== undefined && outline !== null &&
    (typeof outline !== 'object' || Array.isArray(outline) ||
      !Array.isArray((outline as Obj).items) ||
      ((outline as Obj).items as unknown[]).length > MAX_OUTLINE_ITEMS)
  ) {
    throw new Invalid(
      `'state.outline' must be null or an object with at most ${MAX_OUTLINE_ITEMS} items`,
    );
  }
  return s;
}

/** A plain JSON object (not an array, not null). */
function plainObject(o: Obj, k: string): Record<string, unknown> {
  const v = o[k];
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new Invalid(`'${k}' must be an object`);
  }
  return v as Record<string, unknown>;
}

/** A host folder: an absolute path. */
/** The most paths one `stage_files` / `unstage_files` names (`MAX_COMMIT_FILES`). */
export const MAX_STAGE_PATHS = 1000;
/** The longest commit message `commit_staged` takes. */
export const MAX_COMMIT_MESSAGE = 65_536;

/** `paths`: 1–{@link MAX_STAGE_PATHS} non-empty strings, or `null` for everything. */
function stagePaths(o: Obj): string[] | null {
  const v = o.paths;
  if (v === null) return null;
  if (
    !Array.isArray(v) || v.length === 0 || v.length > MAX_STAGE_PATHS ||
    !v.every((p) => typeof p === 'string' && p !== '')
  ) {
    throw new Invalid(
      `'paths' must be null or 1-${MAX_STAGE_PATHS} non-empty strings`,
    );
  }
  return v as string[];
}

/** `message`: not blank, at most {@link MAX_COMMIT_MESSAGE} characters. */
function commitMessage(o: Obj): string {
  const v = text(o, 'message');
  if (v.trim() === '') throw new Invalid('empty commit message');
  if (v.length > MAX_COMMIT_MESSAGE) {
    throw new Invalid('commit message too long');
  }
  return v;
}

function absolute(o: Obj, k: string): string {
  const v = str(o, k);
  if (!v.startsWith('/')) throw new Invalid(`'${k}' must be absolute`);
  return v;
}

/** A project's host folder: an absolute path. */
function folder(o: Obj): string {
  return absolute(o, 'localFolder');
}

/** A path inside a container: absolute, with no `..` segment and no NUL (it goes in argv). */
function containerPath(o: Obj): string {
  const v = absolute(o, 'path');
  if (v.split('/').includes('..')) {
    throw new Invalid(`'path' must not contain '..'`);
  }
  if (v.includes('\0')) throw new Invalid(`'path' must not contain NUL`);
  return v;
}

/**
 * A `create_file`, `rename_file` or `delete_file` path: its last segment is a name (not empty, `.` or `..`), and nothing in it is
 * NUL. With a `root`, relative with no `..` segment; without, a {@link containerPath}.
 */
function newEntryPath(o: Obj, rooted: boolean): string {
  const v = rooted ? str(o, 'path') : containerPath(o);
  if (rooted) {
    if (v.startsWith('/')) throw new Invalid(`'path' must be relative`);
    if (v.split('/').includes('..')) {
      throw new Invalid(`'path' must not contain '..'`);
    }
    if (v.includes('\0')) throw new Invalid(`'path' must not contain NUL`);
  }
  const name = v.slice(v.lastIndexOf('/') + 1);
  if (name === '' || name === '.' || name === '..') {
    throw new Invalid(`'path' must end in a name`);
  }
  return v;
}

/** A new name for `rename_file`: one path segment, not `.` or `..`, with no NUL. */
function entryName(o: Obj, key: string): string {
  const v = str(o, key);
  if (v === '' || v === '.' || v === '..' || v.includes('/')) {
    throw new Invalid(`'${key}' must be a name`);
  }
  if (v.includes('\0')) throw new Invalid(`'${key}' must not contain NUL`);
  return v;
}

/** A repo file's path for a file pin: relative, with no `..` segment and no NUL. */
function repoPath(o: Obj): string {
  const v = str(o, 'path');
  if (v.startsWith('/')) throw new Invalid(`'path' must be relative`);
  if (v.split('/').includes('..')) {
    throw new Invalid(`'path' must not contain '..'`);
  }
  if (v.includes('\0')) throw new Invalid(`'path' must not contain NUL`);
  return v;
}

/** A task's text, trimmed: not empty, at most {@link MAX_TASK_TEXT}. */
function taskBody(o: Obj): string {
  const t = taskText(text(o, 'text'));
  if (t === null) {
    throw new Invalid(
      `'text' must be 1 to ${MAX_TASK_TEXT} characters, once trimmed`,
    );
  }
  return t;
}

/** A task's route: `localFolder` and `root` together, or neither. */
function taskRoute(o: Obj): { localFolder?: string; root?: string } {
  if (o.localFolder === undefined && o.root === undefined) return {};
  if (o.localFolder === undefined || o.root === undefined) {
    throw new Invalid(`'localFolder' and 'root' go together`);
  }
  return { localFolder: folder(o), root: absolute(o, 'root') };
}

/** The most tasks one `queue_tasks` may name. */
export const MAX_QUEUE_TASKS = 500;

/** `queue_tasks`'s ids: 1 to {@link MAX_QUEUE_TASKS} non-empty strings. */
function taskIds(o: Obj): string[] {
  const v = o.tasks;
  if (
    !Array.isArray(v) || v.length === 0 || v.length > MAX_QUEUE_TASKS ||
    !v.every((t) => typeof t === 'string' && t !== '')
  ) {
    throw new Invalid(
      `'tasks' must be 1 to ${MAX_QUEUE_TASKS} non-empty strings`,
    );
  }
  return v;
}

function pane(o: Obj): { container: string; pane_id: string } {
  return { container: str(o, 'container'), pane_id: str(o, 'pane_id') };
}

/** The longest `container` / `pane_id` an `active_pane` may carry. */
const MAX_ACTIVE_ID = 256;

/** The most folders a `visible_repos` lists, and the longest one. */
export const MAX_VISIBLE_FOLDERS = 1024;
const MAX_VISIBLE_FOLDER = 4096;

/** `visible_repos`'s `folders`: up to {@link MAX_VISIBLE_FOLDERS} absolute paths. */
function visibleFolders(m: Obj): string[] {
  const v = m.folders;
  if (
    !Array.isArray(v) || v.length > MAX_VISIBLE_FOLDERS ||
    !v.every((f) =>
      typeof f === 'string' && f.startsWith('/') &&
      f.length <= MAX_VISIBLE_FOLDER
    )
  ) {
    throw new Invalid(
      `'folders' must be at most ${MAX_VISIBLE_FOLDERS} absolute paths of at most ${MAX_VISIBLE_FOLDER} characters`,
    );
  }
  return v;
}

/** The most files a `watch_files` lists, and the longest path. */
export const MAX_WATCHED_FILES = 512;
const MAX_WATCHED_PATH = 4096;

/** `watch_files`'s `files`: up to {@link MAX_WATCHED_FILES} repo files with their hashes. */
function watchedFiles(m: Obj) {
  const v = m.files;
  if (!Array.isArray(v) || v.length > MAX_WATCHED_FILES) {
    throw new Invalid(`'files' must be at most ${MAX_WATCHED_FILES} files`);
  }
  return v.map((f) => {
    if (typeof f !== 'object' || f === null || Array.isArray(f)) {
      throw new Invalid(`'files' must hold objects`);
    }
    const o = f as Obj;
    const localFolder = folder(o);
    const root = absolute(o, 'root');
    const path = str(o, 'path');
    if (
      [localFolder, root, path].some((p) => p.length > MAX_WATCHED_PATH)
    ) {
      throw new Invalid(
        `'files' paths must be at most ${MAX_WATCHED_PATH} characters`,
      );
    }
    const hash = o.hash ?? null;
    if (
      hash !== null &&
      (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))
    ) {
      throw new Invalid(`'hash' must be a SHA-256 in lowercase hex, or null`);
    }
    return { localFolder, root, path, hash };
  });
}

/** Herdr's `pane.selection.read` takes a `u16` column. */
const MAX_COLUMN = 65535;

function cell(o: Obj, k: string): Cell {
  const v = o[k];
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new Invalid(`'${k}' must be an object`);
  }
  const c = {
    column: int(v as Obj, 'column', 0),
    row: int(v as Obj, 'row', 0),
  };
  if (c.column > MAX_COLUMN || c.row > MAX_CELLS) {
    throw new Invalid(`'${k}' out of range`);
  }
  return c;
}

function size(o: Obj): { cols: number; rows: number } {
  const cols = int(o, 'cols', 1);
  const rows = int(o, 'rows', 1);
  if (cols > MAX_CELLS || rows > MAX_CELLS) {
    throw new Invalid('cols/rows out of range');
  }
  return { cols, rows };
}

/** Validates one browser message (the raw text frame). Never throws. */
export function parseClientMessage(raw: string): ParseResult {
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      rejection: { code: 'bad_request', message: 'not valid JSON' },
    };
  }
  if (typeof o !== 'object' || o === null || Array.isArray(o)) {
    return {
      ok: false,
      rejection: { code: 'bad_request', message: 'not a JSON object' },
    };
  }
  const m = o as Obj;
  const id = typeof m.id === 'string' && m.id !== '' ? m.id : undefined;
  if (
    (m.type === 'view_join' || m.type === 'view_state' ||
      m.type === 'view_focus' ||
      m.type === 'view_intent' || m.type === 'sidebar_intent' ||
      m.type === 'containers_intent' || m.type === 'inuse_intent') &&
    raw.length > MAX_VIEW_MESSAGE
  ) {
    return {
      ok: false,
      rejection: { code: 'bad_request', message: 'message too large' },
    };
  }
  if (
    (m.type === 'lsp_send' && raw.length > MAX_LSP_MESSAGE) ||
    (m.type === 'attach_image' && raw.length > MAX_IMAGE_MESSAGE)
  ) {
    return {
      ok: false,
      rejection: { code: 'bad_request', message: 'message too large' },
    };
  }
  try {
    return { ok: true, msg: parseFields(m) };
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    return {
      ok: false,
      rejection: {
        ...(id !== undefined ? { id } : {}),
        code: e instanceof NotAllowed ? 'method_not_allowed' : 'bad_request',
        message: e.message,
      },
    };
  }
}

/**
 * `open_in_code`'s and `reveal_path`'s fields: a repo path (`root` + relative `path`, '' is the
 * root itself) or an absolute container path.
 */
function hostPathFields(
  m: Obj,
):
  | { id: string; localFolder: string; root: string; path: string }
  | { id: string; container: string; path: string } {
  return m.container === undefined
    ? {
      id: str(m, 'id'),
      localFolder: folder(m),
      root: absolute(m, 'root'),
      path: text(m, 'path'),
    }
    : {
      id: str(m, 'id'),
      container: str(m, 'container'),
      path: containerPath(m),
    };
}

function parseFields(m: Obj): ClientMessage {
  switch (m.type) {
    case 'open':
      return { type: 'open', id: str(m, 'id'), ...pane(m), ...size(m) };
    case 'close':
      return { type: 'close', ...pane(m) };
    case 'input':
      return { type: 'input', ...pane(m), bytes: str(m, 'bytes') };
    case 'resize':
      return { type: 'resize', ...pane(m), ...size(m) };
    case 'scroll':
      return {
        type: 'scroll',
        ...pane(m),
        direction: oneOf(m, 'direction', ['up', 'down']),
        lines: int(m, 'lines', 1),
      };
    case 'mouse': {
      const action = oneOf(m, 'action', ['down', 'up', 'drag', 'move']);
      const button = m.button === undefined
        ? undefined
        : oneOf(m, 'button', ['left', 'right', 'middle']);
      if (button === undefined && action !== 'move') {
        throw new Invalid(`'button' is required for '${action}'`);
      }
      return {
        type: 'mouse',
        ...pane(m),
        action,
        ...(button !== undefined ? { button } : {}),
        column: int(m, 'column', 0),
        row: int(m, 'row', 0),
      };
    }
    case 'request': {
      const id = str(m, 'id');
      const container = str(m, 'container');
      const method = str(m, 'method');
      if (!REQUEST_METHODS.has(method)) {
        throw new NotAllowed(`method '${method}' is not allowed`);
      }
      const params = m.params ?? {};
      if (
        typeof params !== 'object' || params === null || Array.isArray(params)
      ) {
        throw new Invalid(`'params' must be an object`);
      }
      return { type: 'request', id, container, method, params: params as Obj };
    }
    case 'new_shell':
      return {
        type: 'new_shell',
        id: str(m, 'id'),
        container: str(m, 'container'),
        ...(m.workspace_id !== undefined
          ? { workspace_id: str(m, 'workspace_id') }
          : {}),
        ...(m.cwd !== undefined ? { cwd: str(m, 'cwd') } : {}),
      };
    case 'read_selection':
      return {
        type: 'read_selection',
        id: str(m, 'id'),
        ...pane(m),
        anchor: cell(m, 'anchor'),
        cursor: cell(m, 'cursor'),
      };
    case 'active_pane': {
      if (m.container === undefined && m.pane_id === undefined) {
        return { type: 'active_pane' };
      }
      const p = pane(m);
      if (
        p.container.length > MAX_ACTIVE_ID || p.pane_id.length > MAX_ACTIVE_ID
      ) {
        throw new Invalid(
          `'container' and 'pane_id' must be at most ${MAX_ACTIVE_ID} characters`,
        );
      }
      return { type: 'active_pane', ...p };
    }
    case 'visible_repos':
      return {
        type: 'visible_repos',
        all: bool(m, 'all'),
        folders: visibleFolders(m),
      };
    case 'watch_files':
      return { type: 'watch_files', files: watchedFiles(m) };
    case 'page_state':
      return {
        type: 'page_state',
        visible: bool(m, 'visible'),
        focused: bool(m, 'focused'),
      };
    case 'start_session':
      return {
        type: 'start_session',
        id: str(m, 'id'),
        container: str(m, 'container'),
      };
    case 'start_project':
    case 'stop_project':
    case 'down_project':
    case 'remove_project':
      return { type: m.type, id: str(m, 'id'), localFolder: folder(m) };
    case 'add_project':
      return {
        type: 'add_project',
        id: str(m, 'id'),
        localFolder: folder(m),
        ...(m.environment !== undefined
          ? { environment: oneOf(m, 'environment', PROJECT_ENVIRONMENTS) }
          : {}),
      };
    case 'set_project_environment':
      return {
        type: 'set_project_environment',
        id: str(m, 'id'),
        localFolder: folder(m),
        environment: oneOf(m, 'environment', PROJECT_ENVIRONMENTS),
      };
    case 'list_dir':
      return {
        type: 'list_dir',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: text(m, 'path'),
      };
    case 'find_files':
      return {
        type: 'find_files',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
      };
    case 'fetch_repo':
      return {
        type: 'fetch_repo',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'pull_repo':
      return {
        type: 'pull_repo',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'reset_repo':
      return {
        type: 'reset_repo',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'push_repo':
      return {
        type: 'push_repo',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'push_plan':
      return {
        type: 'push_plan',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'push_user':
      return {
        type: 'push_user',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
        sha: commitSha(m),
      };
    case 'worktree_options':
      return {
        type: 'worktree_options',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'worktree_create':
      return {
        type: 'worktree_create',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
        name: str(m, 'name'),
        branch: str(m, 'branch'),
        source: worktreeSource(m),
      };
    case 'worktree_remove':
      return {
        type: 'worktree_remove',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
        force: bool(m, 'force'),
      };
    case 'git_history':
      return {
        type: 'git_history',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'commit_files':
      return {
        type: 'commit_files',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        sha: commitSha(m),
      };
    case 'commit_diff':
    case 'commit_file_at':
      return {
        type: m.type,
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        sha: commitSha(m),
        path: str(m, 'path'),
      };
    case 'uncommitted_files':
      return {
        type: 'uncommitted_files',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
      };
    case 'uncommitted_diff':
    case 'uncommitted_file_at':
      return {
        type: m.type,
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
        ...(m.stage === undefined ? {} : {
          stage: oneOf<'staged' | 'unstaged'>(m, 'stage', [
            'staged',
            'unstaged',
          ]),
        }),
      };
    case 'stage_files':
    case 'unstage_files':
      return {
        type: m.type,
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        paths: stagePaths(m),
      };
    case 'commit_staged':
      return {
        type: 'commit_staged',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        message: commitMessage(m),
      };
    case 'request_push':
      return {
        type: 'request_push',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'request_terminal':
      return {
        type: 'request_terminal',
        id: str(m, 'id'),
        localFolder: folder(m),
        folder: absolute(m, 'folder'),
      };
    case 'request_project':
      return {
        type: 'request_project',
        id: str(m, 'id'),
        action: oneOf(m, 'action', PROJECT_ACTIONS),
        localFolder: folder(m),
      };
    case 'list_host_dir':
      return { type: 'list_host_dir', id: str(m, 'id'), path: text(m, 'path') };
    case 'refresh_containers':
      return { type: 'refresh_containers', id: str(m, 'id') };
    case 'read_file':
    case 'preview_file':
      return {
        type: m.type,
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
      };
    case 'open_file':
      return {
        type: 'open_file',
        id: str(m, 'id'),
        container: str(m, 'container'),
        ...(m.root === undefined
          ? { path: containerPath(m) }
          : { root: absolute(m, 'root'), path: str(m, 'path') }),
      };
    case 'create_file':
      return {
        type: 'create_file',
        id: str(m, 'id'),
        container: str(m, 'container'),
        ...(m.root === undefined
          ? { path: newEntryPath(m, false) }
          : { root: absolute(m, 'root'), path: newEntryPath(m, true) }),
        kind: oneOf(m, 'kind', ['file', 'dir']),
      };
    case 'rename_file':
    case 'delete_file':
      return {
        type: m.type,
        id: str(m, 'id'),
        container: str(m, 'container'),
        ...(m.root === undefined
          ? { path: newEntryPath(m, false) }
          : { root: absolute(m, 'root'), path: newEntryPath(m, true) }),
        ...(m.type === 'rename_file' ? { to: entryName(m, 'to') } : {}),
      } as ClientMessage;
    case 'write_file':
      if (
        m.base !== undefined &&
        (typeof m.base !== 'string' || !/^[0-9a-f]{64}$/.test(m.base))
      ) {
        throw new Invalid(`'base' must be a SHA-256 hash in lowercase hex`);
      }
      return {
        type: 'write_file',
        id: str(m, 'id'),
        container: str(m, 'container'),
        ...(m.root === undefined
          ? { path: newEntryPath(m, false) }
          : { root: absolute(m, 'root'), path: newEntryPath(m, true) }),
        text: text(m, 'text'),
        ...(m.base !== undefined ? { base: m.base as string } : {}),
      };
    case 'attach_image':
      return {
        type: 'attach_image',
        id: str(m, 'id'),
        container: str(m, 'container'),
        source: oneOf(m, 'source', [...IMAGE_SOURCES]),
        mime: oneOf(m, 'mime', [...IMAGE_MIMES]),
        data: str(m, 'data'),
      };
    case 'locate_file': {
      const path = absolute(m, 'path');
      if (path.split('/').includes('..')) {
        throw new Invalid(`'path' must not contain '..'`);
      }
      return {
        type: 'locate_file',
        id: str(m, 'id'),
        container: str(m, 'container'),
        path,
      };
    }
    case 'locate_host_file': {
      const path = absolute(m, 'path');
      if (path.split('/').includes('..')) {
        throw new Invalid(`'path' must not contain '..'`);
      }
      return { type: 'locate_host_file', id: str(m, 'id'), path };
    }
    case 'lsp_attach':
    case 'lsp_settings_get':
      return {
        type: m.type,
        id: str(m, 'id'),
        container: str(m, 'container'),
        ...(m.root === undefined
          ? { path: newEntryPath(m, false) }
          : { root: absolute(m, 'root'), path: newEntryPath(m, true) }),
      };
    case 'lsp_send':
      return {
        type: 'lsp_send',
        session: str(m, 'session'),
        message: plainObject(m, 'message'),
      };
    case 'lsp_detach':
      return { type: 'lsp_detach', session: str(m, 'session') };
    case 'lsp_restart':
      return {
        type: 'lsp_restart',
        id: str(m, 'id'),
        session: str(m, 'session'),
      };
    case 'lsp_settings_set': {
      let entry: { root: string; options: Record<string, unknown> } | null =
        null;
      if (m.entry !== null) {
        const e = plainObject(m, 'entry');
        entry = { root: text(e, 'root'), options: plainObject(e, 'options') };
      }
      return {
        type: 'lsp_settings_set',
        id: str(m, 'id'),
        container: str(m, 'container'),
        root: absolute(m, 'root'),
        path: newEntryPath(m, true),
        entry,
      };
    }
    case 'open_in_code':
      return { type: 'open_in_code', ...hostPathFields(m) };
    case 'reveal_path':
      return { type: 'reveal_path', ...hostPathFields(m) };
    case 'pin_file':
      return {
        type: 'pin_file',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: repoPath(m),
        ...(m.label !== undefined && m.label !== ''
          ? { label: text(m, 'label') }
          : {}),
      };
    case 'unpin_file':
    case 'open_pinned':
      return { type: m.type, id: str(m, 'id'), pin: str(m, 'pin') };
    case 'rename_pin':
      return {
        type: 'rename_pin',
        id: str(m, 'id'),
        pin: str(m, 'pin'),
        label: text(m, 'label'),
      };
    case 'set_dashboard': {
      if (m.file === null) {
        return { type: 'set_dashboard', id: str(m, 'id'), file: null };
      }
      if (typeof m.file !== 'object' || m.file === undefined) {
        throw new Invalid(`'file' must be an object or null`);
      }
      const f = m.file as Obj;
      return {
        type: 'set_dashboard',
        id: str(m, 'id'),
        file: {
          localFolder: folder(f),
          root: absolute(f, 'root'),
          path: repoPath(f),
        },
      };
    }
    case 'list_container_dir':
    case 'read_container_file':
    case 'preview_container_file':
      return {
        type: m.type,
        id: str(m, 'id'),
        container: str(m, 'container'),
        path: containerPath(m),
      };
    case 'open_tab':
      if (typeof m.reuse !== 'boolean') {
        throw new Invalid(`'reuse' must be a boolean`);
      }
      if (m.agent !== undefined && !isAgentId(m.agent)) {
        throw new Invalid(`unknown agent '${String(m.agent)}'`);
      }
      if (m.agent !== undefined && m.reuse) {
        throw new Invalid(`'agent' needs 'reuse: false'`);
      }
      return {
        type: 'open_tab',
        id: str(m, 'id'),
        container: str(m, 'container'),
        root: absolute(m, 'root'),
        path: text(m, 'path'),
        reuse: m.reuse,
        ...(m.agent !== undefined ? { agent: m.agent } : {}),
      };
    case 'add_task':
      return {
        type: 'add_task',
        id: str(m, 'id'),
        text: taskBody(m),
        ...taskRoute(m),
      };
    case 'update_task':
      return {
        type: 'update_task',
        id: str(m, 'id'),
        task: str(m, 'task'),
        text: taskBody(m),
        ...taskRoute(m),
      };
    case 'delete_task':
    case 'restore_task':
    case 'open_sent':
    case 'unqueue_task':
      return {
        type: m.type,
        id: str(m, 'id'),
        task: str(m, 'task'),
      } as ClientMessage;
    case 'queue_tasks':
      if (!isSessionAgentId(m.agent)) {
        throw new Invalid(`agent '${String(m.agent)}' can't be sent a task`);
      }
      if (!isTaskAction(m.action)) {
        throw new Invalid(`'action' must be one of plan, implement`);
      }
      return {
        type: 'queue_tasks',
        id: str(m, 'id'),
        tasks: taskIds(m),
        agent: m.agent,
        action: m.action,
      };
    case 'send_task':
      if (!isSessionAgentId(m.agent)) {
        throw new Invalid(`agent '${String(m.agent)}' can't be sent a task`);
      }
      if (!isTaskAction(m.action)) {
        throw new Invalid(`'action' must be one of plan, implement`);
      }
      return {
        type: 'send_task',
        id: str(m, 'id'),
        task: str(m, 'task'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        agent: m.agent,
        action: m.action,
      };
    case 'list_sessions':
      return {
        type: 'list_sessions',
        id: str(m, 'id'),
        container: str(m, 'container'),
      };
    case 'orchestrator':
      if (!isOrchestratorMode(m.mode)) {
        throw new Invalid(`'mode' must be one of open, restart, new`);
      }
      return {
        type: 'orchestrator',
        id: str(m, 'id'),
        container: str(m, 'container'),
        mode: m.mode,
      };
    case 'resume_session':
      if (!isSessionAgentId(m.agent)) {
        throw new Invalid(`agent '${String(m.agent)}' can't resume a session`);
      }
      if (!isSessionId(m.session)) {
        throw new Invalid(`'session' must be a uuid`);
      }
      return {
        type: 'resume_session',
        id: str(m, 'id'),
        container: str(m, 'container'),
        agent: m.agent,
        session: m.session,
      };
    case 'ask_agent': {
      if ((m.pane_id === undefined) === (m.agent === undefined)) {
        throw new Invalid(`exactly one of 'pane_id' and 'agent' is required`);
      }
      if (m.agent !== undefined && !isSessionAgentId(m.agent)) {
        throw new Invalid(`agent '${String(m.agent)}' can't be asked`);
      }
      if (m.session !== undefined) {
        if (m.agent === undefined) {
          throw new Invalid(`'session' needs 'agent'`);
        }
        if (!isSessionId(m.session)) {
          throw new Invalid(`'session' must be a uuid`);
        }
      }
      return {
        type: 'ask_agent',
        id: str(m, 'id'),
        container: str(m, 'container'),
        root: absolute(m, 'root'),
        text: taskBody(m),
        ...(m.pane_id !== undefined ? { pane_id: str(m, 'pane_id') } : {}),
        ...(m.agent !== undefined ? { agent: m.agent } : {}),
        ...(m.session !== undefined ? { session: m.session } : {}),
      };
    }
    case 'pr_files':
      return {
        type: 'pr_files',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
      };
    case 'pr_diff':
      if (m.kept !== undefined && typeof m.kept !== 'boolean') {
        throw new Invalid(`'kept' must be a boolean`);
      }
      return {
        type: 'pr_diff',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
        ...(m.kept === true ? { kept: true } : {}),
      };
    case 'pr_threads':
      return {
        type: m.type,
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
      };
    case 'pr_viewed':
      if (typeof m.viewed !== 'boolean') {
        throw new Invalid(`'viewed' must be a boolean`);
      }
      return {
        type: 'pr_viewed',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
        viewed: m.viewed,
      };
    case 'pr_reply':
      return {
        type: 'pr_reply',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
        thread: str(m, 'thread'),
        body: text(m, 'body'),
      };
    case 'pr_resolve':
      return {
        type: 'pr_resolve',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
        thread: str(m, 'thread'),
      };
    case 'pr_file_at':
      if (typeof m.sha !== 'string' || !/^[0-9a-f]{40}$/.test(m.sha)) {
        throw new Invalid(`'sha' must be a commit id (40 lowercase hex)`);
      }
      return {
        type: 'pr_file_at',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
        sha: m.sha,
      };
    case 'pr_pending_show':
    case 'pr_pending_discard':
      return {
        type: m.type,
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
      };
    case 'pr_pending_comment': {
      const line = int(m, 'line', 1);
      if (
        m.startLine !== null &&
        (typeof m.startLine !== 'number' || !Number.isInteger(m.startLine) ||
          m.startLine < 1 || m.startLine >= line)
      ) {
        throw new Invalid(
          `'startLine' must be null or an integer in [1, line)`,
        );
      }
      return {
        type: 'pr_pending_comment',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        path: str(m, 'path'),
        line,
        side: oneOf(m, 'side', ['LEFT', 'RIGHT']),
        startLine: m.startLine,
        body: text(m, 'body'),
      };
    }
    case 'pr_pending_reply':
      return {
        type: 'pr_pending_reply',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        thread: str(m, 'thread'),
        body: text(m, 'body'),
      };
    case 'pr_pending_edit':
      return {
        type: 'pr_pending_edit',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        comment: str(m, 'comment'),
        body: text(m, 'body'),
      };
    case 'pr_pending_delete':
      return {
        type: 'pr_pending_delete',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        comment: str(m, 'comment'),
      };
    case 'pr_pending_submit':
      return {
        type: 'pr_pending_submit',
        id: str(m, 'id'),
        localFolder: folder(m),
        root: absolute(m, 'root'),
        body: text(m, 'body'),
      };
    case 'retry':
      return { type: 'retry', container: str(m, 'container') };
    case 'client_ready':
      return { type: 'client_ready', generation: str(m, 'generation') };
    case 'view_join': {
      const join: ClientMessage = {
        type: 'view_join',
        view: viewId(m),
        role: oneOf(m, 'role', [...VIEW_ROLES]),
      };
      if (m.main !== undefined) {
        if (typeof m.main !== 'string' || !VIEW_ID.test(m.main)) {
          throw new Invalid(`'main' must match ${VIEW_ID.source}`);
        }
        join.main = m.main;
      }
      return join;
    }
    case 'view_focus':
      return { type: 'view_focus', view: viewId(m) };
    case 'view_state':
      return { type: 'view_state', view: viewId(m), state: viewState(m) };
    case 'view_intent':
      return {
        type: 'view_intent',
        view: viewId(m),
        name: oneOf(m, 'name', [...VIEW_INTENT_NAMES]),
        args: intentArgs(m),
      };
    case 'sidebar_intent':
      return {
        type: 'sidebar_intent',
        view: viewId(m),
        name: oneOf(m, 'name', [...SIDEBAR_INTENT_NAMES]),
        args: intentArgs(m),
      };
    case 'containers_intent':
      return {
        type: 'containers_intent',
        view: viewId(m),
        name: oneOf(m, 'name', [...CONTAINERS_INTENT_NAMES]),
        args: intentArgs(m),
      };
    case 'inuse_intent':
      return {
        type: 'inuse_intent',
        view: viewId(m),
        name: oneOf(m, 'name', [...INUSE_INTENT_NAMES]),
        args: intentArgs(m),
      };
    default:
      throw new Invalid(`unknown message type '${String(m.type)}'`);
  }
}
