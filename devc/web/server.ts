// `devc web`: an HTTP + WebSocket server, on loopback and `webLan` if set, that serves the page in `static/` and routes
// its `/ws` protocol (`protocol.ts`) to each running environment's herdr-core terminals
// (`hc_terminals.ts`) and attach streams (`streams.ts`): every running devcontainer
// (`containers.ts`), and every project on this machine whose own herdr-core session runs
// (`env_host.ts`). See `.plans/devc-web.md` and `.plans/devc-web-host-environments.md`.
//
// Any website the user visits can open a WebSocket to 127.0.0.1, and `/ws` is a shell in every
// container, so every request passes `authorize` first: Host (DNS rebinding), then for `/ws`
// Origin and the per-start token. Containers reach the server too: on Docker Desktop,
// `host.docker.internal` is the host's loopback, so that name is an accepted Host.

import {
  basename,
  dirname,
  extname,
  fromFileUrl,
  toFileUrl,
} from 'jsr:@std/path';
import { LAN_TOKEN_PATH, type RemoteAccess, remoteToken } from './token.ts';
import { ContainerSource, probeDocker } from './containers.ts';
import {
  sandboxCreateWorktree,
  sandboxRemoveWorktree,
  sandboxWorktreeOptions,
  type SandboxWorktreeTarget,
} from './git_worktree_env.ts';
import {
  HostEnvironment,
  HostShell,
  HostSource,
  NO_HC_MESSAGE,
} from './env_host.ts';
import {
  envPathUnder,
  findDevcSbx,
  listEnvRepoFiles,
  onlyInSandbox,
  parseRemoteFolder,
  probeSandboxes,
  remoteDeps,
  remoteSbxCli,
  sandboxFileOps,
  sandboxFolderPath,
  SandboxSource,
  type SbxCli,
  sbxCli,
  statInSandbox,
} from './env_sbx.ts';
import {
  fetchInEnv,
  moveInEnv,
  pushInEnv,
  readCommitHistoryInEnv,
  readGitStateInEnv,
} from './git_env.ts';
import {
  connectHc,
  defaultHcSession,
  HcError,
  startHcCore,
  subscribeHc,
} from '@devc-tools/core/hc.ts';
import {
  hcCliAt,
  machineAction,
  MachineBackoff,
  runMachineAction,
} from '../hc_machines.ts';
import { viaCommand } from '../hc_via.ts';
import { HostUnreachable, SshHost, sshTerminalArgv } from './ssh_host.ts';
import { currentRuntime } from '../../devcontainer-selfexec/devcontainer_selfexec.ts';
import {
  ASKED,
  type DesktopRequestKind,
  DesktopRequests,
  LONG_POLL_MS,
  requestKinds,
} from './desktop_requests.ts';
import {
  type Environment,
  ENVIRONMENT_KINDS,
  type EnvironmentKind,
  type EnvironmentSource,
  THIS_MACHINE_ID,
} from './environment.ts';
import type { ContainerMount } from '@devc-tools/core/container.ts';
import { withHostPaths } from './container_files.ts';
import { attachImage } from './images.ts';
import {
  GLOBAL_CONFIG_PATHS,
  type GlobalConfig,
  type JiraConfig,
  jiraFromConfig,
  loadGlobalConfig,
  sandboxHostsFromConfig,
  webHostFromConfig,
  webLanFromConfig,
} from '@devc-tools/core/config.ts';
import {
  containerToHostPath,
  findMountForContainerPath,
  findMountForHostPath,
  hostToContainerPath,
} from '@devc-tools/core/mount_paths.ts';
import { basenamePosix, dirnamePosix } from '@devc-tools/core/posix.ts';
import {
  confine,
  editorCommand,
  FilesError,
  listHostDir,
  listProjectDir,
  pickerRoots,
  readProjectBytes,
  readProjectFile,
} from './files.ts';
import { listRepoFiles, MAX_FIND_FILES } from './file_index.ts';
import { FileWatch, hostFileOps } from './file_watch.ts';
import {
  MAX_PREVIEW_BYTES,
  previewPath,
  type PreviewRead,
  previews,
} from './preview.ts';
import {
  type DevcSnapshot,
  EnvTerminals,
  hcErrorCode,
  HcHub,
  repoAt,
  snapshotPaneIds,
  snapshotPanes,
} from './hc_terminals.ts';
import {
  EMBEDDED_FILES,
  ensureRoutingFile,
  launchCommand,
  NOT_INSTALLED_MESSAGE,
  ORCHESTRATOR_PANE_LABEL,
  orchestratorDir,
  orchestratorPane,
  parseSessionId,
  readEmbedded,
  reposJson,
  ROUTING_FILE,
  ROUTING_HOST_PATH,
} from './orchestrator.ts';
import { StreamManager, type Subscriber } from './streams.ts';
import {
  AGENT_COMMANDS,
  type AgentId,
  resumeAskCommand,
  resumeTaskCommand,
  type SessionAgentId,
  startAskCommand,
  startTaskCommand,
  TASK_FILE_DIR,
  taskFilePath,
  taskOutcome,
  taskResultPath,
} from './agents.ts';
import {
  addTask,
  deleteTask,
  markSent,
  queueFailed,
  queueHeads,
  queueTasks,
  readTasks,
  restoreTask,
  routeKey,
  type Task,
  TASKS_PATH,
  tasksMessage,
  type TaskState,
  taskTitle,
  unqueueTask,
  updateTask,
  withSentPane,
  withTasksLock,
  writeTasks,
} from '@devc-tools/core/tasks.ts';
import {
  type AgentSession,
  listAgentSessions,
  runningPane,
} from './sessions.ts';
import {
  findListed,
  type PaneSessionEntry,
  paneSessionMap,
  ResumeGate,
  type ResumeOutcome,
  unmappedClaudePanes,
} from './pane_sessions.ts';
import { openRedirect } from './browser.ts';
import { openInVSCode } from './vscode.ts';
import { revealOnHost } from './reveal.ts';
import {
  addProject,
  loadProjects,
  type ProjectEntry,
  PROJECTS_PATH,
  removeProject,
  setEnvironment,
  updateProjects,
} from '../projects.ts';
import {
  addFilePin,
  type FilePin,
  PINNED_FILES_PATH,
  pinnedFilesMessage,
  readPinnedFiles,
  reusablePinnedPane,
  updateFilePin,
  withLabel,
  writePinnedFiles,
} from './pinned_files.ts';
import {
  DASHBOARD_PATH,
  type DashboardFile,
  dashboardMessage,
  readDashboard,
  writeDashboard,
} from './dashboard.ts';
import {
  buildProjects,
  effectiveEnvironment,
  hostFileIn,
  isProjectRepo,
  projectRefusal,
  type ProjectView,
  repoFileFor,
  type RepoView,
  type WsRole,
} from './projects_view.ts';
import {
  defaultMirrorOpts,
  GIT_FETCH_MS,
  type GitProblem,
  GitStatusWatch,
  isGitProblem,
  readGitState,
  recordPushed,
  refreshRemote,
} from './git_status.ts';
import { type ChangesReading, GitChangesWatch } from './git_changes.ts';
import {
  isVisible,
  revealed,
  visibleFolders,
  type VisibleReport,
} from './visible_repos.ts';
import {
  readUncommittedDiff,
  readUncommittedFileAt,
  readUncommittedFiles,
  type UncommittedEnv,
} from './git_uncommitted.ts';
import { localHome, remoteHome, type SandboxHome } from './sbx_home.ts';
import {
  BUSY,
  claimRepo,
  commitStaged,
  stageFiles,
  unstageFiles,
} from './git_stage.ts';
import {
  fetchRepo,
  fetchRunning,
  pullRepo,
  pullRunning,
  resetRefusal,
  resetRepo,
  resetRunning,
} from './git_fetch.ts';
import {
  createWorktree,
  forceRefusal,
  removeWorktree,
  worktreeOptions,
  worktreesStateOf,
} from './git_worktree.ts';
import {
  escalate,
  policyReader,
  PUSHED_MOMENTS_AGO,
  pushRepo,
  pushRoutes,
  userPushRefusal,
} from './granted_push.ts';
import { pushPlan, userPush } from '../git_push.ts';
import {
  type HostTileFacts,
  hostTilesMessage,
  parseHostTiles,
} from './host_tiles.ts';
import { readCommitHistory } from './git_history.ts';
import {
  readCommitDiff,
  readCommitDiffInEnv,
  readCommitFileAt,
  readCommitFileAtInEnv,
  readCommitFiles,
  readCommitFilesInEnv,
  readMirrorFileAt,
} from './git_commit.ts';
import {
  ActivityRecorder,
  catchUpRollups,
  localDate,
  paneFacts,
  ROLLUP_EVERY_MS,
  writeDayRollup,
} from './activity.ts';
import { lead } from './leader.ts';
import { selfArgv } from './host_starts.ts';
import {
  bridgeStatePaths,
  type BridgeStatus,
  watchBridgeStatus,
} from './bridge_status.ts';
import {
  readHostUsage,
  usageFiles,
  type UsageSource,
  watchUsage,
} from './usage.ts';
import {
  HostKeepawake,
  KEEPAWAKE_PATH,
  type KeepawakeState,
  readKeepawakeFile,
  writeKeepawakeFile,
} from './keepawake.ts';
import { type MountedRepo, mountedRepos } from './git_repo.ts';
import {
  type ClientMessage,
  parseClientMessage,
  type Rejection,
  rejectionReply,
} from './protocol.ts';
import { type Delivery, ViewRegistry } from './views.ts';
import { PROTOCOL } from './static/lib/protocol_version.js';
import { PR_MESSAGE_TYPES, type PrMessage, PrReview } from './pr_review.ts';
import { closeGracefully, liveProcs } from './proc.ts';
import { LspError, LspManager, type LspTarget } from './lsp_manager.ts';
import { LspConfigStore } from './lsp_config.ts';
import { lspIdleMs } from './lsp_session.ts';
import {
  EMBEDDED_GENERATION,
  lastGoodDir,
  LiveStatic,
  snapshotGeneration,
} from './live.ts';

export interface WebOptions {
  port: number;
  session: string;
}

// ---------------------------------------------------------------------------------------------
// Request checks (pure)
// ---------------------------------------------------------------------------------------------

/**
 * The names this server answers to. `host.docker.internal` is how a container on Docker
 * Desktop reaches the host's loopback. A fixed name keeps the DNS rebinding check intact: a
 * rebinding page arrives with its own domain as Host.
 */
const HOST_NAMES = ['127.0.0.1', 'localhost', 'host.docker.internal'];

/** Whether `host` (the Host header) names this server: one of {@link HOST_NAMES} on `port`. */
export function hostAllowed(host: string | null, port: number): boolean {
  return HOST_NAMES.some((name) => host === `${name}:${port}`);
}

/**
 * Whether `origin` (a WebSocket upgrade's Origin header) may connect: this server's own page
 * under any of {@link HOST_NAMES}, or no Origin at all. Browsers always send Origin on an
 * upgrade, so a missing one is a non-browser client (an agent's script in a container), which
 * no website can impersonate; the token still has to match.
 */
export function originAllowed(origin: string | null, port: number): boolean {
  return origin === null ||
    HOST_NAMES.some((name) => origin === `http://${name}:${port}`);
}

/** Constant-time token comparison. */
export function tokenMatches(given: string | null, expected: string): boolean {
  if (given === null || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * The HTTP status a request is refused with, or `null` when it may proceed. Host is checked on
 * every request (403); `/ws` additionally needs this page's Origin or none (403) and the token
 * (401). `/desktop/` routes are for devc-desktop's main process, never a page: any Origin is
 * refused (403), and a token comes only as `Authorization: Bearer` (401). Which token: the
 * **desktop** token (`--desktop-channel`) on {@link desktopTokenPath}s, and only there, else the
 * page token. Anything holding the page token counts as the page, so neither is ever accepted
 * where the other is required; with no desktop token, those routes refuse everything.
 */
export function authorize(
  headers: Headers,
  url: URL,
  port: number,
  token: string,
  desktopToken: string | null = null,
  remote: RemoteAccess | null = null,
): 401 | 403 | null {
  if (remote !== null && headers.get('host') === remote.host) {
    return authorizeRemote(headers, url, remote);
  }
  if (!hostAllowed(headers.get('host'), port)) return 403;
  if (url.pathname.startsWith(DESKTOP_PREFIX)) {
    if (headers.get('origin') !== null) return 403;
    const auth = headers.get('authorization');
    const given = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
    const expected = desktopTokenPath(url.pathname) ? desktopToken : token;
    return expected !== null && tokenMatches(given, expected) ? null : 401;
  }
  if (url.pathname !== '/ws') return null;
  if (wsRole(url) === 'desktop') {
    // devc-desktop's Containers pane: a `file:` page, whose Origin Chromium sends as `file://`
    // (`null` in other browsers), or none. Never a web page's: no site can send these.
    const origin = headers.get('origin');
    if (origin !== null && origin !== 'null' && origin !== 'file://') {
      return 403;
    }
    const given = url.searchParams.get('desktop_token');
    return desktopToken !== null && url.searchParams.get('token') === null &&
        tokenMatches(given, desktopToken)
      ? null
      : 401;
  }
  if (!originAllowed(headers.get('origin'), port)) return 403;
  if (!tokenMatches(url.searchParams.get('token'), token)) return 401;
  return null;
}

/**
 * {@link authorize} for a request that came in on `webLan`'s own listener. Only that address is
 * answered to there: neither localhost's names nor `webHost`, which anyone on the network could
 * put in a Host header.
 */
export function authorizeLan(
  headers: Headers,
  url: URL,
  lan: RemoteAccess,
): 401 | 403 | null {
  if (headers.get('host') !== lan.host) return 403;
  return authorizeRemote(headers, url, lan);
}

/**
 * The checks of a request to `webHost`, which an HTTPS proxy on this machine passes on, or to
 * `webLan`. It takes that name's own token and no other. Its page always sends its Origin, so a missing one is
 * refused too; devc-desktop's routes and role are for this machine only.
 */
function authorizeRemote(
  headers: Headers,
  url: URL,
  remote: RemoteAccess,
): 401 | 403 | null {
  if (url.pathname.startsWith(DESKTOP_PREFIX)) return 403;
  if (url.pathname !== '/ws') return null;
  if (
    wsRole(url) === 'desktop' ||
    headers.get('origin') !== `${remote.scheme}://${remote.host}`
  ) return 403;
  return tokenMatches(url.searchParams.get('token'), remote.token) ? null : 401;
}

/**
 * Which role a `/ws` connection that passed {@link authorize} has: `desktop` when it came with
 * the desktop token (`?desktop_token=`, devc-desktop's bundled Containers pane), else `page`.
 * Handlers check the role, never the token again (see {@link projectRefusal}).
 */
export function wsRole(url: URL): WsRole {
  return url.searchParams.has('desktop_token') ? 'desktop' : 'page';
}

/**
 * The server's first `/ws` message. `protocol` is {@link PROTOCOL}: devc-desktop's bundled
 * Containers pane draws nothing when it was built for another. `projectStarts` is what this
 * connection's role may start (see {@link projectRefusal}): a page's under `--live` is off, the
 * desktop role's is on except under `--live-yolo`.
 */
export function helloMessage(o: {
  role: WsRole;
  generation: string;
  live: boolean;
  projectStarts: boolean;
  desktopProjects: boolean;
  desktopChannel: boolean;
  hostOs: string;
}): Record<string, unknown> {
  return {
    type: 'hello',
    protocol: PROTOCOL,
    generation: o.generation,
    live: o.live,
    projectStarts: o.role === 'desktop' ? o.desktopProjects : o.projectStarts,
    desktopChannel: o.desktopChannel,
    hostOs: o.hostOs,
  };
}

/** The paths only devc-desktop's main process asks for. */
const DESKTOP_PREFIX = '/desktop/';

/**
 * The `/desktop/` paths that take the desktop token, never the page token: the requests the page
 * made (`GET /desktop/requests`, `POST /desktop/requests/<id>/dismiss`), the project actions
 * the app confirmed (`POST /desktop/project`) and the host tiles' facts (`POST
 * /desktop/host-tiles`).
 */
export function desktopTokenPath(pathname: string): boolean {
  return pathname === `${DESKTOP_PREFIX}requests` ||
    pathname.startsWith(`${DESKTOP_PREFIX}requests/`) ||
    pathname === `${DESKTOP_PREFIX}project` ||
    pathname === `${DESKTOP_PREFIX}host-tiles`;
}

/** What a page may ask of this machine's own terminals: they belong to no project. */
const THIS_MACHINE_MESSAGES: ReadonlySet<ClientMessage['type']> = new Set([
  'retry',
  'open',
  'close',
  'input',
  'input_auto',
  'resize',
  'focus',
  'new_shell',
  'request',
  'attach_image',
]);

/** This machine's name, without its domain. */
function machineName(): string {
  try {
    return Deno.hostname().split('.')[0] || 'This machine';
  } catch {
    return 'This machine';
  }
}

/** How often one repo may be fetched (`fetch_repo`). */
const FETCH_INTERVAL_MS = 10_000;

/** How often a sandbox's repos may be looked for again (an agent finished a turn). */
const REDISCOVER_MS = 30_000;

/**
 * devc-sbx for the sandbox kind (`env_sbx.ts`): `$DEVC_SBX`, else `devc-sbx` on devc web's PATH,
 * else on the login shell's, run with that shell's PATH; null when there is none (silently) or
 * its `ls --json` fails (one line in the log).
 */
async function findSandboxCli(): Promise<SbxCli | null> {
  let argv = await findDevcSbx({
    override: Deno.env.get('DEVC_SBX'),
    path: Deno.env.get('PATH'),
  });
  let loginPath: string | undefined;
  if (argv === null) {
    loginPath = (await new HostShell().current()).path;
    argv = await findDevcSbx({ loginPath });
  }
  if (argv === null) return null;
  const probed = await probeSandboxes(sbxCli(argv, () => loginPath));
  if (probed.error !== undefined) {
    console.error(`devc web: ${probed.error}; sandboxes are off`);
  }
  return probed.cli;
}

/** What `GET /desktop/active-folder` answers. */
export type ActiveFolder =
  | {
    ok: true;
    /** The host path behind the pane's folder, unresolved: devc-desktop checks it. */
    folder: string;
    /** The bind mount's host `source` that covers it. */
    mount: string;
    container: string;
    containerFolder: string;
    primary?: PrimaryFolder;
  }
  | {
    ok: false;
    reason: 'no_active_pane' | 'no_session' | 'no_cwd' | 'not_mounted';
    primary?: PrimaryFolder;
  };

/**
 * The pane's container's own folder on this machine (its `devcontainer.local_folder` label, set
 * when it was created), and the bind mount that covers it. Absent when no mount does.
 */
export interface PrimaryFolder {
  folder: string;
  mount: string;
}

/**
 * The host folder of the active pane, the last one any page reported: its foreground folder
 * (`foreground_cwd`, else its start folder `cwd`) mapped through the container's bind mounts. `found` is the pane's
 * container's snapshot, mounts and `localFolder`, or `null` when no session runs for it. With
 * a session, `primary` names the container's own folder too, when a mount covers it.
 * Everything here comes from a page or a container, so devc-desktop verifies the answer
 * before using it.
 */
export function activeFolder(
  active: { container: string; pane_id: string } | null,
  found:
    | {
      snapshot: DevcSnapshot | null;
      mounts: ContainerMount[];
      localFolder: string;
    }
    | null,
): ActiveFolder {
  if (active === null) return { ok: false, reason: 'no_active_pane' };
  if (found === null) return { ok: false, reason: 'no_session' };
  const own = found.localFolder
    ? findMountForHostPath(found.localFolder, found.mounts)
    : null;
  const primary = own
    ? { primary: { folder: found.localFolder, mount: own.mount.source } }
    : {};
  return { ...paneFolder(active, found), ...primary };
}

function paneFolder(
  active: { container: string; pane_id: string },
  found: { snapshot: DevcSnapshot | null; mounts: ContainerMount[] },
): ActiveFolder {
  const pane = snapshotPanes(found.snapshot).find((p) =>
    p.pane_id === active.pane_id
  );
  // The foreground program's folder: where the shell has `cd`'d to.
  const cwd = pane?.foreground_cwd || pane?.cwd;
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) {
    return { ok: false, reason: 'no_cwd' };
  }
  const match = findMountForContainerPath(cwd, found.mounts);
  const folder = containerToHostPath(cwd, found.mounts);
  if (match === null || folder === null) {
    return { ok: false, reason: 'not_mounted' };
  }
  return {
    ok: true,
    folder,
    mount: match.mount.source,
    container: active.container,
    containerFolder: cwd,
  };
}

/** A `POST /desktop/project` body, or `null` when it isn't one. */
export function parseDesktopProject(
  text: string,
): { action: 'start' | 'stop' | 'down'; localFolder: string } | null {
  if (text.length > 8192) return null;
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null) return null;
  const { action, localFolder } = o as Record<string, unknown>;
  if (action !== 'start' && action !== 'stop' && action !== 'down') return null;
  if (typeof localFolder !== 'string' || !localFolder.startsWith('/')) {
    return null;
  }
  return { action, localFolder };
}

/**
 * Why a `POST /desktop/project` is refused, or `null`: never under `--live-yolo`
 * (`desktopProjects` false: 409, whatever the body), a body that isn't one (400), a project devc
 * web doesn't list (404). `--live` is no refusal: the page can't reach this route.
 */
export function desktopProjectRefusal(
  desktopProjects: boolean,
  body: ReturnType<typeof parseDesktopProject>,
  listed: boolean,
): { status: 400 | 404 | 409; problem: string } | null {
  if (!desktopProjects) return { status: 409, problem: 'live-yolo' };
  if (body === null) return { status: 400, problem: 'bad request' };
  if (!listed) return { status: 404, problem: 'unknown project' };
  return null;
}

/** Why {@link startWeb}'s project action could not run: the `result` error's code, and text. */
export class ProjectActionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A fresh 32-byte token, hex. */
export function mintToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------------------------

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
};

/** Whether `pathname` may name a file under `static/`: no `..`, no hidden or odd segments. */
export function staticPathAllowed(pathname: string): boolean {
  return /^\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/
    .test(pathname) && !pathname.split('/').includes('..');
}

/**
 * Who may frame a page: VS Code webviews (devc-vscode's devc web view, Simple Browser) for the
 * split pages, nobody for anything else. `frame-ancestors` checks every ancestor, and a webview's
 * frames sit in the workbench, whose origin on the desktop is `vscode-file://vscode-app`.
 */
const WEBVIEW_ANCESTORS = 'vscode-webview: vscode-file:';

/** The split pages' routes, the only responses a VS Code webview may frame. Not their `.html` names. */
const FRAMABLE_ROUTES = new Set(['/sidebar', '/main', '/containers']);

function securityHeaders(
  port: number,
  framable = false,
  remote: RemoteAccess | null = null,
): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // xterm.js injects <style> elements, hence the inline styles.
    'Content-Security-Policy': [
      "default-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      // Rendered Markdown draws each Mermaid diagram as an image of a blob it made: an SVG shown
      // as an image runs no script and reaches nothing of the page.
      "img-src 'self' blob:",
      `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}${
        remote === null
          ? ''
          : ` ${remote.scheme === 'https' ? 'wss' : 'ws'}://${remote.host}`
      }`,
      `frame-ancestors ${framable ? WEBVIEW_ANCESTORS : "'none'"}`,
    ].join('; '),
  };
}

/**
 * The page's own files. Relative to this module, so it works from source (a checkout, in live
 * mode) and from the compiled binary, whose `--include web/static` embeds the directory. Never
 * `Deno.cwd()`.
 */
export const STATIC_ROOT = new URL('./static/', import.meta.url);

/**
 * The page routes: `/` is the whole page; `/sidebar` and `/main` its halves, as pages of their
 * own, `/containers` the sidebar's Containers section alone, and `/host-status` the host status
 * strip alone (devc-desktop draws it across the foot of its window). `/phone` is a page of its own
 * for a phone (`phone.js`).
 */
const PAGE_ROUTES: Record<string, string> = {
  '/': '/index.html',
  '/sidebar': '/sidebar.html',
  '/main': '/main.html',
  '/containers': '/containers.html',
  '/host-status': '/host-status.html',
  '/phone': '/phone.html',
};

/** Serves `pathname` (a page route, see {@link PAGE_ROUTES}, or a file) from the directory `root`. */
export async function serveStatic(
  root: URL,
  pathname: string,
  port: number,
  remote: RemoteAccess | null = null,
): Promise<Response> {
  const path = PAGE_ROUTES[pathname] ?? pathname;
  const type = CONTENT_TYPES[extname(path)];
  if (!staticPathAllowed(path) || type === undefined) {
    return new Response('not found', { status: 404 });
  }
  try {
    const body = await Deno.readFile(new URL(`.${path}`, root));
    return new Response(body, {
      headers: {
        'Content-Type': type,
        ...securityHeaders(port, FRAMABLE_ROUTES.has(pathname), remote),
      },
    });
  } catch {
    return new Response('not found', { status: 404 });
  }
}

/**
 * Routes a static GET: `/safe/…` to `safeRoot` (`null`: no last-good snapshot yet, a 404 that
 * says so), everything else to `root`. The page uses only relative URLs, so it works under both.
 */
export function routeStatic(
  pathname: string,
  port: number,
  root: URL,
  safeRoot: URL | null,
  remote: RemoteAccess | null = null,
): Promise<Response> {
  if (!pathname.startsWith('/safe/')) {
    return serveStatic(root, pathname, port, remote);
  }
  if (safeRoot === null) {
    return Promise.resolve(
      new Response('no last-good snapshot yet', {
        status: 404,
        headers: { 'Cache-Control': 'no-store' },
      }),
    );
  }
  return serveStatic(
    safeRoot,
    pathname.slice('/safe'.length),
    port,
    remote,
  );
}

// ---------------------------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------------------------

interface Client extends Subscriber {
  socket: WebSocket;
  /** What this connection may do: see {@link wsRole}. */
  role: WsRole;
  /** This connection's id in the activity log: random, not the token. */
  activityId: string;
  /** Which repos it last said it shows (`visible_repos`); absent until it says. */
  visibleRepos?: VisibleReport;
  /** It asked for this machine's own terminals (`watch_this_machine`). */
  thisMachine?: boolean;
}

/** Thrown by {@link startWeb} for a startup failure worth a one-line message. */
export class WebStartError extends Error {}

/** Whether `docker` is on PATH. */
/** The page's asks of devc-desktop. */
export type DesktopAsk = Extract<
  ClientMessage,
  | { type: 'request_push' }
  | { type: 'request_project' }
  | { type: 'request_terminal' }
>;

/**
 * What a page's ask of devc-desktop queues (its kind and repo folder), or why it is refused:
 * `needs devc-desktop` without `--desktop-channel`, `unknown folder` for a project not in
 * `projects` or a folder that isn't one of its repos, and a container action under
 * `--live-yolo` (`desktopProjects` off). A terminal is asked for under `--live-yolo` too.
 */
export function desktopAsk(
  msg: DesktopAsk,
  projects: readonly ProjectView[],
  opts: { channel: boolean; desktopProjects: boolean },
):
  | { ok: true; kind: DesktopRequestKind; folder: string | null }
  | { ok: false; code: string; problem: string } {
  if (!opts.channel) {
    return { ok: false, code: 'needs_desktop', problem: 'needs devc-desktop' };
  }
  const known = msg.type === 'request_project'
    ? projects.some((p) => p.localFolder === msg.localFolder)
    : isProjectRepo(projects, msg.localFolder, msg.folder);
  if (!known) {
    return { ok: false, code: 'bad_request', problem: 'unknown folder' };
  }
  if (msg.type === 'request_project') {
    return opts.desktopProjects
      ? { ok: true, kind: msg.action, folder: null }
      : {
        ok: false,
        code: 'not_allowed',
        problem: 'devc-desktop starts no containers under --live-yolo',
      };
  }
  if (msg.type === 'request_terminal' && onlyInSandbox(msg.folder)) {
    return {
      ok: false,
      code: 'not_mounted',
      problem: "the repo is in the sandbox's volume, not on the host",
    };
  }
  return {
    ok: true,
    kind: msg.type === 'request_push' ? 'push' : 'terminal',
    folder: msg.folder,
  };
}

export async function dockerAvailable(): Promise<boolean> {
  try {
    await probeDocker();
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

/** Throws {@link WebStartError} when `docker` is not on PATH. */
export async function requireDocker(): Promise<void> {
  try {
    await probeDocker();
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      throw new WebStartError('docker not found on PATH');
    }
    throw e;
  }
}

/** A running `devc web` server. */
export interface WebHandle {
  /**
   * The shutdown sequence (release controllers, dispose sessions, kill procs, stop the HTTP
   * server). Never exits the process; callers cap how long they wait. Idempotent.
   */
  stop(): Promise<void>;
  /** Resolves when the HTTP server has finished. */
  finished: Promise<void>;
  /** `webHost` and its token, when the config names one: the phone page's link. */
  remote: RemoteAccess | null;
  /** The same for `webLan`. */
  lan: RemoteAccess | null;
}

/** `webHost` with its lasting token; null when the config names none. */
export async function loadRemoteAccess(
  config: GlobalConfig,
): Promise<RemoteAccess | null> {
  try {
    const host = webHostFromConfig(config);
    return host === null
      ? null
      : { scheme: 'https', host, token: await remoteToken(mintToken) };
  } catch (e) {
    throw new WebStartError(errorText(e));
  }
}

/** `webLan` on `port` with its own lasting token; null when the config names none. */
export async function loadLanAccess(
  config: GlobalConfig,
  port: number,
): Promise<RemoteAccess | null> {
  try {
    const address = webLanFromConfig(config);
    if (address === null) return null;
    return {
      scheme: 'http',
      // As a browser sends it: without the port when that is 80.
      host: new URL(`http://${address}:${port}`).host,
      token: await remoteToken(mintToken, LAN_TOKEN_PATH),
    };
  } catch (e) {
    throw new WebStartError(errorText(e));
  }
}

/** How long until an address that could not be listened on is tried again. */
const LAN_RETRY_MS = 15_000;

/**
 * Listens on `webLan` too, for as long as the server runs. An address this machine doesn't have
 * (yet: a service can start before the network is up) is said once and tried again, never fatal.
 */
export function listenLan(
  hostname: string,
  port: number,
  handler: (req: Request) => Response | Promise<Response>,
  retryMs = LAN_RETRY_MS,
  serve: (
    options: Deno.ServeTcpOptions,
    handler: (req: Request) => Response | Promise<Response>,
  ) => Pick<Deno.HttpServer, 'shutdown'> = Deno.serve,
): { stop(): Promise<void> } {
  let server: ReturnType<typeof serve> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failed = false;
  const listen = () => {
    try {
      server = serve({ hostname, port, onListen: () => {} }, handler);
      if (failed) {
        console.error(`devc web: now listening on ${hostname}:${port}`);
      }
    } catch (e) {
      if (!failed) {
        console.error(
          `devc web: cannot listen on ${hostname}:${port} ("webLan"), trying again until it can: ${
            errorText(e)
          }`,
        );
      }
      failed = true;
      timer = setTimeout(listen, retryMs);
    }
  };
  listen();
  return {
    async stop() {
      clearTimeout(timer);
      await server?.shutdown().catch(() => {});
    },
  };
}

/**
 * Starts the server and returns once it is listening. `live` is the supervised child of a
 * checkout (`supervisor.ts`): it watches `static/`, reports its generation and keeps the
 * last-good snapshot for `/safe/`. Prints nothing on success; the caller prints the URL.
 * Throws {@link WebStartError} when the port cannot be bound, or when docker is missing and
 * projects on this machine are off too (`projectStarts` false).
 */
export async function startWeb(
  opts: WebOptions & {
    token: string;
    live: boolean;
    /**
     * The page's directory, absolute: a checkout's `web/static/` for `devc web --live`.
     * Defaults to this module's own {@link STATIC_ROOT}.
     */
    staticDir?: string;
    /**
     * Whether project messages may start containers or bring in folders (default `true`).
     * `devc web --live` turns it off: its page comes from a checkout agents can write to. See
     * {@link projectRefusal}.
     */
    projectStarts?: boolean;
    /** The nonce of the one-time link that opens the page (see `browser.ts`), if any. */
    openNonce?: string;
    /**
     * `--desktop-channel`'s token, which only devc-desktop's main process holds: it unlocks
     * `/desktop/requests` and `/desktop/project` (see {@link authorize}), and lets the page ask
     * the app (`request_push`, `request_project`, `request_terminal`). Without it those routes
     * refuse everything.
     */
    desktopToken?: string;
    /**
     * Whether `POST /desktop/project` may start, stop or remove containers (default `true`).
     * Off under `--live-yolo` (its child, and the built-in fallback it swaps in), where the
     * server code itself comes from a checkout agents can write to.
     */
    desktopProjects?: boolean;
  },
): Promise<WebHandle> {
  const staticRoot = opts.staticDir === undefined
    ? STATIC_ROOT
    : toFileUrl(`${opts.staticDir.replace(/\/+$/, '')}/`);
  const projectStarts = opts.projectStarts ?? true;
  const hasDocker = await dockerAvailable();
  // Other machines' sandboxes (`sandboxHosts`), read once: they need no Docker here.
  const config = await loadGlobalConfig();
  const { hosts: sandboxHosts, problems } = sandboxHostsFromConfig(config);
  for (const p of problems) console.error(`devc web: ${p}`);
  const remote = await loadRemoteAccess(config);
  const lan = await loadLanAccess(config, opts.port);
  // A page agents can write (`--live`) never gets a host shell: no projects on this machine.
  if (!hasDocker && !projectStarts && sandboxHosts.length === 0) {
    throw new WebStartError('docker not found on PATH');
  }
  if (!hasDocker) {
    console.error('devc web: docker not found on PATH; devcontainers are off');
  }
  // devc-sbx's sandboxes, when devc-sbx can be found (`env_sbx.ts`): none, silently, when not.
  const sandboxCli = hasDocker ? await findSandboxCli() : null;

  const token = opts.token;
  const desktopToken = opts.desktopToken ?? null;
  const desktopProjects = opts.desktopProjects ?? true;
  // What the page asked devc-desktop to do, until the app dismisses it.
  const desktopRequests = new DesktopRequests();
  const openLink = openRedirect(opts.openNonce, token);
  const previewList = previews();
  const sessions = new Map<string, EnvTerminals>();
  // The focused terminal pane the last page to report one named (any client's), for
  // devc-desktop's host terminal. A client closing leaves it.
  let activePane: { container: string; pane_id: string } | null = null;
  // Each running environment's user's home, for its Files node's home row: read once, on the
  // first file request there. `null` when it couldn't be read; not retried.
  const containerHomes = new Map<string, string | null>();
  // Each running sandbox's workspace folder in it (`Environment.workspaceFolder`), once read.
  const workspaceFolders = new Map<string, string>();
  const clients = new Set<Client>();
  /** The repo folders some page shows (`visible_repos.ts`); `null`: every one. */
  let visible: ReadonlySet<string> | null = null;
  /**
   * Takes in what the clients now say they show: a repo that comes into view is read at once,
   * its push/pull state (unless its project isn't running) and its changes to commit.
   */
  const updateVisible = () => {
    const before = visible;
    visible = visibleFolders(
      [...clients].map((c) => ({
        desktop: c.role === 'desktop',
        report: c.visibleRepos,
      })),
    );
    const shown = revealed(
      before,
      visible,
      projectsMessage().projects.flatMap((p) => p.repos.map((r) => r.folder)),
    );
    if (shown.length === 0) return;
    const idle = gitIdle();
    for (const f of shown) if (!idle.has(f)) void gitWatch.refresh(f);
    changesWatch.reveal(shown);
  };
  const streams = new StreamManager();
  // Language servers for the file editor (`lsp_*`): one session per container, language, root and
  // per-project options, shared by every page; the repos' `language-servers.json` re-read on
  // change, which restarts the sessions it affects.
  const lspConfig = new LspConfigStore({
    watch: (path, onChange) => watchConfigFile(path, onChange),
    onChange: (path) => void lsp.settingsChanged(path),
  });
  const lsp: LspManager = new LspManager({
    idleMs: lspIdleMs(Deno.env),
    config: lspConfig,
  });
  /** The `/sidebar` and `/main` pages' views, and what they relay to each other. */
  const views = new ViewRegistry<Client>();
  const deliver = (out: Delivery<Client>[]) => {
    for (const d of out) d.to.send(JSON.stringify(d.msg));
  };

  const broadcast = (msg: unknown) => {
    const text = JSON.stringify(msg);
    for (const c of clients) c.send(text);
  };

  /** Each host tile's facts by slot id, as devc-desktop last posted them (`host_tiles.ts`). */
  let hostTiles: Record<string, HostTileFacts> = {};

  const workspaceField = (workspaceFolder: string | undefined) =>
    workspaceFolder ? { workspaceFolder } : {};
  const homeField = (home: string | null | undefined) => home ? { home } : {};
  const containersMessage = () => ({
    type: 'containers',
    containers: [...sessions.values()]
      .map((s) => ({
        id: s.record.id,
        kind: s.env.kind,
        ...(s.env.sandboxHost !== undefined
          // `hostShell`: the page may open a terminal on that machine (`new_host_shell`).
          ? { host: s.env.sandboxHost, hostShell: projectStarts }
          : {}),
        localFolder: s.record.localFolder,
        name: basename(s.record.localFolder) || s.record.id.slice(0, 12),
        state: s.state,
        ...(s.error !== undefined ? { error: s.error } : {}),
        ...homeField(containerHomes.get(s.record.id)),
        ...workspaceField(workspaceFolders.get(s.record.id)),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
  });

  // Where projects run: devcontainers when Docker is here, and projects on this machine unless
  // the page is one agents can write (`--live`). Set up below, once the hooks exist.
  let containerSource: ContainerSource | null = null;
  let sandboxSource: SandboxSource | null = null;
  /** One per host of `sandboxHosts`: the sandboxes on other machines. */
  let remoteSources: SandboxSource[] = [];
  let hostSource: HostSource | null = null;
  const sources = (): EnvironmentSource[] =>
    [containerSource, sandboxSource, ...remoteSources, hostSource]
      .filter((s) => s !== null);
  const available: EnvironmentKind[] = ENVIRONMENT_KINDS.filter((k) =>
    k === 'container'
      ? hasDocker
      : k === 'sandbox'
      ? sandboxCli !== null || sandboxHosts.length > 0
      : projectStarts
  );
  /**
   * This machine's sandboxes' homes, running or stopped: folders of this machine's, unlike a
   * remote sandbox's, which only stands for one ({@link isSandboxHome}).
   */
  const sandboxHomes = (): ReadonlySet<string> =>
    sandboxSource?.homes() ?? new Set();
  /**
   * Whether `folder` is a sandbox's home, here or on another machine: its project runs in its
   * sandbox. A folder on another machine is one even when the machine has not answered yet.
   */
  const isSandboxHome = (folder: string) =>
    sandboxHomes().has(folder) || parseRemoteFolder(folder) !== null;
  const sandboxFacts = { has: isSandboxHome };
  /** Every source's stopped environments. */
  const allStopped = () =>
    sources().flatMap((src) =>
      [...src.stopped().values()].map((r) => ({ ...r, source: src }))
    );
  /** The folders a devcontainer, running or stopped, carries: they run in it (rule 1). */
  const containerFolders = () =>
    new Set([
      ...[...sessions.values()].filter((s) => s.env.kind === 'container')
        .map((s) => s.record.localFolder),
      ...[...(containerSource?.stopped().values() ?? [])].map((r) =>
        r.localFolder
      ),
    ]);
  /** The listed folders that run on this machine: the host source's candidates. */
  const hostCandidates = () => {
    const containers = containerFolders();
    return projectEntries.filter((e) =>
      effectiveEnvironment(
        e,
        containers.has(e.localFolder),
        available,
        isSandboxHome(e.localFolder),
      ) === 'host'
    ).map((e) => e.localFolder);
  };

  // Projects: devc's projects list (pinned and recent folders) merged with what discovery knows.
  let projectEntries: ProjectEntry[] = await loadProjects();
  const startingProjects = new Set<string>();
  /** Each starting project's output so far, its last 500 lines: for a page that connects mid-start. */
  const startOutput = new Map<string, string[]>();
  /** A start begins: every page's output for it is emptied (`replace`). */
  const beginOutput = (folder: string) => {
    startOutput.set(folder, []);
    broadcast({
      type: 'project_output',
      localFolder: folder,
      lines: [],
      replace: true,
    });
  };
  const outputLine = (folder: string, line: string) => {
    const lines = startOutput.get(folder);
    if (lines !== undefined) {
      lines.push(line);
      if (lines.length > 500) lines.splice(0, lines.length - 500);
    }
    broadcast({ type: 'project_output', localFolder: folder, line });
  };
  const projectsMessage = () => ({
    type: 'projects',
    environments: available,
    sandboxHosts: remoteSources.map((s) => s.status).filter((s) => s !== null),
    projects: buildProjects(
      projectEntries,
      [...sessions.values()].map((s) => s.record.localFolder),
      allStopped().map((r) => r.localFolder),
      startingProjects,
      reposByFolder(),
      gitWatch.statuses,
      { containers: containerFolders(), available, sandboxes: sandboxFacts },
      changesByFolder(),
      pushRouteMap,
      reposLoading,
    ),
  });
  const broadcastProjects = () => broadcast(projectsMessage());

  // Pinned files (the page's Pinned section; not pinned projects), kept in their own file so every
  // devc web on this host (a browser tab's, the desktop window's) shows the same ones.
  let filePins: FilePin[] = await readPinnedFiles();
  const reloadPinnedFiles = async () => {
    filePins = await readPinnedFiles();
    broadcast(pinnedFilesMessage(filePins));
  };
  /**
   * Read → `change` → write, so a change another devc web made in between is kept; null (nothing
   * written) when `change` gives null. Every client is sent the new list.
   */
  const changePinnedFiles = async (
    change: (pins: FilePin[]) => FilePin[] | null,
  ): Promise<FilePin[] | null> => {
    const next = change(await readPinnedFiles());
    if (next === null) return null;
    await writePinnedFiles(next);
    filePins = next;
    broadcast(pinnedFilesMessage(filePins));
    return next;
  };

  // The dashboard (`dashboard.json`): one repo file, kept apart from the pins so unpinning never
  // loses it.
  let dashboard: DashboardFile | null = await readDashboard();
  const reloadDashboard = async () => {
    dashboard = await readDashboard();
    broadcast(dashboardMessage(dashboard));
  };

  // The task list (`tasks/tasks.json`), kept in its own file for the same reason as pinned files.
  let taskState: TaskState = await readTasks();
  /** `"jira"` from the global config, for the page's Open in Jira items; null when unset or bad. */
  let jira: JiraConfig | null = null;
  const readJira = async () => {
    try {
      jira = jiraFromConfig(await loadGlobalConfig());
    } catch (e) {
      jira = null;
      console.error(`devc web: ${e instanceof Error ? e.message : e}`);
    }
  };
  await readJira();
  const jiraMessage = () => ({ type: 'jira', jira });
  /** Sends what the repos' task queues have ready; set once the queue runner is (below). */
  let schedulePump = () => {};
  /**
   * Whether this server runs the task queues: only the leader (`leader.ts`) does, or every
   * server would send each queued task. Set once it leads, cleared as it stops.
   */
  let runsQueues = false;
  /**
   * The agents this server started on tasks and that are still at work, by route
   * (`routeKey`), each by `${containerId}\n${paneId}`. A repo's queue sends its next task only
   * once its route has none. `worked`: the agent was seen working (or blocked) since it started,
   * so a `done` or `idle` after that is its end; before that it is still starting up. `seen`: its
   * pane was in a snapshot, so one without it means the pane closed rather than a snapshot taken
   * before the pane was made.
   */
  const taskRuns = new Map<
    string,
    Map<
      string,
      { containerId: string; paneId: string; worked: boolean; seen: boolean }
    >
  >();
  /**
   * Forgets the runs whose pane was in container `id`'s snapshots and no longer is (all, with
   * null: the container stopped).
   */
  const taskRunsSeen = (
    id: string,
    snapshot: DevcSnapshot | null,
  ) => {
    const live = new Set(snapshotPaneIds(snapshot));
    for (const runs of taskRuns.values()) {
      for (const [k, run] of runs) {
        if (run.containerId !== id) continue;
        if (live.has(run.paneId)) run.seen = true;
        else if (run.seen || snapshot === null) runs.delete(k);
      }
    }
    schedulePump();
  };
  /** Follows a task run's agent status: working or blocked, then done or idle, ends it. */
  const taskRunStatus = (id: string, paneId: string, status: unknown) => {
    const k = `${id}\n${paneId}`;
    for (const runs of taskRuns.values()) {
      const run = runs.get(k);
      if (!run) continue;
      if (status === 'working' || status === 'blocked') run.worked = true;
      else if ((status === 'done' || status === 'idle') && run.worked) {
        runs.delete(k);
        schedulePump();
      }
    }
  };
  const reloadTasks = async () => {
    taskState = await readTasks();
    broadcast(tasksMessage(taskState));
    schedulePump();
  };
  /**
   * As {@link changePinnedFiles}: read → `change` → write, null when nothing changed. Under the
   * tasks lock, which the devc-bridge host also takes to add an agent's task.
   */
  const changeTasks = async (
    change: (state: TaskState) => TaskState | null,
  ): Promise<TaskState | null> => {
    const next = await withTasksLock(async () => {
      const next = change(await readTasks());
      if (next !== null) await writeTasks(next);
      return next;
    });
    if (next === null) return null;
    taskState = await readTasks();
    broadcast(tasksMessage(taskState));
    for (const id of sessions.keys()) syncPaneSessions(id);
    schedulePump();
    return next;
  };

  // devc-bridge's state on this host (running, keepawake markers), watched from its own files.
  // `null` until the first read, which the watch reports straight away.
  let bridgeStatus: BridgeStatus | null = null;
  const bridgeStatusMessage = (s: BridgeStatus) => ({
    type: 'bridge_status',
    running: s.running,
    active: s.active,
  });

  // devc web's own keep-awake (`keepawake.ts`): every server tracks which agents are working, the
  // leader holds `caffeinate` and writes its state to `keepawake.json`, and every server (the
  // leader included) reports what that file says.
  const keepawake = new HostKeepawake({
    onError: (m) => console.error(`devc web: ${m}`),
  });
  /** The leader's writes, in order. */
  let keepawakeWrites: Promise<void> = Promise.resolve();
  const writeKeepawake = (state: KeepawakeState) => {
    keepawakeWrites = keepawakeWrites
      .then(() => writeKeepawakeFile(state, KEEPAWAKE_PATH))
      .catch((e) =>
        console.error(`devc web: keep-awake state: ${errorText(e)}`)
      );
    return keepawakeWrites;
  };
  keepawake.onChange((state) => {
    if (leader.leading()) void writeKeepawake(state);
  });
  let keepawakeState: KeepawakeState = 'off';
  const keepawakeMessage = (state: KeepawakeState) => ({
    type: 'keepawake',
    state,
  });
  const reloadKeepawake = async () => {
    const state = await readKeepawakeFile(KEEPAWAKE_PATH);
    if (state === keepawakeState) return;
    keepawakeState = state;
    broadcast(keepawakeMessage(state));
  };

  // Account-wide agent usage limits, the newest observation per agent, from the usage files
  // status-line reporters write. `null` until the first read, which the watch reports straight
  // away.
  let usageSources: UsageSource[] | null = null;
  let usageWatch: ReturnType<typeof watchUsage> | null = null;
  const usageMessage = (sources: UsageSource[]) => ({
    type: 'usage',
    sources,
  });
  // Each environment's repos by id, from its mounts and repo sources (a container's bind mounts,
  // a host project's worktrees), read once per environment: a container's mounts are fixed when
  // it is created.
  const containerRepos = new Map<string, MountedRepo[]>();
  // Environments whose repos are being read the first time, by id: their project's folder.
  const reposPending = new Map<string, string>();
  // The sources that have listed their environments once (or failed to): until all have, any
  // project may yet turn out to run in one whose repos are not read.
  const sourcesListed = new Set<EnvironmentSource>();
  // Another machine's sandboxes hold up only their own projects.
  const reposLoading = (localFolder: string) =>
    sources().some((src) =>
      !sourcesListed.has(src) &&
      (!(src instanceof SandboxSource) || src.host === null ||
        src.host === parseRemoteFolder(localFolder)?.host)
    ) ||
    [...reposPending.values()].includes(localFolder);
  const reposByFolder = () => {
    const byFolder = new Map<string, MountedRepo[]>();
    // A running environment's repos win over a stopped one's for the same folder.
    const records = [
      ...allStopped(),
      ...[...sessions.values()].map((s) => s.record),
    ];
    for (const r of records) {
      const repos = containerRepos.get(r.id);
      if (repos) byFolder.set(r.localFolder, repos);
    }
    return byFolder;
  };
  /**
   * Where a sandbox project's folder is read: its running sandbox and its path there; `'none'`
   * for one no running sandbox can read (a stopped sandbox's repo, a home, a volume path), which
   * the host never reads either; null for any other project's folder.
   */
  const sandboxRepo = (
    folder: string,
  ): { env: Environment; path: string } | 'none' | null => {
    for (const s of sessions.values()) {
      if (s.env.kind !== 'sandbox') continue;
      const r = containerRepos.get(s.record.id)?.find((r) =>
        r.folder === folder
      );
      if (r !== undefined) {
        return r.containerFolder === null
          ? 'none'
          : { env: s.env, path: r.containerFolder };
      }
    }
    if (sandboxHomes().has(folder) || onlyInSandbox(folder)) {
      return 'none';
    }
    // A remote sandbox's repos are all `onlyInSandbox`.
    for (const id of sandboxSource?.stopped().keys() ?? []) {
      if (containerRepos.get(id)?.some((r) => r.folder === folder)) {
        return 'none';
      }
    }
    return null;
  };
  const homes = new Map<string, SandboxHome>();
  /**
   * A sandbox's home, running or stopped, as the host folder it is (`sbx_home.ts`): read and
   * committed to on its own machine. Null for any other folder.
   */
  const homeOf = (folder: string): SandboxHome | null => {
    const remote = parseRemoteFolder(folder);
    const source = remote === null
      ? sandboxSource
      : remoteSources.find((s) => s.host === remote.host);
    if (!source?.homes().has(folder)) return null;
    let home = homes.get(folder);
    if (home === undefined) {
      home = remote === null
        ? localHome(folder, hostShell)
        : remoteHome(folder, remote.path, source.ssh!);
      homes.set(folder, home);
    }
    return home;
  };
  /** Where a sandbox project's folder is read: its home on the home's machine, a repo as {@link sandboxRepo}. */
  const sandboxRead = (
    folder: string,
  ):
    | { env: Pick<Environment, 'runLimited' | 'files'>; path: string }
    | 'none'
    | null => {
    const home = homeOf(folder);
    return home === null ? sandboxRepo(folder) : { env: home, path: home.path };
  };
  /** {@link sandboxRead} for a repo's files: null for a home on this machine, an ordinary folder. */
  const sandboxFiles = (root: string) =>
    sandboxHomes().has(root) ? null : sandboxRead(root);
  // `reload` reads them again over the ones listed (a worktree made or removed), which stay
  // listed meanwhile.
  const loadRepos = async (
    record: Pick<
      Environment,
      'id' | 'localFolder' | 'mounts' | 'repoSources' | 'envRepos'
    >,
    reload = false,
  ) => {
    if (!reload) {
      if (containerRepos.has(record.id)) return;
      containerRepos.set(record.id, [{
        folder: record.localFolder,
        worktreeOf: null,
        containerFolder: null,
        primaryFolder: null,
      }]);
      reposPending.set(record.id, record.localFolder);
    }
    let listed;
    try {
      if (record.envRepos !== undefined) {
        // Found in the environment (a sandbox's): the host reads nothing of them.
        listed = await record.envRepos();
      }
      const binds = listed === undefined
        ? (await record.mounts()).filter((m) => m.type === 'bind')
        : [];
      const repos = listed !== undefined ? [] : await mountedRepos(
        record.localFolder,
        await record.repoSources(),
      );
      listed ??= await Promise.all(repos.map(async (r) => ({
        ...r,
        containerFolder: hostToContainerPath(r.folder, binds),
        ...await worktreesStateOf(r.folder, binds),
      })));
    } catch (e) {
      // Its project keeps the folder alone: tiles waiting on it stop waiting.
      if (reposPending.delete(record.id)) broadcastProjects();
      throw e;
    }
    reposPending.delete(record.id);
    // Dropped while it was read (its environment went): don't bring it back.
    if (reload && !containerRepos.has(record.id)) return;
    containerRepos.set(record.id, listed);
    broadcastProjects();
    void gitWatch.refresh();
    // Its new repos are dirty: read once the debounce has passed.
    changesWatch.sync();
    recordPanes(record.id);
    void refreshOrchestrator(record.id, ['repos.json']);
  };
  // Every running environment's repos' changes to commit, read there (`git_changes.ts`) when
  // one may have changed (a file event, an agent idle or done, devc's own git action, a sweep),
  // and only while a page or devc-desktop is connected.
  const changesWatch: GitChangesWatch = new GitChangesWatch({
    targets: () => [
      ...[...sessions.values()].map((s) => ({
        env: s.env,
        folders: (containerRepos.get(s.record.id) ?? [])
          .map((r) => r.folder).filter((f) => homeOf(f) === null),
      })),
      // A sandbox's home: on its own machine, whether the sandbox runs or not.
      ...[sandboxSource, ...remoteSources].flatMap((s) => [
        ...s?.homes() ?? [],
      ]).map((folder) => ({ env: homeOf(folder)!, folders: [folder] })),
    ],
    onChange: () => broadcastProjects(),
    clientsConnected: () => clients.size > 0,
    visible: (folder) => isVisible(visible, folder),
  });
  // The files pages' file tiles show (`watch_files`): each page is told when one changes. A
  // running sandbox's repo in a volume is checked in the sandbox, as `read_file` reads it.
  const fileWatch = new FileWatch<Client>({
    ops: sandboxFileOps(hostFileOps, (root) => {
      if (!onlyInSandbox(root)) return null;
      const at = sandboxRead(root);
      return at === null || at === 'none' ? null : at;
    }),
    send: (c, msg) => c.send(JSON.stringify(msg)),
  });
  /** {@link changesWatch}'s readings by running project folder, for {@link buildProjects}. */
  const changesByFolder = () => {
    const byFolder = new Map<string, ReadonlyMap<string, ChangesReading>>();
    for (const [id, s] of sessions) {
      const readings = changesWatch.readings.get(id);
      if (readings) byFolder.set(s.record.localFolder, readings);
    }
    for (const home of homes.values()) {
      const readings = changesWatch.readings.get(home.id);
      if (!readings) continue;
      byFolder.set(
        home.localFolder,
        new Map([...byFolder.get(home.localFolder) ?? [], ...readings]),
      );
    }
    return byFolder;
  };
  // Each repo's Push route (`granted_push.ts`'s `pushRoute`): the container's own `gh-push`
  // grant, the page's own push dialog (not `--live`), devc-desktop's confirmation, or why none. Read from the host-only policies after
  // every git-watch pass and whenever a container comes or goes. The push handler decides again
  // from the policy read then; this only shapes the page.
  let pushRouteMap: ReadonlyMap<
    string,
    Pick<RepoView, 'push' | 'pushUnavailable'>
  > = new Map();
  const readPushPolicy = policyReader(Deno.env.get('HOME') ?? '.');
  let routesSeq = 0;
  const refreshPushRoutes = async () => {
    const seq = ++routesSeq;
    const running = new Set(
      [...sessions.values()]
        .filter((s) => s.env.kind !== 'host')
        .map((s) => s.record.localFolder),
    );
    const next = await pushRoutes(
      projectsMessage().projects.map((p) => ({
        localFolder: p.localFolder,
        container: p.environment === 'container',
        sandbox: p.environment === 'sandbox',
        running: running.has(p.localFolder),
        folders: p.repos.map((r) => r.folder),
      })),
      (folder) => gitWatch.statuses.get(folder) ?? undefined,
      readPushPolicy,
      desktopToken !== null,
      projectStarts,
    );
    if (seq !== routesSeq) return;
    const key = (m: ReadonlyMap<string, unknown>) =>
      JSON.stringify([...m].sort(([a], [b]) => a.localeCompare(b)));
    if (key(next) === key(pushRouteMap)) return;
    pushRouteMap = next;
    broadcastProjects();
  };
  /**
   * The repos {@link gitWatch} reads only every `GIT_IDLE_POLL_MS`: those of no running or
   * starting project, and those no page shows ({@link visible}).
   */
  const gitIdle = (): Set<string> => {
    const running = new Set(
      [...sessions.values()].map((s) => s.record.localFolder),
    );
    const projects = projectsMessage().projects;
    const active = new Set(
      projects
        .filter((p) => p.starting || running.has(p.localFolder))
        .flatMap((p) => p.repos.map((r) => r.folder))
        .filter((f) => isVisible(visible, f)),
    );
    return new Set(
      projects.flatMap((p) => p.repos.map((r) => r.folder))
        .filter((f) => !active.has(f)),
    );
  };
  // Every listed repo's push/pull state, read again on a timer and whenever the list changes;
  // a stopped project's repos and those no page shows less often (`GIT_IDLE_POLL_MS`), and a
  // repo devc just committed, fetched, pulled or pushed in, or a page just came to show, at
  // once, ahead of the rest.
  const gitWatch: GitStatusWatch = new GitStatusWatch({
    folders: () =>
      projectsMessage().projects.flatMap((p) => p.repos.map((r) => r.folder)),
    idle: gitIdle,
    // A sandbox's repos are read and fetched by its own git, never the host's (`git_env.ts`).
    read: async (folder) => {
      const at = sandboxRepo(folder);
      if (at === null) return await readGitState(folder);
      return at === 'none' ? null : await readGitStateInEnv(at.env, at.path);
    },
    fetch: async (folder) => {
      const at = sandboxRepo(folder);
      if (at === null) return await refreshRemote(folder);
      if (at === 'none') return false;
      const r = await fetchInEnv(at.env, at.path);
      return r.ok && r.updated;
    },
    onChange: () => {
      broadcastProjects();
      recordAllPanes();
    },
    onPass: () => void refreshPushRoutes(),
  });
  const reloadProjects = async () => {
    projectEntries = await loadProjects();
    broadcastProjects();
    void gitWatch.refresh();
    void hostSource?.refresh().catch(() => {});
  };
  // Each running environment's path map (`Environment.mounts`, cached there).
  const mountsOf = (id: string) =>
    sessions.get(id)?.env.mounts() ?? Promise.resolve([]);
  const loadHome = async (session: EnvTerminals) => {
    const id = session.record.id;
    if (containerHomes.has(id)) return;
    containerHomes.set(id, null);
    const home = await session.env.home();
    if (sessions.get(id) !== session) return;
    containerHomes.set(id, home);
    if (home !== null) broadcast(containersMessage());
  };
  const loadWorkspaceFolder = async (session: EnvTerminals) => {
    const id = session.record.id;
    if (!session.env.workspaceFolder || workspaceFolders.has(id)) return;
    // Unreadable now: read again when its state next changes.
    const folder = await session.env.workspaceFolder().catch(() => null);
    if (folder === null || sessions.get(id) !== session) return;
    if (workspaceFolders.get(id) === folder) return;
    workspaceFolders.set(id, folder);
    broadcast(containersMessage());
  };
  // Each running container's last `list_sessions` answer, by container id: what `resume_session`
  // takes a session's folder and title from, never from the page.
  const sessionLists = new Map<string, AgentSession[]>();
  // The panes `resume_session` opened, by `container\nagent\nsession`, while the server runs.
  // `at`: when, so a pane Herdr hasn't listed yet still counts as the session's for a moment.
  const resumedPanes = new Map<
    string,
    { containerId: string; paneId: string; at: number }
  >();
  // Resumes being made, by the same key: a second request for a session waits for the first and
  // gets its pane, so no session ever runs in two agent processes.
  const resuming = new ResumeGate((e) => hcErrorCode(e));
  // `pane_sessions` (see `pane_sessions.ts`): per running container, the live Claude processes'
  // panes from the last probe, the panes probed in vain (pane id → when), the probe's throttle,
  // and the last message sent.
  const runningClaude = new Map<string, PaneSessionEntry[]>();
  const probeMisses = new Map<string, Map<string, number>>();
  const probes = new Map<
    string,
    {
      last: number;
      timer: ReturnType<typeof setTimeout> | null;
      running: boolean;
      again: boolean;
    }
  >();
  const paneSessionsSent = new Map<string, string>();
  /** Container `id`'s `pane_sessions` message, or null when it has no snapshot. */
  const paneSessionsMessage = (id: string) => {
    const session = sessions.get(id);
    if (!session || session.snapshot === null) return null;
    const resumed: PaneSessionEntry[] = [];
    for (const [key, r] of resumedPanes) {
      if (r.containerId !== id) continue;
      const [, agent, s] = key.split('\n');
      resumed.push({
        pane_id: r.paneId,
        agent: agent as SessionAgentId,
        session: s,
      });
    }
    const sent = taskState.sent.flatMap((t) =>
      t.last?.containerId === id
        ? [{ pane_id: t.last.paneId, agent: t.agent, session: t.sessionId }]
        : []
    );
    return {
      type: 'pane_sessions',
      container: id,
      sessions: paneSessionMap(snapshotPaneIds(session.snapshot), [
        resumed,
        sent,
        runningClaude.get(id) ?? [],
      ]),
    };
  };
  /** Broadcasts container `id`'s `pane_sessions` when it changed since last sent. */
  const syncPaneSessions = (id: string) => {
    const msg = paneSessionsMessage(id);
    if (msg === null) return;
    const text = JSON.stringify(msg.sessions);
    if (paneSessionsSent.get(id) === text) return;
    paneSessionsSent.set(id, text);
    broadcast(msg);
  };
  /**
   * Probes container `id` for its live Claude sessions when one of its Claude panes has no known
   * session: at most once per {@link PROBE_INTERVAL_MS}, a request meanwhile kept for after it.
   */
  const probeClaudePanes = (id: string) => {
    const session = sessions.get(id);
    const msg = paneSessionsMessage(id);
    if (!session || msg === null) return;
    const misses = probeMisses.get(id) ?? new Map<string, number>();
    const wanted = unmappedClaudePanes(
      // An agent on the sandbox's host isn't among the sandbox's processes.
      snapshotPanes(session.snapshot).filter((p) => p.ssh_host === undefined),
      msg.sessions,
      misses,
      Date.now(),
      PROBE_RETRY_MS,
    );
    if (wanted.length === 0) return;
    let p = probes.get(id);
    if (!p) {
      p = { last: 0, timer: null, running: false, again: false };
      probes.set(id, p);
    }
    if (p.timer !== null || p.running) {
      p.again = true;
      return;
    }
    const probe = p;
    probe.timer = setTimeout(async () => {
      probe.timer = null;
      probe.running = true;
      probe.last = Date.now();
      try {
        const rows = await session.env.runningAgents();
        if (sessions.get(id) !== session) return;
        const found = rows.flatMap((r) => {
          const pane_id = session.addressOf(r);
          return pane_id === null
            ? []
            : [{ pane_id, agent: 'claude' as const, session: r.session }];
        });
        runningClaude.set(id, found);
        const now = Date.now();
        for (const pane of wanted) {
          if (!found.some((f) => f.pane_id === pane)) misses.set(pane, now);
        }
        probeMisses.set(id, misses);
      } catch {
        // A failed probe leaves the map as it was; the pane is tried again later.
        for (const pane of wanted) misses.set(pane, Date.now());
        probeMisses.set(id, misses);
      } finally {
        probe.running = false;
      }
      if (sessions.get(id) !== session) return;
      syncPaneSessions(id);
      if (probe.again) {
        probe.again = false;
        probeClaudePanes(id);
      }
    }, Math.max(0, probe.last + PROBE_INTERVAL_MS - Date.now()));
  };
  /** Forgets container `id`'s `pane_sessions` state (it stopped). */
  const dropPaneSessions = (id: string) => {
    const p = probes.get(id);
    if (p?.timer != null) clearTimeout(p.timer);
    probes.delete(id);
    runningClaude.delete(id);
    probeMisses.delete(id);
    paneSessionsSent.delete(id);
  };
  const isListedProject = (localFolder: string) =>
    projectsMessage().projects.some((p) => p.localFolder === localFolder);
  // Each repo's pull request, through its running environment's PR backend (a container's
  // devc-bridge, with grants read from the host-only policy on every message; the host's own
  // recipes), the last listing per repo kept here.
  const prReview = new PrReview({
    isRepo: (localFolder, root) =>
      isProjectRepo(projectsMessage().projects, localFolder, root),
    environment: (localFolder) => {
      const session = [...sessions.values()].find((s) =>
        s.record.localFolder === localFolder
      );
      const kind = session?.env.kind ??
        projectsMessage().projects.find((p) => p.localFolder === localFolder)
          ?.environment ??
        'container';
      return Promise.resolve({
        kind,
        name: basename(localFolder) || localFolder,
        pr: session?.env.pr ?? null,
      });
    },
    home: Deno.env.get('HOME') ?? '.',
    readFileAt: (root, sha, path) => readMirrorFileAt(root, sha, path),
  });

  // The activity log (`activity.ts`): what this server observes, as state changes, attributed to
  // each container by its `localFolder`.
  const activity = new ActivityRecorder({
    // Container events once this server leads (below).
    leading: false,
    onError: (e) =>
      console.error(
        `devc web: activity log: ${e instanceof Error ? e.message : e}`,
      ),
  });
  /** A pane of running container `id`, for the log; null when it isn't one. */
  const activityPane = (id: string, pane: Record<string, unknown>) => {
    const session = sessions.get(id);
    if (!session) return null;
    const facts = paneFacts(
      session.record.localFolder,
      pane,
      containerRepos.get(id) ?? [],
      (folder) => {
        const status = gitWatch.statuses.get(folder);
        return status && !isGitProblem(status) ? status.branch : null;
      },
    );
    if (!facts) return null;
    // A pane a sent task started carries the task's session id.
    const sent = taskState.sent.find((t) =>
      t.last?.containerId === id && t.last.paneId === facts.pane
    );
    return sent ? { ...facts, sessionId: sent.sessionId } : facts;
  };
  /** Records container `id`'s panes from its cached snapshot. */
  const recordPanes = (id: string) => {
    const session = sessions.get(id);
    if (!session?.snapshot) return;
    activity.snapshot(
      session.record.localFolder,
      snapshotPanes(session.snapshot).flatMap((p) => {
        const facts = activityPane(id, p as Record<string, unknown>);
        return facts
          ? [{ facts, status: (p as Record<string, unknown>).agent_status }]
          : [];
      }),
    );
  };
  /** Records every running container's panes: a repo's branch or the repo list changed. */
  const recordAllPanes = () => {
    for (const id of sessions.keys()) recordPanes(id);
  };

  /** When each sandbox's repos were last looked for again, by id. */
  const reposLookedAt = new Map<string, number>();
  /** Looks for a running sandbox's repos again, at most once per {@link REDISCOVER_MS}. */
  const rediscoverRepos = (env: Environment) => {
    const last = reposLookedAt.get(env.id) ?? 0;
    if (Date.now() - last < REDISCOVER_MS) return;
    reposLookedAt.set(env.id, Date.now());
    loadRepos(env, true).catch((e) =>
      console.error(`devc web: ${env.localFolder}: ${errorText(e)}`)
    );
  };

  /**
   * Looks for every running environment's repos again (one was cloned, say). Throws the first
   * failure once all have finished; another machine's is only logged, and not waited for.
   */
  const refreshRepos = async () => {
    const looks = [...sessions.values()].map(({ env }) => {
      reposLookedAt.set(env.id, Date.now());
      const look = loadRepos(env, true);
      if (env.sandboxHost === undefined) return look;
      look.catch((e) =>
        console.error(`devc web: ${env.localFolder}: ${errorText(e)}`)
      );
      return null;
    });
    for (const r of await Promise.allSettled(looks)) {
      if (r.status === 'rejected') throw r.reason;
    }
  };

  const addContainer = (env: Environment) => {
    const id = env.id;
    const record = env;
    const session = new EnvTerminals(env, hub, {
      onState: () => {
        broadcast(containersMessage());
        if (session.state === 'connected') void loadWorkspaceFolder(session);
        schedulePump();
      },
      onSnapshot: (snapshot) => {
        broadcast({ type: 'snapshot', container: id, snapshot });
        keepawake.syncEnvironment(
          id,
          snapshot.panes.map((p) => ({
            paneId: p.pane_id,
            agentStatus: p.agent_status,
          })),
        );
        taskRunsSeen(id, snapshot);
        recordPanes(id);
        syncPaneSessions(id);
        probeClaudePanes(id);
      },
      onPaneUpdated: (pane) => {
        broadcast({ type: 'pane_updated', container: id, pane });
        const facts = activityPane(id, pane);
        if (facts) activity.pane(facts);
      },
      onAgentStatus: (pane_id, agent, agent_status) => {
        broadcast({
          type: 'agent_status',
          container: id,
          pane_id,
          agent,
          agent_status,
        });
        taskRunStatus(id, pane_id, agent_status);
        keepawake.status(id, pane_id, agent_status);
        // An agent that finished a turn has likely changed files.
        if (agent_status === 'idle' || agent_status === 'done') {
          void changesWatch.refreshEnvironment(id);
          // A sandbox's agents clone repos and add worktrees where no mount shows it.
          if (env.kind === 'sandbox') rediscoverRepos(env);
        }
        // The pane's agent is in the cached snapshot: its `pane` event (a new or departed agent)
        // comes from there.
        const pane = snapshotPanes(sessions.get(id)?.snapshot ?? null).find((
          p,
        ) => p.pane_id === pane_id);
        const facts = pane ? activityPane(id, pane) : null;
        if (facts) activity.pane(facts);
        if (
          typeof agent_status === 'string' && typeof agent === 'string' &&
          agent !== ''
        ) {
          activity.agentStatus(
            record.localFolder,
            pane_id,
            null,
            agent,
            agent_status,
          );
        }
      },
      onPaneClosed: (pane_id, reason) => {
        keepawake.status(id, pane_id, null);
        broadcast({ type: 'pane_closed', container: id, pane_id, reason });
      },
      onTeardown: (reason) => {
        keepawake.removeEnvironment(id);
        streams.closeContainer(id, reason);
      },
    });
    sessions.set(id, session);
    // A sandbox's repos are found in it, and its container may be new: read them afresh.
    if (env.kind === 'sandbox') containerRepos.delete(id);
    // First, so the projects told next say its repos are being read.
    loadRepos(env).catch((e) =>
      console.error(`devc web: ${env.localFolder}: ${errorText(e)}`)
    );
    broadcast(containersMessage());
    broadcastProjects();
    void gitWatch.refresh();
    changesWatch.sync();
    void session.run();
    // A container (or sandbox) now carries the folder: it no longer runs on this machine.
    if (env.kind !== 'host') void hostSource?.refresh().catch(() => {});
  };

  const removeContainer = (id: string) => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    containerHomes.delete(id);
    workspaceFolders.delete(id);
    sessionLists.delete(id);
    for (const key of resumedPanes.keys()) {
      if (key.startsWith(`${id}\n`)) resumedPanes.delete(key);
    }
    dropPaneSessions(id);
    taskRunsSeen(id, null);
    keepawake.removeEnvironment(id);
    void refreshPushRoutes();
    activity.containerGone(session.record.localFolder);
    streams.closeContainer(id, 'container stopped');
    lsp.containerGone(id);
    // Its readings and file watcher go with it.
    changesWatch.sync();
    void session.dispose();
    broadcast(containersMessage());
    broadcastProjects();
  };

  const liveStatic = opts.live
    ? new LiveStatic({
      staticDir: fromFileUrl(staticRoot),
      snapshotDir: lastGoodDir(),
      onChange: (generation, paths) =>
        broadcast({ type: 'static_changed', generation, paths }),
      onError: (m) => console.error(`devc web: ${m}`),
    })
    : null;
  await liveStatic?.init();
  const generation = () => liveStatic?.generation ?? EMBEDDED_GENERATION;

  const hostShell = new HostShell();
  // Containers' machines are on the default core: the one the Herdr app shows.
  const defaultSession = defaultHcSession(Deno.env.toObject());
  const machineBackoff = new MachineBackoff();
  const hub = new HcHub({
    hcPath: async () => (await hostShell.current()).hcPath,
    socketPath: async (session) =>
      hostShell.socketPath(await hostShell.current(), session),
    connect: connectHc,
    subscribe: (path, on) => subscribeHc(path, {}, on),
    start: async (session) => {
      const probe = await hostShell.current();
      if (probe.hcPath !== '') {
        await startHcCore(probe.hcPath, session, hostShell.hcEnv(probe));
      }
    },
    defaultSession,
    // A page agents can write (`--live`) never gets a host shell, on any machine.
    sshTerminals: projectStarts,
    leading: () => leader.leading(),
    ensureMachine: async (target, machines, trigger) => {
      const probe = await hostShell.current();
      if (probe.hcPath === '') return NO_HC_MESSAGE;
      const action = machineAction(machines, target, trigger);
      const held = machineBackoff.held(target.name, action, trigger);
      if (held !== null) return held.error;
      const err = await runMachineAction(
        hcCliAt(probe.hcPath, hostShell.hcEnv(probe)),
        action,
        target.name,
        viaCommand(selfArgv(currentRuntime()), target.tail),
      );
      machineBackoff.record(target.name, action, err);
      return err;
    },
  });
  containerSource = hasDocker
    ? new ContainerSource(defaultSession, {}, hostShell)
    : null;
  // Sandboxes' machines (`devc-sbx-<name>`) are on the default core too.
  sandboxSource = sandboxCli !== null
    ? new SandboxSource(defaultSession, { cli: sandboxCli, hostShell })
    : null;
  remoteSources = sandboxHosts.map((config) => {
    const host = new SshHost(config);
    return new SandboxSource(defaultSession, {
      cli: remoteSbxCli(host),
      deps: remoteDeps(host),
      host,
      hostShell,
    });
  });
  hostSource = projectStarts
    ? new HostSource({
      candidates: hostCandidates,
      shell: hostShell,
    })
    : null;
  // This machine's own terminals, the default core's: for the pages that ask (the phone's). No
  // project, so apart from `sessions`. Made on the first ask: it starts the core when stopped.
  let thisMachine: EnvTerminals | null = null;
  const thisMachineMessage = (s: EnvTerminals) => ({
    type: 'this_machine',
    container: {
      id: THIS_MACHINE_ID,
      kind: 'host',
      localFolder: '',
      name: machineName(),
      state: s.state,
      ...(s.error !== undefined ? { error: s.error } : {}),
      thisMachine: true,
    },
  });
  const thisMachineSnapshot = (snapshot: DevcSnapshot) => ({
    type: 'snapshot',
    container: THIS_MACHINE_ID,
    // A shell on a remote sandbox's host is listed with that sandbox.
    snapshot: { panes: snapshot.panes.filter((p) => p.ssh_host === undefined) },
  });
  const watchThisMachine = (c: Client) => {
    // A page agents can write (`--live`) never gets a host shell.
    if (!projectStarts) return;
    c.thisMachine = true;
    const tell = (msg: Record<string, unknown>) => {
      const text = JSON.stringify(msg);
      for (const w of clients) if (w.thisMachine) w.send(text);
    };
    if (thisMachine === null) {
      const at = { container: THIS_MACHINE_ID };
      const env = new HostEnvironment(Deno.env.get('HOME') ?? '/', hostShell, {
        place: {
          id: THIS_MACHINE_ID,
          hc: { session: defaultSession, machine: null },
        },
      });
      const session = new EnvTerminals(env, hub, {
        onState: () => tell(thisMachineMessage(session)),
        onSnapshot: (snapshot) => tell(thisMachineSnapshot(snapshot)),
        onPaneUpdated: (pane) => tell({ type: 'pane_updated', ...at, pane }),
        onAgentStatus: (pane_id, agent, agent_status) =>
          tell({ type: 'agent_status', ...at, pane_id, agent, agent_status }),
        onPaneClosed: (pane_id, reason) =>
          tell({ type: 'pane_closed', ...at, pane_id, reason }),
        onTeardown: (reason) => streams.closeContainer(THIS_MACHINE_ID, reason),
      });
      thisMachine = session;
      void session.run();
    }
    c.send(JSON.stringify(thisMachineMessage(thisMachine)));
    if (thisMachine.snapshot !== null) {
      c.send(JSON.stringify(thisMachineSnapshot(thisMachine.snapshot)));
    }
  };

  const sourceHooks = (source: EnvironmentSource) => ({
    onAdd: addContainer,
    onRemove: removeContainer,
    onStoppedChange: () => {
      // First, so the projects told next say their repos are being read.
      for (const r of source.stopped().values()) {
        const env = source.environment(r);
        loadRepos(env).catch((e) =>
          console.error(`devc web: ${env.localFolder}: ${errorText(e)}`)
        );
      }
      broadcastProjects();
      void gitWatch.refresh();
      // A stopped container (or sandbox) carries its folder too (rule 1).
      if (source.kind !== 'host') {
        void hostSource?.refresh().catch(() => {});
      }
    },
    onError: (m: string) => console.error(`devc web: ${m}`),
    onHostStatus: () => {
      broadcastProjects();
      // A host just connected has usage to read now rather than at the next poll.
      usageWatch?.refreshRemotes();
    },
    onListed: () => {
      if (sourcesListed.has(source)) return;
      sourcesListed.add(source);
      broadcastProjects();
    },
  });
  /** The source that runs project `folder`: its effective environment's, if this server has it. */
  const projectSource = (
    folder: string,
  ): { kind: EnvironmentKind; source: EnvironmentSource | null } => {
    const remote = parseRemoteFolder(folder);
    if (remote !== null) {
      return {
        kind: 'sandbox',
        source: remoteSources.find((s) => s.host === remote.host) ?? null,
      };
    }
    const kind =
      projectsMessage().projects.find((p) => p.localFolder === folder)
        ?.environment ?? effectiveEnvironment(
          undefined,
          containerFolders().has(folder),
          available,
          isSandboxHome(folder),
        );
    return {
      kind,
      source: kind === 'host'
        ? hostSource
        : kind === 'sandbox'
        ? sandboxSource
        : containerSource,
    };
  };

  /** Where a session's environment is, in a message: `in this container`, `on this machine`. */
  const placeOf = (session: EnvTerminals) =>
    session.env.kind === 'host'
      ? 'on this machine'
      : session.env.kind === 'sandbox'
      ? 'in this sandbox'
      : 'in this container';

  const reply = (c: Client, msg: Record<string, unknown>) =>
    c.send(JSON.stringify({ type: 'result', ...msg }));

  const reject = (c: Client, r: Rejection) => {
    if (r.id !== undefined) {
      c.send(JSON.stringify(rejectionReply({ ...r, id: r.id })));
    }
  };

  const fail = (c: Client, id: string, code: string, e: unknown) =>
    reply(c, {
      id,
      ok: false,
      error: { code, message: e instanceof Error ? e.message : String(e) },
    });

  /** Answers a failed listing: a {@link FilesError}'s own code, else `list_failed`. */
  const failFiles = (c: Client, id: string, e: unknown) =>
    fail(c, id, e instanceof FilesError ? e.code : 'list_failed', e);

  /** The picker's opening folders: `codeRoots` from devc's config, read now, else `$HOME`. */
  const hostRoots = async () => {
    let codeRoots: string[] = [];
    try {
      codeRoots = (await loadGlobalConfig()).codeRootsExpanded();
    } catch { /* unreadable config or an unset $VAR: no code roots */ }
    return pickerRoots(codeRoots, Deno.env.get('HOME') ?? '/');
  };

  /**
   * Directory listings (a project's files, and the host folders "Add project…" browses) and
   * project file reads for the page's file viewer. Both project messages read the host side of
   * the bind mount, so they work while the container is stopped.
   */
  const handleListing = async (
    c: Client,
    msg: Extract<
      ClientMessage,
      {
        type:
          | 'list_dir'
          | 'find_files'
          | 'list_host_dir'
          | 'read_file'
          | 'preview_file';
      }
    >,
  ) => {
    if (
      msg.type === 'list_dir' || msg.type === 'find_files' ||
      msg.type === 'read_file' || msg.type === 'preview_file'
    ) {
      if (!isListedProject(msg.localFolder)) {
        reject(c, {
          id: msg.id,
          code: 'bad_request',
          message: 'unknown project',
        });
        return;
      }
      if (
        !isProjectRepo(projectsMessage().projects, msg.localFolder, msg.root)
      ) {
        reject(c, { id: msg.id, code: 'bad_request', message: 'unknown repo' });
        return;
      }
      // A sandbox repo's files are read in the sandbox (its workspace may have no host path); a
      // local one's home is an ordinary host folder.
      const inSandbox = sandboxFiles(msg.root);
      if (inSandbox !== null) {
        await sandboxListing(c, msg, inSandbox);
        return;
      }
      if (msg.type === 'find_files') {
        try {
          const result = await listRepoFiles(msg.root);
          reply(c, { id: msg.id, ok: true, result });
        } catch (e) {
          failFiles(c, msg.id, e);
        }
        return;
      }
      if (msg.type === 'read_file') {
        try {
          const result = await readProjectFile(msg.root, msg.path);
          reply(c, { id: msg.id, ok: true, result });
        } catch (e) {
          fail(c, msg.id, e instanceof FilesError ? e.code : 'read_failed', e);
        }
        return;
      }
      if (msg.type === 'preview_file') {
        const root = msg.root;
        const read: PreviewRead = async (rel, max) =>
          (await readProjectBytes(root, rel, max)).bytes;
        try {
          // Read once here, so a missing or unreadable file fails the request, not the tab.
          await read(msg.path, MAX_PREVIEW_BYTES);
          const nonce = previewList.mint(`repo\n${root}`, read);
          reply(c, {
            id: msg.id,
            ok: true,
            result: { path: previewPath(nonce, msg.path) },
          });
        } catch (e) {
          fail(c, msg.id, e instanceof FilesError ? e.code : 'read_failed', e);
        }
        return;
      }
      try {
        const { path, ...listing } = await listProjectDir(msg.root, msg.path);
        const containerPath = await pathInEnv(msg.localFolder, path);
        reply(c, {
          id: msg.id,
          ok: true,
          result: { ...listing, ...(containerPath ? { containerPath } : {}) },
        });
      } catch (e) {
        failFiles(c, msg.id, e);
      }
      return;
    }
    const refusal = projectRefusal(msg, c.role, {
      startsAllowed: projectStarts,
      desktopProjects,
    });
    if (refusal !== null) {
      fail(c, msg.id, 'not_allowed', refusal);
      return;
    }
    try {
      const result = msg.path === ''
        ? { roots: await hostRoots() }
        : await listHostDir(
          msg.path,
          new Set(projectsMessage().projects.map((p) => p.localFolder)),
        );
      reply(c, { id: msg.id, ok: true, result });
    } catch (e) {
      failFiles(c, msg.id, e);
    }
  };

  /** Host folder `path` in `localFolder`'s running environment, for new shells and copied paths. */
  const pathInEnv = async (localFolder: string, path: string) => {
    const session = [...sessions.values()].find((s) =>
      s.record.localFolder === localFolder
    );
    return session
      ? hostToContainerPath(path, await mountsOf(session.record.id))
      : null;
  };

  /** {@link handleListing}'s project messages for a sandbox repo: through its `EnvFiles`. */
  const sandboxListing = async (
    c: Client,
    msg: Extract<
      ClientMessage,
      { type: 'list_dir' | 'find_files' | 'read_file' | 'preview_file' }
    >,
    at:
      | { env: Pick<Environment, 'runLimited' | 'files'>; path: string }
      | 'none',
  ) => {
    if (at === 'none') {
      fail(c, msg.id, 'not_running', 'start the sandbox to see its files');
      return;
    }
    const { env } = at;
    const rel = msg.type === 'find_files' ? '' : msg.path;
    const path = envPathUnder(at.path, rel);
    if (path === null) {
      fail(
        c,
        msg.id,
        'forbidden',
        new FilesError('forbidden', `${rel} is outside the project`),
      );
      return;
    }
    try {
      if (msg.type === 'find_files') {
        const result = await listEnvRepoFiles(env, at.path, MAX_FIND_FILES);
        reply(c, { id: msg.id, ok: true, result });
      } else if (msg.type === 'read_file') {
        const r = await env.files.read(path);
        reply(c, { id: msg.id, ok: true, result: { ...r, mtimeMs: 0 } });
      } else if (msg.type === 'preview_file') {
        const read: PreviewRead = async (relPath, max) => {
          const p = envPathUnder(at.path, relPath);
          if (p === null) {
            throw new FilesError(
              'forbidden',
              `${relPath} is outside the project`,
            );
          }
          const bytes = await env.files.readBytes(p, max);
          if (bytes.length > max) {
            throw new FilesError(
              'too_large',
              `${relPath} is over ${max} bytes`,
            );
          }
          return bytes;
        };
        await read(msg.path, MAX_PREVIEW_BYTES);
        const nonce = previewList.mint(`repo\n${msg.root}`, read);
        reply(c, {
          id: msg.id,
          ok: true,
          result: { path: previewPath(nonce, msg.path) },
        });
      } else {
        const listing = await env.files.list(path);
        // A home is listed on its machine: in the sandbox it is somewhere else.
        const home = homeOf(msg.root);
        const containerPath = home === null ? path : await pathInEnv(
          msg.localFolder,
          envPathUnder(home.localFolder, rel)!,
        );
        reply(c, {
          id: msg.id,
          ok: true,
          result: { ...listing, ...(containerPath ? { containerPath } : {}) },
        });
      }
    } catch (e) {
      fail(
        c,
        msg.id,
        e instanceof FilesError
          ? e.code
          : msg.type === 'list_dir' || msg.type === 'find_files'
          ? 'list_failed'
          : 'read_failed',
        e,
      );
    }
  };

  /** Each repo folder's last `fetch_repo` start, for its rate limit. */
  const fetchStarts = new Map<string, number>();
  /** Each repo folder's last `pull_repo` start, for its rate limit. */
  const pullStarts = new Map<string, number>();
  /** Each repo folder's last `reset_repo` start, for its rate limit. */
  const resetStarts = new Map<string, number>();
  /** Each repo folder's last `push_repo` start, for its rate limit. */
  const pushStarts = new Map<string, number>();
  /**
   * Each repo folder's last `push_user` start, for its own rate limit: a `push_repo` refused for
   * what only the user may waive comes moments before it, and must not hold it back.
   */
  const userPushStarts = new Map<string, number>();

  /**
   * The running session and in-environment path of a project's repo (`fetch_repo`,
   * `pull_repo`), or why there is none.
   */
  const repoTarget = async (
    msg: { localFolder: string; folder: string },
  ): Promise<{ session: EnvTerminals; path: string } | GitProblem> => {
    if (
      !isProjectRepo(projectsMessage().projects, msg.localFolder, msg.folder)
    ) {
      return { problem: 'unknown repo' };
    }
    const session = [...sessions.values()].find((s) =>
      s.record.localFolder === msg.localFolder
    );
    if (!session) return { problem: 'not running' };
    const path = hostToContainerPath(
      msg.folder,
      await mountsOf(session.record.id),
    );
    if (path === null) {
      return { problem: `the repo is not ${placeOf(session)}` };
    }
    return { session, path };
  };

  /** Whether `starts` allows a new start for `folder` now; records it when it does. */
  const startAllowed = (starts: Map<string, number>, folder: string) => {
    const last = starts.get(folder);
    if (last !== undefined && Date.now() - last < FETCH_INTERVAL_MS) {
      return false;
    }
    starts.set(folder, Date.now());
    return true;
  };

  /** Each repo folder's last look at its remote for the Commits section. */
  const historyChecks = new Map<string, number>();

  /**
   * A repo's commits (`git_history.ts`), for a running or stopped project: nothing runs in the
   * repo. An open section asks every few seconds, but the remote is looked at once per
   * {@link GIT_FETCH_MS}. Allowed under `--live`, as a fetch is.
   */
  const gitHistoryFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'git_history' }>,
  ) => {
    if (
      !isProjectRepo(projectsMessage().projects, msg.localFolder, msg.folder)
    ) {
      reject(c, { id: msg.id, code: 'bad_request', message: 'unknown repo' });
      return;
    }
    // A sandbox's repo: read by its own git, while it runs (`git_env.ts`).
    const inSandbox = sandboxRead(msg.folder);
    if (inSandbox !== null) {
      const history = inSandbox === 'none'
        ? { problem: 'start the sandbox to see its commits' }
        : await readCommitHistoryInEnv(inSandbox.env, inSandbox.path);
      if ('problem' in history) {
        fail(c, msg.id, 'git_history_failed', new Error(history.problem));
      } else reply(c, { id: msg.id, ok: true, result: history });
      return;
    }
    const last = historyChecks.get(msg.folder);
    const checkRemote = last === undefined ||
      Date.now() - last >= GIT_FETCH_MS;
    if (checkRemote) historyChecks.set(msg.folder, Date.now());
    const history = await readCommitHistory(msg.folder, {
      ...defaultMirrorOpts(),
      checkRemote,
    });
    if (isGitProblem(history)) {
      fail(c, msg.id, 'git_history_failed', new Error(history.problem));
      return;
    }
    reply(c, { id: msg.id, ok: true, result: history });
  };

  /**
   * A commit's files, a file's diff, or its text at the commit (`git_commit.ts`), read in the
   * host's mirror as `git_history` is: so for a running or stopped project, and allowed under
   * `--live`; a sandbox's repo by its own git, while it runs. `root` must be one of the project's
   * repos.
   */
  const gitCommitFor = async (
    c: Client,
    msg: Extract<
      ClientMessage,
      { type: 'commit_files' | 'commit_diff' | 'commit_file_at' }
    >,
  ) => {
    if (!isProjectRepo(projectsMessage().projects, msg.localFolder, msg.root)) {
      reject(c, { id: msg.id, code: 'bad_request', message: 'unknown repo' });
      return;
    }
    // A sandbox's repo: read by its own git, while it runs (the host has no mirror of it).
    const inSandbox = sandboxRead(msg.root);
    const answer = inSandbox === 'none'
      ? { problem: 'start the sandbox to see its commits' }
      : inSandbox !== null
      ? msg.type === 'commit_files'
        ? await readCommitFilesInEnv(inSandbox.env, inSandbox.path, msg.sha)
        : msg.type === 'commit_diff'
        ? await readCommitDiffInEnv(
          inSandbox.env,
          inSandbox.path,
          msg.sha,
          msg.path,
        )
        : await readCommitFileAtInEnv(
          inSandbox.env,
          inSandbox.path,
          msg.sha,
          msg.path,
        )
      : msg.type === 'commit_files'
      ? await readCommitFiles(msg.root, msg.sha)
      : msg.type === 'commit_diff'
      ? await readCommitDiff(msg.root, msg.sha, msg.path)
      : await readCommitFileAt(msg.root, msg.sha, msg.path);
    if (isGitProblem(answer)) {
      fail(c, msg.id, 'git_commit_failed', new Error(answer.problem));
      return;
    }
    reply(c, { id: msg.id, ok: true, result: answer });
  };

  /** Where a repo's changes are read and committed: a sandbox's home on its machine, else {@link repoTarget}. */
  const changesTarget = async (
    msg: { localFolder: string; root: string },
  ): Promise<
    { id: string; env: UncommittedEnv; path: string } | GitProblem
  > => {
    const home = homeOf(msg.root);
    if (home !== null) return { id: home.id, env: home, path: home.path };
    const at = await repoTarget({
      localFolder: msg.localFolder,
      folder: msg.root,
    });
    return isGitProblem(at)
      ? at
      : { id: at.session.record.id, env: at.session.env, path: at.path };
  };

  /**
   * A repo's uncommitted files, a file's diff against `HEAD`, and its working-tree text
   * (`git_uncommitted.ts`), read by git in the project's running environment, never on the host.
   */
  const gitUncommittedFor = async (
    c: Client,
    msg: Extract<
      ClientMessage,
      {
        type: 'uncommitted_files' | 'uncommitted_diff' | 'uncommitted_file_at';
      }
    >,
  ) => {
    if (!isProjectRepo(projectsMessage().projects, msg.localFolder, msg.root)) {
      reject(c, { id: msg.id, code: 'bad_request', message: 'unknown repo' });
      return;
    }
    const target = await changesTarget(msg);
    const answer = isGitProblem(target)
      ? {
        problem: target.problem === 'not running'
          ? 'the project is not running'
          : target.problem,
      }
      : msg.type === 'uncommitted_files'
      ? await readUncommittedFiles(target.env, target.path)
      : msg.type === 'uncommitted_diff'
      ? await readUncommittedDiff(
        target.env,
        target.path,
        msg.path,
        msg.stage,
      )
      : await readUncommittedFileAt(
        target.env,
        target.path,
        msg.path,
        msg.stage,
      );
    if (isGitProblem(answer)) {
      fail(c, msg.id, 'git_uncommitted_failed', new Error(answer.problem));
      return;
    }
    // No file events come from another machine: its count follows what the page just listed.
    if (msg.type === 'uncommitted_files' && parseRemoteFolder(msg.root)) {
      const home = homeOf(msg.root);
      if (home !== null) void changesWatch.refreshEnvironment(home.id);
    }
    reply(c, { id: msg.id, ok: true, result: answer });
  };

  /** The repo folders with a stage, unstage or commit running: one at a time each. */
  const stagingRepos = new Set<string>();

  /**
   * Stages, unstages or commits a repo's changes (`git_stage.ts`) by git in the project's running
   * environment, never on the host (a sandbox's home excepted: `sbx_home.ts`). Allowed under `--live` and `--live-yolo`: it does only what
   * the container's own agents can do there, and `--live` has no host projects. One at a time per
   * repo; then the repo's changes to commit (and, after a commit, ↑N) are read again.
   */
  const gitStageFor = async (
    c: Client,
    msg: Extract<
      ClientMessage,
      { type: 'stage_files' | 'unstage_files' | 'commit_staged' }
    >,
  ) => {
    if (!isProjectRepo(projectsMessage().projects, msg.localFolder, msg.root)) {
      reject(c, { id: msg.id, code: 'bad_request', message: 'unknown repo' });
      return;
    }
    const code = msg.type === 'commit_staged'
      ? 'git_commit_failed'
      : 'git_stage_failed';
    // Git there runs on the host, with the repo's hooks: not for a page from a checkout agents edit.
    if (c.role === 'page' && opts.live && homeOf(msg.root) !== null) {
      fail(
        c,
        msg.id,
        code,
        new Error("a sandbox's home is on the host: not with --live"),
      );
      return;
    }
    const target = await changesTarget(msg);
    if (isGitProblem(target)) {
      fail(
        c,
        msg.id,
        code,
        new Error(
          target.problem === 'not running'
            ? 'the project is not running'
            : target.problem,
        ),
      );
      return;
    }
    const release = claimRepo(stagingRepos, msg.root);
    if (!release) {
      fail(c, msg.id, code, new Error(BUSY));
      return;
    }
    const env = target.env;
    let answer;
    try {
      answer = msg.type === 'commit_staged'
        ? await commitStaged(env, target.path, msg.message)
        : msg.type === 'stage_files'
        ? await stageFiles(env, target.path, msg.paths)
        : await unstageFiles(env, target.path, msg.paths);
    } finally {
      release();
    }
    void changesWatch.refreshFolder(target.id, msg.root);
    if (msg.type === 'commit_staged') void gitWatch.refresh(msg.root);
    if (isGitProblem(answer)) {
      fail(c, msg.id, code, new Error(answer.problem));
      return;
    }
    reply(c, { id: msg.id, ok: true, result: answer });
  };

  /**
   * Fetches a repo of a running project (`git_fetch.ts`) and answers the requester with
   * `fetch_result`. Allowed under `--live`: it publishes nothing, and runs nothing on the host but
   * git in a mirror. One start per folder per {@link FETCH_INTERVAL_MS}; a request while one runs
   * shares its outcome.
   */
  const fetchRepoFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'fetch_repo' }>,
  ) => {
    const answer = (
      o: { ok: true; updated: boolean } | { ok: false; problem: string },
    ) =>
      c.send(
        JSON.stringify({
          type: 'fetch_result',
          id: msg.id,
          folder: msg.folder,
          ...o,
        }),
      );
    const at = await repoTarget(msg);
    if (isGitProblem(at)) {
      answer({ ok: false, problem: at.problem });
      return;
    }
    if (!fetchRunning(msg.folder) && !startAllowed(fetchStarts, msg.folder)) {
      answer({ ok: false, problem: 'fetched moments ago: try again soon' });
      return;
    }
    const outcome = at.session.env.kind === 'sandbox'
      ? await fetchInEnv(at.session.env, at.path).then((r) =>
        r.ok ? { ok: true as const, updated: r.updated } : r
      )
      : await fetchRepo(at.session.env, msg.folder, at.path);
    answer(outcome);
    // Its Fetch goes once the repo's own remote-tracking ref has the mirror's commits (read
    // again even when this fetch found it already had them). Its changes to commit stay: a
    // fetch touches no working tree.
    if (outcome.ok) void gitWatch.refresh(msg.folder);
  };

  /**
   * Pulls a repo of a running project (`git_fetch.ts`'s `pullRepo`: a Fetch, then a fast-forward)
   * and answers the requester with `pull_result`. Refused while an agent there is working or
   * blocked, and unless the last status is behind and not ahead: checked here, not only in the
   * page, whose code comes from a checkout agents can edit under `--live`. Allowed under `--live`:
   * it only fast-forwards a listed repo to its own upstream. Rate-limited as fetches are.
   */
  const pullRepoFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'pull_repo' }>,
  ) => {
    const answer = (
      o: { ok: true; updated: boolean } | { ok: false; problem: string },
    ) =>
      c.send(
        JSON.stringify({
          type: 'pull_result',
          id: msg.id,
          folder: msg.folder,
          ...o,
        }),
      );
    const at = await repoTarget(msg);
    if (isGitProblem(at)) {
      answer({ ok: false, problem: at.problem });
      return;
    }
    const panes = snapshotPanes(at.session.snapshot) as {
      agent_status?: unknown;
    }[];
    if (
      panes.some((p) =>
        p.agent_status === 'working' || p.agent_status === 'blocked'
      )
    ) {
      answer({
        ok: false,
        problem: 'an agent is working in this project: pull when it is idle',
      });
      return;
    }
    const status = gitWatch.statuses.get(msg.folder);
    if (!status || isGitProblem(status)) {
      answer({ ok: false, problem: 'git status unknown: try again soon' });
      return;
    }
    if (status.ahead > 0) {
      answer({
        ok: false,
        problem: 'diverged: merge or rebase in the project',
      });
      return;
    }
    if (status.behind === 0) {
      answer({ ok: false, problem: 'nothing to pull' });
      return;
    }
    if (!pullRunning(msg.folder) && !startAllowed(pullStarts, msg.folder)) {
      answer({ ok: false, problem: 'pulled moments ago: try again soon' });
      return;
    }
    const outcome = at.session.env.kind === 'sandbox'
      ? await moveInEnv('pull', at.session.env, msg.folder, at.path)
      : await pullRepo(at.session.env, msg.folder, at.path);
    answer(outcome);
    // Its marks, and its changes to commit: a pull moves the working tree.
    if (outcome.ok) {
      void gitWatch.refresh(msg.folder);
      void changesWatch.refreshFolder(at.session.record.id, msg.folder);
    }
  };

  /**
   * **Reset to PR** for a repo of a running project (`git_fetch.ts`'s `resetRepo`: a Fetch, then
   * `git reset --keep`), answered with `reset_result`. Refused as a pull is (an agent working,
   * an unknown status), unless the last status has `foreign` (its upstream is not
   * `origin/<branch>`) and is behind. It drops the branch's commits not in the upstream, so a
   * page under `--live` (whose code agents can edit) may not ask for it; the desktop role may.
   */
  const resetRepoFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'reset_repo' }>,
  ) => {
    const answer = (
      o: { ok: true; updated: boolean } | { ok: false; problem: string },
    ) =>
      c.send(
        JSON.stringify({
          type: 'reset_result',
          id: msg.id,
          folder: msg.folder,
          ...o,
        }),
      );
    if (c.role === 'page' && opts.live) {
      answer({
        ok: false,
        problem: resetRefusal({ behind: 1 }, c.role, opts.live)!,
      });
      return;
    }
    const at = await repoTarget(msg);
    if (isGitProblem(at)) {
      answer({ ok: false, problem: at.problem });
      return;
    }
    const panes = snapshotPanes(at.session.snapshot) as {
      agent_status?: unknown;
    }[];
    if (
      panes.some((p) =>
        p.agent_status === 'working' || p.agent_status === 'blocked'
      )
    ) {
      answer({
        ok: false,
        problem: 'an agent is working in this project: reset when it is idle',
      });
      return;
    }
    const status = gitWatch.statuses.get(msg.folder);
    if (!status || isGitProblem(status)) {
      answer({ ok: false, problem: 'git status unknown: try again soon' });
      return;
    }
    const refused = resetRefusal(status, c.role, opts.live);
    if (refused !== null) {
      answer({ ok: false, problem: refused });
      return;
    }
    if (!resetRunning(msg.folder) && !startAllowed(resetStarts, msg.folder)) {
      answer({ ok: false, problem: 'reset moments ago: try again soon' });
      return;
    }
    const outcome = at.session.env.kind === 'sandbox'
      ? await moveInEnv('reset', at.session.env, msg.folder, at.path)
      : await resetRepo(at.session.env, msg.folder, at.path);
    answer(outcome);
    if (outcome.ok) {
      void gitWatch.refresh(msg.folder);
      void changesWatch.refreshFolder(at.session.record.id, msg.folder);
    }
  };

  /**
   * A repo's environment for a worktree message: its running session, that session's bind
   * mounts and the repo's path there (`repoTarget`), or why not.
   */
  const worktreeTarget = async (
    msg: { localFolder: string; folder: string },
  ): Promise<
    | { session: EnvTerminals; mounts: ContainerMount[]; path: string }
    | GitProblem
  > => {
    const at = await repoTarget(msg);
    if (isGitProblem(at)) return at;
    const mounts = (await mountsOf(at.session.record.id)).filter((m) =>
      m.type === 'bind'
    );
    return { ...at, mounts };
  };

  /** {@link worktreeTarget}'s answer for a sandbox's repo at host `folder`. */
  const sandboxWorktreeTarget = (
    at: { session: EnvTerminals; mounts: ContainerMount[]; path: string },
    folder: string,
  ): SandboxWorktreeTarget => ({
    env: at.session.env,
    path: at.path,
    folder,
    hostOf: (p) => containerToHostPath(p, at.mounts),
  });

  /**
   * After a worktree is made or removed: every running environment that maps one of `paths` (the
   * new worktree's `.worktrees` folder, or the removed worktree) lists its repos again, and the
   * marks and changes follow.
   */
  const reloadReposMapping = async (paths: string[]) => {
    await Promise.all(
      [...sessions.values()].map(async (s) => {
        // One that can't be asked (its machine is away) holds up none of the others.
        const mounts = (await mountsOf(s.record.id).catch(() => [])).filter((
          m,
        ) => m.type === 'bind');
        if (paths.some((p) => hostToContainerPath(p, mounts) !== null)) {
          await loadRepos(s.env, true);
        }
      }),
    );
  };

  /**
   * The New worktree dialog's choices for a primary repo (`git_worktree.ts`), answered with
   * `worktree_options_result`. Allowed under `--live`: it reads only.
   */
  const worktreeOptionsFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'worktree_options' }>,
  ) => {
    const send = (o: object) =>
      c.send(JSON.stringify({
        type: 'worktree_options_result',
        id: msg.id,
        folder: msg.folder,
        ...o,
      }));
    const at = await worktreeTarget(msg);
    if (isGitProblem(at)) {
      send({ ok: false, problem: at.problem });
      return;
    }
    send(
      at.session.env.kind === 'sandbox'
        ? await sandboxWorktreeOptions(sandboxWorktreeTarget(at, msg.folder))
        : await worktreeOptions({
          env: at.session.env,
          mounts: at.mounts,
          folder: msg.folder,
        }),
    );
  };

  /**
   * Creates a worktree of a primary repo in its environment (`git_worktree.ts`), answered with
   * `worktree_create_result`. Allowed under `--live`: it adds a folder, a branch and a
   * remote-tracking ref, and publishes nothing. Never a project entry or a container start.
   */
  const worktreeCreateFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'worktree_create' }>,
  ) => {
    const send = (o: Record<string, unknown>) =>
      c.send(JSON.stringify({
        type: 'worktree_create_result',
        id: msg.id,
        folder: msg.folder,
        ...o,
      }));
    const at = await worktreeTarget(msg);
    if (isGitProblem(at)) {
      send({ ok: false, problem: at.problem });
      return;
    }
    const repoFolders = (containerRepos.get(at.session.record.id) ?? [])
      .filter((r) => r.folder === msg.folder || r.primaryFolder === msg.folder)
      .map((r) => r.folder);
    const req = { name: msg.name, branch: msg.branch, source: msg.source };
    // A sandbox's worktree is made by its own git and gh, through its proxy.
    const inSandbox = at.session.env.kind === 'sandbox';
    const r = inSandbox
      ? await sandboxCreateWorktree(sandboxWorktreeTarget(at, msg.folder), req)
      : await createWorktree(
        { env: at.session.env, mounts: at.mounts, folder: msg.folder },
        req,
        repoFolders,
      );
    send({ ...r });
    if (!r.ok) return;
    if (inSandbox) {
      await reloadReposMapping([`${msg.folder}.worktrees`]);
      void gitWatch.refresh(r.worktree);
      return;
    }
    await reloadReposMapping([`${msg.folder}.worktrees`]);
    // A branch that tracks a fork's URL has no remote-tracking ref, so until the mirror fetches
    // its upstream its card reads "gone": fetch it now rather than at the next 5-minute pass.
    if (r.upstream !== null) {
      await refreshRemote(r.worktree);
      void gitWatch.refresh(r.worktree);
    }
  };

  /**
   * Removes a linked worktree in its environment (`git_worktree.ts`), answered with
   * `worktree_remove_result`; its branch stays. Refused while it is a project of its own, while an
   * agent in it is working or blocked, and, for the page under `--live`, with `force`: checked
   * here, never in the page.
   */
  const worktreeRemoveFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'worktree_remove' }>,
  ) => {
    const send = (o: Record<string, unknown>) =>
      c.send(JSON.stringify({
        type: 'worktree_remove_result',
        id: msg.id,
        folder: msg.folder,
        ...o,
      }));
    const refuse = (problem: string) =>
      send({ ok: false, problem, dirty: false });
    const at = await worktreeTarget(msg);
    if (isGitProblem(at)) {
      refuse(at.problem);
      return;
    }
    const name = basenamePosix(msg.folder);
    if (
      projectsMessage().projects.some((p) =>
        p.localFolder === msg.folder ||
        p.localFolder.startsWith(`${msg.folder}/`)
      )
    ) {
      refuse(`${name} is a project: remove the project first`);
      return;
    }
    const panes = snapshotPanes(at.session.snapshot) as {
      agent_status?: unknown;
      cwd?: unknown;
    }[];
    if (
      panes.some((p) =>
        (p.agent_status === 'working' || p.agent_status === 'blocked') &&
        typeof p.cwd === 'string' &&
        (p.cwd === at.path || p.cwd.startsWith(`${at.path}/`))
      )
    ) {
      refuse(`an agent in ${name} is working`);
      return;
    }
    const forced = forceRefusal(msg.force, c.role, opts.live);
    if (forced !== null) {
      refuse(forced);
      return;
    }
    const r = at.session.env.kind === 'sandbox'
      ? await sandboxRemoveWorktree(
        sandboxWorktreeTarget(at, msg.folder),
        msg.force,
      )
      : await removeWorktree(
        { env: at.session.env, mounts: at.mounts, folder: msg.folder },
        msg.force,
      );
    send({ ...r });
    if (r.ok) await reloadReposMapping([msg.folder]);
  };

  /**
   * Pushes a repo's pinned branch under its container's own `gh-push` grant (`granted_push.ts`):
   * `devc-bridge gh-push --repo <target>` in the container, with no confirmation, and answers the
   * requester with `push_result`. Every check is made here from the host-only policy, read again
   * now, never from the page, whose code comes from a checkout agents can edit under `--live`.
   * Allowed under `--live` and `--live-yolo`: it runs only what the container can run itself.
   * Rate-limited as fetches are.
   */
  const pushRepoFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'push_repo' }>,
  ) => {
    const answer = (
      o:
        | { ok: true; message: string }
        | { ok: false; problem: string; asked?: true },
    ) =>
      c.send(
        JSON.stringify({
          type: 'push_result',
          id: msg.id,
          folder: msg.folder,
          ...o,
        }),
      );
    let sandboxAt: { env: Environment; path: string } | null = null;
    const outcome = await pushRepo(msg, {
      target: async () => {
        const at = await repoTarget(msg);
        if (isGitProblem(at)) return at;
        if (at.session.env.kind === 'sandbox') {
          sandboxAt = { env: at.session.env, path: at.path };
        }
        return { env: at.session.env };
      },
      read: readPushPolicy,
      status: (folder) => gitWatch.statuses.get(folder),
      startAllowed: (folder) => startAllowed(pushStarts, folder),
      // A sandbox's own `git push`, through its proxy, whose rules decide (`git_env.ts`).
      sandboxPush: (branch) =>
        sandboxAt === null
          ? Promise.resolve({ ok: false, problem: 'not running' })
          : pushInEnv(sandboxAt.env, sandboxAt.path, branch),
    });
    // A refusal only the user may waive: the page's own push dialog asks them when the page is
    // trusted (not `--live`), else devc-desktop, as `request_push` does.
    answer(escalate(
      outcome,
      desktopToken === null
        ? null
        : () => desktopRequests.add('push', msg.localFolder, msg.folder),
      projectStarts,
    ));
    // Its ↑ mark, and the Commits section's Pushed line: devc web's mirror learns of the push
    // (`gh-push` published from the bridge's own), then the repo is read again, next.
    if (outcome.ok) {
      // A sandbox's remote-tracking ref moved with its own push: nothing for the host's mirror.
      if (sandboxAt === null) await refreshRemote(msg.folder);
      void gitWatch.refresh(msg.folder);
    }
  };

  /**
   * The page's own push of a repo's branch (`push_plan`, then `push_user` with the plan's SHA),
   * from the host through the push mirror, as `devc git push-plan` / `devc git push --sha` do:
   * the user confirmed it in the page's push dialog. Only while the page is trusted
   * (`projectStarts`: not `--live`); under `--live` Push asks devc-desktop instead. Needs no
   * running environment, and works for host projects. Rate-limited apart from `push_repo`, whose
   * refusal (code 3) leads here moments later.
   */
  const userPushFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'push_plan' | 'push_user' }>,
  ) => {
    const refused = userPushRefusal(
      msg,
      projectsMessage().projects,
      projectStarts,
    );
    if (refused !== null) {
      fail(c, msg.id, refused.code, refused.problem);
      return;
    }
    if (msg.type === 'push_plan') {
      reply(c, { id: msg.id, ok: true, result: await pushPlan(msg.folder) });
      return;
    }
    const answer = (
      o: { ok: true; message: string } | { ok: false; problem: string },
    ) =>
      c.send(
        JSON.stringify({
          type: 'push_result',
          id: msg.id,
          folder: msg.folder,
          ...o,
        }),
      );
    if (!startAllowed(userPushStarts, msg.folder)) {
      answer({ ok: false, problem: PUSHED_MOMENTS_AGO });
      return;
    }
    const r = await userPush(msg.folder, msg.sha);
    answer(r.ok ? r : { ok: false, problem: r.problem });
    if (r.ok) {
      // The remote's branch is the SHA just pushed: recorded locally, looked up only failing that.
      if (!(await recordPushed(msg.folder, msg.sha))) {
        await refreshRemote(msg.folder);
      }
      void gitWatch.refresh(msg.folder);
    }
  };

  /**
   * Opens a file in a new terminal running the container's editor, named after the file, and
   * answers with it (`open_file`). See {@link editorPane}.
   */
  const openFile = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'open_file' }>,
  ) => {
    const result = await editorPane(c, session, msg);
    if (result !== null) reply(c, { id: msg.id, ok: true, result });
  };

  /**
   * A new terminal at `cwd` (C9): the shell, or with `line` that shell line as its program
   * (callers `exec` the agent: it is the program, and its terminal finishes with it). Labelled with the
   * environment, the repo `cwd` is in, and `title`.
   */
  const startTerminal = async (
    session: EnvTerminals,
    opts: { cwd: string; line?: string; title?: string },
  ): Promise<{ pane_id: string }> => {
    const repo = repoAt(
      opts.cwd,
      containerRepos.get(session.record.id) ?? [],
      session.record.localFolder,
    );
    const pane_id = await session.start({
      cwd: opts.cwd,
      ...(opts.line !== undefined ? { line: opts.line } : {}),
      ...(opts.title !== undefined ? { title: opts.title } : {}),
      ...(repo !== null ? { repo: repo.folder } : {}),
    });
    return { pane_id };
  };

  /**
   * A new terminal running the container's editor on a file, named after the file; null once a
   * failure is answered. With `root`, `path` is relative to it, one of the repo folders of the
   * container's project, and confined to it; the editor gets the file's container path. Without,
   * `path` is already a container path (the Files node).
   */
  const editorPane = async (
    c: Client,
    session: EnvTerminals,
    msg: { id: string; root?: string; path: string },
  ): Promise<{ pane_id: string } | null> => {
    const containerPath = msg.root === undefined
      ? msg.path
      : await repoContainerPath(c, session, { ...msg, root: msg.root });
    if (containerPath === null) return null;
    if (!(await readySession(c, session, msg.id))) return null;
    try {
      return await startTerminal(session, {
        cwd: dirnamePosix(containerPath),
        line: editorCommand(containerPath).trimEnd(),
        title: basenamePosix(containerPath),
      });
    } catch (e) {
      fail(c, msg.id, hcErrorCode(e), e);
      return null;
    }
  };

  // -------------------------------------------------------------------------------------------
  // The orchestrator (`orchestrator.ts`, `.plans/devc-web-orchestrator.md`): one Pi session per
  // running container, in its own pane, started on the first `orchestrator` request.
  // -------------------------------------------------------------------------------------------

  /** Each container's last orchestrator request, so one container's run one at a time. */
  const orchestratorChains = new Map<string, Promise<unknown>>();
  /** The orchestrator pane each container's last request made or found, by container id. */
  const orchestratorPanes = new Map<string, string>();

  /** A container's orchestrator folder, or null when its `$HOME` can't be read. */
  const orchestratorFolder = async (session: EnvTerminals) => {
    const home = await session.env.home();
    return home ? orchestratorDir(home) : null;
  };

  /** The text of each file the orchestrator's folder holds but `session-id`, by name. */
  const orchestratorFileText = async (
    session: EnvTerminals,
    name: string,
  ): Promise<string> => {
    if (name === ROUTING_FILE) return await ensureRoutingFile();
    if (name === 'repos.json') {
      return reposJson(containerRepos.get(session.record.id) ?? []);
    }
    return await readEmbedded(name);
  };

  /**
   * Writes the orchestrator's files into its folder in the container (`names`, else all of
   * them), and answers its session id: the one kept there, else (or with `fresh`) a new one.
   */
  const writeOrchestratorFiles = async (
    session: EnvTerminals,
    dir: string,
    fresh: boolean,
  ): Promise<string> => {
    const files = session.env.files;
    for (const name of [...EMBEDDED_FILES, ROUTING_FILE, 'repos.json']) {
      await files.write(
        dir,
        `${dir}/${name}`,
        await orchestratorFileText(session, name),
      );
    }
    let sessionId: string | null = null;
    if (!fresh) {
      try {
        sessionId = parseSessionId(
          (await files.read(`${dir}/session-id`)).text,
        );
      } catch (e) {
        if (!(e instanceof FilesError && e.code === 'not_found')) throw e;
      }
    }
    if (sessionId === null) {
      sessionId = crypto.randomUUID();
      await files.write(dir, `${dir}/session-id`, `${sessionId}\n`);
    }
    return sessionId;
  };

  /**
   * The container's live orchestrator terminal: one in its snapshot, else the one its last request
   * made while herdr-core still has it (a snapshot can lag a start).
   */
  const liveOrchestratorPane = (
    session: EnvTerminals,
  ): { pane_id: string } | null => {
    const live = snapshotPanes(session.snapshot).filter((p) =>
      p.state === 'live'
    );
    const found = orchestratorPane(live);
    if (found) return { pane_id: found.pane_id };
    const last = orchestratorPanes.get(session.record.id);
    if (last === undefined) return null;
    const t = session.terminal(last);
    return t?.state === 'live' ? { pane_id: last } : null;
  };

  /**
   * `orchestrator`: the container's orchestrator pane, started first when there is none (`open`),
   * or started again (`restart`: the same session; `new`: a fresh one).
   */
  const handleOrchestrator = (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'orchestrator' }>,
  ) => {
    const key = session.record.id;
    const run = (orchestratorChains.get(key) ?? Promise.resolve()).then(
      () => orchestratorRequest(c, session, msg),
      () => orchestratorRequest(c, session, msg),
    );
    const tail = run.catch(() => {});
    orchestratorChains.set(key, tail);
    void tail.then(() => {
      if (orchestratorChains.get(key) === tail) orchestratorChains.delete(key);
    });
    return run;
  };

  const orchestratorRequest = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'orchestrator' }>,
  ) => {
    if (session.env.kind !== 'container') {
      fail(
        c,
        msg.id,
        'unsupported',
        'The orchestrator runs only in containers.',
      );
      return;
    }
    if (!(await readySession(c, session, msg.id))) return;
    if (!(await session.installed('pi'))) {
      fail(c, msg.id, 'not_installed', NOT_INSTALLED_MESSAGE);
      return;
    }
    const dir = await orchestratorFolder(session);
    if (dir === null) {
      fail(c, msg.id, 'write_failed', "can't read the container's $HOME");
      return;
    }
    let sessionId: string;
    try {
      sessionId = await writeOrchestratorFiles(
        session,
        dir,
        msg.mode === 'new',
      );
    } catch (e) {
      fail(c, msg.id, e instanceof FilesError ? e.code : 'write_failed', e);
      return;
    }
    try {
      const live = liveOrchestratorPane(session);
      if (live !== null && msg.mode === 'open') {
        orchestratorPanes.set(session.record.id, live.pane_id);
        reply(c, { id: msg.id, ok: true, result: { ...live, reused: true } });
        return;
      }
      if (live !== null) await session.close(live.pane_id);
      const created = await startTerminal(session, {
        cwd: dir,
        line: launchCommand(sessionId),
        title: ORCHESTRATOR_PANE_LABEL,
      });
      orchestratorPanes.set(session.record.id, created.pane_id);
      reply(c, { id: msg.id, ok: true, result: { ...created, reused: false } });
    } catch (e) {
      fail(c, msg.id, hcErrorCode(e), e);
    }
  };

  /**
   * Writes the orchestrator's `names` again in container `id` while it has an orchestrator pane
   * (the routing notes changed on the host, or the container's repos). Failures are logged.
   */
  const refreshOrchestrator = async (id: string, names: string[]) => {
    const session = sessions.get(id);
    if (!session || session.env.kind !== 'container') return;
    if (!orchestratorPane(snapshotPanes(session.snapshot))) return;
    try {
      const dir = await orchestratorFolder(session);
      if (dir === null) return;
      for (const name of names) {
        await session.env.files.write(
          dir,
          `${dir}/${name}`,
          await orchestratorFileText(session, name),
        );
      }
    } catch (e) {
      console.error(
        `devc web: orchestrator ${names.join(', ')}: ${
          e instanceof Error ? e.message : e
        }`,
      );
    }
  };

  /**
   * A repo file's container path for {@link openFile}, or with `kind: 'dir'` a repo folder's for
   * {@link createFile}; null once the refusal is answered. A sandbox's repo may exist nowhere on
   * the host (volume mode), so there the path is confined lexically: the sandbox is the boundary.
   */
  const repoContainerPath = async (
    c: Client,
    session: EnvTerminals,
    msg: { id: string; root: string; path: string },
    kind: 'file' | 'dir' = 'file',
  ): Promise<string | null> => {
    const projects = projectsMessage().projects;
    if (!isProjectRepo(projects, session.record.localFolder, msg.root)) {
      fail(c, msg.id, 'bad_request', 'unknown repo');
      return null;
    }
    if (session.env.kind === 'sandbox' && !sandboxHomes().has(msg.root)) {
      // Found through the sandbox's mounts, never on the host, as `openTab` finds its folder.
      // What is missing there, or not a `kind`, is refused by the command that gets the path.
      const at = sandboxFolderPath(
        msg.root,
        msg.path,
        await mountsOf(session.record.id),
      );
      if (at === 'outside') {
        fail(c, msg.id, 'forbidden', `${msg.path} is outside the project`);
        return null;
      }
      if (at === null) {
        fail(
          c,
          msg.id,
          'not_mounted',
          `${msg.path} is not mounted in the sandbox`,
        );
      }
      return at;
    }
    let hostPath: string | null;
    try {
      hostPath = await confine(msg.root, msg.path);
    } catch {
      fail(c, msg.id, 'not_found', `${msg.path} does not exist`);
      return null;
    }
    if (hostPath === null) {
      fail(c, msg.id, 'forbidden', `${msg.path} is outside the project`);
      return null;
    }
    const stat = await Deno.stat(hostPath).catch(() => null);
    if (!(kind === 'file' ? stat?.isFile : stat?.isDirectory)) {
      fail(
        c,
        msg.id,
        'bad_request',
        `${msg.path} is not a ${kind === 'file' ? 'file' : 'folder'}`,
      );
      return null;
    }
    const containerPath = hostToContainerPath(
      hostPath,
      await mountsOf(session.record.id),
    );
    if (containerPath === null) {
      fail(
        c,
        msg.id,
        'not_mounted',
        `${msg.path} is not mounted in the container`,
      );
    }
    return containerPath;
  };

  /**
   * The home a file is written to on its own machine: `root` when it is a sandbox's home, which the
   * sandbox has read-only, and `path` is not in its `mount/`, which only the sandbox writes. Null
   * for any other file; `'refused'` once a refusal is answered.
   */
  const homeToWrite = (
    c: Client,
    session: EnvTerminals,
    msg: { id: string; root?: string; path: string },
  ): { home: SandboxHome; path: string } | 'refused' | null => {
    if (msg.root === undefined) return null;
    const home = homeOf(msg.root);
    if (home === null || home.inMount(msg.path)) return null;
    const { localFolder } = session.record;
    if (!isProjectRepo(projectsMessage().projects, localFolder, msg.root)) {
      fail(c, msg.id, 'bad_request', 'unknown repo');
      return 'refused';
    }
    // The home holds the sandbox's own rules: not for a page from a checkout agents edit.
    if (c.role === 'page' && opts.live) {
      fail(
        c,
        msg.id,
        'forbidden',
        "a sandbox's home is on the host: not with --live",
      );
      return 'refused';
    }
    const path = envPathUnder(home.path, msg.path);
    if (path === null) {
      fail(c, msg.id, 'forbidden', `${msg.path} is outside the project`);
      return 'refused';
    }
    return { home, path };
  };

  /** No file events come from another machine: its home's changes are read again after a write. */
  const homeWritten = (home: SandboxHome) => {
    if (home.sandboxHost !== undefined) {
      void changesWatch.refreshEnvironment(home.id);
    }
  };

  /**
   * Creates a file or folder in the container, as the remote user, and starts nothing: the page
   * opens a new file with `open_file` itself. With `root`, `path` is relative to that repo folder
   * and its parent is confined to it (the new path does not exist yet); without, it is a
   * container path, and the container is the boundary. Never written from the host side, where
   * the owner would be devc's user rather than the container's, but for a sandbox's home
   * ({@link homeToWrite}).
   */
  const createFile = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'create_file' }>,
  ) => {
    const inHome = homeToWrite(c, session, msg);
    if (inHome === 'refused') return;
    let path = inHome?.path ?? msg.path;
    if (msg.root !== undefined && inHome === null) {
      const parent = await repoContainerPath(
        c,
        session,
        { id: msg.id, root: msg.root, path: dirnamePosix(msg.path) },
        'dir',
      );
      if (parent === null) return;
      path = `${parent === '/' ? '' : parent}/${basenamePosix(msg.path)}`;
    }
    try {
      const { files } = inHome?.home ?? session.env;
      const result = await files.create(path, msg.kind);
      if (inHome !== null) homeWritten(inHome.home);
      reply(c, { id: msg.id, ok: true, result });
    } catch (e) {
      fail(c, msg.id, e instanceof FilesError ? e.code : 'create_failed', e);
    }
  };

  /**
   * An existing entry's container path for {@link changeFile}: with `root`, its folder is
   * confined to that repo folder and the name taken as it is, so a link is renamed or deleted
   * itself, never what it points to; without, the path as given. Null once refused.
   */
  const entryContainerPath = async (
    c: Client,
    session: EnvTerminals,
    msg: { id: string; root?: string; path: string },
  ): Promise<string | null> => {
    if (msg.root === undefined) return msg.path;
    const parent = await repoContainerPath(
      c,
      session,
      { id: msg.id, root: msg.root, path: dirnamePosix(msg.path) },
      'dir',
    );
    if (parent === null) return null;
    return `${parent === '/' ? '' : parent}/${basenamePosix(msg.path)}`;
  };

  /**
   * Renames or deletes a file or folder in the container, as the remote user, the way
   * {@link createFile} creates one. A rename stays in the entry's folder.
   */
  const changeFile = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'rename_file' | 'delete_file' }>,
  ) => {
    const path = await entryContainerPath(c, session, msg);
    if (path === null) return;
    try {
      const result = msg.type === 'rename_file'
        ? await session.env.files.rename(
          path,
          `${dirnamePosix(path) === '/' ? '' : dirnamePosix(path)}/${msg.to}`,
        )
        : await session.env.files.delete(path);
      reply(c, { id: msg.id, ok: true, result });
    } catch (e) {
      fail(
        c,
        msg.id,
        e instanceof FilesError
          ? e.code
          : msg.type === 'rename_file'
          ? 'rename_failed'
          : 'delete_failed',
        e,
      );
    }
  };

  /**
   * Saves the file viewer's text (`write_file`) in the container, as the remote user, in place:
   * with `root`, `path` must be an existing file in that repo folder (confined, mounted);
   * without, it is a container path. Never written from the host side, as {@link createFile}, but
   * for a sandbox's home ({@link homeToWrite}).
   */
  const writeFile = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'write_file' }>,
  ) => {
    const inHome = homeToWrite(c, session, msg);
    if (inHome === 'refused') return;
    const path = inHome !== null
      ? inHome.path
      : msg.root === undefined
      ? msg.path
      : await repoContainerPath(c, session, {
        id: msg.id,
        root: msg.root,
        path: msg.path,
      });
    if (path === null) return;
    try {
      const { files } = inHome?.home ?? session.env;
      const result = await files.writeText(path, msg.text, msg.base);
      if (inHome !== null) homeWritten(inHome.home);
      reply(c, { id: msg.id, ok: true, result });
    } catch (e) {
      fail(c, msg.id, e instanceof FilesError ? e.code : 'write_failed', e);
    }
  };

  /**
   * The file an `lsp_attach`, `lsp_settings_get` or `lsp_settings_set` names, as the language
   * servers take it: with `root`, a file in that repo folder (confined and mounted, as
   * `write_file`'s); without, a container path. Null once refused.
   */
  const lspTarget = async (
    c: Client,
    session: EnvTerminals,
    msg: { id: string; root?: string; path: string },
  ): Promise<LspTarget | null> => {
    const path = msg.root === undefined
      ? msg.path
      : await repoContainerPath(c, session, {
        id: msg.id,
        root: msg.root,
        path: msg.path,
      });
    if (path === null) return null;
    const hostPath = msg.root === undefined
      ? null
      : await confine(msg.root, msg.path).catch(() => null);
    return {
      env: session.env,
      mounts: await session.env.mounts(),
      path,
      ...(msg.root !== undefined && hostPath
        ? { repo: { folder: msg.root, hostPath } }
        : {}),
    };
  };

  /**
   * The language server messages that name a file: `lsp_attach` (start or reuse its session and
   * attach this connection), `lsp_settings_get` and `lsp_settings_set`. Only a connected
   * container's files: an editable tile's.
   */
  const handleLsp = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<
      ClientMessage,
      { type: 'lsp_attach' | 'lsp_settings_get' | 'lsp_settings_set' }
    >,
  ) => {
    if (session.state !== 'connected') {
      fail(c, msg.id, 'not_connected', 'the container is not connected');
      return;
    }
    try {
      const target = await lspTarget(c, session, msg);
      if (target === null) return;
      let result: unknown = {};
      if (msg.type === 'lsp_settings_set') {
        await lsp.settingsSet(target, msg.entry);
      } else if (msg.type === 'lsp_attach') {
        result = await lsp.attach(c, target);
      } else result = await lsp.settingsGet(target);
      reply(c, { id: msg.id, ok: true, result });
    } catch (e) {
      fail(c, msg.id, e instanceof LspError ? e.code : 'describe_failed', e);
    }
  };

  /**
   * Whether `file` is a file in a sandbox's repo, looked at in the sandbox; if not, the request
   * `id` is refused.
   */
  const checkSandboxFile = async (
    c: Client,
    id: string,
    file: { root: string; path: string },
  ): Promise<boolean> => {
    const at = sandboxFiles(file.root);
    if (at === null || at === 'none') {
      fail(c, id, 'not_running', 'start the sandbox to use its files');
      return false;
    }
    const path = envPathUnder(at.path, file.path);
    if (path === null) {
      fail(c, id, 'forbidden', `${file.path} is outside the project`);
      return false;
    }
    try {
      if (await statInSandbox(at.env, path) !== null) return true;
      fail(c, id, 'not_found', `${file.path} is not a file in the sandbox`);
    } catch (e) {
      fail(c, id, 'read_failed', e);
    }
    return false;
  };

  /**
   * Where a container path a terminal printed is on the host, for the page's file viewer:
   * `{localFolder, root, path}` as `read_file` takes them, when the file is in one of the
   * container's project repos (confined like `read_file`, symlinks included).
   */
  const locateFile = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'locate_file' }>,
  ) => {
    const localFolder = session.record.localFolder;
    const hostPath = containerToHostPath(
      msg.path,
      await mountsOf(session.record.id),
    );
    if (hostPath === null) {
      fail(c, msg.id, 'not_mounted', `${msg.path} is not in a mounted folder`);
      return;
    }
    const file = repoFileFor(projectsMessage().projects, localFolder, hostPath);
    if (file === null) {
      fail(
        c,
        msg.id,
        'forbidden',
        `${msg.path} is outside the project's repos`,
      );
      return;
    }
    if (session.env.kind === 'sandbox' && !sandboxHomes().has(file.root)) {
      if (await checkSandboxFile(c, msg.id, file)) {
        reply(c, { id: msg.id, ok: true, result: { localFolder, ...file } });
      }
      return;
    }
    let confined: string | null;
    try {
      confined = await confine(file.root, file.path);
    } catch {
      fail(c, msg.id, 'not_found', `${msg.path} does not exist`);
      return;
    }
    if (confined === null) {
      fail(
        c,
        msg.id,
        'forbidden',
        `${msg.path} is outside the project's repos`,
      );
      return;
    }
    if (!(await Deno.stat(confined).catch(() => null))?.isFile) {
      fail(c, msg.id, 'not_found', `${msg.path} is not a file`);
      return;
    }
    reply(c, { id: msg.id, ok: true, result: { localFolder, ...file } });
  };

  /**
   * Where a host path a host terminal printed is, for the page's file viewer (devc-desktop's
   * `open-host-file`): `{localFolder, root, path}` as `locate_file` answers, from the first project
   * whose repos hold it, confined like `read_file` (symlinks included). Never outside every
   * project's repos.
   */
  const locateHostFile = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'locate_host_file' }>,
  ) => {
    const outside = `${msg.path} is outside every project's repos`;
    const found = hostFileIn(projectsMessage().projects, msg.path);
    if (found === null) {
      fail(c, msg.id, 'forbidden', outside);
      return;
    }
    let confined: string | null;
    try {
      confined = await confine(found.root, found.path);
    } catch {
      fail(c, msg.id, 'not_found', `${msg.path} does not exist`);
      return;
    }
    if (confined === null) {
      fail(c, msg.id, 'forbidden', outside);
      return;
    }
    if (!(await Deno.stat(confined).catch(() => null))?.isFile) {
      fail(c, msg.id, 'not_found', `${msg.path} is not a file`);
      return;
    }
    reply(c, { id: msg.id, ok: true, result: found });
  };

  /**
   * The container's own filesystem, for the Files node: a directory listing or a file's text at
   * an absolute container path, whatever Herdr's state. See `container_files.ts`.
   */
  const containerFiles = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<
      ClientMessage,
      {
        type:
          | 'list_container_dir'
          | 'read_container_file'
          | 'preview_container_file';
      }
    >,
  ) => {
    try {
      const files = session.env.files;
      void loadHome(session);
      if (msg.type === 'preview_container_file') {
        const read: PreviewRead = (path, max) =>
          files.readBytes(`/${path}`, max);
        await files.readBytes(msg.path, MAX_PREVIEW_BYTES);
        const nonce = previewList.mint(`container\n${msg.container}`, read);
        reply(c, {
          id: msg.id,
          ok: true,
          result: { path: previewPath(nonce, msg.path) },
        });
        return;
      }
      const result = msg.type === 'list_container_dir'
        ? withHostPaths(
          await files.list(msg.path),
          msg.path,
          await session.env.mounts(),
        )
        : await files.read(msg.path);
      reply(c, { id: msg.id, ok: true, result });
    } catch (e) {
      fail(
        c,
        msg.id,
        e instanceof FilesError
          ? e.code
          : msg.type === 'list_container_dir'
          ? 'list_failed'
          : 'read_failed',
        e,
      );
    }
  };

  /**
   * The host path of an `open_in_code` or `reveal_path` target: a repo path, or a container path
   * that a bind mount puts in one of the project's repos. Confined like `read_file`, symlinks
   * included. Null once a failure is answered.
   */
  const hostPathFor = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'open_in_code' | 'reveal_path' }>,
  ): Promise<string | null> => {
    let file: { root: string; path: string };
    if ('container' in msg) {
      const session = sessions.get(msg.container);
      if (!session) {
        reject(c, {
          id: msg.id,
          code: 'bad_request',
          message: 'unknown container',
        });
        return null;
      }
      const hostPath = containerToHostPath(
        msg.path,
        await mountsOf(session.record.id),
      );
      if (hostPath === null) {
        fail(
          c,
          msg.id,
          'not_mounted',
          `${msg.path} is not in a mounted folder`,
        );
        return null;
      }
      const found = repoFileFor(
        projectsMessage().projects,
        session.record.localFolder,
        hostPath,
      );
      if (found === null) {
        fail(
          c,
          msg.id,
          'forbidden',
          `${msg.path} is outside the project's repos`,
        );
        return null;
      }
      file = found;
    } else {
      if (
        !isListedProject(msg.localFolder) ||
        !isProjectRepo(projectsMessage().projects, msg.localFolder, msg.root)
      ) {
        reject(c, { id: msg.id, code: 'bad_request', message: 'unknown repo' });
        return null;
      }
      file = msg;
    }
    if (onlyInSandbox(file.root)) {
      fail(
        c,
        msg.id,
        'not_mounted',
        `${msg.path || 'the repo'} is in the sandbox's volume, not on the host`,
      );
      return null;
    }
    let confined: string | null;
    try {
      confined = await confine(file.root, file.path);
    } catch {
      fail(c, msg.id, 'not_found', `${msg.path} does not exist`);
      return null;
    }
    if (confined === null) {
      fail(c, msg.id, 'forbidden', `${msg.path} is outside the repo`);
      return null;
    }
    return confined;
  };

  /** Opens a project file or folder in VS Code on the host (`open_in_code`). */
  const openInCode = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'open_in_code' }>,
  ) => {
    const path = await hostPathFor(c, msg);
    if (path === null) return;
    try {
      openInVSCode(path);
    } catch (e) {
      fail(c, msg.id, 'no_code', e);
      return;
    }
    reply(c, { id: msg.id, ok: true, result: {} });
  };

  /**
   * Shows a project file or folder selected in the host's file manager (`reveal_path`), resolved
   * as `open_in_code` resolves it.
   */
  const revealPath = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'reveal_path' }>,
  ) => {
    const path = await hostPathFor(c, msg);
    if (path === null) return;
    try {
      revealOnHost(path);
    } catch (e) {
      fail(c, msg.id, 'reveal_failed', e);
      return;
    }
    reply(c, { id: msg.id, ok: true, result: {} });
  };

  /**
   * Waits until the session is no longer `connecting` (a run in progress), up to about the time
   * a session start may take.
   */
  const settled = async (session: EnvTerminals) => {
    const until = Date.now() + OPEN_TAB_WAIT_MS;
    while (session.state === 'connecting' && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  /**
   * Whether the environment's terminals are reachable, after waiting out a connection in
   * progress; false once the failure is answered.
   */
  const readySession = async (
    c: Client,
    session: EnvTerminals,
    id: string,
  ): Promise<boolean> => {
    await settled(session);
    if (session.state === 'connecting') {
      fail(c, id, 'not_ready', 'herdr-core is still connecting');
      return false;
    }
    if (session.state !== 'connected') {
      fail(
        c,
        id,
        'hc_unavailable',
        session.error ?? `herdr-core is unavailable (${session.state})`,
      );
      return false;
    }
    return true;
  };

  /**
   * What a new terminal runs for `msg`: its `agent`, or nothing for a shell. Null once the request
   * is refused because the agent isn't installed there.
   */
  const agentProgram = async (
    c: Client,
    session: EnvTerminals,
    msg: { id: string; agent?: AgentId },
  ): Promise<{ line?: string } | null> => {
    if (msg.agent === undefined) return {};
    const command = AGENT_COMMANDS[msg.agent];
    if (await session.installed(command)) return { line: `exec ${command}` };
    fail(
      c,
      msg.id,
      'not_installed',
      `${command} isn't installed ${placeOf(session)}`,
    );
    return null;
  };

  /**
   * A terminal at a project folder: `path` (a directory relative to `root`, one of the
   * container's project's repo folders), running `agent` when given. With `reuse`, answers with
   * a shell already at the folder (see `shellAtFolder`) instead of making one. Never starts the
   * container.
   */
  const openTab = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'open_tab' }>,
  ) => {
    const projects = projectsMessage().projects;
    if (!isProjectRepo(projects, session.record.localFolder, msg.root)) {
      fail(c, msg.id, 'bad_request', 'unknown repo');
      return;
    }
    const shown = msg.path || '.';
    let cwd: string | null;
    if (session.env.kind === 'sandbox' && !sandboxHomes().has(msg.root)) {
      // A sandbox's repos are its own (in volume mode they exist nowhere on the host): the
      // folder is found through its mounts, as `repoTarget` finds the repo, and `path` joined on
      // lexically. A folder missing in the sandbox is herdr-core's refusal.
      const at = sandboxFolderPath(
        msg.root,
        msg.path,
        await mountsOf(session.record.id),
      );
      if (at === 'outside') {
        fail(c, msg.id, 'forbidden', `${shown} is outside the project`);
        return;
      }
      cwd = at;
    } else {
      let hostPath: string | null;
      try {
        hostPath = await confine(msg.root, msg.path);
      } catch {
        fail(c, msg.id, 'not_found', `${shown} does not exist`);
        return;
      }
      if (hostPath === null) {
        fail(c, msg.id, 'forbidden', `${shown} is outside the project`);
        return;
      }
      if (!(await Deno.stat(hostPath).catch(() => null))?.isDirectory) {
        fail(c, msg.id, 'bad_request', `${shown} is not a directory`);
        return;
      }
      cwd = hostToContainerPath(hostPath, await mountsOf(session.record.id));
    }
    if (cwd === null) {
      fail(
        c,
        msg.id,
        'not_mounted',
        `${shown} is not mounted in the container`,
      );
      return;
    }
    if (!(await readySession(c, session, msg.id))) return;
    const program = await agentProgram(c, session, msg);
    if (program === null) return;
    if (msg.reuse) {
      const found = session.shellAt(cwd);
      if (found !== null) {
        reply(c, {
          id: msg.id,
          ok: true,
          result: { pane_id: found, reused: true },
        });
        return;
      }
    }
    try {
      const created = await startTerminal(session, {
        cwd,
        ...program,
      });
      reply(c, {
        id: msg.id,
        ok: true,
        result: { ...created, reused: false },
      });
    } catch (e) {
      fail(c, msg.id, hcErrorCode(e), e);
    }
  };

  /**
   * Whether `file` is a file in one of a listed project's repos; if not, the request `id` is
   * refused (`bad_request`, `not_found` or `forbidden`). What `pin_file` and `set_dashboard` take.
   */
  const checkRepoFile = async (
    c: Client,
    id: string,
    file: { localFolder: string; root: string; path: string },
  ): Promise<boolean> => {
    if (
      !isListedProject(file.localFolder) ||
      !isProjectRepo(projectsMessage().projects, file.localFolder, file.root)
    ) {
      reject(c, {
        id,
        code: 'bad_request',
        message: isListedProject(file.localFolder)
          ? 'unknown repo'
          : 'unknown project',
      });
      return false;
    }
    if (sandboxFiles(file.root) !== null) {
      return await checkSandboxFile(c, id, file);
    }
    let hostPath: string | null;
    try {
      hostPath = await confine(file.root, file.path);
    } catch {
      fail(c, id, 'not_found', `${file.path} does not exist`);
      return false;
    }
    if (hostPath === null) {
      fail(c, id, 'forbidden', `${file.path} is outside the project`);
      return false;
    }
    if (!(await Deno.stat(hostPath).catch(() => null))?.isFile) {
      fail(c, id, 'bad_request', `${file.path} is not a file`);
      return false;
    }
    return true;
  };

  /** Makes a repo file the dashboard, or clears it (`file: null`); every client is told. */
  const setDashboard = async (
    c: Client,
    msg: Extract<ClientMessage, { type: 'set_dashboard' }>,
  ) => {
    if (msg.file && !(await checkRepoFile(c, msg.id, msg.file))) return;
    try {
      await writeDashboard(msg.file);
    } catch (e) {
      fail(c, msg.id, 'dashboard_error', e);
      return;
    }
    dashboard = msg.file;
    broadcast(dashboardMessage(dashboard));
    reply(c, { id: msg.id, ok: true, result: {} });
  };

  /**
   * Pinned files: pin a repo file of a listed project, unpin or relabel one, and `open_pinned`,
   * which answers with the pin's editor pane, reusing the one it last opened while that pane is
   * still in its container's session, else making one as `open_file` does. Unpinning leaves the
   * editor pane alone.
   */
  const handleFilePin = async (
    c: Client,
    msg: Extract<
      ClientMessage,
      { type: 'pin_file' | 'unpin_file' | 'rename_pin' | 'open_pinned' }
    >,
  ) => {
    if (msg.type === 'pin_file') {
      if (!(await checkRepoFile(c, msg.id, msg))) return;
      let id = '';
      try {
        await changePinnedFiles((pins) => {
          const added = addFilePin(pins, msg);
          id = added.id;
          return added.pins === pins ? null : added.pins;
        });
      } catch (e) {
        fail(c, msg.id, 'pinned_files_error', e);
        return;
      }
      reply(c, { id: msg.id, ok: true, result: { pin: id } });
      return;
    }
    if (msg.type === 'unpin_file' || msg.type === 'rename_pin') {
      const label = msg.type === 'rename_pin' ? msg.label : null;
      let changed: FilePin[] | null;
      try {
        changed = await changePinnedFiles((pins) =>
          label === null
            ? pins.some((p) => p.id === msg.pin)
              ? pins.filter((p) => p.id !== msg.pin)
              : null
            : updateFilePin(pins, msg.pin, (p) => withLabel(p, label))
        );
      } catch (e) {
        fail(c, msg.id, 'pinned_files_error', e);
        return;
      }
      if (changed === null) {
        fail(c, msg.id, 'not_found', 'no such pinned file');
        return;
      }
      reply(c, { id: msg.id, ok: true, result: {} });
      return;
    }
    const pin = filePins.find((p) => p.id === msg.pin);
    if (!pin) {
      fail(c, msg.id, 'not_found', 'no such pinned file');
      return;
    }
    const session = [...sessions.values()].find((s) =>
      s.record.localFolder === pin.localFolder
    );
    if (!session) {
      fail(c, msg.id, 'not_running', 'the container is not running');
      return;
    }
    if (!(await readySession(c, session, msg.id))) return;
    const containerId = session.record.id;
    const reused = reusablePinnedPane(
      pin.last,
      containerId,
      snapshotPanes(session.snapshot),
    );
    if (reused !== null) {
      reply(c, { id: msg.id, ok: true, result: { ...reused, reused: true } });
      return;
    }
    const created = await editorPane(c, session, {
      id: msg.id,
      root: pin.root,
      path: pin.path,
    });
    if (created === null) return;
    // A hint for the next open, checked before use: a failed write only costs a new pane then.
    await changePinnedFiles((pins) =>
      updateFilePin(pins, pin.id, (p) => ({
        ...p,
        last: { containerId, paneId: created.pane_id },
      }))
    ).catch((e) =>
      console.error(`devc web: ${e instanceof Error ? e.message : e}`)
    );
    reply(c, { id: msg.id, ok: true, result: { ...created, reused: false } });
  };

  /**
   * The task list: add, edit, delete and restore change `tasks/tasks.json` only. `send_task` writes the
   * task's text into its project's container, starts the agent on it in a new tab with a session
   * id chosen here, and moves the task to `sent`. `open_sent` answers with that agent's pane while
   * it is still in the session, else resumes the session in a new tab. `queue_tasks` and
   * `unqueue_task` put tasks in their repo's queue and take them out; the queue runner
   * (`pumpQueues`) sends them, with `queued` set. Nothing a container says is written to the
   * list.
   */
  const handleTask = async (
    c: Client,
    msg: Extract<
      ClientMessage,
      {
        type:
          | 'add_task'
          | 'update_task'
          | 'delete_task'
          | 'restore_task'
          | 'queue_tasks'
          | 'unqueue_task'
          | 'send_task'
          | 'open_sent';
      }
    >,
    queued = false,
  ) => {
    const badRoute = (localFolder?: string, root?: string) => {
      if (localFolder === undefined || root === undefined) return null;
      if (!isListedProject(localFolder)) return 'unknown project';
      if (!isProjectRepo(projectsMessage().projects, localFolder, root)) {
        return 'unknown repo';
      }
      return null;
    };
    /** Applies `change`; answers `not_found` when it gives null, `tasks_error` when writing fails. */
    const change = async (
      apply: (state: TaskState) => TaskState | null,
      result: Record<string, unknown> = {},
      notFound = 'no such task',
    ) => {
      let changed: TaskState | null;
      try {
        changed = await changeTasks(apply);
      } catch (e) {
        fail(c, msg.id, 'tasks_error', e);
        return;
      }
      if (changed === null) {
        fail(c, msg.id, 'not_found', notFound);
        return;
      }
      reply(c, { id: msg.id, ok: true, result });
    };
    if (msg.type === 'add_task' || msg.type === 'update_task') {
      const refusal = badRoute(msg.localFolder, msg.root);
      if (refusal !== null) {
        reject(c, { id: msg.id, code: 'bad_request', message: refusal });
        return;
      }
      const task = {
        text: msg.text,
        ...(msg.localFolder !== undefined && msg.root !== undefined
          ? { route: { localFolder: msg.localFolder, root: msg.root } }
          : {}),
      };
      if (msg.type === 'update_task') {
        await change((state) => updateTask(state, msg.task, task));
        return;
      }
      const id = crypto.randomUUID();
      await change(
        (state) => addTask(state, task, new Date(), () => id).state,
        { task: id },
      );
      return;
    }
    if (msg.type === 'delete_task') {
      await change((state) => deleteTask(state, msg.task));
      return;
    }
    if (msg.type === 'restore_task') {
      await change((state) => restoreTask(state, msg.task));
      return;
    }
    if (msg.type === 'queue_tasks') {
      const how = { action: msg.action, agent: msg.agent };
      await change(
        (state) => queueTasks(state, msg.tasks, how, new Date()),
        {},
        'no routed task to queue',
      );
      return;
    }
    if (msg.type === 'unqueue_task') {
      await change((state) => unqueueTask(state, msg.task), {}, 'not queued');
      return;
    }
    const localFolder = msg.type === 'send_task'
      ? msg.localFolder
      : taskState.sent.find((t) => t.id === msg.task)?.localFolder;
    const task = msg.type === 'send_task'
      ? taskState.tasks.find((t) => t.id === msg.task)
      : taskState.sent.find((t) => t.id === msg.task);
    if (!task || localFolder === undefined) {
      fail(c, msg.id, 'not_found', 'no such task');
      return;
    }
    if (msg.type === 'send_task') {
      const refusal = badRoute(msg.localFolder, msg.root);
      if (refusal !== null) {
        reject(c, { id: msg.id, code: 'bad_request', message: refusal });
        return;
      }
    }
    const session = [...sessions.values()].find((s) =>
      s.record.localFolder === localFolder
    );
    if (!session) {
      fail(c, msg.id, 'not_running', 'the container is not running');
      return;
    }
    if (!(await readySession(c, session, msg.id))) return;
    const containerId = session.record.id;
    const sent = msg.type === 'open_sent'
      ? taskState.sent.find((t) => t.id === msg.task)!
      : null;
    if (sent !== null) {
      const reused = reusablePinnedPane(
        sent.last,
        containerId,
        snapshotPanes(session.snapshot),
      );
      if (reused !== null) {
        reply(c, { id: msg.id, ok: true, result: { ...reused, reused: true } });
        return;
      }
    }
    const root = msg.type === 'send_task' ? msg.root : sent!.root;
    const agent = msg.type === 'send_task' ? msg.agent : sent!.agent;
    const cwd = await repoContainerPath(
      c,
      session,
      { id: msg.id, root, path: '' },
      'dir',
    );
    if (cwd === null) return;
    if (!(await session.installed(AGENT_COMMANDS[agent]))) {
      fail(
        c,
        msg.id,
        'not_installed',
        `${AGENT_COMMANDS[agent]} isn't installed ${placeOf(session)}`,
      );
      return;
    }
    const sessionId = sent?.sessionId ?? crypto.randomUUID();
    let command: string;
    if (msg.type === 'send_task') {
      try {
        await session.env.files.write(
          TASK_FILE_DIR,
          taskFilePath(sessionId),
          `${task.text}\n`,
        );
      } catch (e) {
        fail(c, msg.id, e instanceof FilesError ? e.code : 'write_failed', e);
        return;
      }
      command = startTaskCommand(
        agent,
        sessionId,
        msg.action,
        taskTitle(task.text),
        queued,
      );
    } else {
      command = resumeTaskCommand(agent, sessionId);
    }
    let created: { pane_id: string };
    try {
      // Named after the task; the agent is the terminal's program (C9).
      created = await startTerminal(session, {
        cwd,
        line: `exec ${command}`,
        title: taskTitle(task.text),
      });
    } catch (e) {
      fail(c, msg.id, hcErrorCode(e), e);
      return;
    }
    const last = { containerId, paneId: created.pane_id };
    if (msg.type === 'send_task') {
      const key = routeKey({ localFolder: msg.localFolder, root: msg.root });
      const runs = taskRuns.get(key) ?? new Map();
      runs.set(`${containerId}\n${created.pane_id}`, {
        ...last,
        worked: false,
        seen: false,
      });
      taskRuns.set(key, runs);
    }
    try {
      await changeTasks((state) =>
        msg.type === 'send_task'
          ? markSent(state, msg.task, {
            action: msg.action,
            agent: msg.agent,
            sentAt: new Date().toISOString(),
            localFolder: msg.localFolder,
            root: msg.root,
            cwd,
            sessionId,
            last,
          })
          : withSentPane(state, msg.task, last)
      );
    } catch (e) {
      // The agent is already running, so the send still answers ok: only its Sent entry is lost.
      console.error(`devc web: ${e instanceof Error ? e.message : e}`);
    }
    reply(c, { id: msg.id, ok: true, result: { ...created, reused: false } });
  };

  /**
   * Whether a route has an agent at work on a task: one this server started (`taskRuns`), else,
   * after a restart, a sent task's pane there still working or blocked, which is then adopted.
   */
  const routeBusy = (key: string, localFolder: string, root: string) => {
    const runs = taskRuns.get(key);
    if (runs?.size) return true;
    const session = [...sessions.values()].find((s) =>
      s.record.localFolder === localFolder
    );
    if (!session) return false;
    const panes = snapshotPanes(session.snapshot) as {
      pane_id?: unknown;
      agent_status?: unknown;
    }[];
    for (const t of taskState.sent) {
      if (t.localFolder !== localFolder || t.root !== root) continue;
      if (t.last?.containerId !== session.record.id) continue;
      const pane = panes.find((p) => p.pane_id === t.last!.paneId);
      if (
        pane?.agent_status !== 'working' && pane?.agent_status !== 'blocked'
      ) {
        continue;
      }
      taskRuns.set(
        key,
        new Map([[`${t.last.containerId}\n${t.last.paneId}`, {
          ...t.last,
          worked: true,
          seen: true,
        }]]),
      );
      return true;
    }
    return false;
  };

  /** Routes with a queued task being sent, or a queued run's outcome being read, now. */
  const dispatching = new Set<string>();
  /**
   * The last task each route's queue sent, by route, until its agent stops and the outcome it
   * wrote (`taskResultPath`) is read: anything but ok halts the queue on its next task. Kept in
   * memory only: a run this server didn't send is never checked.
   */
  const queuedRuns = new Map<
    string,
    { localFolder: string; sessionId: string; title: string }
  >();

  /**
   * Sends queued task `task` as `send_task` would. A container that stopped or whose Herdr is
   * still connecting leaves it queued for the next try; any other failure halts its queue on it.
   */
  const dispatchQueued = async (task: Task, key: string) => {
    const { localFolder, root, queued } = task;
    if (localFolder === undefined || root === undefined || !queued) return;
    dispatching.add(key);
    let answer: { ok?: boolean; error?: { code: string; message: string } } =
      {};
    // Answers go here, not to a page.
    const sink = {
      send: (text: string) => answer = JSON.parse(text),
    } as unknown as Client;
    try {
      await handleTask(sink, {
        type: 'send_task',
        id: 'queue',
        task: task.id,
        localFolder,
        root,
        agent: queued.agent,
        action: queued.action,
      }, true);
      const code = answer.error?.code;
      if (answer.ok) {
        const sent = taskState.sent.find((t) => t.id === task.id);
        if (sent) {
          queuedRuns.set(key, {
            localFolder,
            sessionId: sent.sessionId,
            title: taskTitle(task.text),
          });
        }
        return;
      }
      if (code === 'not_running' || code === 'not_ready') return;
      const message = answer.error?.message ?? 'send failed';
      console.error(`devc web: queued task ${task.id}: ${message}`);
      await changeTasks((state) => queueFailed(state, task.id, message));
    } catch (e) {
      console.error(`devc web: ${e instanceof Error ? e.message : e}`);
    } finally {
      dispatching.delete(key);
    }
  };

  /**
   * Reads the outcome queued run `run` wrote once its agent stopped. Not ok (or none written)
   * halts route `key`'s queue on its next task, saying why; the run's own task is already sent.
   */
  const checkQueuedRun = async (
    key: string,
    run: { localFolder: string; sessionId: string; title: string },
    session: EnvTerminals,
  ) => {
    dispatching.add(key);
    try {
      let outcome: ReturnType<typeof taskOutcome>;
      try {
        const bytes = await session.env.files.readBytes(
          taskResultPath(run.sessionId),
          4096,
        );
        outcome = taskOutcome(new TextDecoder().decode(bytes));
      } catch {
        outcome = { ok: false, reason: 'it wrote no outcome' };
      }
      if (outcome.ok) return;
      const next = queueHeads(taskState).find((t) =>
        t.localFolder !== undefined && t.root !== undefined &&
        routeKey({ localFolder: t.localFolder, root: t.root }) === key
      );
      if (!next) return;
      const message = `queue stopped: “${run.title}” did not succeed: ` +
        outcome.reason;
      console.error(`devc web: queued task ${next.id}: ${message}`);
      await changeTasks((state) => queueFailed(state, next.id, message));
    } catch (e) {
      console.error(`devc web: ${e instanceof Error ? e.message : e}`);
    } finally {
      dispatching.delete(key);
      schedulePump();
    }
  };

  /**
   * Each repo's queue sends its next task once nothing runs there, its container runs and the
   * task it sent before reported success; the queues of different repos run side by side.
   */
  const pumpQueues = () => {
    if (!runsQueues) return;
    const runningSession = (localFolder: string) => {
      const session = [...sessions.values()].find((s) =>
        s.record.localFolder === localFolder
      );
      return session?.state === 'connected' ? session : null;
    };
    for (const [key, run] of queuedRuns) {
      if (dispatching.has(key) || taskRuns.get(key)?.size) continue;
      const session = runningSession(run.localFolder);
      if (session === null) continue;
      queuedRuns.delete(key);
      void checkQueuedRun(key, run, session);
    }
    for (const head of queueHeads(taskState)) {
      const { localFolder, root } = head;
      if (localFolder === undefined || root === undefined) continue;
      const key = routeKey({ localFolder, root });
      if (dispatching.has(key) || queuedRuns.has(key)) continue;
      if (routeBusy(key, localFolder, root)) continue;
      if (runningSession(localFolder) === null) continue;
      void dispatchQueued(head, key);
    }
  };
  let pumpScheduled = false;
  schedulePump = () => {
    if (pumpScheduled) return;
    pumpScheduled = true;
    queueMicrotask(() => {
      pumpScheduled = false;
      pumpQueues();
    });
  };
  schedulePump();

  /**
   * A container's recent agent sessions (`list_sessions`, see `sessions.ts`), and resuming one
   * of them in a new tab at the folder it started in (`resume_session`): the pane `resume_session`
   * opened before while it is still in the session, else the pane a live agent process has it
   * open in, else a new shell running the agent's resume command. The folder and title come from the container's last listing.
   */
  const handleAgentSession = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<
      ClientMessage,
      { type: 'list_sessions' | 'resume_session' }
    >,
  ) => {
    const containerId = session.record.id;
    if (msg.type === 'list_sessions') {
      const repos = projectsMessage().projects.find((p) =>
        p.localFolder === session.record.localFolder
      )?.repos ?? [];
      try {
        const listed = await listAgentSessions(
          session.env,
          repos,
          (r) =>
            session.addressOf(r),
        );
        if (sessions.get(containerId) === session) {
          sessionLists.set(containerId, listed);
        }
        reply(c, { id: msg.id, ok: true, result: { sessions: listed } });
      } catch (e) {
        fail(c, msg.id, 'list_failed', e);
      }
      return;
    }
    const listed = await listedSession(session, msg.agent, msg.session);
    if (!listed) {
      fail(c, msg.id, 'not_found', 'no such session');
      return;
    }
    if (!(await readySession(c, session, msg.id))) return;
    const outcome = await resumeOnce(containerId, listed, async () => {
      const reused = await sessionPane(session, listed);
      if (reused !== null) return { ok: true, pane: reused, reused: true };
      if (!(await session.installed(AGENT_COMMANDS[listed.agent]))) {
        return {
          ok: false,
          code: 'not_installed',
          error: `${AGENT_COMMANDS[listed.agent]} isn't installed ${
            placeOf(session)
          }`,
        };
      }
      return await resumeInPane(
        session,
        listed,
        resumeTaskCommand(listed.agent, listed.session),
        listed.title,
      );
    });
    if (!outcome.ok) {
      fail(c, msg.id, outcome.code, outcome.error);
      return;
    }
    reply(c, {
      id: msg.id,
      ok: true,
      result: { ...outcome.pane, reused: outcome.reused },
    });
  };

  const resumedKey = (containerId: string, listed: AgentSession) =>
    `${containerId}\n${listed.agent}\n${listed.session}`;

  /**
   * Session `id` of `agent` as the container's last listing has it; when it isn't there, the
   * container is listed again (a new session, or one listed only by another window) and that
   * listing kept. Undefined when neither has it.
   */
  const listedSession = async (
    session: EnvTerminals,
    agent: SessionAgentId,
    id: string,
  ): Promise<AgentSession | undefined> => {
    const containerId = session.record.id;
    const repos =
      projectsMessage().projects.find((p) =>
        p.localFolder === session.record.localFolder
      )?.repos ?? [];
    return await findListed(
      sessionLists.get(containerId),
      (list) => list.find((s) => s.agent === agent && s.session === id),
      async () => {
        const fresh = await listAgentSessions(
          session.env,
          repos,
          (r) => session.addressOf(r),
        );
        if (sessions.get(containerId) === session) {
          sessionLists.set(containerId, fresh);
        }
        return fresh;
      },
    );
  };

  /**
   * Runs `run`, the resume of a listed session, unless one is already being made: then waits for
   * that one instead, and gets its pane as `reused`. `run` must check for a pane before creating
   * one; the check and the registration here happen with no await between them.
   */
  const resumeOnce = (
    containerId: string,
    listed: AgentSession,
    run: () => Promise<ResumeOutcome>,
  ): Promise<ResumeOutcome> =>
    resuming.once(resumedKey(containerId, listed), run);

  /**
   * A new terminal at the folder `listed` started in, running `command` (its resume), named
   * `title`; recorded as the session's pane.
   */
  const resumeInPane = async (
    session: EnvTerminals,
    listed: AgentSession,
    command: string,
    title: string,
  ): Promise<ResumeOutcome> => {
    const containerId = session.record.id;
    let created: { pane_id: string };
    try {
      created = await startTerminal(session, {
        cwd: listed.cwd,
        line: `exec ${command}`,
        title,
      });
    } catch (e) {
      return { ok: false, code: hcErrorCode(e), error: e };
    }
    resumedPanes.set(resumedKey(containerId, listed), {
      containerId,
      paneId: created.pane_id,
      at: Date.now(),
    });
    syncPaneSessions(containerId);
    return { ok: true, pane: created, reused: false };
  };

  /**
   * The terminal a listed session runs in: the one this server resumed it in (also while
   * herdr-core hasn't listed it yet, for {@link RESUMED_GRACE_MS}), else one a live agent process
   * has it open in (started by hand, or before this server); null when neither is in the
   * environment. Never a second process on the same session.
   */
  const sessionPane = async (
    session: EnvTerminals,
    listed: AgentSession,
  ): Promise<{ pane_id: string } | null> => {
    const containerId = session.record.id;
    const panes = snapshotPanes(session.snapshot);
    const resumed = resumedPanes.get(resumedKey(containerId, listed));
    if (
      resumed && resumed.containerId === containerId &&
      Date.now() - resumed.at < RESUMED_GRACE_MS
    ) {
      return { pane_id: resumed.paneId };
    }
    const live = listed.agent === 'claude'
      ? await runningPane(
        session.env,
        listed.session,
        (r) => session.addressOf(r),
      )
      : null;
    return reusablePinnedPane(resumed, containerId, panes) ??
      reusablePinnedPane(
        live === null ? undefined : { containerId, paneId: live },
        containerId,
        panes,
      );
  };

  /**
   * A question for an agent about a file of one of the container's project's repos (`ask_agent`),
   * answered with the agent's pane. An agent running in a pane (`pane_id`, or the pane a listed
   * session runs in, see {@link sessionPane}) is typed the text (`terminal.send`); otherwise the text is written to a file and the listed session is resumed on
   * it (at the folder it started in), or a new session of `agent` is started on it at the repo.
   */
  const askAgent = async (
    c: Client,
    session: EnvTerminals,
    msg: Extract<ClientMessage, { type: 'ask_agent' }>,
  ) => {
    const containerId = session.record.id;
    const projects = projectsMessage().projects;
    if (!isProjectRepo(projects, session.record.localFolder, msg.root)) {
      fail(c, msg.id, 'bad_request', 'unknown repo');
      return;
    }
    const listed = msg.session === undefined
      ? undefined
      : await listedSession(session, msg.agent!, msg.session);
    if (msg.session !== undefined && !listed) {
      fail(c, msg.id, 'not_found', 'no such session');
      return;
    }
    if (!(await readySession(c, session, msg.id))) return;
    /** Prompts the agent in `pane` with the question, and answers with it. */
    const prompt = async (pane: { pane_id: string }) => {
      try {
        await session.send(pane.pane_id, msg.text);
        await session.send(pane.pane_id, '\r');
      } catch (e) {
        fail(c, msg.id, hcErrorCode(e), e);
        return;
      }
      reply(c, { id: msg.id, ok: true, result: { ...pane, reused: true } });
    };
    if (msg.pane_id !== undefined) {
      const pane = session.pane(msg.pane_id);
      if (!pane || pane.state !== 'live') {
        fail(c, msg.id, 'not_found', 'that terminal is gone');
        return;
      }
      if (pane.agent === '') {
        fail(c, msg.id, 'bad_request', 'no agent runs in that terminal');
        return;
      }
      await prompt({ pane_id: pane.pane_id });
      return;
    }
    const agent = listed?.agent ?? msg.agent!;
    const cwd = listed ? listed.cwd : await repoContainerPath(
      c,
      session,
      { id: msg.id, root: msg.root, path: '' },
      'dir',
    );
    if (cwd === null) return;
    /** Writes the question to a file; its id, or null when that failed (and was answered). */
    const writeAsk = async (): Promise<string | null> => {
      const askId = crypto.randomUUID();
      try {
        await session.env.files.write(
          TASK_FILE_DIR,
          taskFilePath(askId),
          `${msg.text}\n`,
        );
      } catch (e) {
        fail(c, msg.id, e instanceof FilesError ? e.code : 'write_failed', e);
        return null;
      }
      return askId;
    };
    const notInstalled = (): ResumeOutcome => ({
      ok: false,
      code: 'not_installed',
      error: `${AGENT_COMMANDS[agent]} isn't installed ${placeOf(session)}`,
    });
    if (listed) {
      // Resumed on the question here, or prompted in the pane a resume made meanwhile.
      let asked = null as 'here' | 'failed' | null;
      const outcome = await resumeOnce(containerId, listed, async () => {
        const running = await sessionPane(session, listed);
        if (running !== null) return { ok: true, pane: running, reused: true };
        if (!(await session.installed(AGENT_COMMANDS[agent]))) {
          return notInstalled();
        }
        const askId = await writeAsk();
        if (askId === null) {
          asked = 'failed';
          return { ok: false, code: 'write_failed', error: 'answered' };
        }
        asked = 'here';
        return await resumeInPane(
          session,
          listed,
          resumeAskCommand(agent, listed.session, askId),
          listed.title,
        );
      });
      if (asked === 'failed') return;
      if (!outcome.ok) {
        fail(c, msg.id, outcome.code, outcome.error);
        return;
      }
      if (asked === 'here') {
        reply(c, {
          id: msg.id,
          ok: true,
          result: { ...outcome.pane, reused: false },
        });
      } else await prompt(outcome.pane);
      return;
    }
    if (!(await session.installed(AGENT_COMMANDS[agent]))) {
      const o = notInstalled();
      if (!o.ok) fail(c, msg.id, o.code, o.error);
      return;
    }
    const askId = await writeAsk();
    if (askId === null) return;
    const title = taskTitle(msg.text);
    const command = startAskCommand(
      agent,
      crypto.randomUUID(),
      askId,
      title,
    );
    let created: { pane_id: string };
    try {
      created = await startTerminal(session, {
        cwd,
        line: `exec ${command}`,
        title,
      });
    } catch (e) {
      fail(c, msg.id, hcErrorCode(e), e);
      return;
    }
    reply(c, { id: msg.id, ok: true, result: { ...created, reused: false } });
  };

  /** A repo's pull request (`pr_files` … `pr_pending_discard`, see `pr_review.ts`). */
  const handlePr = async (
    c: Client,
    msg: Extract<ClientMessage, { type: PrMessage['type'] }>,
  ) => {
    const { id, ...rest } = msg;
    if (!isListedProject(msg.localFolder)) {
      reject(c, { id, code: 'bad_request', message: 'unknown project' });
      return;
    }
    let answer;
    try {
      answer = await prReview.handle(rest as PrMessage);
    } catch (e) {
      fail(c, id, 'pr_failed', e);
      return;
    }
    if (answer.ok) reply(c, { id, ok: true, result: answer.result });
    else fail(c, id, answer.code, answer.message);
  };

  /**
   * Starts, stops or removes a project's container (or starts or stops a project on this
   * machine), its start's output lines broadcast as `project_output`: the page's
   * `start_project` / `stop_project` / `down_project`, and devc-desktop's confirmed
   * `POST /desktop/project`. Throws a {@link ProjectActionError} when it can't.
   */
  const projectAction = async (
    action: 'start' | 'stop' | 'down',
    folder: string,
    onLine?: (line: string) => void,
  ): Promise<Record<string, unknown>> => {
    if (action !== 'stop' && !isListedProject(folder)) {
      throw new ProjectActionError('bad_request', 'unknown project');
    }
    const { kind, source } = projectSource(folder);
    if (action === 'stop') {
      try {
        return {
          stopped: source === null ? false : await source.stopProject(folder),
        };
      } catch (e) {
        throw new ProjectActionError('stop_failed', errorText(e));
      }
    }
    if (action === 'down') {
      if (kind === 'host') {
        throw new ProjectActionError(
          'bad_request',
          'host projects have no container to remove',
        );
      }
      if (kind === 'sandbox') {
        // `devc-sbx rm` asks, and lists unpushed work first: it stays in a terminal.
        throw new ProjectActionError(
          'bad_request',
          'a sandbox is removed in a terminal: devc-sbx rm NAME',
        );
      }
      try {
        return {
          removed: await containerSource?.downProject(folder) ?? false,
        };
      } catch (e) {
        throw new ProjectActionError('down_failed', errorText(e));
      } finally {
        await reloadProjects();
      }
    }
    if (startingProjects.has(folder)) {
      throw new ProjectActionError(
        'already_starting',
        `${folder} is already starting`,
      );
    }
    if (source === null) {
      const remote = parseRemoteFolder(folder);
      throw new ProjectActionError(
        'bad_request',
        remote === null
          ? 'this server cannot start it'
          : `${remote.host} is not in "sandboxHosts" in devc's config`,
      );
    }
    startingProjects.add(folder);
    beginOutput(folder);
    broadcastProjects();
    try {
      await source.startProject(
        folder,
        (line) => {
          outputLine(folder, line);
          onLine?.(line);
        },
      );
      return {};
    } catch (e) {
      throw new ProjectActionError('start_failed', errorText(e));
    } finally {
      startingProjects.delete(folder);
      startOutput.delete(folder);
      await reloadProjects();
    }
  };

  /**
   * The container starts still running in Herdr session `devcd` from before this server
   * (`host_starts.ts`): each shown as starting, its output broadcast as `project_output` from the
   * top, until it ends; a failed one's error is its last line.
   */
  const resumeStarts = async () => {
    const source = containerSource;
    if (source === null) return;
    for (const folder of await source.runningStarts()) {
      if (startingProjects.has(folder)) continue;
      startingProjects.add(folder);
      beginOutput(folder);
      broadcastProjects();
      const onLine = (line: string) => outputLine(folder, line);
      void source.resumeStart(folder, onLine)
        .catch((e) => onLine(errorText(e)))
        .finally(async () => {
          startingProjects.delete(folder);
          startOutput.delete(folder);
          await reloadProjects();
        });
    }
  };

  /**
   * The page asking devc-desktop to push a repo, start, stop or remove a project's container, or
   * open a host terminal in a repo (`request_push`, `request_project`, `request_terminal`).
   * Nothing runs here: the request waits for the app's `GET /desktop/requests`, the app works it
   * out itself and the user confirms it in its HOST drawer. A terminal is asked for under
   * `--live-yolo` too: it starts nothing in a container, and the app checks the folder itself. Answered at once, `asked devc-desktop…` or why not (no `--desktop-channel`, a folder
   * that isn't the project's, the queue's limits).
   */
  const askDesktop = (c: Client, msg: DesktopAsk) => {
    const asked = desktopAsk(msg, projectsMessage().projects, {
      channel: desktopToken !== null,
      desktopProjects,
    });
    if (!asked.ok) {
      fail(c, msg.id, asked.code, asked.problem);
      return;
    }
    const added = desktopRequests.add(
      asked.kind,
      msg.localFolder,
      asked.folder,
    );
    if (added.ok) {
      reply(c, { id: msg.id, ok: true, result: { message: ASKED } });
    } else fail(c, msg.id, 'not_allowed', added.problem);
  };

  /** The messages about projects, which name a folder rather than a running container. */
  const handleProject = async (
    c: Client,
    msg: Exclude<
      Extract<ClientMessage, { localFolder: string }>,
      { type: 'list_dir' | 'find_files' | 'read_file' | 'preview_file' }
    >,
  ) => {
    const folder = msg.localFolder;
    const refusal = projectRefusal(msg, c.role, {
      startsAllowed: projectStarts,
      desktopProjects,
    });
    if (refusal !== null) {
      fail(c, msg.id, 'not_allowed', refusal);
      return;
    }
    switch (msg.type) {
      case 'start_project':
      case 'stop_project':
      case 'down_project': {
        const action = msg.type === 'start_project'
          ? 'start'
          : msg.type === 'stop_project'
          ? 'stop'
          : 'down';
        try {
          const result = await projectAction(action, folder);
          reply(c, { id: msg.id, ok: true, result });
        } catch (e) {
          fail(
            c,
            msg.id,
            e instanceof ProjectActionError ? e.code : `${action}_failed`,
            e,
          );
        }
        return;
      }
      case 'set_project_environment': {
        if (!isListedProject(folder)) {
          reject(c, {
            id: msg.id,
            code: 'bad_request',
            message: 'unknown project',
          });
          return;
        }
        if (containerFolders().has(folder)) {
          fail(
            c,
            msg.id,
            'has_container',
            `${folder} has a container; remove it first`,
          );
          return;
        }
        if (!available.includes(msg.environment)) {
          reject(c, {
            id: msg.id,
            code: 'bad_request',
            message: `this server cannot run projects in ${msg.environment}`,
          });
          return;
        }
        try {
          projectEntries = await updateProjects((list) =>
            setEnvironment(list, folder, msg.environment)
          );
          broadcastProjects();
          void hostSource?.refresh().catch(() => {});
          reply(c, { id: msg.id, ok: true, result: {} });
        } catch (e) {
          fail(c, msg.id, 'projects_error', e);
        }
        return;
      }
      case 'add_project': {
        let isDir = false;
        try {
          isDir = (await Deno.stat(folder)).isDirectory;
        } catch { /* missing: not a directory */ }
        if (!isDir) {
          reject(c, {
            id: msg.id,
            code: 'bad_request',
            message: `${folder} is not a directory`,
          });
          return;
        }
        if (
          msg.environment !== undefined && !available.includes(msg.environment)
        ) {
          reject(c, {
            id: msg.id,
            code: 'bad_request',
            message: `this server cannot run projects in ${msg.environment}`,
          });
          return;
        }
        try {
          projectEntries = await updateProjects((list) =>
            addProject(list, folder, msg.environment)
          );
          broadcastProjects();
          void hostSource?.refresh().catch(() => {});
          reply(c, { id: msg.id, ok: true, result: {} });
        } catch (e) {
          fail(c, msg.id, 'projects_error', e);
        }
        return;
      }
      case 'remove_project':
        // A container would keep listing it, and a running session would lose its row.
        if (containerFolders().has(folder)) {
          fail(
            c,
            msg.id,
            'has_container',
            `${folder} has a container; remove it first`,
          );
          return;
        }
        if (
          [...sessions.values()].some((s) => s.record.localFolder === folder)
        ) {
          fail(c, msg.id, 'running', `${folder} is running; stop it first`);
          return;
        }
        try {
          projectEntries = await updateProjects((list) =>
            removeProject(list, folder)
          );
          broadcastProjects();
          void hostSource?.refresh().catch(() => {});
          reply(c, { id: msg.id, ok: true, result: {} });
        } catch (e) {
          fail(c, msg.id, 'projects_error', e);
        }
        return;
    }
  };

  const handle = async (c: Client, msg: ClientMessage) => {
    switch (msg.type) {
      case 'view_join':
        deliver(views.join(c, msg.view, msg.role, msg.main));
        return;
      case 'view_focus':
        deliver(views.focus(c, msg.view));
        return;
      case 'view_state':
        deliver(views.state(c, msg.view, msg.state));
        return;
      case 'view_intent':
        deliver(views.viewIntent(c, msg.view, msg.name, msg.args));
        return;
      case 'sidebar_intent':
        deliver(views.sidebarIntent(c, msg.view, msg.name, msg.args));
        return;
      case 'containers_intent':
        deliver(views.containersIntent(c, msg.view, msg.name, msg.args));
        return;
      case 'inuse_intent':
        deliver(views.inUseIntent(c, msg.view, msg.name, msg.args));
        return;
    }
    if (msg.type === 'watch_this_machine') {
      watchThisMachine(c);
      return;
    }
    if (msg.type === 'active_pane') {
      activePane = 'container' in msg
        ? { container: msg.container, pane_id: msg.pane_id }
        : null;
      const folder = 'container' in msg
        ? sessions.get(msg.container)?.record.localFolder
        : undefined;
      activity.focus(c.activityId, {
        active: 'container' in msg && folder
          ? { container: folder, pane: msg.pane_id }
          : null,
      });
      return;
    }
    if (msg.type === 'visible_repos') {
      c.visibleRepos = { all: msg.all, folders: new Set(msg.folders) };
      updateVisible();
      return;
    }
    if (msg.type === 'watch_files') {
      // Only files `read_file` would read: in a listed project's repo.
      const projects = projectsMessage().projects;
      await fileWatch.set(
        c,
        msg.files.filter((f) =>
          isListedProject(f.localFolder) &&
          isProjectRepo(projects, f.localFolder, f.root)
        ),
      );
      return;
    }
    if (msg.type === 'page_state') {
      activity.focus(c.activityId, {
        visible: msg.visible,
        focused: msg.focused,
      });
      return;
    }
    if (msg.type === 'client_ready') {
      await liveStatic?.clientReady(msg.generation);
      return;
    }
    if (msg.type === 'retry_sandbox_host') {
      remoteSources.find((s) => s.host === msg.host)?.retryHost();
      return;
    }
    if (msg.type === 'refresh_containers') {
      try {
        // Another machine is asked again on its own: one that is slow or away holds up nothing.
        for (const s of remoteSources) s.retryHost();
        await Promise.all(
          sources().filter((s) =>
            !(s instanceof SandboxSource) || s.host === null
          ).map((s) => s.refresh()),
        );
        await reloadProjects();
        await refreshRepos();
        reply(c, { id: msg.id, ok: true, result: {} });
      } catch (e) {
        fail(c, msg.id, 'refresh_failed', e);
      }
      return;
    }
    if (
      msg.type === 'list_dir' || msg.type === 'find_files' ||
      msg.type === 'list_host_dir' || msg.type === 'read_file' ||
      msg.type === 'preview_file'
    ) {
      await handleListing(c, msg);
      return;
    }
    if (
      msg.type === 'request_push' || msg.type === 'request_project' ||
      msg.type === 'request_terminal'
    ) {
      askDesktop(c, msg);
      return;
    }
    if (msg.type === 'git_history') {
      await gitHistoryFor(c, msg);
      return;
    }
    if (
      msg.type === 'commit_files' || msg.type === 'commit_diff' ||
      msg.type === 'commit_file_at'
    ) {
      await gitCommitFor(c, msg);
      return;
    }
    if (
      msg.type === 'uncommitted_files' || msg.type === 'uncommitted_diff' ||
      msg.type === 'uncommitted_file_at'
    ) {
      await gitUncommittedFor(c, msg);
      return;
    }
    if (
      msg.type === 'stage_files' || msg.type === 'unstage_files' ||
      msg.type === 'commit_staged'
    ) {
      await gitStageFor(c, msg);
      return;
    }
    if (msg.type === 'fetch_repo') {
      await fetchRepoFor(c, msg);
      return;
    }
    if (msg.type === 'pull_repo') {
      await pullRepoFor(c, msg);
      return;
    }
    if (msg.type === 'reset_repo') {
      await resetRepoFor(c, msg);
      return;
    }
    if (msg.type === 'push_repo') {
      await pushRepoFor(c, msg);
      return;
    }
    if (msg.type === 'push_plan' || msg.type === 'push_user') {
      await userPushFor(c, msg);
      return;
    }
    if (msg.type === 'worktree_options') {
      await worktreeOptionsFor(c, msg);
      return;
    }
    if (msg.type === 'worktree_create') {
      await worktreeCreateFor(c, msg);
      return;
    }
    if (msg.type === 'worktree_remove') {
      await worktreeRemoveFor(c, msg);
      return;
    }
    if (
      msg.type === 'pin_file' || msg.type === 'unpin_file' ||
      msg.type === 'rename_pin' || msg.type === 'open_pinned'
    ) {
      await handleFilePin(c, msg);
      return;
    }
    if (msg.type === 'set_dashboard') {
      await setDashboard(c, msg);
      return;
    }
    if (msg.type === 'locate_host_file') {
      await locateHostFile(c, msg);
      return;
    }
    // Before the `localFolder` check: it names a project or a container.
    if (msg.type === 'open_in_code') {
      await openInCode(c, msg);
      return;
    }
    if (msg.type === 'reveal_path') {
      await revealPath(c, msg);
      return;
    }
    // Before the `localFolder` check: a routed task names a project too.
    if (
      msg.type === 'add_task' || msg.type === 'update_task' ||
      msg.type === 'delete_task' || msg.type === 'restore_task' ||
      msg.type === 'queue_tasks' || msg.type === 'unqueue_task' ||
      msg.type === 'send_task' || msg.type === 'open_sent'
    ) {
      await handleTask(c, msg);
      return;
    }
    // Before the `localFolder` check: these name a repo of a project, and need its container.
    if ((PR_MESSAGE_TYPES as readonly string[]).includes(msg.type)) {
      await handlePr(
        c,
        msg as Extract<ClientMessage, { type: PrMessage['type'] }>,
      );
      return;
    }
    // Language server messages that name a session, not a container.
    if (msg.type === 'lsp_send') {
      lsp.send(c, msg.session, msg.message);
      return;
    }
    if (msg.type === 'lsp_detach') {
      lsp.detach(c, msg.session);
      return;
    }
    if (msg.type === 'lsp_restart') {
      try {
        await lsp.restart(msg.session);
        reply(c, { id: msg.id, ok: true, result: {} });
      } catch (e) {
        fail(c, msg.id, e instanceof LspError ? e.code : 'start_failed', e);
      }
      return;
    }
    if ('localFolder' in msg) {
      await handleProject(c, msg);
      return;
    }
    const onThisMachine = msg.container === THIS_MACHINE_ID;
    const session = !onThisMachine
      ? sessions.get(msg.container)
      : c.thisMachine && THIS_MACHINE_MESSAGES.has(msg.type)
      ? thisMachine
      : null;
    const id = 'id' in msg ? msg.id : undefined;
    if (!session) {
      if (
        msg.type === 'create_file' || msg.type === 'rename_file' ||
        msg.type === 'delete_file' || msg.type === 'write_file' ||
        msg.type === 'ask_agent' || msg.type === 'attach_image' ||
        msg.type === 'orchestrator'
      ) {
        fail(c, msg.id, 'not_running', 'the container is not running');
        return;
      }
      if (
        msg.type === 'lsp_attach' || msg.type === 'lsp_settings_get' ||
        msg.type === 'lsp_settings_set'
      ) {
        fail(c, msg.id, 'not_connected', 'the container is not running');
        return;
      }
      reject(c, { id, code: 'bad_request', message: 'unknown container' });
      return;
    }
    switch (msg.type) {
      case 'retry':
        remoteSources.find((s) => s.host === session.env.sandboxHost)
          ?.retryHost();
        void session.retry();
        return;
      case 'open_tab':
        await openTab(c, session, msg);
        return;
      case 'locate_file':
        await locateFile(c, session, msg);
        return;
      case 'list_container_dir':
      case 'read_container_file':
      case 'preview_container_file':
        await containerFiles(c, session, msg);
        return;
      case 'list_sessions':
      case 'resume_session':
        await handleAgentSession(c, session, msg);
        return;
      case 'ask_agent':
        await askAgent(c, session, msg);
        return;
      case 'orchestrator':
        await handleOrchestrator(c, session, msg);
        return;
      case 'create_file':
        await createFile(c, session, msg);
        return;
      case 'write_file':
        await writeFile(c, session, msg);
        return;
      case 'attach_image':
        try {
          reply(c, {
            id: msg.id,
            ok: true,
            result: await attachImage(session.env, msg),
          });
        } catch (e) {
          fail(c, msg.id, e instanceof FilesError ? e.code : 'write_failed', e);
        }
        return;
      case 'lsp_attach':
      case 'lsp_settings_get':
      case 'lsp_settings_set':
        await handleLsp(c, session, msg);
        return;
      case 'rename_file':
      case 'delete_file':
        await changeFile(c, session, msg);
        return;
    }
    if (session.state !== 'connected') {
      reject(c, {
        id,
        code: 'bad_request',
        message: 'container not connected',
      });
      return;
    }
    switch (msg.type) {
      case 'open': {
        if (!session.has(msg.pane_id)) {
          reject(c, { id, code: 'bad_request', message: 'unknown pane' });
          return;
        }
        try {
          await streams.open(c, session, msg.pane_id, msg.cols, msg.rows);
          reply(c, { id: msg.id, ok: true, result: {} });
        } catch (e) {
          reply(c, {
            id: msg.id,
            ok: false,
            error: {
              code: 'open_failed',
              message: e instanceof Error ? e.message : String(e),
            },
          });
        }
        return;
      }
      case 'close':
        streams.close(c, msg.container, msg.pane_id);
        return;
      case 'input':
      case 'input_auto': {
        if (msg.type === 'input' && !onThisMachine) {
          activity.input(c.activityId, session.record.localFolder, msg.pane_id);
        }
        let bytes: Uint8Array;
        try {
          bytes = Uint8Array.fromBase64(msg.bytes);
        } catch {
          return;
        }
        streams.send(c, msg.container, msg.pane_id, { type: msg.type, bytes });
        return;
      }
      case 'resize':
        streams.send(c, msg.container, msg.pane_id, {
          type: 'resize',
          cols: msg.cols,
          rows: msg.rows,
        });
        return;
      case 'focus':
        streams.send(c, msg.container, msg.pane_id, {
          type: 'focus',
          focused: msg.focused,
        });
        return;
      case 'open_file':
        await openFile(c, session, msg);
        return;
      case 'new_shell':
        try {
          if (!(await readySession(c, session, msg.id))) return;
          const program = await agentProgram(c, session, msg);
          if (program === null) return;
          const cwd = msg.cwd ??
            (await session.env.home()) ?? '/';
          const result = await startTerminal(session, { cwd, ...program });
          reply(c, { id: msg.id, ok: true, result });
        } catch (e) {
          fail(c, msg.id, hcErrorCode(e), e);
        }
        return;
      case 'new_host_shell': {
        const host = remoteSources.find((s) =>
          s.host === session.env.sandboxHost
        )?.sshHost;
        const home = parseRemoteFolder(session.record.localFolder);
        if (!projectStarts || !host || home === null) {
          fail(
            c,
            msg.id,
            'forbidden',
            projectStarts
              ? 'it is not on another machine'
              : 'no host terminals under --live',
          );
          return;
        }
        try {
          const pane_id = await session.startOnHost(
            sshTerminalArgv(host.config, home.path),
            Deno.env.get('HOME') ?? '/',
          );
          reply(c, { id: msg.id, ok: true, result: { pane_id } });
        } catch (e) {
          fail(c, msg.id, hcErrorCode(e), e);
        }
        return;
      }
      case 'request':
        try {
          const result = await paneRequest(session, msg.method, msg.params);
          reply(c, { id: msg.id, ok: true, result });
        } catch (e) {
          fail(c, msg.id, hcErrorCode(e), e);
        }
        return;
    }
  };

  /**
   * A page's `request` (C8): `pane.rename {pane_id, label}` sets devc's title, `pane.close
   * {pane_id}` kills and removes the terminal. Only the environment's own panes.
   */
  const paneRequest = async (
    session: EnvTerminals,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const paneId = params.pane_id;
    if (!session.has(paneId)) {
      throw new HcError('not_found', 'that terminal is gone');
    }
    if (method === 'pane.rename') {
      const label = typeof params.label === 'string' ? params.label : '';
      const pane = await session.rename(paneId, label);
      return pane ? { pane } : {};
    }
    await session.close(paneId);
    return {};
  };

  const onSocket = (socket: WebSocket, role: WsRole) => {
    const client: Client = {
      socket,
      role,
      activityId: crypto.randomUUID(),
      send(text) {
        if (socket.readyState === WebSocket.OPEN) socket.send(text);
      },
    };
    socket.onopen = () => {
      clients.add(client);
      // The first client: the repos marked while none was connected are read now.
      if (clients.size === 1) changesWatch.clientConnected();
      updateVisible();
      client.send(JSON.stringify(helloMessage({
        role,
        generation: generation(),
        live: opts.live,
        projectStarts,
        desktopProjects,
        desktopChannel: desktopToken !== null,
        hostOs: Deno.build.os,
      })));
      client.send(JSON.stringify(containersMessage()));
      client.send(JSON.stringify(projectsMessage()));
      for (const [localFolder, lines] of startOutput) {
        client.send(JSON.stringify({
          type: 'project_output',
          localFolder,
          lines,
          replace: true,
        }));
      }
      client.send(JSON.stringify(pinnedFilesMessage(filePins)));
      if (projectStarts) {
        client.send(JSON.stringify(hostTilesMessage(hostTiles)));
      }
      client.send(JSON.stringify(dashboardMessage(dashboard)));
      client.send(JSON.stringify(tasksMessage(taskState)));
      client.send(JSON.stringify(jiraMessage()));
      if (bridgeStatus !== null) {
        client.send(JSON.stringify(bridgeStatusMessage(bridgeStatus)));
      }
      client.send(JSON.stringify(keepawakeMessage(keepawakeState)));
      if (usageSources !== null) {
        client.send(JSON.stringify(usageMessage(usageSources)));
      }
      for (const s of sessions.values()) {
        if (s.state === 'connected' && s.snapshot !== null) {
          client.send(JSON.stringify({
            type: 'snapshot',
            container: s.record.id,
            snapshot: s.snapshot,
          }));
          const paneSessions = paneSessionsMessage(s.record.id);
          if (paneSessions !== null) {
            client.send(JSON.stringify(paneSessions));
          }
        }
      }
    };
    socket.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      const parsed = parseClientMessage(ev.data);
      if (!parsed.ok) {
        reject(client, parsed.rejection);
        return;
      }
      handle(client, parsed.msg).catch((e) => {
        console.error(`devc web: ${e instanceof Error ? e.message : e}`);
        // Another machine went away while it was asked: the page is told, not left waiting.
        if (e instanceof HostUnreachable && 'id' in parsed.msg) {
          fail(client, String(parsed.msg.id), 'unreachable', e);
        }
      });
    };
    socket.onclose = () => {
      clients.delete(client);
      updateVisible();
      fileWatch.drop(client);
      deliver(views.leave(client));
      streams.closeAll(client);
      lsp.detachAll(client);
      activity.clientGone(client.activityId);
    };
    socket.onerror = () => {};
  };

  const serveActiveFolder = async () => {
    const active = activePane;
    const session = active ? sessions.get(active.container) : undefined;
    const answer = activeFolder(
      active,
      session
        ? {
          snapshot: session.snapshot,
          mounts: await mountsOf(session.record.id),
          localFolder: session.record.localFolder,
        }
        : null,
    );
    return new Response(JSON.stringify(answer), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  };

  const desktopJson = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });

  /**
   * devc-desktop's routes, past {@link authorize}: `GET /desktop/active-folder` (the page
   * token), and with the desktop token `GET /desktop/requests?after=<seq>&kinds=<a,b>` (a long
   * poll; `kinds` the request kinds the app understands, push, start, stop and down without it),
   * `POST /desktop/requests/<id>/dismiss` and `POST /desktop/project`.
   */
  const serveDesktop = async (req: Request, url: URL): Promise<Response> => {
    const path = url.pathname.slice(DESKTOP_PREFIX.length);
    const method = (m: string) =>
      req.method === m
        ? null
        : new Response('method not allowed', { status: 405 });
    if (path === 'active-folder') return method('GET') ?? serveActiveFolder();
    if (path === 'requests') {
      const after = Number(url.searchParams.get('after') ?? '-1');
      return method('GET') ?? desktopJson(
        await desktopRequests.wait(
          Number.isSafeInteger(after) ? after : -1,
          LONG_POLL_MS,
          req.signal,
          requestKinds(url.searchParams.get('kinds')),
        ),
      );
    }
    const dismiss = /^requests\/([0-9a-f]{1,64})\/dismiss$/.exec(path);
    if (dismiss) {
      const refused = method('POST');
      if (refused) return refused;
      desktopRequests.dismiss(dismiss[1]);
      return new Response(null, { status: 204 });
    }
    if (path === 'project') return method('POST') ?? desktopProject(req);
    if (path === 'host-tiles') return method('POST') ?? desktopHostTiles(req);
    return new Response('not found', { status: 404 });
  };

  /**
   * `POST /desktop/host-tiles {tiles}`: what each host tile's tab shows (`host_tiles.ts`), all of
   * them at once, replacing the last. 409 while the page is not devc's built-in copy
   * (`projectStarts` off: `--live`, and the app sends none under `--live-yolo`), 400 for a body
   * that isn't one, else 204; the pages hear of a change at once.
   */
  const desktopHostTiles = async (req: Request): Promise<Response> => {
    if (!projectStarts) {
      return desktopJson(
        {
          problem: 'host tiles show no details while devc web runs with --live',
        },
        409,
      );
    }
    const tiles = parseHostTiles(await req.text().catch(() => ''));
    if (tiles === null) return desktopJson({ problem: 'bad request' }, 400);
    if (JSON.stringify(tiles) !== JSON.stringify(hostTiles)) {
      hostTiles = tiles;
      broadcast(hostTilesMessage(hostTiles));
    }
    return new Response(null, { status: 204 });
  };

  /**
   * `POST /desktop/project {action, localFolder}`: a start, stop or removal devc-desktop's user
   * confirmed. Unlike the page's `start_project` it ignores `--live` (the page can't reach this
   * route), but never runs under `--live-yolo` (409), whose server code a container may have
   * written. Projects on this machine stay off under `--live`: no host source exists there.
   * Answers NDJSON: `{line}` for each line of a start's output, then `{done, ok, problem?}`.
   */
  const desktopProject = async (req: Request): Promise<Response> => {
    const body = parseDesktopProject(
      desktopProjects ? await req.text().catch(() => '') : '',
    );
    const refused = desktopProjectRefusal(
      desktopProjects,
      body,
      body !== null && isListedProject(body.localFolder),
    );
    if (refused !== null || body === null) {
      return desktopJson(
        { problem: refused?.problem ?? 'bad request' },
        refused?.status ?? 400,
      );
    }
    const encoder = new TextEncoder();
    let open = true;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (o: unknown) => {
          if (open) {
            controller.enqueue(encoder.encode(`${JSON.stringify(o)}\n`));
          }
        };
        void projectAction(
          body.action,
          body.localFolder,
          (line) => write({ line }),
        ).then(
          () => write({ done: true, ok: true }),
          (e) => write({ done: true, ok: false, problem: errorText(e) }),
        ).finally(() => {
          if (open) controller.close();
          open = false;
        });
      },
      // The app went away: the action carries on, as a page's start does.
      cancel() {
        open = false;
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  };

  /** Answers a request, by the rules of the listener it came in on. */
  const answer = (
    req: Request,
    onLan: boolean,
  ): Response | Promise<Response> => {
    const access = onLan ? lan : remote;
    const url = new URL(req.url);
    const refused = onLan ? authorizeLan(req.headers, url, lan!) : authorize(
      req.headers,
      url,
      opts.port,
      token,
      desktopToken,
      remote,
    );
    if (refused !== null) {
      return new Response(refused === 401 ? 'unauthorized' : 'forbidden', {
        status: refused,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    if (url.pathname === '/ws') {
      if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('expected a WebSocket upgrade', { status: 400 });
      }
      const { socket, response } = Deno.upgradeWebSocket(req);
      onSocket(socket, wsRole(url));
      return response;
    }
    if (url.pathname.startsWith(DESKTOP_PREFIX)) {
      return serveDesktop(req, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405 });
    }
    if (url.pathname.startsWith('/preview/')) {
      return previewList.serve(url.pathname, req.method === 'HEAD');
    }
    const opened = openLink(url.pathname);
    if (opened !== null) return opened;
    if (!liveStatic) {
      return routeStatic(
        url.pathname,
        opts.port,
        staticRoot,
        staticRoot,
        access,
      );
    }
    const snapshotDir = lastGoodDir();
    return snapshotGeneration(snapshotDir).then((snap) =>
      routeStatic(
        url.pathname,
        opts.port,
        staticRoot,
        snap === null ? null : toFileUrl(`${snapshotDir}/`),
        access,
      )
    );
  };

  let server: Deno.HttpServer;
  try {
    server = Deno.serve({
      hostname: '127.0.0.1',
      port: opts.port,
      onListen: () => {},
    }, (req) => answer(req, false));
  } catch (e) {
    if (e instanceof Deno.errors.AddrInUse) {
      throw new WebStartError(`port ${opts.port} is already in use`);
    }
    throw new WebStartError(
      `cannot listen on 127.0.0.1:${opts.port}: ${
        e instanceof Error ? e.message : e
      }`,
    );
  }

  const lanServer = lan === null
    ? null
    : listenLan(webLanFromConfig(config)!, opts.port, (req) =>
      answer(req, true));

  for (const source of sources()) source.start(sourceHooks(source));
  void resumeStarts().catch((e) =>
    console.error(`devc web: following running starts: ${errorText(e)}`)
  );
  liveStatic?.watch();
  gitWatch.start();
  changesWatch.start();
  // Host-wide work, done by one server at a time (`leader.ts`): the task queues, and the activity
  // log's container events and rollups — a start, every past day's rollup it lacks, then today's
  // every few minutes. A day that ends while it leads is rolled up complete on the next tick.
  const logActivityError = (e: unknown) =>
    console.error(
      `devc web: activity rollup: ${e instanceof Error ? e.message : e}`,
    );
  let rollupDayNow = localDate(new Date());
  let rollupTimer: ReturnType<typeof setInterval> | undefined;
  const leader = lead(() => {
    // Won while stopping: the lock is released at the end of the stop, with nothing started.
    if (stopping) return;
    activity.lead();
    rollupDayNow = localDate(new Date());
    void activity.flush()
      .then(() => catchUpRollups(rollupDayNow))
      .catch(logActivityError);
    rollupTimer = setInterval(() => {
      const now = new Date();
      const today = localDate(now);
      const ended = today !== rollupDayNow ? rollupDayNow : null;
      rollupDayNow = today;
      void activity.flush().then(async () => {
        if (ended) await writeDayRollup(ended, { complete: true });
        await writeDayRollup(today, { complete: false, until: now });
      }).catch(logActivityError);
    }, ROLLUP_EVERY_MS);
    runsQueues = true;
    schedulePump();
    // The state is written on every change while leading; this first write replaces whatever a
    // leader that died left behind.
    keepawake.setLeading(true);
    void writeKeepawake(keepawake.state());
    // Containers discovered before the lock was won skipped C4 (only the leader adds machines),
    // and a later listing never adds a missing one: look at each again now.
    for (const session of sessions.values()) void session.run('discovered');
  }, {
    onError: (e) =>
      console.error(
        `devc web: leader lock: ${
          e instanceof Error ? e.message : e
        }; running the task queues and activity log anyway`,
      ),
  });
  const projectsWatch = watchConfigFile(
    PROJECTS_PATH,
    () => void reloadProjects(),
  );
  // Another devc web (the desktop window's, a browser's) pinning or unpinning a file.
  const pinnedFilesWatch = watchConfigFile(
    PINNED_FILES_PATH,
    () => void reloadPinnedFiles(),
  );
  // Another devc web (or the user, by hand) changing the dashboard.
  const dashboardWatch = watchConfigFile(
    DASHBOARD_PATH,
    () => void reloadDashboard(),
  );
  // Another devc web adding, sending or deleting a task.
  const tasksWatch = watchConfigFile(TASKS_PATH, () => void reloadTasks());
  // The orchestrators' shared routing notes, copied into each container that has one.
  const routingWatch = watchConfigFile(ROUTING_HOST_PATH, () => {
    for (const id of sessions.keys()) {
      void refreshOrchestrator(id, [ROUTING_FILE]);
    }
  });
  // An edit to the global config's `"jira"`.
  const globalConfigWatch = watchConfigFile(GLOBAL_CONFIG_PATHS, async () => {
    await readJira();
    broadcast(jiraMessage());
  });
  const bridgeWatch = watchBridgeStatus(
    bridgeStatePaths(Deno.env, Deno.env.get('HOME') ?? '.'),
    (s) => {
      bridgeStatus = s;
      broadcast(bridgeStatusMessage(s));
    },
  );
  // The leader's keep-awake state, whichever server leads.
  const keepawakeWatch = watchConfigFile(
    KEEPAWAKE_PATH,
    () => void reloadKeepawake(),
  );
  void reloadKeepawake();
  usageWatch = watchUsage(
    usageFiles(Deno.env, Deno.env.get('HOME') ?? '.'),
    (sources) => {
      usageSources = sources;
      broadcast(usageMessage(sources));
    },
    {
      remotes: remoteSources.map((source) => async () => {
        const host = source.sshHost;
        return host !== null && source.status?.state === 'connected'
          ? await readHostUsage(host)
          : null;
      }),
    },
  );

  let stopping: Promise<void> | null = null;
  const stop = () => {
    stopping ??= (async () => {
      for (const source of sources()) source.stop();
      desktopRequests.close();
      liveStatic?.stop();
      gitWatch.stop();
      changesWatch.stop();
      fileWatch.stop();
      projectsWatch.stop();
      pinnedFilesWatch.stop();
      dashboardWatch.stop();
      tasksWatch.stop();
      routingWatch.stop();
      globalConfigWatch.stop();
      bridgeWatch.stop();
      keepawakeWatch.stop();
      usageWatch?.stop();
      runsQueues = false;
      clearInterval(rollupTimer);
      for (const c of clients) {
        try {
          c.socket.close();
        } catch { /* already closing */ }
        activity.clientGone(c.activityId);
      }
      activity.server('stop');
      await activity.flush();
      // Release `caffeinate`; the file says off before another server can lead.
      keepawake.stop();
      if (leader.leading()) {
        await writeDayRollup(localDate(new Date()), { complete: false })
          .catch(logActivityError);
        await writeKeepawake(keepawake.state());
      }
      // Only now: a server taking over writes its start after this one's stop.
      leader.stop();
      lspConfig.stop();
      streams.releaseAll();
      await lsp.shutdown();
      for (const id of sessions.keys()) dropPaneSessions(id);
      for (const s of sessions.values()) s.dispose();
      thisMachine?.dispose();
      hub.closeAll();
      await Promise.all(liveProcs().map((p) => closeGracefully(p, 1000)));
      await Promise.all([
        server.shutdown().catch(() => {}),
        lanServer?.stop(),
      ]);
    })();
    return stopping;
  };

  return { stop, finished: server.finished, remote, lan };
}

/** How often at most a container is probed for its live Claude sessions (`pane_sessions`). */
const PROBE_INTERVAL_MS = 5000;
/** How long a Claude pane a probe didn't find is left before it is probed for again. */
const PROBE_RETRY_MS = 60_000;
/** How long a pane a session was just resumed in counts as its before Herdr lists it. */
const RESUMED_GRACE_MS = 10_000;

/** How long a watched config file must be quiet before a change to it is re-read. */
const CONFIG_DEBOUNCE_MS = 200;
/** How long `open_tab` waits for a `connecting` container: about a session start's wait. */
const OPEN_TAB_WAIT_MS = 15_000;

/**
 * Whether a watch event on `eventPaths` concerns one of the files `names` (basenames). A watch of
 * the global config passes both `config.jsonc` and `config.json`: creating or deleting
 * `config.jsonc` switches which one is read.
 */
export function configEventMatches(
  eventPaths: readonly string[],
  names: readonly string[],
): boolean {
  return eventPaths.some((p) => names.includes(basename(p)));
}

/**
 * Calls `onChange` (debounced) whenever a file of devc's config dir changes: the projects file (a
 * start in some terminal records its project there) or the pinned files (another devc web pinned
 * one). `path` may list several files of one directory — a global-config watch must pass
 * `GLOBAL_CONFIG_PATHS` (both `config.jsonc` and `config.json`) — and a change to any counts.
 * Watches the directory, since the file is replaced by a rename and may not exist yet. Never
 * throws: without a watch, the list just refreshes on the page's own changes.
 */
function watchConfigFile(
  path: string | readonly string[],
  onChange: () => void,
): { stop(): void } {
  const paths = typeof path === 'string' ? [path] : path;
  const dir = dirname(paths[0]);
  const names = paths.map((p) => basename(p));
  let watcher: Deno.FsWatcher | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  (async () => {
    try {
      await Deno.mkdir(dir, { recursive: true });
      watcher = Deno.watchFs(dir, { recursive: false });
      for await (const ev of watcher) {
        if (!configEventMatches(ev.paths, names)) continue;
        clearTimeout(timer);
        timer = setTimeout(onChange, CONFIG_DEBOUNCE_MS);
      }
    } catch { /* no watch: see above */ }
  })();
  return {
    stop() {
      clearTimeout(timer);
      try {
        watcher?.close();
      } catch { /* already closed */ }
    },
  };
}

/** How long a stop may take before the process exits anyway: a hung child must not hold the
 * exit hostage. */
export const STOP_CAP_MS = 6000;

/** Runs `handle.stop()`, giving up after {@link STOP_CAP_MS}. */
export async function stopCapped(handle: WebHandle): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    handle.stop(),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_CAP_MS);
    }),
  ]);
  clearTimeout(timer);
}
