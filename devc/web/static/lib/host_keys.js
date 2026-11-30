// The host terminal's own shortcuts: a split, a new tab, a close. Read by devc-desktop's drawer
// and main process (bundled, re-exported by its `main/policy.ts`) and by `/main`'s host tiles
// (`host-slots.js`). Pure, so `devc/tests/web_host_keys_test.ts` tests it.

/**
 * What the host terminal's tiles can be told to do: its shortcuts and right-click menu.
 *
 * @typedef {'split-right' | 'split-below' | 'new-tab' | 'close'} HostCommand
 */

/**
 * A key press as far as {@link hostShortcut} cares.
 *
 * @typedef {object} HostKey
 * @property {string} code
 * @property {boolean} metaKey
 * @property {boolean} ctrlKey
 * @property {boolean} altKey
 * @property {boolean} shiftKey
 */

/**
 * The command a key press in the host terminal means, or `null`. On a Mac Cmd+D, Cmd+Shift+D,
 * Cmd+T and Cmd+W; elsewhere Ctrl+Shift+D, Ctrl+Shift+Alt+D, Ctrl+Shift+T and Ctrl+Shift+W, since
 * Ctrl alone belongs to the shell. Keep {@link HOST_SHORTCUTS} in step.
 *
 * @param {HostKey} e
 * @param {boolean} isMac
 * @returns {HostCommand | null}
 */
export function hostShortcut(e, isMac) {
  const mod = isMac
    ? e.metaKey && !e.ctrlKey
    : e.ctrlKey && e.shiftKey && !e.metaKey;
  if (!mod) return null;
  // Elsewhere Shift is part of the modifier, so Alt stands for it: "the other way".
  const other = isMac ? e.shiftKey : e.altKey;
  if (e.code === 'KeyD') return other ? 'split-below' : 'split-right';
  if (other || (isMac && e.altKey)) return null;
  if (e.code === 'KeyT') return 'new-tab';
  if (e.code === 'KeyW') return 'close';
  return null;
}

/**
 * {@link hostShortcut}'s keys, as the right-click menu shows them.
 *
 * @type {Readonly<Record<HostCommand, {mac: string, other: string}>>}
 */
export const HOST_SHORTCUTS = {
  'split-right': { mac: 'Cmd+D', other: 'Ctrl+Shift+D' },
  'split-below': { mac: 'Cmd+Shift+D', other: 'Ctrl+Shift+Alt+D' },
  'new-tab': { mac: 'Cmd+T', other: 'Ctrl+Shift+T' },
  close: { mac: 'Cmd+W', other: 'Ctrl+Shift+W' },
};
