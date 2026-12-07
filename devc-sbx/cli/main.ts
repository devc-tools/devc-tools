// devc-sbx: a devcontainer sandbox whose GitHub access goes through a credential-injecting
// proxy. See README.md.

import {
  audit,
  defaultDeps,
  type Deps,
  down,
  exec,
  init,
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
  devc-sbx init                             write a starter ~/.config/devc-sbx/config.jsonc
  devc-sbx up [folder] [--max-repos N]      start the sandbox for folder (default: here)
  devc-sbx down [folder] [--accept-audit]   stop and remove it, then audit git metadata
  devc-sbx rm [folder] [--yes]              remove it with its volumes and state (asks first)
  devc-sbx status [folder]                  containers, workspace, repos, policy, audit
  devc-sbx audit [folder] [--accept]        compare git metadata with the snapshot
  devc-sbx reload [folder]                  re-read repo rules and the GitHub token
  devc-sbx exec [folder] [-- cmd…]          a shell (or cmd) in the sandbox
  devc-sbx version

Exit codes: 0 ok, 1 failure, 2 bad arguments/config/folder, 3 Docker or gh missing or
logged out, 4 the audit found changes.`;

interface Parsed {
  command: string;
  folder?: string;
  flags: Set<string>;
  maxRepos?: number;
  cmd: string[];
}

const FLAGS: Record<string, string[]> = {
  init: [],
  up: ['--max-repos'],
  down: ['--accept-audit'],
  rm: ['--yes'],
  status: [],
  audit: ['--accept'],
  reload: [],
  exec: [],
  version: [],
};

/** Parses argv. Throws (exit 2) on anything it does not know, `-p`/`--profile` included. */
export function parseArgs(argv: string[]): Parsed {
  const [command, ...rest] = argv;
  if (command === undefined) throw usageError(`no command\n\n${USAGE}`);
  if (!(command in FLAGS)) {
    throw usageError(`unknown command "${command}"\n\n${USAGE}`);
  }
  const parsed: Parsed = { command, flags: new Set(), cmd: [] };
  const takesFolder = !['init', 'version'].includes(command);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--' && command === 'exec') {
      parsed.cmd = rest.slice(i + 1);
      break;
    }
    if (a.startsWith('-')) {
      const [name, inline] = a.split(/=(.*)/s, 2);
      if (!FLAGS[command].includes(name)) {
        throw usageError(`unknown option "${a}" for ${command}`);
      }
      if (name === '--max-repos') {
        const v = inline ?? rest[++i];
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1) {
          throw usageError('--max-repos needs a positive whole number');
        }
        parsed.maxRepos = n;
      } else {
        if (inline !== undefined) throw usageError(`${name} takes no value`);
        parsed.flags.add(name);
      }
      continue;
    }
    if (!takesFolder || parsed.folder !== undefined) {
      throw usageError(`unexpected argument "${a}"`);
    }
    parsed.folder = a;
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
      return await up(d, p.folder, { maxRepos: p.maxRepos });
    case 'down':
      return await down(d, p.folder, {
        acceptAudit: p.flags.has('--accept-audit'),
      });
    case 'rm':
      return await rm(d, p.folder, { yes: p.flags.has('--yes') });
    case 'status':
      return await status(d, p.folder);
    case 'audit':
      return await audit(d, p.folder, { accept: p.flags.has('--accept') });
    case 'reload':
      return await reload(d, p.folder);
    case 'exec':
      return await exec(d, p.folder, p.cmd);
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
