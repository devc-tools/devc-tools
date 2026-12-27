// A container start from `devc web` that outlives `devc web`: run in a terminal of the host's own
// herdr-core session `devcd` ({@link DEVCD_SESSION}) instead of as a child of the server, so a
// restart of `devc web` (devc-desktop's Restart, say) no longer kills a start halfway through.
//
// The terminal runs devc itself with the hidden `__web-start` subcommand ({@link
// WEB_START_SUBCOMMAND}), which is `project_control.ts`'s `startProject` — the same start as
// before — or, given a command after `--`, that command (a sandbox's `devc-sbx up`, `env_sbx.ts`),
// writing into a run folder per project ({@link startRunDir}):
//
//   folder        the project's folder, written by devc web before the start begins
//   output.log    every output line, appended as it comes
//   heartbeat     rewritten every few seconds while the start runs
//   result.json   `{ "ok": true }` or `{ "ok": false, "error": "…" }`, written once, last
//
// `devc web` follows the folder rather than the terminal ({@link followStart}): the log's new lines
// are its progress, the result its outcome, and a heartbeat gone stale with no result means the
// start died. A `devc web` started again while one runs follows that one instead of starting a
// second, and one launched while starts run shows them as starting ({@link runningStarts}). No
// `herdr-core` on this machine, or a `devcd` that won't come up, and the start runs in
// `devc web` as before.

import { createHash } from 'node:crypto';
import { fromFileUrl, join } from 'jsr:@std/path';
import { connectHc, startHcCore } from '@devc-tools/core/hc.ts';
import { HC_STARTS_SESSION } from '@devc-tools/core/hc_names.ts';
import {
  currentRuntime,
  type SelfExecRuntime,
} from '../../devcontainer-selfexec/devcontainer_selfexec.ts';
import type { HostShell } from './env_host.ts';
import { startProject } from './project_control.ts';

/** The host herdr-core session that runs `devc web`'s container starts. */
export const DEVCD_SESSION = HC_STARTS_SESSION;

/**
 * Hidden subcommand that turns a devc process into one start of a project's container, its
 * output and outcome in a run folder: `devc __web-start <localFolder> <runDir> [-- <argv…>]`
 * (with an argv, that command is the start). Dispatched in `main.ts` with the other self-execs,
 * and absent from `COMMANDS`.
 */
export const WEB_START_SUBCOMMAND = '__web-start';

/** The run folder's files. */
export const FOLDER_FILE = 'folder';
export const OUTPUT_FILE = 'output.log';
export const HEARTBEAT_FILE = 'heartbeat';
export const RESULT_FILE = 'result.json';

/** How often a running start rewrites its heartbeat. */
export const HEARTBEAT_MS = 2000;
/** A heartbeat this old, with no result, is a start that died. */
export const HEARTBEAT_STALE_MS = 15_000;
/** How long the pane's shell gets to begin the start (its login profile runs first). */
export const BEGIN_TIMEOUT_MS = 30_000;
/** How often {@link followStart} looks at the run folder. */
export const FOLLOW_POLL_MS = 300;

/**
 * The permissions the from-source child runs with: `startContainer`'s, the same set as the
 * devcontainer CLI's self-exec (`SOURCE_CHILD_PERMISSIONS` in
 * `devcontainer-selfexec/devcontainer_selfexec.ts`).
 */
const SOURCE_CHILD_PERMISSIONS = [
  '--allow-read',
  '--allow-write',
  '--allow-env',
  '--allow-sys',
  '--allow-net',
  '--allow-run',
];

/** `<home>/.cache/devc/starts`: every project's run folder. */
function startsDir(home: string): string {
  return `${home.replace(/\/+$/, '')}/.cache/devc/starts`;
}

/** `<home>/.cache/devc/starts/<16 hex chars of the folder's SHA-256>`. */
export function startRunDir(home: string, localFolder: string): string {
  const hex = createHash('sha256').update(localFolder, 'utf8').digest('hex');
  return `${startsDir(home)}/${hex.slice(0, 16)}`;
}

/**
 * The argv that runs this devc again: the binary when compiled, else `deno run` with
 * {@link SOURCE_CHILD_PERMISSIONS} and `main.ts`. A hidden subcommand and its arguments follow.
 */
export function selfArgv(runtime: SelfExecRuntime): string[] {
  return runtime.standalone ? [runtime.execPath] : [
    runtime.execPath,
    'run',
    ...SOURCE_CHILD_PERMISSIONS,
    fromFileUrl(runtime.mainModule),
  ];
}

/** Full argv (after the executable) for the self-exec, as `devcontainerArgv`. */
export function webStartArgv(
  localFolder: string,
  runDir: string,
  runtime: SelfExecRuntime,
  command?: readonly string[],
): string[] {
  const self = runtime.standalone
    ? []
    : ['run', ...SOURCE_CHILD_PERMISSIONS, fromFileUrl(runtime.mainModule)];
  return [
    ...self,
    WEB_START_SUBCOMMAND,
    localFolder,
    runDir,
    ...(command !== undefined ? ['--', ...command] : []),
  ];
}

/**
 * Runs `argv` to its end, every line of its stdout and stderr to `onLine` as it comes; throws
 * with its last stderr line (or its exit) when it fails. A start given as a command.
 */
export async function runCommandLines(
  argv: readonly string[],
  onLine: (line: string) => void,
  env?: Record<string, string>,
): Promise<void> {
  const child = new Deno.Command(argv[0], {
    args: argv.slice(1),
    ...(env !== undefined ? { env } : {}),
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn();
  let lastErr = '';
  const pump = async (
    stream: ReadableStream<Uint8Array>,
    err: boolean,
  ) => {
    let partial = '';
    for await (
      const chunk of stream.pipeThrough(new TextDecoderStream())
    ) {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) {
        if (err && line.trim() !== '') lastErr = line.trim();
        onLine(line);
      }
    }
    if (partial !== '') {
      if (err && partial.trim() !== '') lastErr = partial.trim();
      onLine(partial);
    }
  };
  const [status] = await Promise.all([
    child.status,
    pump(child.stdout, false),
    pump(child.stderr, true),
  ]);
  if (!status.success) {
    throw new CommandFailed(
      lastErr || `${argv[0]} exited ${status.code}`,
      status.code,
      lastErr,
    );
  }
}

/** A start given as a command that failed: its exit code and last stderr line. */
export class CommandFailed extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly stderr: string,
  ) {
    super(message);
  }
}

/** What `result.json` holds; null while there is none (or it is malformed). */
export type StartResult = { ok: true } | {
  ok: false;
  error: string;
  /** A command's exit code and last stderr line ({@link CommandFailed}). */
  code?: number;
  stderr?: string;
};

export function parseResult(text: string): StartResult | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const r = data as { ok?: unknown; error?: unknown } | null;
  if (r?.ok === true) return { ok: true };
  if (r?.ok === false) {
    const { code, stderr } = data as { code?: unknown; stderr?: unknown };
    return {
      ok: false,
      error: typeof r.error === 'string' ? r.error : '',
      ...(typeof code === 'number'
        ? { code, stderr: typeof stderr === 'string' ? stderr : '' }
        : {}),
    };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// The child: `devc __web-start`
// ---------------------------------------------------------------------------------------------

/** Writes all of `bytes`, which one `writeSync` need not. */
function writeAllSync(file: Deno.FsFile, bytes: Uint8Array): void {
  let n = 0;
  while (n < bytes.length) n += file.writeSync(bytes.subarray(n));
}

/**
 * The child half: one start, its lines to the pane and `output.log`, its heartbeat kept fresh,
 * its outcome to `result.json` (written whole, through a rename). Never returns.
 */
export async function runWebStartBody(args: string[]): Promise<never> {
  const [localFolder, runDir, dashes, ...command] = args;
  if (
    !localFolder || !runDir ||
    (dashes !== undefined && (dashes !== '--' || command.length === 0))
  ) {
    console.error(
      `devc ${WEB_START_SUBCOMMAND} <localFolder> <runDir> [-- <argv…>]`,
    );
    Deno.exit(2);
  }
  const log = await Deno.open(join(runDir, OUTPUT_FILE), {
    append: true,
    create: true,
  });
  const encoder = new TextEncoder();
  const beat = () =>
    Deno.writeTextFile(join(runDir, HEARTBEAT_FILE), String(Date.now()))
      .catch(() => {});
  await beat();
  const timer = setInterval(beat, HEARTBEAT_MS);
  let result: StartResult;
  const onLine = (line: string) => {
    console.log(line);
    writeAllSync(log, encoder.encode(`${line}\n`));
  };
  try {
    if (command.length > 0) await runCommandLines(command, onLine);
    else await startProject(localFolder, onLine);
    result = { ok: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(error);
    result = {
      ok: false,
      error,
      ...(e instanceof CommandFailed ? { code: e.code, stderr: e.stderr } : {}),
    };
  }
  clearInterval(timer);
  log.close();
  const tmp = join(runDir, `${RESULT_FILE}.tmp`);
  await Deno.writeTextFile(tmp, JSON.stringify(result));
  await Deno.rename(tmp, join(runDir, RESULT_FILE));
  Deno.exit(result.ok ? 0 : 1);
}

// ---------------------------------------------------------------------------------------------
// devc web's half
// ---------------------------------------------------------------------------------------------

/** The run folder's state: whether a start is running there now. */
export async function runningStart(
  runDir: string,
  now = Date.now(),
): Promise<boolean> {
  try {
    await Deno.stat(join(runDir, RESULT_FILE));
    return false;
  } catch { /* none yet */ }
  try {
    const { mtime } = await Deno.stat(join(runDir, HEARTBEAT_FILE));
    return mtime !== null && now - mtime.getTime() < HEARTBEAT_STALE_MS;
  } catch {
    return false;
  }
}

/** The folders whose start is running now, from their run folders' `folder` files. */
export async function runningStarts(home: string): Promise<string[]> {
  const out: string[] = [];
  try {
    for await (const e of Deno.readDir(startsDir(home))) {
      if (!e.isDirectory) continue;
      const runDir = join(startsDir(home), e.name);
      const folder = await Deno.readTextFile(join(runDir, FOLDER_FILE))
        .catch(() => '');
      // Only a folder that is its own run folder's: never a stray or edited file's.
      if (
        folder !== '' && startRunDir(home, folder) === runDir &&
        await runningStart(runDir)
      ) out.push(folder);
    }
  } catch { /* no starts yet */ }
  return out;
}

/**
 * Follows `localFolder`'s start to its end when one is running (see {@link followStart}); false,
 * having followed nothing, when none is.
 */
export async function resumeStart(
  home: string,
  localFolder: string,
  onLine: (line: string) => void,
): Promise<boolean> {
  const runDir = startRunDir(home, localFolder);
  if (!(await runningStart(runDir))) return false;
  await followStart(runDir, onLine);
  return true;
}

/**
 * Follows the start in `runDir` to its end: each new line of `output.log` to `onLine`, from
 * `offset` bytes in. Resolves on `{ ok: true }`; rejects with the start's error, when the
 * heartbeat goes stale with no result, or when there is still none after `beginTimeoutMs`.
 */
export async function followStart(
  runDir: string,
  onLine: (line: string) => void,
  opts: { beginTimeoutMs?: number; pollMs?: number; staleMs?: number } = {},
): Promise<void> {
  const beginTimeoutMs = opts.beginTimeoutMs ?? BEGIN_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? FOLLOW_POLL_MS;
  const staleMs = opts.staleMs ?? HEARTBEAT_STALE_MS;
  const since = Date.now();
  const decoder = new TextDecoder();
  let offset = 0;
  let partial = '';
  const drain = async (final: boolean) => {
    let file: Deno.FsFile;
    try {
      file = await Deno.open(join(runDir, OUTPUT_FILE));
    } catch {
      return;
    }
    try {
      await file.seek(offset, Deno.SeekMode.Start);
      const buf = new Uint8Array(64 * 1024);
      for (;;) {
        const n = await file.read(buf);
        if (n === null || n === 0) break;
        offset += n;
        partial += decoder.decode(buf.subarray(0, n), { stream: true });
      }
    } finally {
      file.close();
    }
    const lines = partial.split('\n');
    partial = lines.pop() ?? '';
    for (const line of lines) onLine(line);
    if (final && partial !== '') {
      onLine(partial);
      partial = '';
    }
  };
  for (;;) {
    const result = await Deno.readTextFile(join(runDir, RESULT_FILE))
      .then(parseResult, () => null);
    await drain(result !== null);
    if (result !== null) {
      if (result.ok) return;
      const error = result.error || 'the start failed';
      throw result.code === undefined
        ? new Error(error)
        : new CommandFailed(error, result.code, result.stderr ?? '');
    }
    const beat = await Deno.stat(join(runDir, HEARTBEAT_FILE))
      .then((s) => s.mtime?.getTime() ?? null, () => null);
    const now = Date.now();
    if (beat === null && now - since > beginTimeoutMs) {
      throw new Error(
        `the start never began in herdr-core session ${DEVCD_SESSION} (${
          Math.round(beginTimeoutMs / 1000)
        }s)`,
      );
    }
    if (beat !== null && now - beat > staleMs) {
      throw new Error(
        `the start stopped without an outcome (its herdr-core session ${DEVCD_SESSION} terminal went away?)`,
      );
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** The label a start's terminal carries: its project folder. */
export const START_LABEL = 'devc.start';

/** A start terminal's name: `start-` and 8 hex chars of the folder's hash. */
export function startTerminalName(localFolder: string): string {
  return `start-${
    createHash('sha256').update(localFolder, 'utf8').digest('hex').slice(0, 8)
  }`;
}

/**
 * Starts `localFolder`'s container in a terminal of herdr-core session `devcd`, or follows the
 * start already running there, to its end (see {@link followStart}). False, having run nothing,
 * when there is no `herdr-core` on this machine or `devcd` couldn't be had: the caller starts it
 * itself.
 */
export async function startInDevcd(opts: {
  shell: HostShell;
  home: string;
  localFolder: string;
  onLine: (line: string) => void;
  runtime?: SelfExecRuntime;
  /** The start as a command (a sandbox's `devc-sbx up`); absent: the container's start. */
  command?: readonly string[];
  /** Where it runs; default `localFolder`, which a sandbox's on another machine is not here. */
  cwd?: string;
}): Promise<boolean> {
  const { shell, home, localFolder, onLine } = opts;
  const runDir = startRunDir(home, localFolder);
  if (await runningStart(runDir)) {
    onLine(
      `already starting in herdr-core session ${DEVCD_SESSION}: following it`,
    );
    await followStart(runDir, onLine);
    return true;
  }
  const probe = await shell.current();
  if (probe.hcPath === '') return false;
  const socket = shell.socketPath(probe, DEVCD_SESSION);
  let conn;
  try {
    conn = await connectHc(socket).catch(async () => {
      await startHcCore(probe.hcPath, DEVCD_SESSION, shell.hcEnv(probe));
      return await connectHc(socket);
    });
  } catch (e) {
    onLine(
      `herdr-core session ${DEVCD_SESSION} didn't come up (${
        e instanceof Error ? e.message : String(e)
      }): starting it from devc web`,
    );
    return false;
  }
  await Deno.remove(runDir, { recursive: true }).catch(() => {});
  await Deno.mkdir(runDir, { recursive: true, mode: 0o700 });
  await Deno.writeTextFile(join(runDir, FOLDER_FILE), localFolder);
  const runtime = opts.runtime ?? currentRuntime();
  try {
    await conn.call('terminal.run', {
      argv: [
        runtime.execPath,
        ...webStartArgv(localFolder, runDir, runtime, opts.command),
      ],
      cwd: opts.cwd ?? localFolder,
      name: startTerminalName(localFolder),
      labels: { [START_LABEL]: localFolder },
      no_parent: true,
    });
  } catch (e) {
    onLine(
      `herdr-core session ${DEVCD_SESSION} has no terminal for it (${
        e instanceof Error ? e.message : String(e)
      }): starting it from devc web`,
    );
    return false;
  } finally {
    conn.close();
  }
  onLine(`starting in herdr-core session ${DEVCD_SESSION}`);
  await followStart(runDir, onLine);
  return true;
}
