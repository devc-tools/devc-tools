// devc-sbx: a devcontainer sandbox whose GitHub access goes through a credential-injecting
// proxy. See README.md.

import {
  build,
  defaultDeps,
  type Deps,
  down,
  exec,
  init,
  ls,
  reload,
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

export const USAGE =
  `devc-sbx — a sandbox for agents whose GitHub access goes through a proxy

Usage:
  devc-sbx init                         write a starter ~/.config/devc-sbx/config.jsonc
  devc-sbx up [PATH] [--name NAME]      start a sandbox (PATH: mount that folder; none: a
                                        volume of its own, the sandbox "default")
  devc-sbx build [PATH] [--name NAME]   rebuild it: up, replacing it if it is running
  devc-sbx down [NAME]                  stop and remove it (volumes kept)
  devc-sbx rm [NAME] [--yes]            remove it with its volumes and state (asks first)
  devc-sbx status [NAME]                containers, workspace, repos, policy
  devc-sbx ls                           list sandboxes
  devc-sbx reload [NAME]                re-read repo rules and the GitHub token
  devc-sbx exec [NAME] [-- cmd…]        a shell (or cmd) in the sandbox
  devc-sbx version

NAME defaults to the sandbox for the current folder, else "default".

Exit codes: 0 ok, 1 failure, 2 bad arguments/config/folder, 3 Docker or gh missing or
logged out.`;

interface Parsed {
  command: string;
  /** `up`/`build`'s PATH. */
  path?: string;
  /** `--name` for `up`/`build`; the NAME argument for the other commands. */
  name?: string;
  flags: Set<string>;
  cmd: string[];
}

const FLAGS: Record<string, string[]> = {
  init: [],
  up: ['--name'],
  build: ['--name'],
  down: [],
  rm: ['--yes'],
  status: [],
  ls: [],
  reload: [],
  exec: [],
  version: [],
};

/** Commands whose one argument is a PATH, and those whose one argument is a NAME. */
const TAKES_PATH = ['up', 'build'];
const TAKES_NAME = ['down', 'rm', 'status', 'reload', 'exec'];

/** Parses argv. Throws (exit 2) on anything it does not know, `-p`/`--profile` included. */
export function parseArgs(argv: string[]): Parsed {
  const [command, ...rest] = argv;
  if (command === undefined) throw usageError(`no command\n\n${USAGE}`);
  if (!(command in FLAGS)) {
    throw usageError(`unknown command "${command}"\n\n${USAGE}`);
  }
  const parsed: Parsed = { command, flags: new Set(), cmd: [] };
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
        throw usageError(`unknown option "${a}" for ${command}`);
      }
      if (flag === '--name') {
        const v = inline ?? rest[++i];
        if (v === undefined) throw usageError('--name needs a value');
        parsed.name = v;
      } else {
        if (inline !== undefined) throw usageError(`${flag} takes no value`);
        parsed.flags.add(flag);
      }
      continue;
    }
    if (positional) throw usageError(`unexpected argument "${a}"`);
    if (TAKES_PATH.includes(command)) parsed.path = a;
    else if (TAKES_NAME.includes(command)) parsed.name = a;
    else throw usageError(`unexpected argument "${a}"`);
    positional = true;
  }
  return parsed;
}

export async function run(argv: string[], deps?: Deps): Promise<number> {
  if (argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    console.log(USAGE);
    return EXIT.ok;
  }
  const p = parseArgs(argv);
  if (p.command === 'version') {
    console.log(`devc-sbx ${VERSION}`);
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
    case 'reload':
      return await reload(d, p.name);
    case 'exec':
      return await exec(d, p.name, p.cmd);
  }
  throw usageError(`unknown command "${p.command}"`);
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
    if (err instanceof SandboxError) {
      console.error(`devc-sbx: ${err.message}`);
      code = err.code;
    } else {
      console.error(`devc-sbx: ${err instanceof Error ? err.stack : err}`);
      code = EXIT.runtime;
    }
  }
  Deno.exit(code);
}
