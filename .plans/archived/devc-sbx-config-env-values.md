---
status: done
completed: 2026-12-16
---

# devc-sbx-config-env-values — `${localEnv:NAME}` in every string value under `services`

[devc-sbx-config-env](devc-sbx-config-env.md) built `${localEnv:NAME}` for
`services.github.repos` keys only, and left widening it to a later plan. This is that plan. With
it, a home config can name the Jira site and account without hard-coding them:

```jsonc
"jira": {
  "credential": { "source": { "file": "~/.config/devc-sbx/jira-token" } },
  "site": "${localEnv:JIRA_SITE}",
  "email": "${localEnv:JIRA_EMAIL}",
  "allow": ["issue.read"]
}
```

The `.env` files, their format, their order and the rule that only the files are read (never the
terminal's environment) are unchanged from devc-sbx-config-env.

## Decided with the user (2026-12-16)

1. **Every string value under `services`**, for every service: built-ins (`github`, `claude`,
   `jira`) and custom services alike, at any depth, array elements included. Examples:
   `services.jira.site`, `services.jira.email`, `services.<any>.credential.source.file`,
   `.source.env`, each element of `.source.command`, `services.<custom>.hosts[i]`,
   `services.<custom>.allow[i].paths[j]`, `services.github.profiles.<p>.push[i].branch`, a repo
   entry that is a profile name (`"owner/repo": "${localEnv:PROFILE}"`).
2. **Keys stay refused**, apart from `services.github.repos` keys (unchanged): a service name, a
   profile name, any other object key holding `${localEnv:` is exit 2.
3. **Outside `services` stays refused**: `workspace`, `egress` and any other top-level key, in
   keys or values.
4. **A value in these new places may be any non-empty text.** No character rule: an email's `@`,
   a path's `/` and `~` and a host's `.` all pass. After substitution the config is validated
   exactly as if the resolved text had been written in the file, so the field's own check
   (host form, email, path, group name, …) refuses a bad result with its usual message.
   **Repo keys keep their name-only rule** (`^[A-Za-z0-9._-]+$`), unchanged.

## Contracts

### Substitution

- **Pattern:** unchanged. `${localEnv:NAME}`, `NAME` matching `^[A-Za-z_][A-Za-z0-9_]*$`. A
  string may hold several and may mix them with literal text (`"${localEnv:USER}@example.com"`,
  `"/api/0/projects/${localEnv:ORG}/**"`). Any other `${…}` in a string that is substituted is
  the existing "bad form" error (`${localEnv:N:default}`, `${env:N}`, `${localEnv:}`,
  `${localEnv:a.b}`).
- **A string with no `${` is left alone.** A `${` that is not `${localEnv:` in a string under
  `services` is the bad-form error only when the string also holds `${localEnv:`; otherwise it is
  left as written, as today. A value such as a custom path rule is not expected to hold `${`, and
  this keeps a literal `${` in a non-substituted string from changing meaning.
- **One pass.** A substituted value is never scanned again: a `.env` value of `${localEnv:B}` stays
  that literal text (then fails the field's check, or is used as is).
- **Where and when:** unchanged. Each file's parsed config (global and home), before any
  validation and before the global/home merge, in every loader that substitutes today. The
  merge rules then apply to resolved values.
- **No variable is read unless used**, as today: the `.env` files are read only when the config
  holds a `${localEnv:` somewhere it is substituted.
- **What is recorded:** resolved values only, everywhere they appear today (`applied.json`,
  `policy.json`, `status`, `devc-sbx policy …`, `--json`, the `up` summary). A `.env` edit that
  changes a resolved value is an ordinary config change on the next `up` (`needs build:`, a new
  Jira login, `credential updated: …`, as the field already behaves).

### Errors (exit 2, `devc-sbx:` prefix as every usage error)

The key path is the one the existing messages use: dotted, a segment quoted when it is not a
plain name, `[i]` for array elements (e.g. `services.sentry.allow[0].paths[1]`,
`services.github.repos."${localEnv:U}/x"`).

| Case                    | Message (after `<label>: <key path>:`)                                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| undefined               | `${localEnv:NAME} is not defined; set NAME in one of <files>` (unchanged; every undefined name in the file in one error, one per line) |
| empty                   | `${localEnv:NAME} is empty in <file that set it>` (unchanged; now also for values)                                                     |
| bad value (repo keys)   | unchanged: `${localEnv:NAME} is "<value>" (from <file>); a value here may only hold letters, digits, ".", "_" and "-"`                 |
| bad form                | unchanged text                                                                                                                         |
| in a key, not repo keys | `${localEnv:…} is substituted only in services values and services.github.repos keys`                                                  |
| outside `services`      | `${localEnv:…} is substituted only in services values and services.github.repos keys`                                                  |

The last two replace today's `${localEnv:…} is substituted only in services.github.repos keys`.
An undefined name is reported once per error, at its first use, as today.

## Checklist

- [x] `config.ts`: substitute every string value under `services` (decision 1), keep repo keys
      as they are, refuse other keys and anything outside `services` with the new message;
      undefined names from values and repo keys collected into the one error
- [x] Values: empty refused, no character rule (decision 4); repo keys keep `ENV_VALUE_RE`
- [x] Resolved values flow through every config loader (`loadSandboxConfig` with and without a
      home, `loadConfig`, `loadConfigOrDefaults`) before validation and before the merge, as repo
      keys do today
- [x] `init` starter comments (global and home, `config.ts`): say `${localEnv:NAME}` works in
      repo names and in any value under `services` (one or two lines each)
- [x] `env_files.ts` and `paths.ts` doc comments: "in a config's repo keys" →
      "in a config's `services`"
- [x] README: rename "Variables in repo names" to "Variables in config" and move it out of
      `services.github` to sit after the services sections; cover decisions 1–4 with a Jira
      `site`/`email` example next to the repo one; update both pointers ("see …" at the config
      example, line ~138, and the files tree, line ~1238) and the Jira section's step 3 with one
      line pointing to it
- [x] `.plans/design/devc-sbx-config.md`: the `${localEnv:NAME}` bullet updated to the new scope
- [x] Tests (below)

## Validation

All from `devc-sbx/cli` unless noted.

- [x] `deno task check` and `deno task test` pass
- [x] Jira: `site` and `email` from `${localEnv:…}` (global `.env` and home `.env.local`) resolve,
      and `devc-sbx policy jira --config` (or the equivalent config test) shows the resolved site
      and email with no `${` in the output
- [x] Mixed text: `"${localEnv:U}@example.com"` resolves to `me@example.com`; two variables in
      one value resolve
- [x] A custom service's `hosts[0]`, `allow[0].paths[0]` and `credential.source.file` resolve;
      a credential `source.command` element resolves; a github profile `push[0].branch` and a repo
      entry naming a profile (`"o/r": "${localEnv:P}"`) resolve
- [x] A resolved value is validated as written: `site` from a value `https://x.atlassian.net`
      gets the existing site error; a host from `Foo.com` the existing host error; the
      message names the field's key path
- [x] Values may hold `@`, `/`, `~`, `*`, spaces: accepted at substitution (then the field's own
      check decides); an empty value is refused with the `empty` row at the value's key path
- [x] Repo keys unchanged: `a/b`, `*` and `a b` still refused with the repo-key "bad value" row
- [x] Undefined names in a value and in a repo key, in one file: one error, both lines, each with
      its key path
- [x] Refused with the new message: `${localEnv:X}` in `workspace.mode`, in an `egress.allow`
      element, in a service name key (`"${localEnv:S}": {…}`), in a profile name key
- [x] Bad form in a value (`${env:X}`, `${localEnv:X:d}` alongside a `${localEnv:Y}`) gives the
      bad-form row; a value holding only a non-`localEnv` `${…}` is left as written
- [x] One pass: a `.env` value `${localEnv:B}` is not substituted again
- [x] Global and home layering: a home value from `${localEnv:…}` replaces a global literal, and
      a home `credential` from a variable replaces the global one whole
- [x] The terminal's environment is ignored for values too: a name set only in `Deno.env` is
      refused as undefined
- [x] No file read when no value or repo key holds `${localEnv:`: a config with an unreadable
      `.env` (a directory) and no variable loads
- [x] Existing devc-sbx-config-env tests updated only where the "outside repo keys" message
      changed
- [x] `deno fmt --check` on every touched file; `deno task plans check` (repo root) passes

## Relevant Files

- `devc-sbx/cli/config.ts` — `ConfigVars.substitute` widened; the `init` starter comments
- `devc-sbx/cli/env_files.ts` — header comment
- `devc-sbx/cli/paths.ts` — `envFilePaths` and home-dir doc comments
- `devc-sbx/cli/tests/config_test.ts` — the tests above; message updates in the existing
  `${localEnv:NAME}` tests
- `devc-sbx/cli/tests/home_test.ts` — layering tests, if config layering lives there
- `devc-sbx/cli/tests/commands_test.ts` — resolved values in `policy`/`status` output
- `devc-sbx/README.md` — "Variables in config" section, its pointers, the Jira step 3 line
- `.plans/design/devc-sbx-config.md` — the `${localEnv:NAME}` bullet

## Outcome

Built as specified. `ConfigVars.substitute` (`devc-sbx/cli/config.ts`) walks the whole parsed
file: repo keys keep the name-only rule, every string under `services` holding `${localEnv:` is
substituted (any non-empty text), any other key or anything outside `services` is refused with
`… is substituted only in services values and services.github.repos keys`. The Jira site is not
in the proxy's policy (it only gives the cloud id), so the `policy --config` test checks the
resolved email there and the config tests check the site. README section renamed "Variables in
config" and moved after "Your own services".
