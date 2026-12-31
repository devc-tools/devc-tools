// Clap-style help/version text for the `devc` CLI. Kept as a pure module (no argv, no IO) so the
// text and the help-detection logic are unit-testable; `main.ts` wires it into argv dispatch.
// The command help blocks mirror `.plans/design/devc-design.md` (the source of truth) verbatim.

/** CLI version. Single source of truth — the compiled binary cannot read `deno.json` at runtime. */
export const VERSION = '0.34.0';

/** The eighteen subcommands, in the order they appear in the top-level `Commands:` list. */
export const COMMANDS: { name: string; summary: string }[] = [
  {
    name: 'init',
    summary: 'Scaffold the default dev container config into the project',
  },
  {
    name: 'config',
    summary: 'Configure the source/skills mounts for the current project (TUI)',
  },
  {
    name: 'attach',
    summary: 'Attach to the dev container for the current project',
  },
  {
    name: 'claude',
    summary: 'Launch Claude inside the dev container for the current project',
  },
  {
    name: 'copilot',
    summary:
      'Launch GitHub Copilot CLI inside the dev container for the current project',
  },
  {
    name: 'pi',
    summary: 'Launch pi inside the dev container for the current project',
  },
  {
    name: 'herdr',
    summary: 'Launch herdr inside the dev container for the current project',
  },
  { name: 'up', summary: 'Start the dev container for the current project' },
  {
    name: 'build',
    summary: 'Rebuild the dev container for the current project',
  },
  {
    name: 'exec',
    summary:
      'Execute a command inside the dev container for the current project',
  },
  { name: 'mounts', summary: 'List container mounts for the current project' },
  { name: 'stop', summary: 'Stop the dev container for the current project' },
  { name: 'down', summary: 'Remove the dev container for the current project' },
  {
    name: 'prune',
    summary:
      'Remove bridge files, herdr-core machines and volumes no container uses',
  },
  {
    name: 'status',
    summary: 'Show dev container status for the current project',
  },
  {
    name: 'web',
    summary: 'Serve a browser UI for the terminals in running dev containers',
  },
  {
    name: 'time',
    summary: 'Show time spent by you and by agents, from devc web',
  },
  {
    name: 'git',
    summary: "Push a repo's branch from the host, after seeing what goes out",
  },
];

/** The top-level `devc --help` block (also shown for a bare `devc`). */
export function topLevelHelp(): string {
  const width = Math.max(...COMMANDS.map((c) => c.name.length));
  const commandLines = COMMANDS
    .map((c) => `  ${c.name.padEnd(width)}   ${c.summary}`)
    .join('\n');
  return [
    'Usage: devc [OPTIONS] <COMMAND>',
    '',
    'Options:',
    '  -h, --help     Print help',
    '  -V, --version  Print version',
    '',
    'Commands:',
    commandLines,
    '',
    'Run "devc <COMMAND> --help" for more information on a command.',
  ].join('\n');
}

/** Per-command help blocks, keyed by command name — verbatim from the design doc. */
export const COMMAND_HELP: Record<string, string> = {
  init: [
    'Usage: devc init [PATH]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '  -h, --help  Print help',
  ].join('\n'),

  config: [
    'Usage: devc config [PATH] [--global | --repo]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '      --global  Reconfigure the code/skills folder roots only, then exit',
    "      --repo    Configure the overlay shared by every checkout of PATH's git repository",
    '  -h, --help    Print help',
  ].join('\n'),

  attach: [
    'Usage: devc attach [PATH] [OPTIONS]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '      --build      Force a rebuild before attaching',
    '      --no-clear   Do not clear the screen before starting the TUI',
    '      --cwd <PATH> Start in PATH instead of the workspace folder — a',
    '                   container path, or a host path, which wins when a',
    '                   value could be read as either',
    '  -h, --help       Print help',
  ].join('\n'),

  claude: [
    'Usage: devc claude [PATH] [OPTIONS] [-- EXTRA_ARGS...]',
    '',
    'Arguments:',
    '  [PATH]         Path to the project (default: current directory)',
    '  [EXTRA_ARGS]   Additional arguments forwarded to Claude',
    '                 (everything after --)',
    '',
    'Options:',
    '      --cwd <PATH>  Start in PATH instead of the workspace folder — a',
    '                    container path, or a host path, which wins when a',
    '                    value could be read as either',
    '  -h, --help        Print help',
  ].join('\n'),

  copilot: [
    'Usage: devc copilot [PATH] [OPTIONS] [-- EXTRA_ARGS...]',
    '',
    'Arguments:',
    '  [PATH]         Path to the project (default: current directory)',
    '  [EXTRA_ARGS]   Additional arguments forwarded to Copilot',
    '                 (everything after --)',
    '',
    'Options:',
    '      --cwd <PATH>  Start in PATH instead of the workspace folder — a',
    '                    container path, or a host path, which wins when a',
    '                    value could be read as either',
    '  -h, --help        Print help',
  ].join('\n'),

  pi: [
    'Usage: devc pi [PATH] [OPTIONS] [-- EXTRA_ARGS...]',
    '',
    'Arguments:',
    '  [PATH]         Path to the project (default: current directory)',
    '  [EXTRA_ARGS]   Additional arguments forwarded to pi',
    '                 (everything after --)',
    '',
    'Options:',
    '      --cwd <PATH>  Start in PATH instead of the workspace folder — a',
    '                    container path, or a host path, which wins when a',
    '                    value could be read as either',
    '  -h, --help        Print help',
  ].join('\n'),

  herdr: [
    'Usage: devc herdr [PATH] [OPTIONS] [-- EXTRA_ARGS...]',
    '',
    'Arguments:',
    '  [PATH]         Path to the project (default: current directory)',
    '  [EXTRA_ARGS]   Additional arguments forwarded to herdr',
    '                 (everything after --)',
    '                 Without --session, --remote or a subcommand, herdr',
    '                 runs as `herdr --session devc` (deletable, unlike the',
    '                 default session)',
    '',
    'Options:',
    '      --cwd <PATH>  Start in PATH instead of the workspace folder — a',
    '                    container path, or a host path, which wins when a',
    '                    value could be read as either',
    '  -h, --help        Print help',
  ].join('\n'),

  up: [
    'Usage: devc up [PATH] [OPTIONS]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '      --print-config      Print the effective devcontainer.json and exit',
    '      --json              Output container status as JSON',
    '      --bridge-allow LIST Let this container use devc-bridge capabilities',
    '                          (gh-push, gh-pr-read, gh-pr-reply,',
    '                          gh-pr-pending-review, gh-pr-viewed,',
    '                          gh-pr-resolve, gh-pr-resolve-copilot,',
    '                          gh-pr-request-review, task-add;',
    "                          gh or 'gh-*' for the gh- ones),",
    '                          comma-separated, or none to remove any earlier',
    '                          grant. With it, only the flags count. Without',
    '                          it, the defaults in ~/.config/devc/config.jsonc',
    '                          (or config.json) are granted: each repo its',
    '                          bridgeRepoAllow entry, else bridgeDefaultAllow,',
    '                          and other mounted repos with an entry are',
    '                          pinned too; any earlier grant is removed when',
    '                          neither is set',
    '      --bridge-repo PATH  Also pin the repo at host PATH, a git-protected',
    '                          mount of this workspace, so the capabilities',
    '                          act on it too; repeatable (at most 15), not',
    '                          with --bridge-allow none; without',
    '                          --bridge-allow it takes the defaults',
    '  -h, --help              Print help',
  ].join('\n'),

  build: [
    'Usage: devc build [PATH] [OPTIONS]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '      --no-cache          Rebuild the image without the Docker layer cache',
    '      --json              Output container status as JSON',
    '      --bridge-allow LIST',
    '      --bridge-repo PATH  As for `devc up`',
    '  -h, --help              Print help',
  ].join('\n'),

  exec: [
    'Usage: devc exec [PATH] [OPTIONS] -- <CMD...>',
    '',
    'Arguments:',
    '  [PATH]          Path to the project (default: current directory)',
    '  <CMD>...        Command (with arguments) to execute in the container',
    '',
    'Options:',
    '      --cwd <DIR>   Working directory inside the container',
    '      --env K=V     Environment variable(s) to set (repeatable)',
    '  -h, --help        Print help',
  ].join('\n'),

  mounts: [
    'Usage: devc mounts [PATH] [OPTIONS]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '      --json   Output mounts as JSON',
    '  -h, --help   Print help',
  ].join('\n'),

  stop: [
    'Usage: devc stop [PATH]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '  -h, --help  Print help',
  ].join('\n'),

  down: [
    'Usage: devc down [PATH]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '  -h, --help  Print help',
    '',
    "Also removes this project's devc-bridge key dir and policy.",
  ].join('\n'),

  prune: [
    'Usage: devc prune [OPTIONS]',
    '',
    'Options:',
    '      --dry-run   Print what would be removed, and remove nothing',
    '  -h, --help      Print help',
    '',
    'Removes every ~/.config/devc-bridge/keys/<key>/ and policy/<key>.conf that no',
    'container (running or stopped) maps to, and the herdr-core machines (devc-…) and',
    'state volumes (devc-<key>-hc) of projects with no container. `devc down` keeps',
    'those, so the next `up` gets its terminals back. Removes nothing if docker is',
    'unreachable.',
  ].join('\n'),

  status: [
    'Usage: devc status [PATH]',
    '',
    'Arguments:',
    '  [PATH]  Path to the project (default: current directory)',
    '',
    'Options:',
    '  -h, --help  Print help',
    '',
    'Prints the container state, then a git-protection line per bind-mounted repo:',
    '  protected   .git is a mountpoint; .git/config and .git/hooks are read-only',
    '  MISMATCH    protection is configured but the container does not have it',
    '              (a mount you declared on the same target, or a container',
    '               created before the mounts existed — rebuild with `devc build`)',
    '  UNSUPPORTED an umbrella mount of a folder of repos — bind each repo instead',
    '  UNPROTECTED a mounted git dir with no hooks directory',
    'Set "gitProtect": false in devc.jsonc to turn the whole control off.',
    '',
    "Then the devc-bridge lines: this project's key, whether its token is present,",
    'and the devc-bridge capabilities and pins in force — or "absent" when there are',
    'none. When the pinned repos hold different grants, each repo line ends with its',
    'own.',
  ].join('\n'),

  web: [
    'Usage: devc web [--port N] [--no-open] [--live] [--live-yolo] [--source DIR]',
    '                [--desktop-channel]',
    '',
    'Options:',
    '  --port N        Port to listen on, on 127.0.0.1 and the config\'s "webLan" address',
    '                  (default: 48228)',
    "  --no-open       Don't open the page in the default browser",
    '  --live          Serve the page of the devc-tools checkout named by "webSource" in',
    '                  ~/.config/devc/config.jsonc (or config.json), reloading on change.',
    '                  The server stays the built-in one, and starts no containers, adds',
    '                  no projects and pins none (without --live: the built-in page,',
    '                  whatever the config says)',
    "  --live-yolo     --live, plus the checkout's server code, restarted on each change that",
    '                  passes deno check. That code runs on this machine as you: use it',
    '                  only while working on the server',
    '  --source DIR    Use this checkout\'s devc/ directory instead of "webSource"',
    '                  (implies --live)',
    "  --desktop-channel  devc-desktop's channel: print a second token on stdout",
    '                  ("devc web: desktop <token>") for the app\'s own routes. The page',
    '                  can then ask the app for a push or a container start, which you',
    '                  confirm in its HOST drawer. devc-desktop passes it itself',
    '  -h, --help      Print help',
  ].join('\n'),

  time: [
    'Usage: devc time [--days N] [--by repo|branch|agent] [--json]',
    '',
    'Options:',
    '      --days N   The last N days, today included (default: 7)',
    '      --by WHAT  Group by repo (default), branch or agent',
    '      --json     Print the rows as JSON',
    '  -h, --help     Print help',
    '',
    'Time is recorded only while devc web runs: your input through its pages',
    '(while the page is visible and focused, idle after 5 minutes) and each',
    "agent's working and blocked time, per Herdr pane. It stays on this machine,",
    'in ~/.config/devc/activity/.',
  ].join('\n'),

  git: [
    'Usage: devc git push-plan <FOLDER>',
    '       devc git push <FOLDER> --sha <SHA>',
    '',
    'Commands:',
    "  push-plan  Print, as JSON, what pushing FOLDER's branch would send: its",
    '             tip, the new commits, and whether it is the default branch, changes',
    '             workflows, adds an LFS pointer or is not a fast-forward',
    '  push       Push that tip, SHA (the plan\'s "sha"), to the branch on GitHub',
    '',
    'Arguments:',
    '  <FOLDER>  The repo folder on this machine (a worktree is fine)',
    '',
    'Options:',
    '      --sha <SHA>  The full SHA push-plan printed; refused if the branch moved',
    '  -h, --help       Print help',
    '',
    'No git runs in FOLDER, where its hooks and config would: the branch is fetched',
    "from it into a mirror on this machine and pushed from there with gh's login.",
    'The default branch and workflow changes are allowed; nothing is force-pushed.',
  ].join('\n'),
};

/**
 * Whether a command invocation is asking for help (`-h` / `--help`).
 *
 * Everything after the first `--` belongs to the launched command (`exec`'s CMD, or what
 * `claude`/`copilot`/`pi`/`herdr` forward), so a `--help` there must NOT trigger devc's help —
 * only tokens before the `--` are scanned. `devc herdr -- --help` is herdr's help.
 */
export function helpRequested(_cmd: string, cmdArgs: string[]): boolean {
  const sep = cmdArgs.indexOf('--');
  const scan = sep === -1 ? cmdArgs : cmdArgs.slice(0, sep);
  return scan.some((a) => a === '-h' || a === '--help');
}
