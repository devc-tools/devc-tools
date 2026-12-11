// The mouse over a terminal drawn by `renderer.js`: devc web's pane tiles (`tiles.js`) and
// devc-desktop's host terminals, which bundle this module at build time. The emulator handles the
// mouse itself (selection, wheel scrolling, the program's mouse reporting); what is added here is
// a link click, the caller's context menu, and copying a selection when the drag ends.

import { pixelToCell } from './lib/input.js';

/**
 * @typedef {{column: number, row: number}} Cell
 * @typedef {{
 *   openLink(link: import('./lib/links.js').Link): void,
 *   contextMenu(ev: MouseEvent): void,
 *   linkModifier(ev: MouseEvent | KeyboardEvent): boolean,
 *   active(): boolean,
 *   copy?(text: string): void,
 * }} MouseHooks
 *   `active`: whether a pane is attached (no link opens without one). `copy`: a drag selected
 *   `text`; without it, the text goes to the clipboard as is.
 */

/**
 * The terminal cell under a mouse event, or null before the terminal is laid out.
 *
 * @param {import('./renderer.js').Renderer} renderer
 * @param {MouseEvent} e
 * @returns {Cell | null}
 */
export function cellAt(renderer, e) {
  const m = renderer.metrics();
  return m
    ? pixelToCell(
      e.clientX - m.left,
      e.clientY - m.top,
      m.cellWidth,
      m.cellHeight,
      m.cols,
      m.rows,
    )
    : null;
}

/**
 * A right-click opens the caller's menu and is not sent to the program. Cmd+click (Ctrl+click
 * off a Mac: `linkModifier`) on a link opens it, caught in the capture phase so it works while a
 * program has mouse reporting on; anywhere else it is an ordinary click. A drag that ends with a
 * selection copies it.
 *
 * @param {HTMLElement} termEl
 * @param {import('./renderer.js').Renderer} renderer
 * @param {MouseHooks} hooks
 * @returns {() => void} dispose
 */
export function attachTerminalMouse(termEl, renderer, hooks) {
  termEl.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    hooks.contextMenu(ev);
  });
  termEl.addEventListener('mousedown', (ev) => {
    if (ev.button === 2) {
      ev.preventDefault();
      ev.stopPropagation();
      renderer.focus();
      return;
    }
    if (ev.button === 0 && hooks.linkModifier(ev)) {
      const at = cellAt(renderer, ev);
      const link = at && renderer.linkAt(at);
      if (link && hooks.active()) {
        ev.preventDefault();
        ev.stopPropagation();
        hooks.openLink(link);
        return;
      }
    }
    if (ev.button !== 0) return;
    const onUp = () => {
      window.removeEventListener('mouseup', onUp, true);
      // After xterm.js's own mouseup has settled the selection.
      setTimeout(() => {
        const text = renderer.selection();
        if (!text) return;
        if (hooks.copy) hooks.copy(text);
        else navigator.clipboard?.writeText(text).catch(() => {});
      });
    };
    window.addEventListener('mouseup', onUp, true);
  }, true);
  return () => {};
}
