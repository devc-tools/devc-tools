#!/bin/bash
# Scenario: two Godot projects in one workspace, each with a named volume the consumer declared
# at its .godot (the Feature declares none). Both come up root-owned; the Feature's create-time
# hook finds them through mountinfo and gives them to the remote user.
set -e

source dev-container-features-test-lib

for p in games/a games/b; do
  check "$p/.godot is a mount" mountpoint -q "$PWD/$p/.godot"
  check "$p/.godot is owned by the remote user" bash -c \
    "[ \"\$(stat -c '%U' '$PWD/$p/.godot')\" = \"\$(id -un)\" ]"
  check "$p/.godot is writable by them" test -w "$PWD/$p/.godot"
done

check "the workspace root has no .godot mount" \
  bash -c "! mountpoint -q '$PWD/.godot' 2> /dev/null"

reportResults
