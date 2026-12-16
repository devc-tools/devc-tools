---
status: done
completed: 2026-12-15
---

# devc-sbx-config-env — `${localEnv:NAME}` in `services.github.repos` keys, from `.env` files

A config can name repos by a value it does not hard-code, such as the GitHub user of a fork
workflow:

```jsonc
"repos": {
  "deephaven/deephaven-core": "upstream",
  "${localEnv:GITHUB_USER}/deephaven-core": "fork"
}
```

with `GITHUB_USER=bmingles` in a `.env` file devc-sbx reads on the host. The sandbox never sees
the files.

## Decided with the user (2026-12-15)

1. **Syntax `${localEnv:NAME}`**, the devcontainer syntax devc-sbx already accepts in
   `devc.jsonc`. In `config.jsonc` its value comes **only from the `.env` files below, never from
   the environment of the terminal devc-sbx runs in**, so every command (`up`, `status`,
   `policy`, `exec`, from any terminal) reads the same config as the one `up` applied. The docs
   say this differs from `devc.jsonc`, where `${localEnv:…}` reads the terminal's environment.
2. **Four optional files**, read in this order, a later file's value replacing an earlier one's
   for the same name:
   1. `~/.config/devc-sbx/.env`
   2. `~/.config/devc-sbx/.env.local`
   3. `<home>/.devc-sbx/.env`
   4. `<home>/.devc-sbx/.env.local`

   Without a sandbox home (a command that reads only the global config), only 1 and 2.
   `.env.local` is for values kept out of a shared or committed `.env`. `init` creates none of
   them.
3. **Only in `services.github.repos` keys.** `${localEnv:` anywhere else in `config.jsonc` (a
   value, another key, a profile, a push rule) is exit 2. Widening the scope is a later plan.
4. **An undefined or empty variable is exit 2, caught early:** at config load, before any other
   config check, Docker or the network, for every command that reads `config.jsonc`. One error
   lists every undefined name in the config at once, with the files it looked in.
5. **A value may only be a GitHub name:** `^[A-Za-z0-9._-]+$`. So a value can never make a
   wildcard (`*`), add an owner or repo segment (`/`), or reach another key. Checked only for
   names the config uses: a `.env` may hold other variables.
6. **The sandbox never reaches the files.** `<home>/.devc-sbx/` is already hidden at `/sbx-home`
   and refused as a mount source (read-only included). The global `.env` and `.env.local` join
   `config.jsonc`, the user devcontainer files and `profiles` in the names a `devc.jsonc` mount
   may not reach in `~/.config/devc-sbx/`.

## Contracts

### Substitution

- **Pattern:** `${localEnv:NAME}` with `NAME` matching `^[A-Za-z_][A-Za-z0-9_]*$`. A key may
  hold several (`${localEnv:OWNER}/${localEnv:PREFIX}-api`). Anything else starting `${` in a
  repo key is exit 2: `${localEnv:NAME:default}` (devcontainer's default form; no defaults here),
  `${env:NAME}`, `${localEnv:}`, a lower-case or dotted name that fails the pattern.
- **Where:** applied to each file's parsed config (global and home) before any validation,
  including the home-alone check in `loadSandboxConfig`, with the variables of all the files
  that apply (decision 2). Repo keys only; every other place is scanned and refused (decision 3).
- **After substitution** the key is validated exactly as a written one (`owner/repo` or
  `owner/<prefix>*`; a written trailing `*` stays a wildcard: `"${localEnv:ORG}/*"` is allowed).
  Two keys that resolve to the same repo (names ignore case) are the existing "listed twice"
  error; it names both keys as written.
- **What is recorded:** resolved names only. `applied.json`, `policy.json`, `status`,
  `devc-sbx policy github` and the `--json` surfaces show `bmingles/deephaven-core`, never the
  `${localEnv:…}` form. A `.env` edit that changes a resolved name is an ordinary config change
  (the old repo removed, the new one added) on the next `up`; nothing new is needed for it.

### Errors (exit 2, `devc-sbx:` prefix as every usage error)

Paths are shown with `~` for `$HOME` (`tildePath`). `<files>` is the comma-separated list of
the files that apply, in the order of decision 2, whether or not they exist.

| Case              | Message (after the key, `services.github.repos."<key as written>":`)                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| undefined         | `${localEnv:NAME} is not defined; set NAME in one of <files>`                                                                                                 |
| empty             | `${localEnv:NAME} is empty in <file that set it>`                                                                                                             |
| bad value         | `${localEnv:NAME} is "<value>" (from <file>); a value here may only hold letters, digits, ".", "_" and "-"`                                                   |
| bad form          | `"<the ${…} text>" is not a variable devc-sbx substitutes here; write ${localEnv:NAME} (NAME: letters, digits and _), set in <files>`                         |
| outside repo keys | the key path where it was found (e.g. `services.github.profiles.work.push[0].branch`), then `${localEnv:…} is substituted only in services.github.repos keys` |

Several undefined names: one message, one line per name (each line as the undefined row, each
with its key), all reported together. The other cases stop at the first.

### `.env` format

Read as UTF-8; `\r\n` and `\n` line ends.

- A line that is empty or whitespace, or whose first non-whitespace character is `#`: ignored.
- Otherwise: optional leading whitespace, an optional `export` prefix, `NAME`, optional
  whitespace, `=`, then the value. `NAME` matches `^[A-Za-z_][A-Za-z0-9_]*$`.
- The value is the rest of the line with leading and trailing whitespace removed. When it then
  starts and ends with the same quote (`"` or `'`, length ≥ 2), the quotes are removed; nothing
  inside is unescaped or expanded. No inline comments: `A=b # c` is the value `b # c` (which then
  fails decision 5 if used).
- The same name twice in one file: the later line wins.
- Any other line is exit 2: `<file>:<line>: not NAME=value` (the line's text is not echoed: it
  may hold a secret).
- A file that does not exist is skipped. One that exists but cannot be read (permissions, a
  directory) is exit 2 naming it.

## Checklist

- [x] `.env` reader: the format above, the four files in order, merged per name
- [x] Substitution in repo keys and the refusal elsewhere, applied in every config load
      (`loadSandboxConfig` with and without a home, `loadConfig`, `loadConfigOrDefaults`) before
      validation, the home-alone check included
- [x] The error messages in the table, the undefined ones collected into one error
- [x] Mount guard: `~/.config/devc-sbx/.env` and `.env.local` added to the names a mount may not
      reach (`CONFIG_DIR_READ_NAMES`)
- [x] `init` starter comment (global and home) mentions `${localEnv:NAME}` in repo keys and the
      files, one or two lines
- [x] README: a "Variables in repo names" subsection under `services.github` (decisions 1–6,
      the `.env` format briefly, the precedence list), and a pointer from the config example
- [x] `.plans/design/devc-sbx-config.md`: the substitution and the files
- [x] Tests (below)

## Validation

All from `devc-sbx/cli` unless noted.

- [x] `deno task check` and `deno task test` pass
- [x] Unit tests cover the `.env` format: comments, blank lines, `export`, quotes (both kinds,
      kept inside, unmatched kept as text), whitespace, CRLF, a duplicate name (last wins), a bad
      line (error names file and line, not its text), a missing file skipped
- [x] Unit tests cover precedence: a name in all four files resolves from the home's
      `.env.local`; without a home, from the global `.env.local`; each file alone works
- [x] Unit tests cover substitution: one and two variables in a key; a resolved key used with a
      profile and with `{ "use": … }`; `"${localEnv:ORG}/*"` as a wildcard; two keys resolving to
      the same repo give "listed twice" naming both written keys
- [x] Unit tests cover every row of the errors table with its exact message, and several
      undefined names reported together in one error
- [x] A test that a value of `*`, `a/b`, `a b` and `` (empty) is refused and never reaches
      repo validation as a wildcard or a different repo
- [x] A test that the terminal's environment is ignored: with `GITHUB_USER` set in
      `Deno.env` and in no file, the config is refused as undefined
- [x] A test that `status` (or another command test) shows the resolved repo name and that
      `policy.json` holds it, with no `${` anywhere in it
- [x] A user-mount test: a `devc.jsonc` bind of `~/.config/devc-sbx/.env` and of
      `.env.local` (read-only too) is refused; `~/.config/devc-sbx/claude` still passes
- [x] `deno fmt --check` on every touched file; `deno task plans check` (repo root) passes

## Relevant Files

- `devc-sbx/cli/env_files.ts` — new: the `.env` reader and the four-file merge
- `devc-sbx/cli/config.ts` — substitution in repo keys, the refusal elsewhere, applied in the
  config loaders; the `init` starter comments
- `devc-sbx/cli/paths.ts` — the `.env` file paths; `CONFIG_DIR_READ_NAMES` gains `.env` and
  `.env.local`
- `devc-sbx/cli/tests/env_files_test.ts` — new
- `devc-sbx/cli/tests/config_test.ts`, `devc-sbx/cli/tests/home_test.ts`,
  `devc-sbx/cli/tests/commands_test.ts`, `devc-sbx/cli/tests/user_devcontainer_test.ts` — the
  tests above
- `devc-sbx/README.md` — the new subsection and pointer
- `.plans/design/devc-sbx-config.md` — the config contract
