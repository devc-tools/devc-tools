# godot (devcontainer Feature)

Installs the [Godot](https://godotengine.org) engine at build time. It declares no mount: if you
want a project's `.godot/` cache in a volume, you declare it, and this Feature makes it
writable — see [Keeping `.godot/` in a volume](#keeping-godot-in-a-volume).

```jsonc
"features": {
  "ghcr.io/devc-tools/features/godot:0": {}
}
```

No options you have to set, nothing host-side. A bare `{}` installs the **latest stable**
release for the container's own architecture and puts `godot` on `PATH`.

> The tag tracks **this Feature's own** version line, not the devc-tools release, and not the
> Godot version it installs. It is `:0` while this Feature is pre-1.0.

## Headless — no editor GUI required

The same binary this Feature installs runs headless, which is what most container use of
Godot actually wants — imports, exports, and running tests in CI:

```sh
godot --headless --import
godot --headless --export-release "Linux/X11" build/game
godot --headless --script res://run_tests.gd
```

Nothing here sets up X11/Wayland forwarding or any of the libraries the _interactive_ editor
needs beyond what `installDependencies` already installs for headless use. See
[What this is not](#what-this-is-not).

## Rendering frames (screenshots, `--write-movie`)

`--headless` is not just "no window": it selects a dummy renderer that draws nothing, and
`--write-movie` refuses to run under it. Real frames need a display and a GL driver, and this
Feature installs neither. Add the [`xvfb`](../xvfb/README.md) Feature alongside it — a bare
`{}` is enough — and run Godot on the virtual display it provides:

```jsonc
"features": {
  "ghcr.io/devc-tools/features/godot:0": {},
  "ghcr.io/devc-tools/features/xvfb:0": {}
}
```

```sh
eval "$(xvfb-ensure)"
godot --path . --rendering-driver opengl3 --audio-driver Dummy \
  --fixed-fps 60 --write-movie out/frame.png --quit-after 3 res://level1.tscn
```

Pass `--rendering-driver opengl3`, and never `--headless`. The two Features are independent:
neither installs or requires the other, and `installDependencies` here stays as narrow as
`--headless` needs. See the [`xvfb` README](../xvfb/README.md#godot--screenshots-and---write-movie)
for the Forward+/Mobile renderers and for capturing from inside the game.

## Which version gets installed

`version` defaults to `"latest"`, resolved from
[`godotengine/godot`](https://github.com/godotengine/godot)'s own GitHub releases **at build
time** — this repo does not pin or track a Godot version. Only `stable` releases are ever
selected; there is no option to install a beta or RC.

```jsonc
"ghcr.io/devc-tools/features/godot:0": { "version": "4.7.2" }
```

A bare version (`4.7.2`) and a full release tag (`4.7.2-stable`) both resolve to the same
asset. Because `"latest"` is resolved at build time, rebuilding on a different day can install
a different Godot version — pin `version` if you need the exact version reproducible across
rebuilds.

## Options

| Option                 | Default    | Meaning                                                                                        |
| ---------------------- | ---------- | ---------------------------------------------------------------------------------------------- |
| `version`              | `"latest"` | Godot version to install: `"latest"`, a bare version, or a full `-stable` tag.                 |
| `installDependencies`  | `true`     | `apt-get install` the shared libraries Godot dlopens at runtime — currently just `fontconfig`. |
| `fixGodotDirOwnership` | `true`     | At create time, `chown` every volume mounted at a `.godot` directory to the remote user.       |

## What it does

At **build time** it downloads the resolved release's Linux asset for the container's own
architecture, verifies it against the release's own `SHA512-SUMS.txt` before unpacking
anything, and installs it at `/usr/local/share/devc-features/godot/bin/godot`, symlinked from
`/usr/local/bin/godot`. `installDependencies` (default on) then installs `fontconfig`, the one
shared library shown to matter for headless import/export on
`mcr.microsoft.com/devcontainers/base:ubuntu` — Godot's Linux binary is otherwise statically
linked.

At **create time**, before any `postCreateCommand` of your own, it repairs the ownership of any
volume mounted at a `.godot` directory — see [Ownership](#ownership).

## Keeping `.godot/` in a volume

Godot 4 keeps a project-local `.godot/` directory: editor cache, the asset import cache, and
`global_script_class_cache.cfg` — a large, disposable, frequently-rewritten build artifact, the
way `node_modules` is for Node. Godot creates it itself, and it works anywhere.

On a **bind-mounted** workspace (a normal devcontainer on Docker Desktop for Mac or Windows) you
may want it in a named volume instead: the bind mount's I/O cost is real there, and a cache
shared with Godot on the host can carry host-specific entries into the container. Declare one
per project, in your own `devcontainer.json`, at the project's real path:

```jsonc
"mounts": [
  "type=volume,source=devc-${devcontainerId}-godot-my-game,target=${containerWorkspaceFolder}/my-game/.godot"
]
```

`${devcontainerId}` keys it per devcontainer — not the workspace folder name, which collides
whenever two workspaces share one (a `<repo>.worktrees/<branch>` layout names the folder after
the branch). The trade is that the volume name is opaque and **moving the workspace on disk
starts a fresh one** — one re-import, and the old volume is left behind untouched.

When the workspace is **already a volume** (a volume-backed devcontainer, or a
[devc-sbx](../../devc-sbx/README.md) volume sandbox), there is nothing to gain: leave `.godot/`
where Godot puts it. devc-sbx refuses a mount inside its workspace volume anyway.

The Feature declares no mount of its own because none fits every layout: it cannot know where
your projects are or how many there are (a Feature's `mounts` are fixed and cannot follow an
option), and a mount at the workspace root is refused by devc-sbx and useless to a workspace
holding several projects.

Versions up to 0.1.1 declared a volume at `${containerWorkspaceFolder}/.godot` themselves. To
keep using that cache, declare the same mount yourself:
`"type=volume,source=devc-${devcontainerId}-godot-project-cache,target=${containerWorkspaceFolder}/.godot"`.
Without it, the next rebuild re-imports into the project folder and the old volume is left
behind.

### Ownership

A named volume first comes up root-owned, after which Godot running as the remote user cannot
write into it. At create time this Feature finds every mount point named `.godot` (through
`/proc/self/mountinfo`, so any number of projects, anywhere) and `chown`s each one not already
the user's with `sudo -n chown -R`. It is best-effort: guarded on `sudo` existing, never fails the
create, and skips a mount the user already owns, so a rebuild over a large cache costs nothing.
A `.godot/` Godot created itself is already the user's and is never touched. Set
`fixGodotDirOwnership` to `false` if you would rather it never ran.

## What this is not

**No export templates.** `godot --export-release <preset>` needs
`Godot_v<version>_export_templates.tpz` unpacked into
`~/.local/share/godot/export_templates/<version>/` — a large, separate download this Feature
does not fetch. Most headless import/test/CI use of this Feature will never need it.

**No .NET (C#) support.** Godot also ships a `_mono_linux_<arch>.zip` per release — a different
asset layout that needs a .NET SDK to compile project scripts, which this Feature does not
install either way.

**No editor GUI dependencies.** Nothing here sets up X11/Wayland forwarding, VNC, or any of the
libraries the _interactive_ editor needs beyond what `installDependencies` already installs for
headless use. A consumer who wants the GUI provides their own display forwarding the same way
any other GUI-in-a-devcontainer setup does.

**`.godot/` is not `~/.config/godot/` or `~/.local/share/godot/`.** Those two hold the _global_
editor settings and the export-template cache — neither is project-local, and this Feature
declares no volume for either. They are container-local and reset on rebuild, same as any other
unmounted dotfile.
