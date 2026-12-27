// A devc container's herdr-core machine on the Mac's default core (`.plans/devc-web-hc.md` C4):
// the pure decision of what to do about one project's machine, the `herdr-core` CLI calls that
// carry it out (`machine add` and `update` need the CLI: `--install` is not in the API), and
// `devc prune`'s sweep of machines and state volumes no container maps to (D2).
//
// Only devc web's leader acts on machines (D1): herdr-core renames a taken name with a suffix
// rather than failing, so two adders would make two machines. `devc down`/`stop` leave the
// machine and its volume (D2); `devc prune` removes them once the project has no container.

import { join } from 'jsr:@std/path';
import type { HcMachine } from '@devc-tools/core/hc.ts';
import { hcMachineName } from '@devc-tools/core/hc_names.ts';
import { hcStateVolumeName } from '@devc-tools/core/login_env.ts';
import { projectKey } from '@devc-tools/core/merged_config.ts';
import { HC_VIA_SUBCOMMAND, hcViaTail } from './hc_via.ts';

/** What prompted a look at a project's machine. */
export type MachineTrigger =
  /** The container was found running (discovery). */
  | 'discovered'
  /** The container was (re)started: Docker's `start` event, or devc web's own start. */
  | 'started'
  /** A periodic `machine.list`. */
  | 'listing';

export type MachineAction =
  | { kind: 'none' }
  | { kind: 'add' }
  | { kind: 'update' }
  /** `machine rm`, then add: a different core answers there (state lost, G13). */
  | { kind: 'readd' }
  /** The name is someone else's: nothing is done, and the environment shows why. */
  | { kind: 'conflict'; message: string };

/** The `why` herdr-core gives when the machine's core was replaced (state lost). */
export const DIFFERENT_CORE = 'a different core answers there';

/**
 * The `why` herdr-core gives when the via reaches the machine but finds no `hc` there: a rebuilt
 * container keeps its state volume, but `~/.local/bin/hc` was in the old container's filesystem.
 * `hc machine update` copies it back.
 */
export const NOT_INSTALLED = 'hc is not installed on';

/** A machine devc adds: its name, and what its `--via` ends with whoever's devc binary it names. */
export interface MachineTarget {
  name: string;
  tail: string;
}

/** The machine of the devc container of `localFolder` (a `--via` through `__hc-via`). */
export function projectMachine(localFolder: string): MachineTarget {
  return { name: hcMachineName(localFolder), tail: hcViaTail(localFolder) };
}

/** Whether `m` is the machine devc adds as `target`. */
export function isTargetMachine(m: HcMachine, target: MachineTarget): boolean {
  return m.via === true && typeof m.target === 'string' &&
    m.target.endsWith(target.tail);
}

/**
 * What to do about machine `target`, given the core's machines and what prompted the look.
 * Pure. See the table in C4.
 */
export function machineAction(
  machines: readonly HcMachine[],
  target: MachineTarget,
  trigger: MachineTrigger,
): MachineAction {
  const { name } = target;
  const m = machines.find((x) => x.name === name);
  if (m === undefined) {
    return trigger === 'listing' ? { kind: 'none' } : { kind: 'add' };
  }
  if (!isTargetMachine(m, target)) {
    return {
      kind: 'conflict',
      message:
        `herdr-core machine ${name} is not this project's (it runs ${m.target}); remove or rename it (hc machine rm ${name})`,
    };
  }
  if (
    m.state === 'unreachable' && typeof m.why === 'string' &&
    m.why.includes(DIFFERENT_CORE)
  ) return { kind: 'readd' };
  if (
    m.state === 'unreachable' && typeof m.why === 'string' &&
    m.why.includes(NOT_INSTALLED)
  ) return { kind: 'update' };
  if (m.state === 'needs_update' || trigger === 'started') {
    return { kind: 'update' };
  }
  return { kind: 'none' };
}

/** Runs `herdr-core <args>`; tests replace it. */
export type HcCli = (
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** `hcCli` for the binary at `hcPath`, with `env` (the login environment) and no TTY. */
export function hcCliAt(hcPath: string, env?: Record<string, string>): HcCli {
  return async (args) => {
    try {
      const out = await new Deno.Command(hcPath, {
        args,
        env,
        stdin: 'null',
        stdout: 'piped',
        stderr: 'piped',
      }).output();
      const dec = new TextDecoder();
      return {
        code: out.code,
        stdout: dec.decode(out.stdout),
        stderr: dec.decode(out.stderr),
      };
    } catch (e) {
      return { code: -1, stdout: '', stderr: String(e) };
    }
  };
}

/** Why a CLI call failed: the last line of its output. */
function why(res: { code: number; stdout: string; stderr: string }): string {
  return (res.stderr.trim() || res.stdout.trim()).split('\n').at(-1) ||
    `exit ${res.code}`;
}

/**
 * Carries out `action` for machine `name` through the CLI: null when done (or nothing to
 * do), else why it failed (or the conflict). `via` is the `--via` command (`viaCommand`).
 */
export async function runMachineAction(
  cli: HcCli,
  action: MachineAction,
  name: string,
  via: string,
): Promise<string | null> {
  const add = async () => {
    const res = await cli([
      'machine',
      'add',
      '--name',
      name,
      '--install',
      '--via',
      via,
    ]);
    return res.code === 0 ? null : `hc machine add ${name}: ${why(res)}`;
  };
  switch (action.kind) {
    case 'none':
      return null;
    case 'conflict':
      return action.message;
    case 'add':
      return await add();
    case 'update': {
      const res = await cli(['machine', 'update', name]);
      return res.code === 0 ? null : `hc machine update ${name}: ${why(res)}`;
    }
    case 'readd': {
      const res = await cli(['machine', 'rm', name]);
      if (res.code !== 0) return `hc machine rm ${name}: ${why(res)}`;
      return await add();
    }
  }
}

/** How long an action, once run, is held back from the leader's listings. */
export const MACHINE_BACKOFF_MS = 60_000;

/**
 * Holds back an action on listings once it has run: the leader runs C4 on every `machine.list`
 * poll, so without it an `update` that keeps failing (no network, say) would run every few
 * seconds, and so would one that worked: herdr-core keeps the old `unreachable` until its next
 * connect attempt, and each `hc machine update` restarts hc there. A discovery or start (the
 * Retry button is a discovery) is never held. Per machine name.
 */
export class MachineBackoff {
  readonly #ran = new Map<string, { at: number; error: string | null }>();
  readonly #ms: number;
  readonly #now: () => number;
  constructor(ms = MACHINE_BACKOFF_MS, now: () => number = Date.now) {
    this.#ms = ms;
    this.#now = now;
  }

  /**
   * Null to run `action` now; else it is held, and `error` is what its last run gave (to report
   * again in its place).
   */
  held(
    name: string,
    action: MachineAction,
    trigger: MachineTrigger,
  ): { error: string | null } | null {
    if (!runs(action) || trigger !== 'listing') return null;
    const r = this.#ran.get(name);
    return r !== undefined && this.#now() - r.at < this.#ms
      ? { error: r.error }
      : null;
  }

  /** What running `action` gave; the hold starts now. */
  record(name: string, action: MachineAction, error: string | null): void {
    if (!runs(action)) return;
    this.#ran.set(name, { at: this.#now(), error });
  }
}

/** Whether `action` calls the CLI. */
function runs(action: MachineAction): boolean {
  return action.kind !== 'none' && action.kind !== 'conflict';
}

/** `herdr-core machine ls --json`'s machines, or null when it can't be read. */
export async function listMachines(cli: HcCli): Promise<HcMachine[] | null> {
  const res = await cli(['machine', 'ls', '--json']);
  if (res.code !== 0) return null;
  try {
    const machines = JSON.parse(res.stdout)?.machines;
    return Array.isArray(machines) ? machines as HcMachine[] : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// devc prune
// ---------------------------------------------------------------------------------------------

/** The folder a devc machine's `--via` target names, or null for any other machine. */
export function machineFolder(m: HcMachine): string | null {
  if (m.via !== true || typeof m.target !== 'string') return null;
  if (typeof m.name !== 'string' || !m.name.startsWith('devc-')) return null;
  const at = m.target.lastIndexOf(` ${HC_VIA_SUBCOMMAND} '`);
  if (at < 0) return null;
  const quoted = m.target.slice(at + HC_VIA_SUBCOMMAND.length + 2);
  // One single-quoted word, `'` written as `'\''` (shellQuote's form).
  const match = /^'((?:[^']|'\\'')*)'$/.exec(quoted);
  return match ? match[1].replaceAll("'\\''", "'") : null;
}

/** What `devc prune` removes of herdr-core's: machine names and volume names. */
export interface HcPrunePlan {
  machines: string[];
  volumes: string[];
}

/**
 * devc's machines whose project folder has no container (running or stopped), and devc's state
 * volumes (`devc-<key>-hc`) whose key no such folder has. Never a devc-sbx machine (its target
 * is no `__hc-via`) or volume (`…-herdr-core`). Pure but for hashing.
 */
export async function hcPrunePlan(
  machines: readonly HcMachine[],
  volumes: readonly string[],
  containerFolders: readonly string[],
): Promise<HcPrunePlan> {
  const keys = new Set(
    await Promise.all(containerFolders.map((f) => projectKey(f))),
  );
  const folders = new Set(containerFolders.map((f) => f.toLowerCase()));
  const staleMachines = machines.flatMap((m) => {
    const folder = machineFolder(m);
    return folder !== null && !folders.has(folder.toLowerCase())
      ? [m.name]
      : [];
  });
  const staleVolumes = volumes.filter((v) => {
    const match = /^devc-(.+)-hc$/.exec(v);
    return match !== null && !v.startsWith('devc-sbx-') &&
      !keys.has(match[1]) &&
      hcStateVolumeName(match[1]) === v;
  });
  return { machines: staleMachines, volumes: staleVolumes };
}

/**
 * `herdr-core` for the CLI: on `PATH`, else `~/.local/bin/herdr-core`; null when neither is there.
 */
export async function findHerdrCore(
  path: string,
  home: string,
): Promise<string | null> {
  const candidates = [
    ...path.split(':').filter(Boolean).map((d) => join(d, 'herdr-core')),
    join(home, '.local/bin/herdr-core'),
  ];
  for (const c of candidates) {
    try {
      const s = await Deno.stat(c);
      if (s.isFile && s.mode !== null && (s.mode & 0o111) !== 0) return c;
    } catch { /* next */ }
  }
  return null;
}

/**
 * `devc prune`'s herdr-core half: removes (or, dry, only lists) {@link hcPrunePlan}'s machines
 * and volumes, returning a line per item. No `herdr-core` here: volumes only. Throws when
 * Docker can't be listed, so "docker is down" never reads as "no containers".
 */
export async function pruneHcState(
  dryRun: boolean,
  containerFolders: readonly string[],
  home: string,
  path: string,
): Promise<string[]> {
  const hcPath = await findHerdrCore(path, home);
  const cli = hcPath === null ? null : hcCliAt(hcPath);
  const machines = cli === null ? [] : (await listMachines(cli)) ?? [];
  const ls = await new Deno.Command('docker', {
    args: ['volume', 'ls', '--format', '{{.Name}}'],
    stdout: 'piped',
    stderr: 'inherit',
  }).output();
  if (ls.code !== 0) {
    throw new Error(`docker volume ls failed with exit code ${ls.code}`);
  }
  const volumes = new TextDecoder().decode(ls.stdout).split('\n')
    .map((l) => l.trim()).filter(Boolean);
  const plan = await hcPrunePlan(machines, volumes, containerFolders);
  const lines: string[] = [];
  const verb = dryRun ? 'would remove' : 'removed';
  for (const name of plan.machines) {
    if (!dryRun) {
      const res = await cli!(['machine', 'rm', name]);
      if (res.code !== 0) {
        lines.push(`could not remove herdr-core machine ${name}: ${why(res)}`);
        continue;
      }
    }
    lines.push(`${verb} herdr-core machine ${name}`);
  }
  for (const volume of plan.volumes) {
    if (!dryRun) {
      const rm = await new Deno.Command('docker', {
        args: ['volume', 'rm', volume],
        stdout: 'null',
        stderr: 'piped',
      }).output();
      if (rm.code !== 0) {
        lines.push(
          `could not remove volume ${volume}: ${
            new TextDecoder().decode(rm.stderr).trim().split('\n').at(-1)
          }`,
        );
        continue;
      }
    }
    lines.push(`${verb} volume ${volume}`);
  }
  return lines;
}
