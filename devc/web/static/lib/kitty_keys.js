// The kitty keyboard protocol's mode, kept beside xterm.js, which implements none of it
// (https://sw.kovidgoyal.net/kitty/keyboard-protocol/). A program pushes, pops or sets the
// enhancement flags with `CSI > flags u`, `CSI < n u` and `CSI = flags ; mode u`, and asks for
// them with `CSI ? u`; `renderer.js` feeds those here and answers the query. While any flag is on,
// a modified Enter is sent as `CSI 13 ; mods u`: xterm.js sends Shift+Enter and Ctrl+Enter as a
// bare CR, so Claude Code could not tell them from Enter.
//
// The main and alternate screens keep their own stacks, as the protocol asks; leaving the
// alternate screen empties its stack.

/** Entries a stack keeps; pushing more drops the oldest, as kitty does. */
export const STACK_LIMIT = 32;

/** @typedef {'normal' | 'alternate'} Screen */

/**
 * @typedef {object} KittyKeys
 * @property {(screen: Screen, flags: number) => void} push  `CSI > flags u`
 * @property {(screen: Screen, n: number) => void} pop  `CSI < n u` (n defaults to 1)
 * @property {(screen: Screen, flags: number, mode: number) => void} set
 *   `CSI = flags ; mode u`: mode 1 replaces the flags, 2 adds them, 3 removes them.
 * @property {(screen: Screen) => number} flags  The current flags (0 when the stack is empty).
 * @property {(screen: Screen) => void} clear  Empties one screen's stack.
 * @property {() => void} reset  Empties both (a terminal reset).
 */

/** @returns {KittyKeys} */
export function createKittyKeys() {
  /** @type {Record<Screen, number[]>} */
  const stacks = { normal: [], alternate: [] };
  /** @param {Screen} s */
  const top = (s) => stacks[s].length ? stacks[s][stacks[s].length - 1] : 0;
  return {
    push(s, flags) {
      const st = stacks[s];
      st.push(flags & 0x1f);
      if (st.length > STACK_LIMIT) st.shift();
    },
    pop(s, n) {
      const st = stacks[s];
      st.splice(Math.max(0, st.length - Math.max(1, n)));
    },
    set(s, flags, mode) {
      const st = stacks[s];
      const cur = top(s);
      const f = flags & 0x1f;
      const next = mode === 2 ? cur | f : mode === 3 ? cur & ~f : f;
      if (st.length) st[st.length - 1] = next;
      else st.push(next);
    },
    flags: top,
    clear(s) {
      stacks[s] = [];
    },
    reset() {
      stacks.normal = [];
      stacks.alternate = [];
    },
  };
}

/**
 * The bytes a key event sends under kitty flags `flags`, or null to leave it to xterm.js: a
 * keydown of Enter with Shift or Ctrl held (Alt on top of either), no Cmd/Win key, while any flag
 * is on. Plain Enter and Alt+Enter keep their legacy bytes (CR, ESC CR), as the protocol keeps
 * them under its first flag.
 *
 * @param {{key: string, shiftKey: boolean, ctrlKey: boolean, altKey: boolean,
 *   metaKey: boolean, isComposing?: boolean}} e
 * @param {number} flags
 * @returns {string | null}
 */
export function kittyKeySequence(e, flags) {
  if (!flags || e.key !== 'Enter' || e.metaKey || e.isComposing) return null;
  if (!e.shiftKey && !e.ctrlKey) return null;
  const mods = 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) +
    (e.ctrlKey ? 4 : 0);
  return `\x1b[13;${mods}u`;
}
