// One host terminal: a terminal of devc-desktop's own herdr-core session, drawn by `renderer.js`
// and `term_mouse.js`, as a container terminal here is. Used by devc-desktop's drawer (bundled at
// build time) and by `/main`'s host tiles (`host-slots.js`) inside devc-desktop. Everything goes
// through `api`, the app's preload (`window.hostTerm` in the drawer, `window.devcHost` on `/main`):
// never through devc web's server. The main process checks every pane id. See
// `.plans/archived/host-terminal-herdr.md` (D4, D5, D9, D11),
// `.plans/devc-desktop-inpage-host-tiles.md` and `.plans/archived/devc-web-hc.md` C11.

import { createRenderer } from './renderer.js';
import { attachTerminalMouse } from './term_mouse.js';
import { decodeBase64, encodeInput, wrapPaste } from './lib/input.js';
import { resolvePath } from './lib/links.js';

/** @typedef {import('./lib/term_colors.js').TermColors} TermColors */
/** @typedef {import('./renderer.js').Renderer} Renderer */

/**
 * What the app tells a host terminal's page of its pane every 2 s (`host-term:panes`):
 * devc-desktop's `PaneNews` (`main/policy.ts`).
 *
 * @typedef {object} PaneNews
 * @property {string} paneId
 * @property {string} cwd  the foreground program's folder, else the shell's
 * @property {string} shellCwd
 * @property {string} title
 * @property {string} agent
 * @property {string} agentStatus
 * @property {string} repo
 * @property {string} branch
 */

/**
 * What a host terminal needs of the app's preload.
 *
 * @typedef {object} PaneApi
 * @property {(paneId: string, cols: number, rows: number) => Promise<{paneId: string, cwd: string}>} attach
 * @property {(paneId: string, cmd: unknown) => void} paneCommand
 *   `{type: 'input' | 'input_auto', bytes}` (base64), `{type: 'resize', cols, rows}`,
 *   `{type: 'focus', focused}`
 * @property {(paneId: string) => void} release
 * @property {(paneId: string) => void} contextMenu
 * @property {(file: {path: string, line?: number, column?: number}) => void} openFile
 * @property {(cb: (paneId: string, bytes: string) => void) => void} onOutput
 *   the terminal's raw output, base64
 * @property {(cb: (paneId: string, reason: string) => void) => void} onClosed
 * @property {(cb: (panes: PaneNews[]) => void) => void} onPanes
 */

/**
 * @typedef {object} HostTerminal
 * @property {string} paneId
 * @property {Renderer} renderer
 * @property {() => void} focus
 * @property {(colors: TermColors) => void} setColors
 * @property {(text: string) => void} paste  sends text as a paste (bracketed when it spans lines)
 * @property {(release: boolean) => void} dispose  takes it down; `release` lets go of the pane
 *   (it keeps running in herdr-core)
 */

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Whether the key that opens terminal links is down: Cmd on a Mac, Ctrl elsewhere.
 *
 * @param {MouseEvent | KeyboardEvent} ev
 */
export function isLinkModifier(ev) {
  return IS_MAC ? ev.metaKey : ev.ctrlKey;
}
const LINK_HINT = `${IS_MAC ? 'Cmd' : 'Ctrl'}+click to open`;

/**
 * @typedef {object} Listener
 * @property {(bytes: string) => void} output
 * @property {(reason: string) => void} closed
 * @property {(news: PaneNews) => void} panes
 */

/** @type {Map<string, Listener>} */
const listeners = new Map();
/** The preloads already listened to: once each per page. */
const listening = new WeakSet();

/**
 * Routes the main process's output and pane news to each terminal, once per page and preload.
 *
 * @param {PaneApi} api
 */
function listen(api) {
  if (listening.has(api)) return;
  listening.add(api);
  api.onOutput((id, bytes) => listeners.get(id)?.output(bytes));
  api.onClosed((id, reason) => listeners.get(id)?.closed(reason));
  api.onPanes((panes) => {
    for (const p of panes) listeners.get(p.paneId)?.panes(p);
  });
}

/** Colors before the app has sent any: the renderer's own until `setColors`. */
const NO_COLORS = { theme: {}, minimumContrastRatio: 1 };

/**
 * Mounts pane `paneId`'s terminal in `el` and attaches it once laid out. `onGone`: the pane went
 * away or could not be attached (`attached` false then). `onPane`: the app's news of the pane.
 * `confirmPaste`: a paste with a line break in it, shown before it goes in.
 *
 * @param {PaneApi} api
 * @param {HTMLElement} el
 * @param {string} paneId
 * @param {{
 *   colors: TermColors | null,
 *   onGone(reason: string, attached: boolean): void,
 *   onPane?(news: PaneNews): void,
 *   onKey?(): void,
 *   confirmPaste(text: string, send: (text: string) => void): void,
 * }} opts
 * @returns {HostTerminal}
 */
export function mountHostTerminal(api, el, paneId, opts) {
  listen(api);
  let attached = false;
  /** It was attached once: a release on dispose lets the app drop a host tile's ended slot. */
  let wasAttached = false;
  let gone = false;
  let cwd = '';
  const renderer = createRenderer(el, {
    linkHint: LINK_HINT,
    linkModifier: isLinkModifier,
    colors: opts.colors ?? NO_COLORS,
    openUrl: (url) => window.open(url, '_blank', 'noopener,noreferrer'),
  });
  /** @param {unknown} cmd */
  const send = (cmd) => {
    if (attached && !gone) api.paneCommand(paneId, cmd);
  };

  listeners.set(paneId, {
    output: (bytes) => renderer.write(decodeBase64(bytes)),
    closed: (reason) => {
      if (gone) return;
      gone = true;
      attached = false;
      opts.onGone(reason, true);
    },
    panes: (news) => {
      cwd = news.cwd;
      opts.onPane?.(news);
    },
  });

  renderer.onData((data) => {
    if (gone) {
      opts.onKey?.();
      return;
    }
    send({ type: 'input', bytes: encodeInput(data) });
  });
  renderer.onAutoData((data) =>
    send({ type: 'input_auto', bytes: encodeInput(data) })
  );
  renderer.onFocus((focused) => send({ type: 'focus', focused }));
  const disposeMouse = attachTerminalMouse(el, renderer, {
    openLink: (link) => {
      if (link.kind === 'url') {
        window.open(link.url, '_blank', 'noopener,noreferrer');
        return;
      }
      const path = resolvePath(cwd, link.path);
      if (path === null) return;
      api.openFile({
        path,
        ...(link.line !== undefined ? { line: link.line } : {}),
        ...(link.column !== undefined ? { column: link.column } : {}),
      });
    },
    contextMenu: () => api.contextMenu(paneId),
    linkModifier: isLinkModifier,
    active: () => attached && !gone,
  });

  /** @param {string} text */
  const paste = (text) =>
    send({ type: 'input', bytes: encodeInput(wrapPaste(text)) });
  // Every paste is sent here, not typed by xterm.js: its bracketed-paste state is not the app's.
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!text || gone) return;
    if (/[\r\n]/.test(text.replace(/[\r\n]+$/, ''))) {
      opts.confirmPaste(text, paste);
    } else paste(text);
  }, true);

  /** @type {{cols: number, rows: number} | null} */
  let size = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let resizeTimer;
  const fit = () => {
    if (el.clientHeight < 40 || el.clientWidth < 40) return;
    const next = renderer.resize();
    if (next === null) return;
    if (size && size.cols === next.cols && size.rows === next.rows) return;
    size = next;
    send({ type: 'resize', cols: next.cols, rows: next.rows });
  };
  const observer = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(fit, 100);
  });
  observer.observe(el);

  // Once laid out: the terminal takes the size it is attached at.
  requestAnimationFrame(() => {
    if (gone) return;
    const dims = el.clientHeight >= 40 ? renderer.resize() : null;
    size = dims;
    api.attach(paneId, dims?.cols ?? 80, dims?.rows ?? 24).then((r) => {
      if (gone) {
        api.release(paneId);
        return;
      }
      attached = true;
      wasAttached = true;
      cwd = r.cwd;
    }).catch((e) => {
      gone = true;
      opts.onGone(String(e?.message ?? e), false);
    });
  });

  return {
    paneId,
    renderer,
    focus: () => renderer.focus(),
    setColors: (c) => renderer.setColors(c),
    paste,
    dispose: (release) => {
      const was = wasAttached;
      gone = true;
      attached = false;
      listeners.delete(paneId);
      clearTimeout(resizeTimer);
      observer.disconnect();
      disposeMouse();
      renderer.dispose();
      if (release && was) api.release(paneId);
    },
  };
}

/**
 * Writes a dim note into a terminal (a gone pane, a refusal).
 *
 * @param {{renderer: Renderer}} t
 * @param {string} text
 */
export function writeNote(t, text) {
  t.renderer.write(new TextEncoder().encode(`\r\n\x1b[2m${text}\x1b[0m\r\n`));
}
