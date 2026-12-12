---
status: done
completed: 2026-12-07
---

# devc-sbx: the sandbox's environment in herdr-core terminals

Follow-up to [devc-sbx-herdr-core](devc-sbx-herdr-core.md), reported by another session
(2026-12-07): programs in herdr-core terminals get only the environment the core loads from a
login shell, so everything `sandboxEnv()` puts in `containerEnv` (proxy variables, `GH_TOKEN`,
`DEVC_SBX_TOKEN`, `NODE_EXTRA_CA_CERTS`, `CLAUDE_CONFIG_DIR`, the Claude placeholder variables)
was missing there. `devc-sbx exec` is unaffected (`docker exec` carries `containerEnv`).

## What was established

- Measured by the reporting session with herdr-core 0.1.23 in a devcontainer: `hc run --bg
  claude` had no `CLAUDE_CONFIG_DIR` (a container ENV there); `/proc/<pid>/environ` against the
  calling shell confirmed container and calling-shell variables are dropped (calling-shell `PATH`
  directories are appended, as the README says).
- herdr-core source (`crates/herdr-core/src/platform/unix.rs`, master): terminal programs start
  with `.env_clear().envs(env)`, so only the core's built map reaches them. The default terminal
  shell on Linux is `$SHELL` (else `/bin/sh`) with no `-l`; on macOS `-l`.
- Not established: the file that loads the login environment (which shell, which flags). The
  README says "Linux and macOS load exports from your non-interactive login shell". Hence a
  `sh`/`bash` hook (`/etc/profile.d`) and a zsh hook (`zshenv`); confirmed only by the Host
  checks.

## Decisions

- A read-only bind mount of a state file (`~/.cache/devc-sbx/<id>/login-env.sh`) at
  `/etc/profile.d/devc-sbx-env.sh`, rewritten on every `up`, not a Dockerfile step: the
  placeholders stay out of image layers and the build cache, like the gitconfig. (At first this
  did not hold: the placeholders were in `containerEnv`, which the CLI bakes in; see the
  follow-up below.)
- Only devc-sbx's own variables (`sandboxEnvFor(spec)`, the sandbox layer, which wins the merge);
  `containerEnv` from `devc.jsonc` may hold `${localEnv:…}` the CLI substitutes, so it is not
  copied. `containerEnv` itself is kept.
- zsh: when the image has zsh, the Dockerfile appends
  `[ -r /etc/profile.d/devc-sbx-env.sh ] && . /etc/profile.d/devc-sbx-env.sh` to
  `/etc/zsh/zshenv` (if `/etc/zsh` exists) else `/etc/zshenv`. Fish is not handled.

## Checklist

- [x] `loginEnvText(env)`: a comment line, then `export K='v'` per variable (`shellQuote`).
- [x] `SandboxSpec.loginEnvPath`; the mount
      `type=bind,source=<loginEnvPath>,target=/etc/profile.d/devc-sbx-env.sh,readonly`.
- [x] `up` writes `StatePaths.loginEnv` (`login-env.sh`, 0644) from `sandboxEnvFor(spec)` before
      the sandbox starts.
- [x] `dockerfileText`: the zsh hook, last on the `RUN` line.
- [x] Tests: the mount; the file's lines equal the merged `containerEnv`, placeholders only (not
      the real token); `sh` sourcing the file gets values with quotes, `$`, backquotes and
      backslashes back unchanged; the zsh hook text.
- [x] README (Herdr section, "What is where"); `deno fmt` on touched files.

## Validation

- [x] `cd devc-sbx/cli && deno task check && deno task test` passes (152 passed).
- [x] Host (2026-12-07, by the user): `hc run --on <name> env | grep -E 'HTTPS_PROXY|GH_TOKEN|NODE_EXTRA_CA_CERTS|CLAUDE_CONFIG_DIR'`
      shows the sandbox values (the placeholders, not a real token).
- [x] Host (2026-12-07, by the user, after the follow-up's `down`/`up`): Claude Code in a
      Herdr-app terminal in the sandbox worked with no login (the setup-token placeholder reached
      it through the login env file; the proxy swapped it).
- [~] Host: with an image whose remote user's `$SHELL` is zsh, the same `env` check passes.

## Relevant Files

- `devc-sbx/cli/sandbox_config.ts`
- `devc-sbx/cli/paths.ts`
- `devc-sbx/cli/commands.ts`
- `devc-sbx/cli/tests/sandbox_config_test.ts`
- `devc-sbx/cli/tests/commands_test.ts`
- `devc-sbx/cli/user_devcontainer.ts`, `devc-sbx/cli/tests/user_devcontainer_test.ts` (follow-up)
- `devc-sbx/README.md`
- `.plans/PLAN.md`

## Follow-up: placeholders out of `containerEnv` (2026-12-07)

The user saw BuildKit's `SecretsUsedInArgOrEnv` warnings for `GH_TOKEN`, `DEVC_SBX_TOKEN` and
`CLAUDE_CODE_OAUTH_TOKEN` on `up`. Cause (devcontainer CLI 0.88.0, `xQ` in
`devContainersSpecCLI.js`): with Features, the CLI writes devcontainer.json's `containerEnv` into
the generated Dockerfile as `ENV` lines. The values were placeholders, but a security tool should
not print security warnings that need explaining.

- `containerEnv` is now `baseEnv()`: proxy variables, `NODE_EXTRA_CA_CERTS`, `CLAUDE_CONFIG_DIR`.
- `remoteEnv` is `credentialEnvFor(spec)`: `GH_TOKEN`, `DEVC_SBX_TOKEN` and the Claude
  placeholder variables. `remoteEnv` is never written into the image. `devc-sbx exec` passes it
  as `-e` (the saved connection's `remoteEnv`); the login env file carries both for herdr-core.
- The owned-key guards already covered `remoteEnv` in the user file and the merged
  configuration; a Feature's metadata `remoteEnv` is now checked too, like its `containerEnv`.
- Tests: the placeholders in `remoteEnv` and absent from `containerEnv`; `exec` passes them as
  `-e`; a Feature's `remoteEnv.GH_TOKEN` is refused. 152 passed.
- [x] Host (2026-12-07, by the user): `up` printed no `SecretsUsedInArgOrEnv` warning, and the
      Claude placeholder reached a Herdr-app terminal (Claude Code worked).
- [~] Host: `devc-sbx exec -- env | grep -E 'GH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN'` shows the
  placeholders; `git push` from the sandbox works.

## Outcome

the sandbox's environment in
herdr-core terminals (2026-12-07): herdr-core starts programs with only its login-loaded
environment (`env_clear`), so `containerEnv` (proxy, placeholders, `NODE_EXTRA_CA_CERTS`,
`CLAUDE_CONFIG_DIR`) was missing there. `up` now writes devc-sbx's own variables as `export`
lines to a state file bind-mounted read-only at `/etc/profile.d/devc-sbx-env.sh`, and the
Dockerfile hooks it into zsh's `zshenv` when zsh is installed. Follow-up: the placeholders moved
from `containerEnv` to `remoteEnv` (the devcontainer CLI writes `containerEnv` into the image as
`ENV`, and BuildKit warned `SecretsUsedInArgOrEnv`). `deno task check` and `deno task test` (152
passed). Host, by the user: `hc run --on <name> env` showed every variable; after the
follow-up, `up` printed no warning and Claude Code in a Herdr-app terminal worked with no login.
**Not run (host):** the zsh `$SHELL` case; `devc-sbx exec -- env` shows the placeholders and
`git push` works after the `remoteEnv` move. Which shell herdr-core's login-env loader runs is
unconfirmed (not in `unix.rs`); bash login is shown to work.
