---
status: pending
depends_on: []
---

# vscode-git-credential-forwarding — keep VS Code from handing the Mac's GitHub credentials into containers it attaches to

When VS Code attaches to a container, it forwards credentials from the Mac into it. Anything in
the container, an agent included, can then act with the user's GitHub access. This plan records
where we landed (2026-12-13) and the checks still to run. It is setup and verification on the
Mac; there is no devc-tools code change.

## Where we landed

- **The proxy can't fix this.** VS Code's credential helper in the container talks over a Unix
  socket and the attach channel, not the network, so the devc-sbx proxy never sees the token
  arrive. Once the token is in the container, scanning outgoing requests can't stop it leaving:
  the agent can change the recognizable part of the token and restore it later.
- **Changes inside the container don't help.** The helper there is only a client. The agent can
  undo any change or call the socket directly.
- **The fix is on the Mac.** The Dev Containers extension answers the container's helper with
  whatever git on the Mac returns. If git on the Mac has no credential helper, the container
  gets nothing.
- **It costs nothing on the Mac when every remote is SSH.** git uses ssh and ssh-agent for SSH
  remotes and never calls `credential.helper`. `gh` keeps its own token. Only git operations
  against HTTPS remotes lose silent auth.
- **Where the helper comes from:**
  - Apple's git, Homebrew git and git's official installer set `osxkeychain` at the system level.
  - `gh auth login` and `gh auth setup-git` add a helper for `https://github.com` in
    `~/.gitconfig`.
  - Git Credential Manager adds itself to `~/.gitconfig`.

## Still open (not covered by clearing the helper)

- VS Code's own GitHub sign-in (`github.gitAuthentication`, on by default) may still supply a
  token through its askpass. Unknown whether the forwarded path reaches it.
- ssh-agent forwarding: the container can use the user's SSH key while VS Code is attached. It
  can't copy the key.
- Extensions running in the container (Copilot, the GitHub pull-request extension) can request
  VS Code's GitHub session directly.

## Steps (on the Mac)

- [ ] Find HTTPS remotes and switch them to SSH; `gh config set git_protocol ssh`.
- [ ] List helpers: `git config --show-origin --show-scope --get-regexp '^credential\.'`.
- [ ] Clear them: `git config --global credential.helper ""` (overrides system `osxkeychain`)
      and `git config --global --unset-all credential.https://github.com.helper` (and the gist
      entry, if present).
- [ ] Set `"github.gitAuthentication": false` in VS Code user settings, or stay signed out of
      GitHub in VS Code.
- [ ] Decide on ssh-agent forwarding for attached containers: turn it off, or keep keys out of
      the agent VS Code's session sees.

## Validation

- [ ] On the Mac, `printf 'protocol=https\nhost=github.com\n\n' | git credential fill` returns
      no password.
- [ ] In a container VS Code has attached to, the same command returns nothing, and no VS Code
      sign-in prompt appears on the Mac.
- [ ] Day-to-day git on the Mac (VS Code Source Control and the terminal, SSH remotes) still
      fetches and pushes.
