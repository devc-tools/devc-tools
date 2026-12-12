---
status: done
completed: 2026-12-07
---

# devc-sbx-cli-output — help, output conventions, `up` that converges, `herdr`, `rm`, `status`

After [devc-sbx-names](devc-sbx-names.md) (sandboxes by name, `up [PATH] [--name NAME]`, `ls`,
`output.ts`'s `hintLines`). This plan makes every command's input and output match the agreed
target, [design/devc-sbx-cli-surface.md](../design/devc-sbx-cli-surface.md) (decided with the user
2026-12-07). **Every example in that doc is a requirement** except `ls`, the name and mode rules
and their refusals (devc-sbx-names), and the `mount … frozen` line (deferred to
[devc-sbx-user-mount-freezes](devc-sbx-user-mount-freezes.md)). Where this plan and the doc
differ, the doc wins; where the doc is silent, this plan's contracts decide.

What changes:

- Per-command help, `help <command>`, `--version`; unknown commands and options print a short
  usage and a pointer (exit 2).
- One output convention: progress on stderr; results on stdout under a heading (`Up:`,
  `Already up:`, `Rebuilt:`, `Down:`, `Not running:`, `Removed:`, `Status:`); errors
  `devc-sbx: …`, warnings `devc-sbx: warning: …`; hints as a blank line and `command   note`
  rows.
- `up` prints a short summary. On a running sandbox it brings it in line with the config: rule
  and credential changes reach the running proxy (what `reload` did), a missing Herdr machine is
  added again, and changes that need a new container are listed under `needs build:`. It never
  rebuilds on its own. **`reload` is removed.**
- A `herdr` config key (`"prompt"` default, `"auto"`, `"off"`): `up` adds the Herdr machine
  itself, after asking.
- `rm` lists then asks as before, also removes the Herdr machine, and exits 0 when declined.
- `status` has the doc's layout: `config changed:` (what `up` applies) vs `needs build:`.
- Policy wording: `fetch only`, `other GitHub repos:`, Claude and Jira on lines of their own.

Greenfield, as devc-sbx-names: no compatibility code. Every refusal of an old key goes:
`MOVED_KEYS` and `REMOVED_EGRESS_KEYS` in `config.ts` (and any other "removed; …"/"moved; …"
refusal of an earlier layout, such as a repo's `read` or `services.github.unlisted`) are deleted.
Old keys are then just unknown keys, refused by the ordinary unknown-key error. The `herdr` key is
valid again, with a new meaning. Design: [design/devc-sbx.md](../design/devc-sbx.md).

## Running unattended

As in devc-sbx-cli: Go, git and `deno` here, no Docker, no `gh`, no `hc`. Everything under
Validation must pass here; "Host checks" are run later by the user. Choices the plan leaves open
are made and recorded under "Implementation notes"; stop only for something that would weaken the
threat model.

Another agent may be changing `devc-sbx/` or `.plans/design/devc-sbx-config.md` at the same time
(a services config redesign). Re-read the touchpoints before editing; in the config contract edit
only what this plan names (`herdr`, `reload`, the error format); keep commits to this plan's files.

## Checklist

- [x] `output.ts`: the hint rows (from devc-sbx-names), `~` abbreviation, the "how to name this
      sandbox in a hint" rule, the result headings
- [x] `main.ts`: the doc's help text, per-command help (`<cmd> --help`, `-h`, `help <cmd>`),
      `--version`; short usage + pointer for an unknown command, option or argument (exit 2)
- [x] Progress (`Building the proxy image…`, `Starting the sandbox…`, the devcontainer and
      `docker build` logs) on stderr only; stdout holds results only
- [x] Error and warning texts (Contracts, "Messages")
- [x] `config.ts`: `herdr` key; `MOVED_KEYS`, `REMOVED_EGRESS_KEYS` and every other old-layout refusal removed (old keys are plain unknown keys); config errors prefixed
      `config.jsonc:` with `."key"` paths; parse errors `config.jsonc line N: unexpected "x"`;
      starter config (`herdr`, no `reload`)
- [x] `init` output
- [x] `up`/`build` summary: workspace line, `services:` line, `herdr:` line, hints;
      `Rebuilt:` for `build`
- [x] Herdr: `prompt`/`auto`/`off`, `hc machine add` and `update` run by `up`, the hint when not
      added
- [x] `applied.json`: what the running sandbox was built and last brought in line with
- [x] `up` on a running sandbox: `Already up:`, live policy and credential updates, the Herdr
      machine, `needs build:`
- [x] `reload` removed (command, code, tests, docs, messages that mention it)
- [x] `down`, `rm` (Herdr machine, exit 0 when declined, `--yes` prints only the result), `exec`
      not running
- [x] `status` layout, `config changed:` and `needs build:`, its hints
- [x] Policy and unpushed-work wording
- [x] Docs: `devc-sbx/README.md` (commands and help, output, Herdr, `reload` gone, exit codes,
      the Claude note gone)
- [x] `.plans/design/devc-sbx.md`: Decisions (Herdr, `reload` gone and `up` converging, "up says
      so once" for Claude goes), Phase-1 credential and the Claude/Jira bullets ("at `up` and
      `reload`" → at `up`), any other `reload` mention
- [x] `.plans/design/devc-sbx-config.md`: `herdr` key (sandbox settings, alphabetical), its row
      removed from "Refused keys", every "`up` and `reload`" → "`up`", `services.jira`'s reload
      paragraph rewritten for `up`, the Claude "up says so once" removed (re-read first: another
      agent may be editing this file)
- [x] Tests

## Existing touchpoints

- `devc-sbx/cli/main.ts` — `USAGE`, `FLAGS`, `parseArgs`, `run`, the top-level error handler
  (`devc-sbx: ${err.message}`).
- `devc-sbx/cli/output.ts` — `hintLines` (devc-sbx-names).
- `devc-sbx/cli/names.ts` — `resolveName`, `DEFAULT_NAME`, the record (devc-sbx-names).
- `devc-sbx/cli/commands.ts`:
  - `up`: the "already up" early return (reads no credential today); `ensureProxyImage` (its
    `Building the proxy image …` line on stdout, `docker.build` with `inherit: true`);
    `deps.out('Starting the sandbox container…')`; the git identity warning; the summary
    (`devc-sbx is up for …`, `repos:`, `workspace:`, `policySummary`, `CLAUDE_NOT_CONFIGURED_NOTE`,
    `herdrStatus`, `Open a shell in it …`).
  - `reload`: the live apply (placeholders kept, credentials re-read, `writeCredential`,
    `docker.signal(proxy, 'HUP')`, Jira login again when `site`/`email` changed) and its refusals
    (Jira added or removed, Claude kind changed). Its logic moves into `up`.
  - `herdrLines`, `herdrStatus`, `herdrMachineName`, `selfCommand`.
  - `down`, `rm` (`unpushedWork`, `unpushedLines`, `UNPUSHED_SCRIPT`), `status`, `exec`,
    `sandboxConnection`, `init`.
- `devc-sbx/cli/policy.ts` — `policySummary`, `isException`.
- `devc-sbx/cli/claude.ts` — `CLAUDE_NOT_CONFIGURED_NOTE`, `KIND_NAME`, `placeholderKind`.
- `devc-sbx/cli/jira.ts`, `devc-sbx/cli/credential.ts` — comments and messages naming `reload`.
- `devc-sbx/cli/config.ts` — `fail`, `MOVED_KEYS`, `parseConfig`, `loadConfig` (the "no config"
  message), `readGitHub` (repo key message), `STARTER_CONFIG`.
- `devc-sbx/cli/docker.ts` — `assertRunning`, the not-installed message, `ghToken`'s messages.
- `devc-sbx/cli/user_devcontainer.ts` — `riskWarning` (`devc-sbx: WARNING: the user devcontainer
  weakens the sandbox: …`).
- `devc-sbx/cli/relative_worktrees.ts` — its `devc-sbx: host git …` and `could not enable …`
  lines and its `summary`.
- `devc-sbx/cli/runner.ts` — `RunOptions.inherit` (stdout and stderr to the terminal's).
- `devc/devcontainer_selfexec.ts` — `selfExecDevcontainerRunner`: check where the devcontainer
  CLI's build log goes (must be stderr; stdout is the JSON outcome).
- `devc-sbx/cli/tests/` — `commands_test.ts` (every output assertion; the `reload` tests),
  `main_test.ts`, `config_test.ts`, `policy_test.ts`, `claude_test.ts`, `jira_test.ts`,
  `helpers.ts` (`fakeDeps`: `lines`, `errs`, `answers`, `isTty`).

## Contracts

### Output conventions

- **stdout**: results only. **stderr**: progress (`Building the proxy image (first run only)…`,
  `Rebuilding the proxy image (its source changed)…`, `Starting the sandbox…`, the `docker build`
  and devcontainer CLI logs), warnings and errors. A child process's log must not reach stdout:
  give `Runner.run` a way to send an inherited child's stdout to stderr (e.g. `inherit:
  'stderr'`), and use it for `docker build`; confirm the devcontainer runner's build log is on
  stderr.
- **Errors**: `devc-sbx: <message>` on stderr (the top-level handler, as today). **Warnings**:
  `devc-sbx: warning: <message>` on stderr; every other `devc-sbx: …` line that is not an error
  becomes one (the git identity line, `relative_worktrees.ts`'s lines, a failing `hc`).
- **Headings**: `Up: <name>`, `Already up: <name>`, `Rebuilt: <name>`, `Down: <name> (volumes and
  state kept)`, `Not running: <name>`, `Removed: <name>`, `Status: <name>`. Detail lines under a
  heading are indented two spaces; sub-items four.
- **Hints**: `hintLines` from devc-sbx-names (blank line, `<command>`, note at column 24, a
  command longer than 20 characters puts its note on the next line). One layout everywhere: the
  doc's `up`, `build` and Herdr examples show the note at column 26 and the others at 24; use 24.
- **Naming the sandbox in a hint or message** (`output.ts`):
  ```ts
  /** `devc-sbx <cmd>` with the sandbox's name as `cmd` needs it from the current folder. */
  export function commandFor(
    cmd: 'up' | 'build' | 'down' | 'exec' | 'status' | 'rm',
    name: string,
    nameFromCwd: string,
  ): string;
  ```
  `up`/`build`: `devc-sbx up` for `default`, else `devc-sbx up --name <name>` (they never resolve
  from the current folder). The NAME commands: `devc-sbx exec` when `name === nameFromCwd`
  (`resolveName` with no argument), else `devc-sbx exec <name>`. This gives the doc's
  `devc-sbx exec`, `devc-sbx exec acme`, `devc-sbx up --name acme`, and the
  `"devc-sbx down" removes it` / `"devc-sbx up --name scratch" to check first` texts.
- **Paths** in `up`'s and `build`'s summary lines start `~/` under the home folder
  (`~/code/acme`); everywhere else (status, rm, ls, errors) they are written in full.

### Help, usage, version (`main.ts`)

- `devc-sbx --help`, `-h`, `help`: the doc's "Help" block, verbatim, on stdout, exit 0.
- `devc-sbx <cmd> --help`, `<cmd> -h`, `help <cmd>`: that command's block from the doc
  (`init`, `up`, `build`, `down`, `rm`, `status`, `ls`, `exec`, verbatim; `version`: `Usage:
  devc-sbx version` and one line `Prints the version (also devc-sbx --version).`), stdout, exit 0.
  `--help` wins over any other argument.
- `devc-sbx version`, `devc-sbx --version`: `devc-sbx 0.1.0` (`VERSION`).
- Unknown command (also `help <unknown>`), on stderr, exit 2:
  ```
  devc-sbx: unknown command "start"
  Usage: devc-sbx <command> [options]
  Run "devc-sbx --help" for the list of commands.
  ```
- Unknown option, on stderr, exit 2 (the second line is the command's `Usage:` line):
  ```
  devc-sbx: unknown option "--force" for up
  Usage: devc-sbx up [PATH] [--name NAME]
  Run "devc-sbx up --help" for details.
  ```
- Same three-line shape, exit 2: `unexpected argument "<arg>" for <cmd>`, `--name needs a value`,
  `--yes takes no value`.
- No command at all: the last two lines of the unknown-command block only, stderr, exit 2.

### Messages (exact texts; `devc-sbx:` prefix and stderr implied)

| When                          | Text                                                                                                                                                              | Exit |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| PATH is the home folder       | `refusing to mount your home folder /Users/ana; mount a project folder inside it`                                                                                 | 2    |
| PATH is `/`                   | `refusing to mount / (the whole disk)`                                                                                                                            | 2    |
| PATH overlaps devc-sbx's dirs | `refusing to mount <folder>: it overlaps <dir>, which holds devc-sbx's own config and credentials`                                                                | 2    |
| no config                     | `no config at /Users/ana/.config/devc-sbx/config.jsonc; run "devc-sbx init"`                                                                                      | 2    |
| a config key                  | `config.jsonc: <key path>: <why>`, key paths with quoted map keys: `services.github.repos."acme"`; the repo key's why is `not owner/repo`                         | 2    |
| config does not parse         | `config.jsonc line 12: unexpected "}"` (the character at the parse error's offset; `unexpected end of file` at the end)                                           | 2    |
| Docker not running            | `Docker is installed but not running. Start Docker Desktop and try again.`                                                                                        | 3    |
| Docker not installed          | `Docker is not installed. Install Docker Desktop (https://www.docker.com/products/docker-desktop/), start it, and try again.`                                     | 3    |
| `gh` logged out               | `gh is not logged in. Run "gh auth login" and try again.`                                                                                                         | 3    |
| `gh` not installed            | `gh is not installed. Install it (https://cli.github.com), run "gh auth login", and try again.`                                                                   | 3    |
| devcontainer up failed        | `the sandbox did not start: <reason>. The proxy is still running; "devc-sbx down" removes it.` (`commandFor('down', …)`)                                          | 1    |
| no git identity (warning)     | `warning: no git user.name/email in config.jsonc or your git config; set "git" in config.jsonc to commit in the sandbox`                                          | —    |
| risky settings (warning)      | `warning: devc.jsonc weakens the sandbox: <setting> (<meaning>), …` (`riskWarning`; `devc.jsonc` is the user file's basename, whichever of the four names it has) | —    |
| `exec` on a stopped sandbox   | `scratch is not running; start it with "devc-sbx up --name scratch"` (`commandFor('up', …)`)                                                                      | 1    |
| `rm` without a terminal       | `not a terminal; rerun with --yes to remove these` (after the list)                                                                                               | 2    |
| `init` wrote nothing          | `nothing written; edit the files in /Users/ana/.config/devc-sbx/ instead`                                                                                         | 2    |

The `config:` prefix devc-sbx-names used for `workspace.*` messages becomes `config.jsonc:` with
the rest. The names, modes and maxRepos messages are devc-sbx-names'.

### Config: `herdr`

```jsonc
"herdr": "prompt" // default; "auto": add it without asking; "off": never, print the hc command
```

- Top-level, between `git` and `image` (sandbox settings alphabetical). `SandboxConfig.herdr:
  'prompt' | 'auto' | 'off'`. Anything else: exit 2, `config.jsonc: herdr: must be "prompt",
  "auto" or "off"`.
- `MOVED_KEYS`, `REMOVED_EGRESS_KEYS` and every other old-layout refusal are removed, with their
  tests; an old key gets the ordinary unknown-key error.
- `STARTER_CONFIG` gains a commented `// "herdr": "prompt",` with a two-line comment (what each
  value does). Its `services.*.credential` comments say `up` (not `up` and `reload`).

### `init`

```
$ devc-sbx init
Wrote /Users/ana/.config/devc-sbx/config.jsonc
Wrote /Users/ana/.config/devc-sbx/devc.jsonc

  edit config.jsonc     list the services the sandbox may use
  devc-sbx up           then start a sandbox
```

`Kept  <path> (exists)` (two spaces after `Kept`) for an existing file. Hints: config written →
both rows above; config kept → `devc-sbx up` / `start a sandbox`. Nothing written: both `Kept`
lines, then the error (exit 2). An existing other user-devcontainer name (`devc.json`, …) is a
`Kept` line for it.

### `up` and `build`: a new or stopped sandbox

stderr: progress and warnings, as the doc. stdout:

```
Up: <name>                                   (build: "Rebuilt: <name>" when it removed containers; else "Up:")
  <workspace line>
  [mount lines: devc-sbx-user-mount-freezes, later; nothing here yet]
  services: <list>
  [herdr: <what up did>]
[Add this sandbox to Herdr as devc-sbx-<name>? [Y/n] <answer>]
[  herdr: added as devc-sbx-<name>]
<hints>
```

- **Workspace line**:
  - volume: `volume devc-sbx-<name>-workspace at <target>`, plus `(empty)` when this run
    created the volume.
  - bind: `bind ~/code/acme at <target> · <N> repo(s), <M> worktree(s) frozen`; with `"host"`
    `at its own path`; counts from the folder plan (repos: `primary` and `bare` checkouts;
    worktrees: `worktree`), a zero count left out (`· 2 repos frozen`), both zero `· no repos`.
    Singular/plural as `1 repo`, `2 repos`.
- **`services:`**: `github (<N> repos)` (`1 repo`, `no repos` for none), then `claude` when
  `services.claude` is set (left out otherwise, with no note: `CLAUDE_NOT_CONFIGURED_NOTE` goes),
  then `jira (read-only)` or `jira (writes allowed)`; joined `,`.
- **Hints**: `commandFor('exec')` / `open a shell`; for a volume sandbox created by this run
  also `devc-sbx exec … -- git clone https://github.com/<repo> <target>/<repo name>` / `clone a
  repo into it`, `<repo>` the first `services.github.repos` key (sorted), or `OWNER/REPO` when
  none; for a bind sandbox also `commandFor('status')` / `rules, mounts and services in full`.
  Herdr's hint row (below) comes after `exec`.
- `relative_worktrees.ts`'s summary (`relative worktrees: enabled in …`) moves to stderr as a
  progress line (unindented); its warnings become `devc-sbx: warning: …`.
- The full policy is no longer printed by `up` (only by `status`).

### Herdr (`up`, `build`, `rm`, `status`)

The machine is `devc-sbx-<name>`; its `--via` command is
`shellQuote("<self> exec <name> -- sh -c")`. Whether it is added: `hc machine ls --json`, as
today (a `--via` machine with that name whose target ends `exec <name> -- sh -c`).

After a start (new containers: `Up:` or `Rebuilt:`):

| `hc`                             | Machine listed                                 | Not listed                                                                                                          |
| -------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| found                            | `hc machine update <m>` → `herdr: updated <m>` | `auto`: `hc machine add …` → `herdr: added as <m>`; `prompt` on a TTY: ask; `prompt` off a TTY, `off`, or "n": hint |
| not on PATH or unreadable answer | nothing printed                                | nothing printed                                                                                                     |

- The add command: `hc machine add --name <m> --install --via <via>`. The question, through
  `deps.ask`: `Add this sandbox to Herdr as <m>? [Y/n]`; empty or `y`/`yes` (any case) adds;
  anything else, or end of input, declines (asked again at the next `up`).
- The hint row: `hc machine add --name <m> --install --via <via>` / `add it to Herdr`.
- A failing `hc machine add` or `update`: `devc-sbx: warning: hc machine <add|update> <m> failed:
  <last line of its output>`, then the hint row for the command that failed (`add it to Herdr` /
  `update it in Herdr`). `hc` never changes the exit code.
- On a running sandbox (`Already up:`): machine listed → nothing; not listed → the same as the
  "Not listed" column, except `off` and a non-TTY `prompt` print nothing.
- `herdrLines` and today's `herdr: add it to Herdr once: …` / `herdr: after a rebuild: …` texts go.

### What the sandbox was built with: `applied.json`

`~/.cache/devc-sbx/<name>/applied.json` (`StatePaths.applied`, 0644), written after every
successful start and after every live apply on a running sandbox. No secrets in it.

```ts
interface Applied {
  /** The validated config the sandbox runs with (SandboxConfig as JSON). */
  config: SandboxConfig;
  /** The user devcontainer file the container was built with. */
  devc: { path: string; sha256: string } | null;
  /** Bind: every checkout the folder plan found (host paths, sorted); volume: []. */
  checkouts: string[];
  /** The Claude credential's kind the sandbox's env was made for. */
  claudeKind: 'oauth' | 'api-key' | null;
}
```

After a live apply, `config` takes the new values of the **live** keys only; the **build** keys
keep what the container was built with, so `status` keeps listing them until `build`.

| Live (applied by `up` on a running sandbox)                                                                                                                                                                 | Build (listed under `needs build:`)                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `egress.allow`, `egress.deny`; `services.github.credential`, `services.github.repos…`; `services.claude.credential` (same kind); `services.jira.credential`, `.site`, `.email`, `.write`; credential values | `agents`, `git.name`, `git.email`, `image`, `workspace.target`; `services.claude` or `services.jira` added or removed; the Claude credential's kind; `devc.jsonc` (path or content); bind: checkouts added or removed |

`herdr` and `workspace.maxRepos` are neither: they change what `up` does, not the sandbox.

### `up` on a running sandbox

Both containers running, not `build`. Reads the config, the user file and (bind) walks the
folder; reads every configured credential (unlike today); then:

1. **Policy**: resolve it with the running placeholders (as `reload` did), keeping the running
   proxy's `anthropic` and `jira` blocks as they are where that service is a build item (added,
   removed, kind changed). Changed → write `policy.json` in place.
2. **Credentials**: each one read that differs from its `secrets/` file → write it; a service
   that is a build item keeps its file.
3. Anything written → one `SIGHUP` to the proxy; Jira `site` or `email` changed → acli logs in
   again (as `reload` did).
4. Herdr, as above. 5. `applied.json`.

stdout:

```
Already up: <name>
  policy updated: <change>            one per change
  credential updated: <service>       github, claude or jira
  herdr: added as devc-sbx-<name>     (after the question, when there is one)
  needs build:
    <item>                            one per item
<hints: commandFor('build') / "rebuild with these changes", when there are items>
```

Nothing changed: `Already up: <name>` alone. Risky-settings warnings still go to stderr first.

**`policy updated:` lines**, comparing the old and new `policy.json`:

- a listed repo whose push rules changed: `<repo> now pushes <branch globs joined ", ">`, or
  `<repo> now pushes nothing`;
- a repo added: `<repo> added (<its status policy text>)`; removed: `<repo> removed`;
- anything else (a repo's tags or workflows, other GitHub repos, other sites, exceptions, always
  refused, Jira's read-only switch): the new `status` policy line for it, as `<label>: <text>`.

**`needs build:` items** (four spaces):

- `<key> is <new> in config.jsonc; the sandbox has <old>` for `agents`, `git.name`, `git.email`,
  `image`, `workspace.target` (strings as is, lists joined `,`, unset as `(none)`), e.g.
  `workspace.target is /work in config.jsonc; the sandbox has /workspaces`;
- `services.<svc> was added to config.jsonc` / `services.<svc> was removed from config.jsonc`;
- `services.claude.credential is now <KIND_NAME[new]>; the sandbox has <KIND_NAME[old]>` (`up`
  only: `status` reads no credential);
- `devc.jsonc changed since the sandbox was built`;
- bind: `~/code/acme now holds <N repos, M worktrees>; the sandbox froze <N repos, M worktrees>`
  when the set of checkouts differs; a folder walk refusal (e.g. over `maxRepos`) becomes
  `~/code/acme: <its message>` and does not stop the live changes.

A stopped or half-running sandbox (not both containers running) gets a full start, as today.

### `reload`: removed

The command, its `FLAGS` entry, `reload()` in `commands.ts`, its tests (rewritten as `up`
convergence tests), and every message, comment and doc line that names it. Its refusals become
`needs build:` items.

### `build`

As `up` for a new or stopped sandbox, replacing running containers (credentials read first, as
today). Heading `Rebuilt: <name>` when it removed containers, `Up: <name>` otherwise; the
summary as above.

### `down`

```
Down: default (volumes and state kept)

  devc-sbx up           start it again
```

`commandFor('up')` (so `devc-sbx up --name acme` for a bind sandbox). Nothing to remove
(no container, no network): `Not running: <name>`, exit 0, no hint.

### `rm`

Listing (stdout), then the question:

```
This removes the sandbox <name>:
  container devc-sbx-<name>-proxy (<state>)
  container devc-sbx-<name>-sandbox (<state>)
  network   devc-sbx-<name>-int
  volume    devc-sbx-<name>-workspace
    not pushed:
      <unpushed line>
  volume    devc-sbx-<name>-herdr-core
  herdr     devc-sbx-<name>
  state     /Users/ana/.cache/devc-sbx/<name>
The folder /Users/ana/code/acme is not touched.        (bind only)
Remove these? [y/N]
```

- Kinds padded to 9 characters plus a space; only what exists is listed. Volumes sorted. The
  `herdr` row when `hc machine ls --json` lists the machine.
- Workspace volume, sandbox running: `not pushed:` and its lines (six spaces), nothing when
  there is nothing unpushed. Not running: `not pushed: unknown (the sandbox is not running;
  "<commandFor('up')>" to check first)`.
- Answer `y`/`yes`: everything goes (containers, network, volumes, then `hc machine rm <m>`, then
  the state dir), then `Removed: <name>`. Anything else: `Nothing removed.`, exit 0.
- `--yes`: no listing, no question: `Removed: <name>`.
- Not a terminal without `--yes`: the listing, then the error (exit 2).
- `hc machine rm <m>` failing or `hc` missing: a warning, the rest still removed. The `rm`
  subcommand's exact name is to be confirmed on the host (`hc machine --help`; see Host checks).

### `exec`

Unchanged behaviour (exit code is the command's). A stopped sandbox: the message in the table
(exit 1).

### `status`

```
Status: <name>
  sandbox: running (devc-sbx-acme-sandbox)      | <docker state> (<container>) | "stopped" when there is no container
  proxy: running (devc-sbx-acme-proxy)          | likewise
  workspace: <bind: "<folder> mounted at <target> (files agents write land on this machine)";
              "host": "<folder> mounted at its own path (…)";
              volume: "volume <vol> at <target> (nothing written to this machine)",
              " (not created yet)" appended when the volume is missing>
    not pushed:                                 volume, running, something unpushed
      <unpushed line>
    not pushed: unknown (the sandbox is not running)   volume, not running
  repos: 2 repos, 1 worktree (git settings read-only)  bind; or "repos: cannot be sandboxed: <why>"
  devc.jsonc: <path> | none                     only when the config loads
  config: <error message>                       only when the config does not load
  claude: setup token held by the proxy | API key held by the proxy     when policy.json has it
  jira: API token held by the proxy for <site>; read-only | writes allowed   when policy.json has it
  herdr: devc-sbx-<name> | not added            sandbox running and hc found
  policy:                                       "policy: (from the last up)" when the proxy is not running
    <policy lines>
  config changed:                               running only; live keys that differ from applied.json
    <key path>
  needs build:                                  running only; as up's items (no credential kind)
    <item>
<hints>
```

- `config changed:` entries are key paths at repo-field depth with quoted map keys:
  `services.github.repos."acme/api".push`, `services.github.repos."acme/web"` (added or
  removed), `egress.allow`, `services.jira.write`, `services.github.credential`.
- Hints: running with config changes or a missing Herdr machine (`herdr` not `off`, `hc` found):
  `commandFor('up')` / note joined with `and` from `apply the policy change` (`changes` for
  more than one) and `add it to Herdr`; with `needs build:` items: `commandFor('build')` /
  `rebuild with all changes`. Not running: `commandFor('up')` / `start it`.
- `status` never reads a credential, never starts anything, and never runs `hc machine add`.
- Exit 0 whatever it finds (an unknown name is devc-sbx-names' exit 2).

### Policy wording (`policySummary`)

Status policy lines (each indented four under `policy:`):

- `<repo>: fetch only` when it has no push or tag rules; else `<repo>: fetch; push <globs>`,
  `; tags <globs>`, `; workflow changes allowed` as today.
- No repo listed: `GitHub repos: none listed`.
- `other GitHub repos: public ones without your credential` (egress open) or
  `other GitHub repos: refused` (allowlist); replaces `repos not listed: …`.
- `other sites: open` / `other sites: only <list>`; `this machine and local network: refused`;
  `exceptions: …`; `always refused: …` as today.
- The `claude:` and `jira:` lines leave the policy block (they are status lines of their own,
  above).

### Unpushed work wording (`unpushedLines`)

`<path>: <parts joined "; ">`, parts in this order: per branch, `1 commit on <b>` / `N commits on
<b>`, `<b> has no upstream`, `<b>'s upstream is gone`; then `1 uncommitted file` / `N uncommitted
files`. The cap line: `… and N more repos`. Sanitizing and caps unchanged.

## Concept boundaries

- **`Already up:` vs `Up:`.** `Already up` means both containers were running and nothing was
  restarted; `Up` and `Rebuilt` mean new containers. A half-running sandbox is restarted (`Up:`).
- **Live vs build keys** (the table) is the one classification `up` and `status` share; put it in
  one place (e.g. a `config_diff.ts`) used by both.
- **`applied.json` vs `policy.json` vs `workspace.json`.** `policy.json` is what the proxy
  enforces (with placeholders); `applied.json` is the config the sandbox was built and last
  brought in line with, for diffs; `workspace.json` (devc-sbx-names) is where the workspace is
  mounted. `status`'s `policy:` comes from `policy.json`, its diffs from `applied.json`.
- **Hints vs errors.** A hint is a `command   note` row on stdout after a blank line; never a
  `Next:` prefix, never on stderr.
- **`herdr` (config key) vs the Herdr machine.** The key decides whether `up` adds the machine;
  the machine is herdr-core's (`hc machine …`). `herdr-core`'s state volume and its mount are
  unchanged.
- **The `mount …` summary line** belongs to devc-sbx-user-mount-freezes; leave the slot (between
  the workspace line and `services:`), add nothing.

## .gitignore

Nothing.

## Tests

- Help: `--help`, `-h`, `help` equal the doc's block; each `<cmd> --help` and `help <cmd>`;
  `--version` and `version`; unknown command, unknown option (`up --force`), unexpected argument,
  `--name` without a value, no command: the three-line stderr shape and exit 2.
- Streams: in `up`, progress and warnings only in `errs`, results only in `lines`; `docker build`
  runs with output to stderr.
- `init`: the doc's three cases byte for byte (wrote both, kept config, kept both → exit 2).
- `up` (volume, new): the doc's first block (`(empty)`, the clone hint naming the first listed
  repo); `services:` with no Claude; `herdr: updated` when the machine is listed.
- `up` (bind): `bind ~/… at /workspaces · 2 repos, 1 worktree frozen`; `"host"`;
  `services: github (2 repos), claude, jira (read-only)`; hints `exec acme` and `status acme`.
- Herdr: `auto` adds; `prompt` on a TTY with answers `y`, empty, `n`, end of input; `prompt` off a
  TTY and `off` print the hint row (the doc's `hc machine add …` text with `/usr/local/bin/devc-sbx`
  as `self`); `hc` missing prints nothing; `add` failing → warning and hint; exit code unchanged.
- `Already up`: nothing changed (one line); a push rule changed (`policy updated: acme/api now
  pushes feature/*, release/*`, policy rewritten, one SIGHUP, placeholders kept); a credential
  changed (`credential updated: jira`); Jira site changed (login again); `services.jira` added
  and `workspace.target` changed (the doc's `needs build:` block and the build hint; the proxy's
  jira block untouched); Claude kind changed (a needs-build item, the old credential file kept);
  `devc.jsonc` changed; a new repo in a bind folder; the Herdr machine missing with `prompt`.
- `applied.json`: written at start; after a live apply, live keys updated and build keys kept.
- `build`: `Rebuilt:` after running containers, `Up:` with none.
- `down`: the doc's three cases (default, `cd` into a bind folder's repo, `Not running:`).
- `rm`: the doc's listings (running volume sandbox with unpushed work and the Herdr row; bind
  `acme` declined → `Nothing removed.`, exit 0; stopped `scratch`'s unknown line; not a terminal
  → exit 2 after the listing; `--yes` → `Removed: default` only); `hc machine rm` called.
- `status`: the doc's three examples (bind running; volume running with `config changed:` and
  `needs build:` and both hints; volume stopped with a config that does not parse and
  `policy: (from the last up)`).
- `exec` on a stopped sandbox: the message, exit 1.
- Config: `herdr` values and the refusal; old-layout refusals gone (`clones`, `paths`, `egress.mode` are plain unknown keys); key path format
  `services.github.repos."acme": not owner/repo`; parse error `config.jsonc line N: unexpected
  "}"`; the starter config validates and mentions no `reload`.
- Messages table: each row once (Docker, gh, home, `/`, no config, devcontainer failure, git
  identity warning, risky-settings warning).
- Policy wording and `unpushedLines` wording (singular and plural).
- No test, source file or doc under `devc-sbx/` mentions `reload` as a command afterwards
  (`grep -rn "reload" devc-sbx/` shows only the proxy's SIGHUP reload).

## Validation

In `devc-sbx/cli`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.

## Host checks (the user, on the host, after the plan)

- `hc machine --help`: confirm the subcommand that removes a machine (`rm` assumed); fix `rm` if
  it differs.
- `devc-sbx up` with `"herdr": "prompt"`: the question; `y` adds the machine and the Herdr app
  shows it; `devc-sbx rm` lists and removes it.
- `"herdr": "off"`: the hint row; running it by hand works.
- A push rule changed in `config.jsonc`, then `devc-sbx up` on the running sandbox:
  `policy updated: …`; a push matching the new rule works without a rebuild.
- A new Claude or Jira token in its file, then `devc-sbx up`: `credential updated: …`; the agent
  or acli works.
- `services.jira` added: `needs build:`; `devc-sbx status` shows it with both hints;
  `devc-sbx build` applies it.
- `devc-sbx up | cat` shows only the result lines; the build log and progress are on the
  terminal (stderr).

## Implementation notes

- **Modules.** `output.ts`: `hintLines` (no rows: no lines), `commandFor`, `tildePath`,
  `plural`, `checkoutCounts` (`2 repos, 1 worktree`, `no repos`), `HEADING`, `warning()`.
  New `config_diff.ts`: `Applied`, `readApplied`/`writeApplied`, `appliedAtStart`,
  `appliedAfterLive`, `liveChanges` (status's key paths), `buildItems` (up's and status's
  `needs build:`), `serviceBuildItems`, `devcFile` (path + sha256), `checkoutsOf`. `policy.ts`:
  `policyEntries` (label/text pairs), `policySummary` (unindented), `repoText`, `claudeText`,
  `jiraText`. `commands.ts`: `up` splits into `start` and `converge`; `herdrAfterUp`,
  `herdrListed`, `herdrAddCommand`, `policyChanges` (exported for tests); `herdrLines`,
  `herdrStatus`, `reload`, `upCommand`, `CLAUDE_NOT_CONFIGURED_NOTE`, `MOVED_KEYS`,
  `REMOVED_EGRESS_KEYS` and `folder.ts`'s `layoutLine` (now unused) are gone.
- **`applied.json`** has one field beyond the contract: `frozen: { repos, worktrees }`, the counts
  of `checkouts`, because the `needs build:` line names how many repos and worktrees the sandbox
  froze and the paths alone do not say which kind each was. A running sandbox without a readable
  `applied.json` or `policy.json` (or with damaged placeholders) gets the damaged-state error
  (`run "devc-sbx build"`) from `up`; `status` then shows no diffs.
- **`up` on a running sandbox** (both containers running, not new): the folder walk's refusal is
  deferred for an existing sandbox (a new one still refuses before Docker) and becomes the
  `~/code/acme: <message>` item when it is running. The user file's guards run only when the
  folder could be planned. Credentials read: every configured one (Jira's cloud id too). A
  service that is a build item keeps its running policy block and its `secrets/` file (Claude
  removed or switched kind, Jira removed); Jira added gets no block and no file. Secrets are
  compared with their files (trailing newline dropped) and rewritten only when different;
  anything written gives one SIGHUP. `applied.json` is rewritten after every convergence.
- **`policy updated:` lines**: a repo whose tags or workflows changed gets its full status line
  (`acme/api: fetch; push …; tags …`), also when its push rules changed too; push rules alone give
  `now pushes …`. Other labels that disappear (e.g. `exceptions`) print `<label>: none`;
  `GitHub repos: none listed` is never a change line. Jira's line when `write`, `site` or
  `email` changed.
- **Herdr.** `hc machine ls` failing (non-zero), missing or unreadable is "unknown": nothing
  printed, nothing run. `rm` lists the `herdr` row and runs `hc machine rm` only when `ls` lists
  the machine (no warning when `hc` is missing; a failing `rm` is a warning). The add runs
  `hc machine add … --via '<self> exec <name> -- sh -c'` as argv (unquoted via).
- **`selfCommand`** leaves a path with nothing special to `sh` unquoted (it always quoted before),
  so the printed `--via` for `/usr/local/bin/devc-sbx` is the doc's
  `'/usr/local/bin/devc-sbx exec default -- sh -c'` rather than a nested quote.
- **`(empty)` and the clone hint** are keyed on this run creating the workspace volume
  (`docker volume inspect` failing before `docker volume create`), not on the record being new.
- **`rm` listing order**: containers by name, network, the workspace volume first (with its
  `not pushed:` block), then the other volumes sorted, `herdr`, `state`. The doc lists
  `…-workspace` before `…-herdr-core`, which plain sorting would reverse; the doc wins. An
  unpushed listing that fails prints `not pushed: unknown (could not be listed: <why>)`.
- **Hint column.** The surface doc's `up`/`build`/Herdr/`Already up` examples used column 26;
  they now use 24 like the rest (`hintLines`), so `devc-sbx exec scratch` (21 characters) puts
  its note on the next line.
- **`status`**: bind workspace target from `workspace.json` (what is mounted; `at its own path`
  when it is the folder); `herdr:` only when the sandbox container runs and `hc` answers;
  `config changed:` / `needs build:` only when both containers run and `applied.json` and the
  config load; the `apply the policy change(s)` / `add it to Herdr` hint, `add it to Herdr` only
  when `herdr` is not `off`. `policy: (from the last up)` when the proxy is not running.
- **Usage errors**: `SandboxError` gained `bare` (printed without the `devc-sbx:` prefix) for
  the no-command case; `main.ts` exports `errorText` (the top-level handler's text) and `run`
  takes an `Io` for help/version output, so tests check stdout and stderr shapes. `--help`/`-h`
  anywhere before exec's `--` wins; `devc-sbx version x` is an unexpected argument.
- **Progress to stderr**: `RunOptions.inherit` takes `'stderr'` (the child's stdout piped and
  copied to our stderr as it arrives; its stderr inherited), used by `docker build`. The
  devcontainer runner (`devc/devcontainer_selfexec.ts`) already sends the CLI's log to stderr
  (`stderr: 'inherit'`; stdout is the piped JSON outcome): unchanged.
- **Config contract**: besides `herdr`, `reload` and the error format, its "Refused keys" table
  became one paragraph (unknown key; the parse-error format), since every per-key refusal it
  listed is gone, and the principle "removed and moved keys are refused with a message" now reads
  "unknown keys are refused".
- **README**: the "Upgrading an older config", removed-keys and `clones` paragraphs and the
  `unsafe` aside are gone; new "Output" and "`up` on a running sandbox" subsections under
  Commands; Herdr rewritten for the `herdr` key; exit codes say a declined `rm` is 0.

## Outcome

every command's output
as the CLI-surface doc: `--help`/`-h`/`help [cmd]`, per-command help, `--version`, usage errors
with the usage line; progress and build logs on stderr, results on stdout under
`Up:`/`Already up:`/`Rebuilt:`/`Down:`/`Not running:`/`Removed:`/`Status:` with hint rows
(column 24); short `up` summary; `up` on a running sandbox converges (policy and changed
credentials live, one SIGHUP, acli re-login, `needs build:` items) against `applied.json`
(`config_diff.ts`), `reload` removed; `herdr` key (`prompt`/`auto`/`off`), `hc machine
add/update/rm`; `rm` listing with unpushed work, declined is exit 0; `status` with
`config changed:`/`needs build:`; `config.jsonc:` error format, old-layout refusals removed;
README and design docs updated. Verified: `deno fmt --check`, `deno lint`, `deno task check`,
`deno task test` (200 passed, 5 ignored) in `devc-sbx/cli`. Not run (host): `hc machine --help`
shows `rm`; `herdr: "prompt"` adds the machine and `rm` removes it; `"off"` prints the hint; a
push-rule change applied live by `up`; a new Claude/Jira token gives `credential updated`;
adding `services.jira` shows `needs build` and `build` applies it; `devc-sbx up | cat` shows
only results.
