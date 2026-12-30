import {
  attachToContainer,
  connectionFor,
  type ContainerMount,
  downContainer,
  execInContainer,
  getContainerMounts,
  getContainerStatus,
  rebuildContainer,
  resolveLocalFolder,
  sessionNameForWorkspaceFolder,
  startContainer,
  stopContainer,
} from './container.ts';
import { describeBindMounts, resolveAttachCwd } from './attach.ts';
import {
  BRIDGE_ALLOW_FLAG,
  BRIDGE_DEFAULT_ALLOW_KEY,
  BRIDGE_GIT_PUSH_FLAG,
  BRIDGE_REPO_ALLOW_KEY,
  BRIDGE_REPO_FLAG,
  checkBareBridgeRepos,
  herdrLaunchArgs,
  isBridgeAllowArg,
  isBridgeRepoArg,
  parseAttachArgs,
  parseBridgeDefaultAllow,
  parseBridgeRepoAllow,
  parseBuildArgs,
  parseConfigArgs,
  parseUpArgs,
  parseWebArgs,
} from './args.ts';
import {
  bridgeStatusLines,
  type PolicyMode,
  pruneBridgeFiles,
  resolveRepoAllow,
} from './bridge.ts';
import type { BridgeCapability } from '@devc-tools/core/bridge.ts';
import {
  DEVCONTAINER_SUBCOMMAND,
  runEmbeddedDevcontainerCli,
} from '../devcontainer-selfexec/devcontainer_selfexec.ts';
import {
  HERDR_SIDECAR_SUBCOMMAND,
  type HerdrAttachSpec,
  herdrMode,
  runHerdrSidecarBody,
} from './herdr.ts';
import {
  ensureMergedConfig,
  type MergedConfig,
} from '@devc-tools/core/merged_config.ts';
import {
  findRepoOverlay,
  gitProtectState,
  type RepoOverlay,
  unprotectedRowStatus,
} from '@devc-tools/core/overlay.ts';
import {
  bridgeDefaultAllowFromConfig,
  bridgeRepoAllowFromConfig,
  displayPath,
  GLOBAL_CONFIG_PATH,
  loadGlobalConfig,
  webSourceFromConfig,
} from '@devc-tools/core/config.ts';
import { initProject } from '@devc-tools/core/init.ts';
import { workspaceMirrorStatusLine } from '@devc-tools/core/workspace_mirror.ts';
import {
  globalConfigExists,
  type RepoScope,
  runGlobalConfigWizard,
  runProjectConfigWizard,
} from './tui/config_flow.ts';
import { COMMAND_HELP, COMMANDS, helpRequested, topLevelHelp } from './help.ts';
import { versionLine } from './version_info.ts';
import {
  loadLanAccess,
  loadRemoteAccess,
  mintToken,
  startWeb,
  stopCapped,
  type WebHandle,
  WebStartError,
} from './web/server.ts';
import { resolve as resolvePath } from 'jsr:@std/path';
import { superviseWeb } from './web/supervisor.ts';
import {
  desktopLine,
  LEGACY_TOKEN_PATH,
  phoneUrl,
  readTokenLine,
  type RemoteAccess,
  tokenWellFormed,
} from './web/token.ts';
import { openBrowser, openPath } from './web/browser.ts';
import { parseTimeArgs, runTime } from './time.ts';
import { gitPush, parseGitArgs, pushPlan } from './git_push.ts';
import { runWebStartBody, WEB_START_SUBCOMMAND } from './web/host_starts.ts';
import { runSbxVia, SBX_VIA_SUBCOMMAND } from './sbx_via.ts';
import { defaultHcViaDeps, HC_VIA_SUBCOMMAND, runHcVia } from './hc_via.ts';
import { pruneHcState } from './hc_machines.ts';
import { listContainerFolders } from '@devc-tools/core/container.ts';
import { setLogger } from '@devc-tools/core/log.ts';

const subcommand = Deno.args[0];
const KNOWN_COMMANDS = new Set(COMMANDS.map((c) => c.name));

// devc re-execs itself with this hidden subcommand to run the embedded devcontainer CLI (see
// `devcontainer_cli.ts`). First thing dispatched, ahead of `--version` and `--help`: from here on
// the process belongs to the CLI, and its argv is the CLI's, not devc's. Never returns.
if (subcommand === DEVCONTAINER_SUBCOMMAND) {
  await runEmbeddedDevcontainerCli(Deno.args.slice(1));
}

// devc self-execs with this hidden subcommand for the Herdr sidecar's disposable child (see
// `herdr.ts`). Dispatched immediately after `__devcontainer`, ahead of `--version`/`--help`: from
// here on the process belongs to the sidecar body, not devc. Never returns.
if (subcommand === HERDR_SIDECAR_SUBCOMMAND) {
  await runHerdrSidecarBody();
}

// `devc web` self-execs with this hidden subcommand in a terminal of herdr-core session `devcd`, for a
// container start that outlives it (see `web/host_starts.ts`). Never returns.
if (subcommand === WEB_START_SUBCOMMAND) {
  await runWebStartBody(Deno.args.slice(1));
}

// herdr-core reaches a devc container's machine through this hidden relay (see `hc_via.ts`):
// its stdout is herdr-core's line to the container, so core's notices go to stderr. Never
// returns.
if (subcommand === HC_VIA_SUBCOMMAND) {
  setLogger((_level, message) => console.error(message));
  Deno.exit(
    await runHcVia(
      Deno.args.slice(1),
      defaultHcViaDeps((f, id) => connectionFor(f, id)),
    ),
  );
}

// The same for a devc-sbx sandbox on another machine, over ssh (see `sbx_via.ts`). Never returns.
if (subcommand === SBX_VIA_SUBCOMMAND) {
  setLogger((_level, message) => console.error(message));
  Deno.exit(await runSbxVia(Deno.args.slice(1)));
}

/**
 * `--bridge-allow` and `--bridge-repo` are honored by `up` and `build` only — see `bridge.ts` for
 * why the other start paths may refresh a grant but never make one. Refused rather than ignored
 * elsewhere, so `devc claude --bridge-allow gh-push` cannot look like it granted something. The
 * removed `--bridge-git-push` is refused with a pointer to its replacement.
 */
function refuseBridgeAllow(command: string, args: string[]): void {
  if (args.includes(BRIDGE_GIT_PUSH_FLAG)) {
    console.error(
      `devc: ${BRIDGE_GIT_PUSH_FLAG} was replaced by ${BRIDGE_ALLOW_FLAG} gh-push`,
    );
    Deno.exit(2);
  }
  for (
    const [flag, is] of [
      [BRIDGE_ALLOW_FLAG, isBridgeAllowArg],
      [BRIDGE_REPO_FLAG, isBridgeRepoArg],
    ] as const
  ) {
    if (!args.some(is)) continue;
    console.error(
      `devc: ${flag} is accepted by \`devc up\` and \`devc build\` only, not \`devc ${command}\``,
    );
    Deno.exit(2);
  }
}

/** Parse up/build args; an invalid `--bridge-allow` or `--bridge-repo` is a usage error (exit 2). */
function parseOrExit2<T>(parse: (args: string[]) => T, args: string[]): T {
  try {
    return parse(args);
  } catch (e) {
    console.error(`devc: ${e instanceof Error ? e.message : e}`);
    Deno.exit(2);
  }
}

/**
 * What `up` / `build` do with the devc-bridge policy: an explicit `--bridge-allow <list>` grants
 * it, `--bridge-allow none` revokes, and without the flag the defaults — `bridgeDefaultAllow` and
 * `bridgeRepoAllow` from the global config, and only from there, never a devc config layer — are
 * a default grant, carrying any `--bridge-repo`s; revoke when neither key is set. With the flag,
 * neither key is read. An invalid default is a usage error (exit 2), checked before anything
 * starts, and so is a bare `--bridge-repo` with neither key set; they are read only here, so they
 * never break another command.
 */
async function upPolicyMode(
  bridgeAllow: BridgeCapability[] | 'none' | null,
  bridgeRepos: string[],
): Promise<PolicyMode> {
  if (bridgeAllow === 'none') return 'revoke';
  if (bridgeAllow !== null) return { grant: bridgeAllow, repos: bridgeRepos };
  const cfg = await loadGlobalConfig();
  /** `read()`, or exit 2 naming the config file and `key` with its reason. */
  const orExit2 = async <T>(key: string, read: () => T | Promise<T>) => {
    try {
      return await read();
    } catch (e) {
      console.error(
        `devc: ${displayPath(cfg.path)}: ${key}: ${
          e instanceof Error ? e.message : e
        }`,
      );
      Deno.exit(2);
    }
  };
  const defaultGrant = await orExit2(
    BRIDGE_DEFAULT_ALLOW_KEY,
    () => parseBridgeDefaultAllow(bridgeDefaultAllowFromConfig(cfg)),
  );
  const entries = await orExit2(
    BRIDGE_REPO_ALLOW_KEY,
    () => parseBridgeRepoAllow(bridgeRepoAllowFromConfig(cfg)),
  );
  try {
    checkBareBridgeRepos(bridgeRepos, defaultGrant, entries);
  } catch (e) {
    console.error(`devc: ${e instanceof Error ? e.message : e}`);
    Deno.exit(2);
  }
  if (defaultGrant === null && (entries === null || entries.length === 0)) {
    return 'revoke';
  }
  const repoAllow = await orExit2(
    BRIDGE_REPO_ALLOW_KEY,
    () => resolveRepoAllow(entries ?? [], (m) => console.error(m)),
  );
  return { defaultGrant, repos: bridgeRepos, repoAllow };
}

/** Prints a `devc:`-prefixed error to stderr and exits 1 (never returns). */
function fail(e: unknown): never {
  console.error(`devc: ${e instanceof Error ? e.message : e}`);
  Deno.exit(1);
}

/**
 * Turns a `--cwd` value into the container path `attachToContainer` wants. A host path is
 * translated through the container's own mount table; anything else passes through as a
 * container path. The decision itself is `resolveAttachCwd`'s — this only supplies the two
 * impure inputs it needs.
 *
 * A host path that no bind mount covers is fatal *before* the attach: the container cannot
 * see that directory, and attaching to a same-looking container path instead would be worse
 * than refusing. A container path that does not exist in the container is not checked here —
 * `docker exec` already reports a bad `-w` well, and a stat would cost a second round trip.
 */
async function resolveCwdArg(target: string, cwd: string): Promise<string> {
  // `null` when no container matches — startContainer just succeeded, so in practice this is
  // only a race. Treat it as "no table to translate against" and pass the value through.
  const mounts: ContainerMount[] | null = await getContainerMounts(target)
    .catch(() => null);
  const resolved = resolveAttachCwd(cwd, mounts, () => {
    try {
      Deno.statSync(cwd);
      return true;
    } catch {
      return false;
    }
  });
  if (resolved.kind === 'unmounted') {
    // Two different failures, and conflating them is what made the first real one hard to
    // diagnose: "we looked and it is not there" is not "we could not look".
    if (mounts === null) {
      fail(
        `--cwd ${resolved.hostPath} looks like a host path, but this container's mount ` +
          `table could not be read, so it cannot be translated. Check \`devc status\` and ` +
          `\`devc mounts\`, or pass the container-side path instead.`,
      );
    }
    const bindMounts = describeBindMounts(mounts);
    fail(
      `--cwd ${resolved.hostPath} is a host path, but no bind mount of this container ` +
        `covers it, so the container cannot see it.\n\n` +
        (bindMounts
          ? `Bind mounts checked (host source -> container path):\n${bindMounts}\n\n`
          : `This container has no bind mounts.\n\n`) +
        `Add a mount for it with \`devc config\`, or pass the container-side path instead.`,
    );
  }
  return resolved.containerPath;
}

/**
 * Shared `devc attach` / `devc claude` / `devc copilot` / `devc pi` / `devc herdr` flow: start
 * (or rebuild) the container for `target`, then attach. When `command` is given (`devc claude`/
 * `devc copilot`/`devc pi`/`devc herdr`), it runs inside a login shell instead of dropping into
 * an interactive shell.
 */
async function attach(
  rawArgs: string[],
  command?: string,
  launchArgs: (extraArgs: string[]) => string[] = (a) => a,
): Promise<void> {
  // Only devc's own args are checked: past `--`, the flag belongs to the launched command.
  const sep = rawArgs.indexOf('--');
  refuseBridgeAllow(
    command ?? 'attach',
    sep === -1 ? rawArgs : rawArgs.slice(0, sep),
  );
  let parsed: ReturnType<typeof parseAttachArgs>;
  try {
    parsed = parseAttachArgs(rawArgs);
  } catch (e) {
    const hint = command
      ? ` — arguments for ${command} go after \`--\`: devc ${command} [PATH] -- ARGS...`
      : '';
    fail(new Error(`${e instanceof Error ? e.message : e}${hint}`));
  }
  const {
    target: rawTarget,
    rebuild,
    noClear,
    cwd: rawCwd,
    extraArgs = [],
  } = parsed;
  // A plain attach launches nothing to forward to. Refuse rather than drop them silently.
  if (!command && extraArgs.length > 0) {
    fail(new Error(`unexpected argument(s): ${extraArgs.join(' ')}`));
  }
  const commandArgs = command ? launchArgs(extraArgs) : [];
  const target = resolveLocalFolder(rawTarget);
  const what = command ? `${target} and running \`${command}\`` : `${target}`;
  console.log(
    rebuild
      ? `Rebuilding and attaching to ${what}...`
      : `Attaching to ${what}...`,
  );
  const info = await startContainer(target, rebuild).catch(fail);

  // `--cwd` takes a container path or a host path. Translation needs the container's live
  // mount table, so it happens here — `attach.ts` takes a container path and stays free of
  // I/O, the same division `herdr` below already follows.
  const cwd = rawCwd === undefined
    ? undefined
    : await resolveCwdArg(target, rawCwd);

  // Derive session name from the git root of the local folder so it matches
  // $PROJECT_PATH basename in the container, even when devc is run on a subfolder.
  const gitRootResult = await new Deno.Command('git', {
    args: ['-C', target, 'rev-parse', '--show-toplevel'],
    stdout: 'piped',
    stderr: 'null',
  }).output();
  const projectRoot = gitRootResult.code === 0
    ? new TextDecoder().decode(gitRootResult.stdout).trim()
    : target;
  const sessionName = sessionNameForWorkspaceFolder(projectRoot);

  // Decided from environment alone — see `herdrMode`'s doc comment. `attachToContainer` takes
  // the resolved spec rather than reaching into the environment itself, so it stays testable.
  const mode = herdrMode((k) => Deno.env.get(k));
  const herdr: HerdrAttachSpec | undefined = mode.mode === 'off'
    ? undefined
    : mode.mode === 'pinned'
    ? { mode: 'pinned', kind: mode.kind }
    : { mode: 'watch', watchId: crypto.randomUUID() };

  try {
    const code = await attachToContainer(info, {
      noClear,
      sessionName,
      command,
      commandArgs,
      herdr,
      cwd,
    });
    Deno.exit(code);
  } catch (e) {
    console.error(`devc: ${e instanceof Error ? e.message : e}`);
    Deno.exit(125); // reserved: devc/docker infra failure (matches `exec`)
  }
}

// Help / version / unknown-command dispatch. Runs before the first-run global-config hook and
// before any folder resolution or Docker call, so `devc up --help` (etc.) prints help and exits
// without launching the wizard or requiring Docker.
if (subcommand === '-V' || subcommand === '--version') {
  console.log(versionLine());
  Deno.exit(0);
}
if (
  subcommand === undefined || subcommand === '-h' || subcommand === '--help'
) {
  console.log(topLevelHelp());
  Deno.exit(0);
}
if (
  KNOWN_COMMANDS.has(subcommand) &&
  helpRequested(subcommand, Deno.args.slice(1))
) {
  console.log(COMMAND_HELP[subcommand]);
  Deno.exit(0);
}
if (!KNOWN_COMMANDS.has(subcommand)) {
  console.error(`devc: unknown command '${subcommand}'`);
  console.error('Run "devc --help" for a list of commands.');
  Deno.exit(1);
}

// `devc init [PATH]`: write the bundled default `.devcontainer/` into PATH (default cwd) and
// exit. Like `config`, dispatched before the first-run global-config hook below — scaffolding
// needs no folder roots, so it must never trigger that wizard.
if (subcommand === 'init') {
  const target = resolveLocalFolder(
    Deno.args.find((a, i) => i > 0 && !a.startsWith('--')),
  );
  const { written } = await initProject(target).catch(fail);
  console.log(`Wrote .devcontainer/ for ${target}`);
  for (const path of written) {
    const rel = path.slice(`${target}/.devcontainer/`.length);
    console.log(`  ${rel}${path.endsWith('/scripts') ? '/' : ''}`);
  }
  console.log(
    'Next: `devc up` to create the container, or `devc config` to add source/skills mounts.',
  );
  Deno.exit(0);
}

// `devc config [PATH]`: open the full four-step project wizard for PATH (default cwd). The
// Global config step is prepended (as the first step) when the global config is missing and
// stdin is a TTY, so the very first run configures roots then continues into the project steps.
//
// `--repo` writes the overlay shared by every checkout of PATH's git repo instead
// (`~/.config/devc/repos/<key>/devc.jsonc`). It is resolved before anything else runs, so a
// folder outside a repo fails with nothing written — not even the first-run global config.
if (subcommand === 'config') {
  const configArgs = parseOrExit2(parseConfigArgs, Deno.args.slice(1));
  // `--global` reconfigures the code/skills roots only (free-mode folder picker), then exits.
  if (configArgs.global) {
    await runGlobalConfigWizard({ err: (m) => console.error(m) });
    Deno.exit(0);
  }
  const target = resolveLocalFolder(configArgs.target);
  let repo: RepoScope | undefined;
  if (configArgs.repo) {
    const found = await findRepoOverlay(target).catch(fail);
    if (found === null) {
      fail(`${target} is not in a git repository — --repo needs one`);
    }
    if ('reason' in found) {
      fail(
        `cannot resolve the git repository for ${target} — ${found.reason}`,
      );
    }
    repo = found;
  }
  const includeGlobalStep = !(await globalConfigExists()) &&
    Deno.stdin.isTerminal();
  await runProjectConfigWizard(
    target,
    { err: (m) => console.error(m) },
    includeGlobalStep,
    repo,
  );
  Deno.exit(0);
}

// `devc time`: where time went, from devc web's activity log. Reads files only: dispatched before
// the first-run global-config hook below, like `web`.
if (subcommand === 'time') {
  const timeArgs = parseOrExit2(parseTimeArgs, Deno.args.slice(1));
  await runTime(timeArgs).catch(fail);
  Deno.exit(0);
}

// `devc git push-plan <folder>` / `devc git push <folder> --sha <sha>`: the user's push from the
// host, through devc-bridge's gh-push mirror in its user mode (see `git_push.ts`). Reads the repo
// as files only and needs no container: dispatched before the first-run global-config hook, like
// `time`. `push-plan` exits 0 even when its JSON says `ok: false`; `push` exits as gh-push does.
if (subcommand === 'git') {
  const gitArgs = parseOrExit2(parseGitArgs, Deno.args.slice(1));
  if (gitArgs.command === 'push-plan') {
    console.log(JSON.stringify(await pushPlan(gitArgs.folder)));
    Deno.exit(0);
  }
  Deno.exit(await gitPush(gitArgs.folder, gitArgs.sha).catch(fail));
}

// `devc web`: the browser UI for the herdr-core terminals in every running devcontainer. Runs until
// Ctrl-C. Like `init` and `config`, dispatched before the first-run global-config hook below: it
// serves every container, not one project, and needs no folder roots.
if (subcommand === 'web') {
  let webArgs: ReturnType<typeof parseWebArgs>;
  try {
    webArgs = parseWebArgs(Deno.args.slice(1));
  } catch (e) {
    console.error(`devc web: ${e instanceof Error ? e.message : e}`);
    Deno.exit(1);
  }
  // The supervised child of `devc web --live-yolo` (web/supervisor.ts): live mode, with the
  // supervisor's token and no URL line. It ignores --live, --live-yolo and --source, so it
  // never supervises a child of its own.
  const child = Deno.env.get('DEVC_WEB_CHILD') === '1';
  /** The global config file `configWebSource` last read, for the message naming it. */
  let webConfigPath = GLOBAL_CONFIG_PATH;
  const configWebSource = async () => {
    try {
      const cfg = await loadGlobalConfig();
      webConfigPath = cfg.path;
      return webSourceFromConfig(cfg);
    } catch (e) {
      throw new WebStartError(e instanceof Error ? e.message : String(e));
    }
  };
  /** The phone page's links, for `webHost` and `webLan`. devc-desktop has no use for them. */
  const printPhoneUrls = (
    remote: RemoteAccess | null,
    lan: RemoteAccess | null,
  ) => {
    if (remote !== null) console.log(`devc web: phone ${phoneUrl(remote)}`);
    if (lan !== null) {
      console.log(`devc web: phone on this network ${phoneUrl(lan)}`);
    }
  };
  const runUntilSignal = async (handle: WebHandle): Promise<never> => {
    for (const sig of ['SIGINT', 'SIGTERM'] as const) {
      try {
        Deno.addSignalListener(sig, async () => {
          await stopCapped(handle);
          Deno.exit(0);
        });
      } catch { /* signal unsupported on this platform */ }
    }
    await handle.finished;
    return Deno.exit(0);
  };
  try {
    if (child) {
      const token = Deno.env.get('DEVC_WEB_TOKEN');
      if (!tokenWellFormed(token)) {
        throw new WebStartError('DEVC_WEB_TOKEN is missing or malformed');
      }
      // The supervisor's one-time link, when this child is the first server it announces.
      const openNonce = Deno.env.get('DEVC_WEB_OPEN_NONCE');
      // The desktop token comes on stdin, never in the environment: host projects inherit it.
      const desktopToken = webArgs.desktopChannel
        ? await readTokenLine(Deno.stdin.readable)
        : undefined;
      if (webArgs.desktopChannel && !tokenWellFormed(desktopToken)) {
        throw new WebStartError(
          'the desktop token on stdin is missing or malformed',
        );
      }
      await runUntilSignal(
        await startWeb({
          ...webArgs,
          token,
          live: true,
          ...(tokenWellFormed(openNonce) ? { openNonce } : {}),
          ...(desktopToken !== undefined ? { desktopToken } : {}),
          desktopProjects: false,
        }),
      );
    }
    // Live only when asked for, run by run: --source, else the global config's `webSource`.
    // Without --live (or --source), the built-in copy, whatever the config says.
    const source = webArgs.live
      ? webArgs.source ?? (await configWebSource()) ?? undefined
      : undefined;
    if (webArgs.live && source === undefined) {
      throw new WebStartError(
        `--live needs --source DIR or "webSource" in ${
          displayPath(webConfigPath)
        }`,
      );
    }
    // A fresh token every run, held in memory only: a URL from an earlier run never works
    // again. In live mode the supervisor keeps it across its server swaps.
    const token = mintToken();
    // `--desktop-channel`: devc-desktop's own token, printed on stdout only, after the URL line.
    // Never in a URL, a page or the environment.
    const desktopToken = webArgs.desktopChannel ? mintToken() : undefined;
    // Earlier versions kept the token in a file; it is never read now.
    await Deno.remove(LEGACY_TOKEN_PATH).catch(() => {});
    const dir = source === undefined
      ? undefined
      : resolvePath(Deno.cwd(), source);
    // --live-yolo: the checkout's server code too, under a supervisor. Full trust.
    if (dir !== undefined && webArgs.liveServer) {
      if (!webArgs.desktopChannel) {
        const config = await loadGlobalConfig();
        printPhoneUrls(
          await loadRemoteAccess(config),
          await loadLanAccess(config, webArgs.port),
        );
      }
      Deno.exit(
        await superviseWeb({
          ...webArgs,
          token,
          source: dir,
          ...(desktopToken !== undefined ? { desktopToken } : {}),
        }),
      );
    }
    // --live: devc's own server, serving and watching the checkout's page. The page is the only
    // checkout code that runs, and the server starts no containers on its behalf.
    const staticDir = dir === undefined ? undefined : `${dir}/web/static`;
    if (staticDir !== undefined) {
      try {
        if (!(await Deno.stat(`${staticDir}/index.html`)).isFile) throw 0;
      } catch {
        throw new WebStartError(
          `${dir}: no web/static/index.html there (expected the devc/ directory of a devc-tools checkout)`,
        );
      }
    }
    const openNonce = webArgs.open ? mintToken() : undefined;
    const handle = await startWeb({
      ...webArgs,
      token,
      live: staticDir !== undefined,
      ...(staticDir !== undefined ? { staticDir, projectStarts: false } : {}),
      ...(openNonce !== undefined ? { openNonce } : {}),
      ...(desktopToken !== undefined ? { desktopToken } : {}),
    });
    console.log(`devc web: http://127.0.0.1:${webArgs.port}/#token=${token}`);
    if (desktopToken !== undefined) {
      console.log(desktopLine(desktopToken));
    } else printPhoneUrls(handle.remote, handle.lan);
    if (openNonce !== undefined) {
      openBrowser(`http://127.0.0.1:${webArgs.port}${openPath(openNonce)}`);
    }
    await runUntilSignal(handle);
  } catch (e) {
    // `docker` missing reads exactly as it does for the lookup commands.
    const message = e instanceof Error ? e.message : String(e);
    if (message === 'docker not found on PATH') fail(message);
    console.error(
      `devc web: ${e instanceof WebStartError ? message : `${e}`}`,
    );
    Deno.exit(1);
  }
}

// First-run hook: before dispatching any other command, if the global config does not exist
// and stdin is a TTY, run the global-config wizard and then continue. Not a TTY ⇒ skip
// silently (lifecycle commands do not need roots), so a scripted `devc up` never blocks.
if (!(await globalConfigExists()) && Deno.stdin.isTerminal()) {
  await runGlobalConfigWizard({ err: (m) => console.error(m) });
}

if (subcommand === 'attach') {
  await attach(Deno.args.slice(1));
}

if (subcommand === 'claude') {
  await attach(Deno.args.slice(1), 'claude');
}

if (subcommand === 'copilot') {
  await attach(Deno.args.slice(1), 'copilot');
}

if (subcommand === 'pi') {
  await attach(Deno.args.slice(1), 'pi');
}

if (subcommand === 'herdr') {
  await attach(Deno.args.slice(1), 'herdr', herdrLaunchArgs);
}

/**
 * The git-protection section of `devc status`: one line per repo devc froze `.git/config` and
 * `.git/hooks` in, checked against what Docker actually bound.
 *
 * Config time proves nothing here. The merge's `mounts` target dedupe lets a user-declared mount
 * legitimately replace a derived one, and a container created before this devc simply predates
 * them — so the expected rows come from the merged config and the verdict comes from the live
 * mount table. `MISMATCH` is the case worth shouting about: it means devc believes this repo is
 * protected and the container disagrees.
 *
 * Never fatal. `devc status` answering "is my container up" must keep working even when the
 * config cannot be merged, so a failure here prints a note and returns.
 */
/**
 * The repo-overlay line of `devc status`. Omitted by the caller when the merge failed: git
 * protection already reports `unknown — <message>` then.
 */
function repoOverlayStatusLine(repo: RepoOverlay): string {
  if (repo === null) return 'repo overlay: none (not a git repository)';
  if ('reason' in repo) return `repo overlay: none (${repo.reason})`;
  return repo.exists
    ? `repo overlay: ${displayPath(repo.path)}`
    : `repo overlay: none — create with \`devc config --repo\` (${
      displayPath(repo.path)
    })`;
}

async function printGitProtection(
  target: string,
  merged: MergedConfig | Error,
): Promise<void> {
  if (merged instanceof Error) {
    console.log(`git protection: unknown — ${merged.message}`);
    return;
  }

  if (merged.gitProtect === false) {
    console.log('git protection: unprotected (gitProtect: false)');
    return;
  }
  const unprotected = merged.unprotectedRows.map(unprotectedRowStatus);
  if (merged.protectedRows.length === 0 && unprotected.length === 0) {
    console.log('git protection: no bind-mounted git repositories');
    return;
  }

  const mounts = await getContainerMounts(target).catch(() => null);
  if (mounts === null) {
    console.log(
      `git protection: ${merged.protectedRows.length} repo(s) configured — no container to verify against`,
    );
    for (const row of merged.protectedRows) console.log(`  ${row.target}`);
    for (const line of unprotected) console.log(`  ${line}`);
    return;
  }

  console.log('git protection:');
  for (const row of merged.protectedRows) {
    const { state, problems } = gitProtectState(row, mounts);
    console.log(`  ${row.target}: ${state}`);
    for (const problem of problems) console.log(`    ${problem}`);
  }
  for (const line of unprotected) console.log(`  ${line}`);
}

if (subcommand === 'stop') {
  const target = resolveLocalFolder(Deno.args[1]);
  const stopped = await stopContainer(target).catch(fail);
  console.log(
    stopped
      ? `Stopped container for ${target}`
      : `No running container for ${target}`,
  );
  Deno.exit(0);
}

if (subcommand === 'down') {
  const target = resolveLocalFolder(Deno.args[1]);
  const removed = await downContainer(target).catch(fail);
  console.log(
    removed ? `Removed container for ${target}` : `No container for ${target}`,
  );
  Deno.exit(0);
}

if (subcommand === 'status') {
  const target = resolveLocalFolder(Deno.args[1]);
  console.log(await getContainerStatus(target).catch(fail));
  const merged = await ensureMergedConfig(target).catch((e) =>
    e instanceof Error ? e : new Error(String(e))
  );
  await printGitProtection(target, merged);
  if (!(merged instanceof Error)) {
    console.log(repoOverlayStatusLine(merged.repoOverlay));
    const mirrorLine = workspaceMirrorStatusLine(
      merged.workspaceMirror,
      merged.workspaceMirrorSkipped,
      merged.workspaceMirror === null
        ? null
        : await getContainerMounts(target).catch(() => null),
    );
    if (mirrorLine !== null) console.log(mirrorLine);
  }
  for (
    const line of await bridgeStatusLines(
      merged instanceof Error ? null : merged,
      target,
    )
  ) {
    console.log(line);
  }
  Deno.exit(0);
}

if (subcommand === 'up') {
  const { target: rawTarget, printConfig, json, bridgeAllow, bridgeRepos } =
    parseOrExit2(parseUpArgs, Deno.args.slice(1));
  const target = resolveLocalFolder(rawTarget);

  // `--print-config` starts nothing: the effective config is merged into a cache directory
  // rather than left in the project, so this is what makes it readable — including before the
  // project has ever been started.
  if (printConfig) {
    const merged = await ensureMergedConfig(target).catch(fail);
    console.log(JSON.stringify(merged.config, null, 2));
    Deno.exit(0);
  }

  const bridgePolicy = await upPolicyMode(bridgeAllow, bridgeRepos);
  const info = await startContainer(target, false, { bridgePolicy }).catch(
    fail,
  );
  if (json) {
    console.log(JSON.stringify(info));
  } else {
    console.log(
      `${info.containerId} running — workspace ${info.remoteWorkspaceFolder}`,
    );
  }
  Deno.exit(0);
}

// `devc build [PATH]`: recreate the container from scratch, without attaching. This is the
// operation that makes a `devcontainer.json` change take effect, since mounts are bound at
// container-create time; `--no-cache` also rebuilds the image without the layer cache.
if (subcommand === 'build') {
  const { target: rawTarget, noCache, json, bridgeAllow, bridgeRepos } =
    parseOrExit2(parseBuildArgs, Deno.args.slice(1));
  const target = resolveLocalFolder(rawTarget);
  const bridgePolicy = await upPolicyMode(bridgeAllow, bridgeRepos);
  if (!json) console.log(`Rebuilding dev container for ${target}...`);
  const info = await rebuildContainer(target, { noCache, bridgePolicy }).catch(
    fail,
  );
  if (json) {
    console.log(JSON.stringify(info));
  } else {
    console.log(
      `${info.containerId} running — workspace ${info.remoteWorkspaceFolder}`,
    );
  }
  Deno.exit(0);
}

if (subcommand === 'exec') {
  const rest = Deno.args.slice(1);

  // Everything after the `--` separator is the command, verbatim (exec'd
  // directly — no shell). Flags/path are parsed only from before it.
  const sepIndex = rest.indexOf('--');
  const flagArgs = sepIndex === -1 ? rest : rest.slice(0, sepIndex);
  const cmd = sepIndex === -1 ? [] : rest.slice(sepIndex + 1);
  refuseBridgeAllow('exec', flagArgs);

  let target: string | undefined;
  let cwd: string | undefined;
  const env: Record<string, string> = {};
  for (let i = 0; i < flagArgs.length; i++) {
    const a = flagArgs[i];
    if (a === '--cwd') {
      cwd = flagArgs[++i];
    } else if (a === '--env') {
      const kv = flagArgs[++i] ?? '';
      const eq = kv.indexOf('=');
      if (eq === -1) {
        console.error(`devc: --env expects K=V, got "${kv}"`);
        Deno.exit(125);
      }
      env[kv.slice(0, eq)] = kv.slice(eq + 1);
    } else if (!a.startsWith('--') && target === undefined) {
      target = a;
    }
  }

  if (cmd.length === 0) {
    console.error('devc: exec requires a command after `--`');
    Deno.exit(125);
  }

  try {
    // stdio defaults to 'inherit' — devc exec streams straight through, same as always.
    const { code } = await execInContainer(resolveLocalFolder(target), {
      cwd,
      env,
      cmd,
    });
    Deno.exit(code); // command's own exit code
  } catch (e) {
    console.error(`devc: ${e instanceof Error ? e.message : e}`);
    Deno.exit(125); // reserved: devc/docker infra failure
  }
}

// `devc prune [--dry-run]`: remove devc-bridge key directories and policies, and devc's herdr-core
// machines and state volumes, that no container — running or stopped — maps to any more. `devc
// down` removes its own bridge files (not the herdr-core ones, which it keeps); this is for the
// ones that leaked (a container removed with `docker rm`, or by another tool) and for those.
if (subcommand === 'prune') {
  const dryRun = Deno.args.slice(1).includes('--dry-run');
  const stale = await pruneBridgeFiles(dryRun).catch(fail);
  for (const path of stale) {
    console.log(`${dryRun ? 'would remove' : 'removed'} ${path}`);
  }
  // herdr-core machines and state volumes of projects with no container (`hc_machines.ts`).
  const folders = await listContainerFolders().catch(fail);
  const hcLines = await pruneHcState(
    dryRun,
    folders,
    Deno.env.get('HOME') ?? '',
    Deno.env.get('PATH') ?? '',
  ).catch(fail);
  for (const line of hcLines) console.log(line);
  if (stale.length === 0 && hcLines.length === 0) {
    console.log('Nothing to prune');
  }
  Deno.exit(0);
}

if (subcommand === 'mounts') {
  const rest = Deno.args.slice(1);
  const json = rest.includes('--json');
  const target = resolveLocalFolder(rest.find((a) => !a.startsWith('--')));
  const m = await getContainerMounts(target).catch(fail);
  if (json) {
    console.log(JSON.stringify(m ?? []));
  } else if (m === null) {
    console.log(`No container for ${target}`);
  } else {
    for (const mount of m) {
      console.log(
        `${mount.type}\t${mount.source} -> ${mount.destination}\t${
          mount.rw ? 'rw' : 'ro'
        }`,
      );
    }
  }
  Deno.exit(0);
}

// Any subcommand reaching here is known (unknown/help/version exited above) but did not match a
// dispatch arm — this is a devc bug rather than user error.
console.error(`devc: command '${subcommand}' is not wired up`);
Deno.exit(70);
