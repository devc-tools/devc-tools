// devc-sbx: a sandbox for coding agents whose service credentials (GitHub, Jira, Claude) a proxy
// holds. See README.md. Help, usage errors and dispatch; the commands are in commands.ts.

import { PROG } from './prog.ts';
import {
  build,
  clone,
  connection,
  defaultDeps,
  type Deps,
  down,
  exec,
  init,
  initHome,
  ls,
  POLICY_USAGE_LINE,
  policyCmd,
  pull,
  rm,
  status,
  up,
} from './commands.ts';
import { versionLine } from './version_info.ts';
import { EXIT, SandboxError, usageError } from './errors.ts';
import {
  DEVCONTAINER_SUBCOMMAND,
  runEmbeddedDevcontainerCli,
} from '../../devcontainer-selfexec/devcontainer_selfexec.ts';

/** `devc-sbx --help`. */
export const USAGE =
  `devc-sbx — a sandbox for coding agents; a proxy holds the credentials for the services
they use (GitHub, Jira, Claude) and applies your rules to every request

Usage: ${PROG} <command> [options]

Commands:
  init    --global                    write starter config files to ~/.config/devc-sbx/
  init    (--host | --volume) [--path P]
                                      make the current folder (or P) a sandbox home
  up      [--path P] [--name NAME]
                                      start the home's sandbox, or bring a running one in
                                      line with the config
  build   [--path P] [--name NAME]
                                      rebuild a sandbox (up, replacing a running one)
  clone   [NAME]                      clone the repos in workspace.repos a sandbox lacks
  down    [NAME]                      stop a sandbox (its volumes and state are kept)
  rm      [NAME] [--yes]              remove a sandbox with its volumes and state
  status  [NAME]                      show a sandbox, its workspace and its policy
  ls      [--json]                    list sandboxes
  policy  [SERVICE] [--name NAME] [--config] [--json]
                                      show the rules the proxy enforces (SERVICE: every
                                      group it has, the applied ones marked)
  exec    [NAME] [-- cmd…]            open a shell (or run a command) in a sandbox
  connection [NAME]                   how to reach a running sandbox, as JSON (for programs)
  pull                                get the proxy image this devc-sbx uses
  version                             print the version (also --version)

Options for every command:
  -h, --help                          show the command's help

NAME defaults to the sandbox of the sandbox home holding the current folder.
Run "${PROG} help <command>" or "${PROG} <command> --help" for details.

Exit codes: 0 ok, 1 failure, 2 bad arguments, config or folder,
3 Docker or gh missing, not running or not logged in.`;

/** Each command's `Usage:` line. */
const USAGE_LINE: Record<string, string> = {
  init:
    `Usage: ${PROG} init --global | ${PROG} init (--host | --volume) [--path P]`,
  up: `Usage: ${PROG} up [--path P] [--name NAME]`,
  build: `Usage: ${PROG} build [--path P] [--name NAME]`,
  clone: `Usage: ${PROG} clone [NAME]`,
  down: `Usage: ${PROG} down [NAME]`,
  rm: `Usage: ${PROG} rm [NAME] [--yes]`,
  status: `Usage: ${PROG} status [NAME]`,
  ls: `Usage: ${PROG} ls [--json]`,
  policy: POLICY_USAGE_LINE,
  exec: `Usage: ${PROG} exec [NAME] [-- cmd…]`,
  connection: `Usage: ${PROG} connection [NAME]`,
  pull: `Usage: ${PROG} pull`,
  version: `Usage: ${PROG} version`,
};

/** `devc-sbx <command> --help`: the command's usage line and what it does. */
export const COMMAND_HELP: Record<string, string> = {
  init: `${USAGE_LINE.init}

Every sandbox comes from a sandbox home: a folder holding .devc-sbx/ (its own
settings, merged over the global ones) and mount/ (mounted in the sandbox).

--host or --volume makes the current folder (or P; created when missing) a home,
choosing where its sandbox's workspace is (fixed when the sandbox is created):
  --host     mount/ is the workspace, at /workspaces (workspace.target); what agents
             write lands on this machine
  --volume   a Docker volume of the sandbox's own is the workspace; mount/ is at
             /host, for handing files back and forth
It writes .devc-sbx/config.jsonc (setting workspace.mode), .devc-sbx/devc.jsonc and
mount/. Git repos cloned into mount/ are frozen in the sandbox (git settings read-only).
A home cannot be /, your home folder, inside a folder a sandbox mounts, or inside
(or holding) another home.

--global writes the starter files every sandbox uses to ~/.config/devc-sbx/:
  config.jsonc   the services the sandbox may use (GitHub repos, Claude, Jira, your own)
                 and their rules, egress, agents, workspace (target, maxRepos), herdr
  devc.jsonc     your own devcontainer additions (Features, mounts, settings)

Never overwrites a file that exists.

Options:
  --global         the global starter files
  --host           a home whose mount/ is the workspace
  --volume         a home whose workspace is a volume, mount/ at /host
  --path P         the folder to make a home (default: the current folder)`,
  up: `${USAGE_LINE.up}

Starts the sandbox of the sandbox home holding the current folder (or P), named after
the home; "${PROG} init" makes a home. Its config is the home's .devc-sbx/config.jsonc
and devc.jsonc layered over the global ones. The home's mount/ is mounted read-write:
as the workspace (workspace.mode "host"), or at /host beside a Docker volume
workspace ("volume"); the git settings of its repos are made read-only. The mode is
fixed when the sandbox is created.

If the sandbox is already running, brings it in line with the config: service rules
and credentials are applied to the running proxy, and its Herdr machine is added again
if it is missing. Changes that need a new container are listed; "${PROG} build"
applies them.

Options:
  --path P         a folder in the sandbox home (default: the current folder)
  --name NAME      the sandbox's name (default: the home's); its Herdr machine is
                   devc-sbx-NAME. An existing NAME starts that sandbox from anywhere;
                   a new one is another sandbox from this home (sharing its mount/)

Needs Docker running, and "gh auth login" for GitHub.`,
  build: `${USAGE_LINE.build}

Like up, but replaces a running sandbox. Use it after changing agents, git, image,
workspace target, services added or removed, a service's credential.target, or
devc.jsonc, or after adding or removing repos in the home's mount/.`,
  clone: `${USAGE_LINE.clone}

Clones, in a running sandbox, each repo in the config's workspace.repos that is not in
its workspace yet, at the path given there. What is already there is never changed: a
checkout of another repo is reported and left as it is. Cloning goes through the proxy,
so a private repo must also be listed under services.github.repos.

Exits 1 when a repo could not be cloned; the others still are.`,
  down: `${USAGE_LINE.down}

Stops a sandbox and removes its containers. Volumes and state are kept;
"${PROG} up" starts it again.`,
  rm: `${USAGE_LINE.rm}

Removes a sandbox with its volumes, state and Herdr machine, after listing them and
asking. The sandbox home and its mount/ are never touched.

Options:
  --yes   do not ask (required when not run from a terminal)`,
  status: `${USAGE_LINE.status}

Shows a sandbox's containers, workspace, repos and policy, and anything in the config it
does not match yet.`,
  ls: `${USAGE_LINE.ls}

Lists every sandbox on this machine: name, mode, state and workspace.

Options:
  --json   one JSON document for programs: {"version": 1, "sandboxes": [...]}, each
           with name, mode, home, folder, state ("running" or "stopped") and
           containerId (null when there is no sandbox container); a sandbox from an
           older devc-sbx is only {"name", "older": true}`,
  policy: `${USAGE_LINE.policy}

Shows the rules the sandbox's proxy enforces, in each API's own terms: per service, the
groups applied with their methods and paths, GraphQL fields and git rules; then egress.
With SERVICE (github, claude, jira, gcloud, cloudflare, egress or one of your own services),
every group that service has, each with what it lets the agent do and its rules, the applied ones
marked ✓. The proxy prints the rules: a running sandbox's, else its image's from the
policy last applied.

Options:
  --name NAME   the sandbox (default: the one for the current folder, else "default")
  --config      the rules config.jsonc would give at "${PROG} up", without a sandbox;
                reads no credential
  --json        the rules as JSON: every group of every service, "applied" flagged

Needs Docker running.`,
  exec: `${USAGE_LINE.exec}

Opens a login shell in a sandbox. With "-- cmd…", runs cmd and exits with its exit code.`,
  connection: `${USAGE_LINE.connection}

Prints how to reach a running sandbox as one JSON document, for programs that exec
into it themselves: version (1), name, mode, home, folder, containerId, remoteUser,
remoteWorkspaceFolder, remoteEnv, and githubRepos (the services.github.repos keys
the proxy has rules for, patterns such as "acme/*" as written, sorted). Runs nothing
in the sandbox. NAME and failures are as for exec.

A program refuses a document whose version it does not know; adding a field keeps
the version.`,
  pull: `${USAGE_LINE.pull}

Gets the proxy image this devc-sbx uses, so the next "${PROG} up" need not: pulls the
released image when it is missing (from a checkout, builds the local one when its
source changed). The installer runs it.`,
  version: `${USAGE_LINE.version}

Prints the version (also ${PROG} --version).`,
};

/** The two lines after an unknown command (and all there is with no command). */
const GENERAL_POINTER = [
  `Usage: ${PROG} <command> [options]`,
  `Run "${PROG} --help" for the list of commands.`,
].join('\n');

interface Parsed {
  command: string;
  /** `--path` for `init`/`up`/`build`. */
  path?: string;
  /** `--name` for `up`/`build`/`policy`; the NAME argument for the other commands. */
  name?: string;
  /** `policy`'s SERVICE. */
  service?: string;
  flags: Set<string>;
  cmd: string[];
  /** `--help`/`-h` anywhere among the command's arguments: show its help, do nothing else. */
  help?: boolean;
}

const FLAGS: Record<string, string[]> = {
  init: ['--global', '--host', '--volume', '--path'],
  up: ['--path', '--name'],
  build: ['--path', '--name'],
  clone: [],
  down: [],
  rm: ['--yes'],
  status: [],
  ls: ['--json'],
  policy: ['--name', '--config', '--json'],
  exec: [],
  connection: [],
  pull: [],
  version: [],
};

/** Commands whose one argument is a NAME. */
const TAKES_NAME = ['clone', 'down', 'rm', 'status', 'exec', 'connection'];
/** Commands whose one argument is a SERVICE (the sandbox is then --name). */
const TAKES_SERVICE = ['policy'];

/** Exit 2: `devc-sbx: <message>`, the command's usage line, and where its help is. */
function commandUsageError(command: string, message: string): SandboxError {
  return usageError(
    [
      message,
      USAGE_LINE[command],
      `Run "${PROG} ${command} --help" for details.`,
    ].join('\n'),
  );
}

function unknownCommand(command: string): SandboxError {
  return usageError(`unknown command "${command}"\n${GENERAL_POINTER}`);
}

/** Parses argv. Throws (exit 2) on anything it does not know, `-p`/`--profile` included. */
export function parseArgs(argv: string[]): Parsed {
  const [command, ...rest] = argv;
  if (command === undefined) {
    throw new SandboxError(GENERAL_POINTER, EXIT.usage, { bare: true });
  }
  if (!(command in FLAGS)) throw unknownCommand(command);
  const parsed: Parsed = { command, flags: new Set(), cmd: [] };
  // --help wins over any other argument (not over exec's command after "--").
  const own = command === 'exec' && rest.includes('--')
    ? rest.slice(0, rest.indexOf('--'))
    : rest;
  if (own.some((a) => a === '--help' || a === '-h')) {
    return { ...parsed, help: true };
  }
  let positional = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--' && command === 'exec') {
      parsed.cmd = rest.slice(i + 1);
      break;
    }
    if (a.startsWith('-')) {
      const [flag, inline] = a.split(/=(.*)/s, 2);
      if (!FLAGS[command].includes(flag)) {
        throw commandUsageError(
          command,
          `unknown option "${a}" for ${command}`,
        );
      }
      if (flag === '--name' || flag === '--path') {
        const v = inline ?? rest[++i];
        if (v === undefined) {
          throw commandUsageError(command, `${flag} needs a value`);
        }
        if (flag === '--name') parsed.name = v;
        else parsed.path = v;
      } else {
        if (inline !== undefined) {
          throw commandUsageError(command, `${flag} takes no value`);
        }
        parsed.flags.add(flag);
      }
      continue;
    }
    if (command === 'up' || command === 'build') {
      throw commandUsageError(
        command,
        `${command} takes no PATH; run it in a sandbox home, or use --path`,
      );
    }
    if (
      positional ||
      !(TAKES_NAME.includes(command) || TAKES_SERVICE.includes(command))
    ) {
      throw commandUsageError(
        command,
        `unexpected argument "${a}" for ${command}`,
      );
    }
    if (TAKES_SERVICE.includes(command)) parsed.service = a;
    else parsed.name = a;
    positional = true;
  }
  if (command === 'init') {
    const modes = ['--global', '--host', '--volume'].filter((f) =>
      parsed.flags.has(f)
    );
    if (modes.length === 0) {
      throw commandUsageError(
        command,
        'init needs --host or --volume (a sandbox home here), or --global (the global config)',
      );
    }
    if (modes.length > 1) {
      throw commandUsageError(
        command,
        `${modes.join(' and ')} cannot be used together`,
      );
    }
    if (modes[0] === '--global' && parsed.path !== undefined) {
      throw commandUsageError(
        command,
        '--global and --path cannot be used together',
      );
    }
  }
  return parsed;
}

/** Where `run` prints help and the version. */
export interface Io {
  out(line: string): void;
}

/** Runs one command line; help, version and the commands. Throws a command's failure. */
export async function run(
  argv: string[],
  deps?: Deps,
  io: Io = { out: (l) => console.log(l) },
): Promise<number> {
  const [first, ...rest] = argv;
  if (first === '-h' || first === '--help') {
    io.out(USAGE);
    return EXIT.ok;
  }
  if (first === 'help') {
    if (rest.length === 0) {
      io.out(USAGE);
      return EXIT.ok;
    }
    if (!(rest[0] in COMMAND_HELP)) throw unknownCommand(rest[0]);
    io.out(COMMAND_HELP[rest[0]]);
    return EXIT.ok;
  }
  if (first === '--version') {
    io.out(versionLine());
    return EXIT.ok;
  }
  const p = parseArgs(argv);
  if (p.help) {
    io.out(COMMAND_HELP[p.command]);
    return EXIT.ok;
  }
  if (p.command === 'version') {
    io.out(versionLine());
    return EXIT.ok;
  }
  const d = deps ?? defaultDeps();
  switch (p.command) {
    case 'init':
      return p.flags.has('--global') ? await init(d) : await initHome(
        d,
        p.flags.has('--host') ? 'host' : 'volume',
        p.path,
      );
    case 'up':
      return await up(d, p.path, { name: p.name });
    case 'build':
      return await build(d, p.path, { name: p.name });
    case 'clone':
      return await clone(d, p.name);
    case 'down':
      return await down(d, p.name);
    case 'rm':
      return await rm(d, p.name, { yes: p.flags.has('--yes') });
    case 'status':
      return await status(d, p.name);
    case 'ls':
      return await ls(d, { json: p.flags.has('--json') });
    case 'policy':
      return await policyCmd(d, p.service, {
        name: p.name,
        config: p.flags.has('--config'),
        json: p.flags.has('--json'),
      });
    case 'exec':
      return await exec(d, p.name, p.cmd);
    case 'connection':
      return await connection(d, p.name);
    case 'pull':
      return await pull(d);
  }
  throw unknownCommand(p.command);
}

/** The text a failure prints on stderr: `devc-sbx: <message>`, or a bare one as it is. */
export function errorText(err: unknown): { text: string; code: number } {
  if (err instanceof SandboxError) {
    return {
      text: err.bare ? err.message : `${PROG}: ${err.message}`,
      code: err.code,
    };
  }
  return {
    text: `${PROG}: ${err instanceof Error ? err.stack : err}`,
    code: EXIT.runtime,
  };
}

if (import.meta.main && Deno.args[0] === DEVCONTAINER_SUBCOMMAND) {
  // The child half of the devcontainer runner (see
  // devcontainer-selfexec/devcontainer_selfexec.ts): never returns.
  await runEmbeddedDevcontainerCli(Deno.args.slice(1));
}

if (import.meta.main) {
  let code: number;
  try {
    code = await run(Deno.args);
  } catch (err) {
    const e = errorText(err);
    console.error(e.text);
    code = e.code;
  }
  Deno.exit(code);
}
