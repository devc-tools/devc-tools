// devc-sbx: a sandbox for coding agents whose service credentials (GitHub, Jira, Claude) a proxy
// holds. See README.md. Help, usage errors and dispatch; the commands are in commands.ts.

import {
  build,
  defaultDeps,
  type Deps,
  down,
  exec,
  init,
  ls,
  POLICY_USAGE_LINE,
  policyCmd,
  rm,
  status,
  up,
  VERSION,
} from './commands.ts';
import { EXIT, SandboxError, usageError } from './errors.ts';
import {
  DEVCONTAINER_SUBCOMMAND,
  runEmbeddedDevcontainerCli,
} from '../../devc/devcontainer_selfexec.ts';

/** `devc-sbx --help`. */
export const USAGE =
  `devc-sbx — a sandbox for coding agents; a proxy holds the credentials for the services
they use (GitHub, Jira, Claude) and applies your rules to every request

Usage: devc-sbx <command> [options]

Commands:
  init                                write starter config files to ~/.config/devc-sbx/
  up      [PATH] [--name NAME]
                                      start a sandbox, or bring a running one in line with the config
                                      (PATH: mount that folder; none: a volume of its own)
  build   [PATH] [--name NAME]
                                      rebuild a sandbox (up, replacing a running one)
  down    [NAME]                      stop a sandbox (its volumes and state are kept)
  rm      [NAME] [--yes]              remove a sandbox with its volumes and state
  status  [NAME]                      show a sandbox, its workspace and its policy
  ls                                  list sandboxes
  policy  [SERVICE] [--name NAME] [--config] [--json]
                                      show the rules the proxy enforces (SERVICE: every
                                      group it has, the applied ones marked)
  exec    [NAME] [-- cmd…]            open a shell (or run a command) in a sandbox
  version                             print the version (also --version)

Options for every command:
  -h, --help                          show the command's help

NAME defaults to the sandbox for the current folder, else "default".
Run "devc-sbx help <command>" or "devc-sbx <command> --help" for details.

Exit codes: 0 ok, 1 failure, 2 bad arguments, config or folder,
3 Docker or gh missing, not running or not logged in.`;

/** Each command's `Usage:` line. */
const USAGE_LINE: Record<string, string> = {
  init: 'Usage: devc-sbx init',
  up: 'Usage: devc-sbx up [PATH] [--name NAME]',
  build: 'Usage: devc-sbx build [PATH] [--name NAME]',
  down: 'Usage: devc-sbx down [NAME]',
  rm: 'Usage: devc-sbx rm [NAME] [--yes]',
  status: 'Usage: devc-sbx status [NAME]',
  ls: 'Usage: devc-sbx ls',
  policy: POLICY_USAGE_LINE,
  exec: 'Usage: devc-sbx exec [NAME] [-- cmd…]',
  version: 'Usage: devc-sbx version',
};

/** `devc-sbx <command> --help`: the command's usage line and what it does. */
export const COMMAND_HELP: Record<string, string> = {
  init: `${USAGE_LINE.init}

Writes starter files to ~/.config/devc-sbx/ and never overwrites one that exists:
  config.jsonc   the services the sandbox may use (GitHub repos, Claude, Jira, your own)
                 and their rules, egress, agents, workspace (target, maxRepos), herdr
  devc.jsonc     your own devcontainer additions (Features, mounts, settings)`,
  up: `${USAGE_LINE.up}

Starts a sandbox. Without PATH, its workspace is a Docker volume of its own and nothing
on this machine is mounted. With PATH, that folder is mounted read-write as the
workspace; the git settings of its repos are made read-only.

In a sandbox home (a folder holding .devc-sbx/, here or above), without PATH: the
home's sandbox, named after it, with .devc-sbx/config.jsonc and devc.jsonc layered over
the global ones; it mounts the home's mount/ folder (workspace.source), or uses a
volume when there is none. PATH may not be a home or inside one.

If the sandbox is already running, brings it in line with the config: service rules
and credentials are applied to the running proxy, and its Herdr machine is added again
if it is missing. Changes that need a new container are listed; "devc-sbx build"
applies them.

Options:
  --name NAME      the sandbox's name (default: the folder's name with PATH, the
                   home's in a sandbox home, "default" otherwise); its Herdr
                   machine is devc-sbx-NAME

Needs Docker running, and "gh auth login" for GitHub.`,
  build: `${USAGE_LINE.build}

Like up, but replaces a running sandbox. Use it after changing agents, git, image,
workspace target, services added or removed, a service's credential.target, or
devc.jsonc, or after adding or removing repos in a mounted folder.`,
  down: `${USAGE_LINE.down}

Stops a sandbox and removes its containers. Volumes and state are kept;
"devc-sbx up" starts it again.`,
  rm: `${USAGE_LINE.rm}

Removes a sandbox with its volumes, state and Herdr machine, after listing them and
asking. A mounted folder is never touched.

Options:
  --yes   do not ask (required when not run from a terminal)`,
  status: `${USAGE_LINE.status}

Shows a sandbox's containers, workspace, repos and policy, and anything in the config it
does not match yet.`,
  ls: `${USAGE_LINE.ls}

Lists every sandbox on this machine: name, mode, state and workspace.`,
  policy: `${USAGE_LINE.policy}

Shows the rules the sandbox's proxy enforces, in each API's own terms: per service, the
groups applied with their methods and paths, GraphQL fields and git rules; then egress.
With SERVICE (github, claude, jira, egress or one of your own services), every group
that service has, each with what it lets the agent do and its rules, the applied ones
marked ✓. The proxy prints the rules: a running sandbox's, else its image's from the
policy last applied.

Options:
  --name NAME   the sandbox (default: the one for the current folder, else "default")
  --config      the rules config.jsonc would give at "devc-sbx up", without a sandbox;
                reads no credential
  --json        the rules as JSON: every group of every service, "applied" flagged

Needs Docker running.`,
  exec: `${USAGE_LINE.exec}

Opens a login shell in a sandbox. With "-- cmd…", runs cmd and exits with its exit code.`,
  version: `${USAGE_LINE.version}

Prints the version (also devc-sbx --version).`,
};

/** The two lines after an unknown command (and all there is with no command). */
const GENERAL_POINTER = [
  'Usage: devc-sbx <command> [options]',
  'Run "devc-sbx --help" for the list of commands.',
].join('\n');

interface Parsed {
  command: string;
  /** `up`/`build`'s PATH. */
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
  init: [],
  up: ['--name'],
  build: ['--name'],
  down: [],
  rm: ['--yes'],
  status: [],
  ls: [],
  policy: ['--name', '--config', '--json'],
  exec: [],
  version: [],
};

/** Commands whose one argument is a PATH, and those whose one argument is a NAME. */
const TAKES_PATH = ['up', 'build'];
const TAKES_NAME = ['down', 'rm', 'status', 'exec'];
/** Commands whose one argument is a SERVICE (the sandbox is then --name). */
const TAKES_SERVICE = ['policy'];

/** Exit 2: `devc-sbx: <message>`, the command's usage line, and where its help is. */
function commandUsageError(command: string, message: string): SandboxError {
  return usageError(
    [
      message,
      USAGE_LINE[command],
      `Run "devc-sbx ${command} --help" for details.`,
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
      if (flag === '--name') {
        const v = inline ?? rest[++i];
        if (v === undefined) {
          throw commandUsageError(command, '--name needs a value');
        }
        parsed.name = v;
      } else {
        if (inline !== undefined) {
          throw commandUsageError(command, `${flag} takes no value`);
        }
        parsed.flags.add(flag);
      }
      continue;
    }
    if (
      positional ||
      !(TAKES_PATH.includes(command) || TAKES_NAME.includes(command) ||
        TAKES_SERVICE.includes(command))
    ) {
      throw commandUsageError(
        command,
        `unexpected argument "${a}" for ${command}`,
      );
    }
    if (TAKES_PATH.includes(command)) parsed.path = a;
    else if (TAKES_SERVICE.includes(command)) parsed.service = a;
    else parsed.name = a;
    positional = true;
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
    io.out(`devc-sbx ${VERSION}`);
    return EXIT.ok;
  }
  const p = parseArgs(argv);
  if (p.help) {
    io.out(COMMAND_HELP[p.command]);
    return EXIT.ok;
  }
  if (p.command === 'version') {
    io.out(`devc-sbx ${VERSION}`);
    return EXIT.ok;
  }
  const d = deps ?? defaultDeps();
  switch (p.command) {
    case 'init':
      return await init(d);
    case 'up':
      return await up(d, p.path, { name: p.name });
    case 'build':
      return await build(d, p.path, { name: p.name });
    case 'down':
      return await down(d, p.name);
    case 'rm':
      return await rm(d, p.name, { yes: p.flags.has('--yes') });
    case 'status':
      return await status(d, p.name);
    case 'ls':
      return await ls(d);
    case 'policy':
      return await policyCmd(d, p.service, {
        name: p.name,
        config: p.flags.has('--config'),
        json: p.flags.has('--json'),
      });
    case 'exec':
      return await exec(d, p.name, p.cmd);
  }
  throw unknownCommand(p.command);
}

/** The text a failure prints on stderr: `devc-sbx: <message>`, or a bare one as it is. */
export function errorText(err: unknown): { text: string; code: number } {
  if (err instanceof SandboxError) {
    return {
      text: err.bare ? err.message : `devc-sbx: ${err.message}`,
      code: err.code,
    };
  }
  return {
    text: `devc-sbx: ${err instanceof Error ? err.stack : err}`,
    code: EXIT.runtime,
  };
}

if (import.meta.main && Deno.args[0] === DEVCONTAINER_SUBCOMMAND) {
  // The child half of the devcontainer runner (see devc/devcontainer_selfexec.ts): never returns.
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
