# herdr-app-file-editor — sandbox agents customize the Herdr app; a file-editor pane mod

The Herdr desktop app (`herdr-app`, on the Mac) draws its whole interface from files in
`~/.config/herdr-app/`: layouts, mods (panels written in JavaScript), keys and settings. It
reloads them within a second of a change. Agents in devc-sbx sandboxes can't reach that folder
today. The host core connects *into* the sandbox (`hc machine ls` on the host shows
`devc-sbx-default`, reached with `devc-sbx exec default -- sh -c`), and the sandbox has no route
back to the Mac.

This plan does two things:

1. **Bind mount.** Give sandbox agents write access to the parts of `~/.config/herdr-app/` they
   need to change layouts and write mods.
2. **`file-editor` mod.** A Herdr mod that opens a file in an editable pane beside the terminals
   and saves it. That works both for files on the Mac and for files inside a sandbox space.

Status: **not ready.** The decisions under "Open decisions" belong to the user. Part 2 can be
designed now, but it depends on part 1 only if it is built from inside a sandbox.

Reference: `~/.config/herdr-app/AGENTS.md` (rewritten by the app on every start; the source for
everything below about the app), `herdr.d.ts` and `gpui-kit.d.ts` beside it.

## Checklist

- [ ] Open decisions settled with the user
- [ ] Part 1: the mounts exist (user `devc.jsonc` rows or a devc-sbx option, per decision 1)
- [ ] Part 1: from a sandbox, an edit to a personal layout or mod shows in the running app; a broken
      edit leaves `<name>.error` (layouts, keys) or a load error in `herdr-app status` (mods)
- [ ] Part 1: docs (where the mounts are described, per decision 1)
- [ ] Part 2: `file-editor` mod, local files: open from props, edit, save, conflict on outside change
- [ ] Part 2: files in a space on another machine (sandbox spaces)
- [ ] Part 2: `keys.json` entry for save; palette entry
- [ ] Part 2: optional link handler (Cmd-click a path in terminal output opens it)
- [ ] Part 2: `herdr-app check` passes on the host; tried in the app

## Existing touchpoints

- `~/.config/devc-sbx/devc.jsonc` (the user's devcontainer file; outside this repo): its `mounts`
  array is where a personal bind mount goes today. `devc-sbx/cli/user_devcontainer.ts`
  `guardMounts` checks each row. It refuses targets devc-sbx owns, sources it can't resolve and
  devc-sbx's own config/cache dirs. A bind of `~/.config/herdr-app/...` passes those checks
  as they stand (checked 2026-12-09).
- `devc-sbx/cli/sandbox_config.ts` `buildDevcontainerConfig`: layers defaults → user file →
  sandbox layer. A built-in option (decision 1, option b) would add its mounts here.
- `devc-sbx/README.md` and `.plans/design/devc-sbx.md`: describe the user file and its mounts.
- `features/agents/README.md`: owns the sandbox's `~/.config/herdr` (the Herdr **TUI**'s
  directory, see Concept boundaries), and explains why that directory is never a mount.
- `.plans/git-protect-live-check.md`: a host program that rewrites a bind-mounted *file* can detach
  it from a running container on Docker Desktop. The same risk applies here (see Contracts).
- Host, `~/.config/herdr-app/mods/files/main.js`: the shipped Files panel already uses
  `EditorState`/`Editor` read-only for its preview (`readTextFile(..., { on })`, the syntax color
  map from `theme()`). It is the closest working example.

## Concept boundaries

- `~/.config/herdr-app/`: the **desktop app's** home, on the Mac only. This plan mounts parts of it.
- `~/.config/herdr/` inside the sandbox: the Herdr **TUI**'s directory. The agents Feature owns it
  (`herdr-seed` link, `herdr.sock`, sessions). Nothing in this plan touches it, and no target may
  land in it.
- `~/.config/herdr-core/`: `hc`'s own config (`config.toml`). Not involved.
- Herdr "layout" (a `layouts/<name>.json` window design) vs. a space's tabs and splits. Spaces, tabs
  and splits are stored in each machine's core and already live in the sandbox. Only the window
  design is host-only.
- `herdr-app` (the Mac binary and its socket `~/.config/herdr-app/herdr-app.sock`) vs `hc`. In the
  sandbox, `hc` works and `herdr-app` does not exist.
- Mod "pane" (a mod opened with `pane.split {mod}` / `tab.new {mod}`) vs. a layout "block" (a mod
  placed by a layout file). The editor is a pane mod.

## Contracts

### Part 1: mounts

The Herdr app's rules for this folder, from its AGENTS.md:

- Shipped layouts (`main`, `terminals`, `win98`) and shipped mods are replaced on every app start.
  An edited shipped file is moved aside to `<name>-edited` and replaced. Agents must work on clones
  (`layout.clone`, `mod.clone`) or on new names.
- The app rewrites `AGENTS.md`, `herdr.d.ts`, `gpui-kit.d.ts` and each mod's `gpui-kit.d.ts` /
  `jsconfig.json` on every start. It writes `view.json`, `shared.json`, `data/`, `window*.json`,
  `seen.json` and `installed.json` itself, and `layouts/.state/` holds click state ("don't edit").
- `herdr-app.sock` lives in the folder root. Whatever is mounted must not put that socket in reach
  of the sandbox, even if it would not connect through Docker Desktop's VM.

The mounts must therefore:

- **Bind directories, not files.** The app rewrites files atomically (rename), which detaches a
  single-file bind (see git-protect-live-check). Because of this, `keys.json` and `settings.json` in the
  folder root can't be mounted on their own. Decision 2 covers them.
- **Writable:** `layouts/` and `mods/`. Target `/home/vscode/.config/herdr-app/layouts` and
  `/home/vscode/.config/herdr-app/mods`, so paths an agent reads in AGENTS.md mean the same
  thing inside the sandbox.
- **Readable reference:** the agent needs `AGENTS.md` and `herdr.d.ts`. Each mod folder already
  gets a `gpui-kit.d.ts` copy, but `AGENTS.md` and `herdr.d.ts` sit only in the root. Decision 3.
- Nothing in the sandbox may write `layouts/.state/`. If the mount can't exclude it, say so in the
  docs. The app does not treat it as trusted input beyond click state.

What doesn't work in a sandbox even with the mounts: `herdr-app check`, `status`, `shot`, `do`,
`commands`, `layout.clone`, `mod.clone`. Agents clone by copying the folder or file and renaming the
mod's own `mods/<name>/` paths. The user runs `herdr-app check` on the host. The docs say this.

### Part 2: the `file-editor` mod

Folder `mods/file-editor/` (in Herdr's home once installed; where its source lives in this repo is
decision 4):

- `mod.json`: `{ "place": "none", "focusable": true, "palette": [...] }`. Add `"link_handlers"`
  only if the optional link step is done.
- `main.js`: default-exports a class extending `View` (gpui-kit).
- **Props** (given by whoever opens it):
  ```ts
  { file: string;            // absolute path on that machine
    machine?: string | null; // a space's `machine`; null/absent = this Mac
    line?: number }          // 1-based; place the cursor there after load
  ```
- **Opening it:** `run("pane.split", { direction: "right", mod: "file-editor", props })` or
  `run("tab.new", { mod: "file-editor", props })`. The pane is saved with its tab and restored
  with the same props.
- **Key commands** (delivered by `nextCommand()`): `"save"` and `"reload"`. The `keys.json`
  section is `"mod:file-editor": { "cmd-s": "file-editor.save" }`, plus `ctrl-s` for Linux/Windows
  if wanted. `"focus"` is delivered too because the mod is focusable: focus the editor then.
- **Load:** `readTextFile(file, { on: machine })` (null = missing; it reads up to 1 MiB). Refuse
  text containing `\0` (binary) and files over the cap, with a message in the pane rather than a
  truncated, saveable buffer. The language comes from the extension, as in `mods/files/main.js`'s
  `LANG` map.
- **Dirty state:** the pane header or the mod's own bar shows unsaved changes (compare
  `state.value()` with the last loaded or saved text).
- **Save, local** (`machine` null): `writeTextFile(file, text, expected)`. `expected` is the
  text last loaded or saved. It rejects if the file changed since then. On rejection, show the
  conflict and offer Reload (lose local edits) or Overwrite (save with `expected` set to the
  file's current text).
- **Save, other machine:** `writeTextFile` is local-only, and `exec` has no stdin. Saving goes
  through `exec(..., { on: machine })`. Two ways work, and either is acceptable:
  `hc file edit --on <machine> <path> --old <loaded> --new <text>` (an exact replace, which also
  gives the conflict check), or a `sh -c` that base64-decodes an argument into a temp file beside
  the target and renames it over the target. Either way: re-read and compare with `expected` first
  (conflict as above), keep the write atomic, and keep arguments under the platform's argument
  limit (refuse files bigger than that rather than writing them in pieces).
- **Outside changes while open:** local, `watchFolder(dirname(file))` with `cancel()` in `close`.
  Remote, poll with `readTextFile(..., { on })` on a gentle `cx.timer` (several seconds) while
  `window()?.visible`. A clean buffer reloads quietly. A dirty one shows "changed on disk".
- **Close:** `async close(cx)` cancels the watch. Unsaved changes are lost when the pane closes,
  because Herdr's `pane.close` has no veto. Saying so in the README is enough.
- **Look:** colors from `theme()`. The editor font is `settings().font_family`. No timers for
  animation.
- **Link handler (optional):** `link.js` exports `handleLink({ link, source })`. For a file link
  with a local `link.path`, open `pane.split` with `{ file: link.path, line: link.line }` and
  return `"handled"`. For remote terminals, `link.path` is null, so return `"pass"` unless the
  source's machine and `link.raw` give a usable absolute path. Rule:
  `{"kind":"file","pattern":"..."}`, a text-file extension list, so images still go to other
  handlers.

## Open decisions (user)

1. **Where the mounts live:** (a) rows in the user's own `~/.config/devc-sbx/devc.jsonc`. No code
   change, only README guidance and a sample. (b) A devc-sbx option (e.g. a config key) that adds
   the mounts and knows the rules above.
2. **Keys and settings from a sandbox:** leave them host-only (simplest), or work out a safe route
   later. Single-file binds are ruled out (see Contracts).
3. **Reference docs in the sandbox:** (a) a read-only bind of the whole `~/.config/herdr-app` at
   a separate path such as `/home/vscode/.config/herdr-app-ref`, which also exposes the socket path
   and app state read-only. (b) The user copies `AGENTS.md` and `herdr.d.ts` into a folder of their
   own that is mounted. (c) Agents rely on the mod folders' `gpui-kit.d.ts` and an `AGENTS.local.md`
   kept in `mods/`.
4. **Where the editor's source lives:** a folder in this repo (e.g. `herdr-mods/file-editor/`) plus
   an install step that copies it into `~/.config/herdr-app/mods/`. Whether the app follows a
   symlinked mod folder is untested, so check before relying on one. Or it lives only in Herdr's
   `mods/` (through the part 1 mount) and this repo keeps nothing.

## Validation

- Part 1, from a sandbox: copy `layouts/main.json` to `layouts/sbx-test.json`, change a color, and
  switch to it on the host (`herdr-app do layout.switch --name sbx-test`). The window changes. Break
  the JSON: the app keeps the last good version and writes its `.error` file (AGENTS.md:
  `layout.error`; confirm the exact name on the host). Fix it and it reloads.
- Part 1: nothing under the sandbox's `/home/vscode/.config/herdr-app` is a socket
  (`find … -type s` prints nothing).
- Part 2, on the host: `herdr-app check ~/.config/herdr-app/mods/file-editor` passes.
- Part 2, in the app: open a local file, edit it, save it with the bound key, and check the file on
  disk. Edit the file outside while the buffer is dirty, then save: the conflict is offered, not an
  overwrite.
- Part 2: the same steps for a file in a `devc-sbx-default` space (`machine` set). The saved file
  inside the sandbox matches byte for byte, including a trailing newline and non-ASCII text.
- Part 2: restart the app. The editor pane comes back with its file.

## .gitignore

Nothing generated in this repo. If decision 4 puts the mod here, the app writes `gpui-kit.d.ts` and
`jsconfig.json` into the installed copy. Install by copying (not symlinking) so those stay out of the
repo, or ignore them in `herdr-mods/*/`.
