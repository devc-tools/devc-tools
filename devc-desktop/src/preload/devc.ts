// `/main`'s bridge to the main process: `window.devcHost`, a host tile's way to its pane of the
// app's Herdr session. Set on `/main` views alone (the primary `devcView` and each tile window's);
// `/sidebar` and `/host-status` have no preload. The main process checks every call: the sender
// must be a `/main` page on devc web's origin (`devcMainUrl` in `policy.ts`), and a pane must be a
// live host tile's. Host shell I/O goes only this way, never through devc web's server, so the
// page token is no key to a host shell. Only what a host tile needs: making panes, ending them,
// the drawer and the actions stay the drawer's (`host.ts`). See
// `.plans/devc-desktop-inpage-host-tiles.md`.

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('devcHost', {
  /** `{user, host, refused, pane, color}` for host tile slot `slot`; `pane` null when none. */
  slotInfo: (slot: string) =>
    ipcRenderer.invoke('host-term:slot-info', String(slot)),
  attach: (id: string, cols: number, rows: number) =>
    ipcRenderer.invoke('host-term:attach', String(id), cols, rows),
  paneCommand: (id: string, cmd: unknown) =>
    ipcRenderer.send('host-term:pane-command', String(id), cmd),
  readSelection: (id: string, anchor: unknown, cursor: unknown) =>
    ipcRenderer.invoke('host-term:read-selection', String(id), anchor, cursor),
  release: (id: string) => ipcRenderer.send('host-term:release', String(id)),
  contextMenu: (id: string) =>
    ipcRenderer.send('host-term:context-menu', String(id)),
  openFile: (file: unknown) => ipcRenderer.send('host-term:open-file', file),
  /** A split or a new tab from slot `slot`'s tile: a new host tile beside it. */
  command: (slot: string, name: string) =>
    ipcRenderer.send('host-term:slot-command', String(slot), String(name)),
  /** Whether a multi-line paste is shown first: devc web runs `--live`. */
  pasteGuard: () => ipcRenderer.invoke('host-term:paste-guard'),
  onFrame: (cb: (id: string, frame: unknown) => void) => {
    ipcRenderer.on(
      'host-term:frame',
      (_e, id: unknown, frame: unknown) => cb(String(id), frame),
    );
  },
  onClosed: (cb: (id: string, reason: string) => void) => {
    ipcRenderer.on(
      'host-term:closed',
      (_e, id: unknown, reason: unknown) => cb(String(id), String(reason)),
    );
  },
  onPanes: (cb: (panes: unknown) => void) => {
    ipcRenderer.on('host-term:panes', (_e, panes: unknown) => cb(panes));
  },
  // The terminals' colors in View → Host Terminal Color's theme and the current mode.
  onColor: (cb: (colors: unknown) => void) => {
    ipcRenderer.on('host-term:color', (_e, colors: unknown) => cb(colors));
  },
  // A tab dragged out of a `/main` page is over this window: the pointer's point in this page's
  // CSS pixels (`{x, y}`), or null once it has left or been let go.
  onTileDrag: (cb: (at: unknown) => void) => {
    ipcRenderer.on('tile-drag:over', (_e, at: unknown) => cb(at));
  },
});
