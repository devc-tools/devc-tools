// The terminal renderer behind every tile. The only module that imports xterm.js, so swapping
// in another renderer (ghostty-web, say) is a change to this file alone.
//
// A terminal emulator over herdr-core's raw output (`.plans/archived/devc-web-hc.md` C8): the
// program's bytes go straight to xterm.js, which keeps 1000 lines of scrollback, scrolls with the
// wheel, encodes the mouse for programs that ask for it and selects text itself. Its replies to
// the program's own queries (cursor position, colors) are told apart from typing
// (`onAutoData`). DOM renderer: browsers cap WebGL contexts at about 16 per page, and a page may
// have more tiles than that.

import { Terminal } from './vendor/xterm/xterm.mjs';
import { FitAddon } from './vendor/xterm/addon-fit.mjs';
import { placedLinkAt, placeLinks } from './lib/links.js';
import { osc52Text } from './lib/osc52.js';
import { createKittyKeys, kittyKeySequence } from './lib/kitty_keys.js';
import {
  DEFAULT_THEME,
  terminalTheme,
  themeFromHash,
  themeNamed,
} from './lib/themes.js';

/** Lines of scrollback each terminal keeps: as many as an attach sends. */
export const SCROLLBACK = 1000;

/**
 * @typedef {object} Renderer
 * @property {(bytes: Uint8Array | string) => void} write  The program's output, as it came.
 * @property {() => void} reset  Clears the screen and scrollback (a new attach repaints them).
 * @property {() => {cols: number, rows: number} | null} resize
 *   Fits the grid to the element and answers its size, or `null` when it is not laid out.
 * @property {(cb: (data: string) => void) => void} onData
 *   Input from the user: keys, a paste, or the mouse as the program asked for it.
 * @property {(cb: (data: string) => void) => void} onAutoData
 *   The emulator's own replies to the program's queries.
 * @property {(cb: (focused: boolean) => void) => void} onFocus  The terminal gained or lost focus.
 * @property {(cb: (text: string) => void) => void} onClipboard
 *   The program set the clipboard (OSC 52): an agent's own selection, made with mouse reporting
 *   on, when it has no `pbcopy` to run. Queries are never answered.
 * @property {() => void} focus
 * @property {() => void} dispose
 * @property {() => {left: number, top: number, cellWidth: number, cellHeight: number, cols: number, rows: number} | null} metrics
 *   The screen's client rect origin and cell size, for pixel→cell conversion.
 * @property {(lines: number, x: number, y: number) => void} scroll
 *   Scrolls down (up when negative), as a wheel over that point of the window would: the
 *   scrollback, or the program's own scrolling when it asked for the mouse or fills the screen.
 * @property {() => boolean} appCursorKeys
 *   The program asked for application cursor keys: arrows are `ESC O A`, not `ESC [ A`.
 * @property {() => string} selection  The current selection's text ('' for none).
 * @property {() => void} clearSelection
 * @property {(cell: {column: number, row: number}) => import('./lib/links.js').Link | null} linkAt
 *   The URL or file path drawn over a viewport cell, if any: an OSC 8 hyperlink's http(s) URL
 *   under the pointer first, then one found in the text (a URL wrapped over rows whole).
 * @property {(colors: TermColors) => void} setColors
 *   Replaces the colors given as `colors` (both, outright); a no-op for a renderer without them.
 */

/**
 * A terminal's colors chosen by the caller rather than the page's theme (devc-desktop's host
 * terminals: View → Host Terminal Color's theme in the current mode).
 *
 * @typedef {{theme: Record<string, string>, minimumContrastRatio: number}} TermColors
 */

/**
 * The page's custom property `name` (style.css's `:root`) in px, or `fallback` when it is unset
 * or not a px length.
 *
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 */
/**
 * The terminal's colors and minimum contrast for the page's theme and mode (`client.js` sets
 * both): light mode raises text too faint for its background, for programs that assume a dark
 * terminal.
 */
function termOptions() {
  const theme = themeFromHash(location.hash) ?? themeNamed(DEFAULT_THEME);
  const mode = document.documentElement.dataset.mode === 'light'
    ? 'light'
    : 'dark';
  return {
    theme: terminalTheme(theme, mode),
    minimumContrastRatio: mode === 'light' ? 4.5 : 1,
  };
}

function cssPx(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(
    name,
  ).trim();
  const px = /^(\d+(?:\.\d+)?)px$/.exec(value);
  return px ? Number(px[1]) : fallback;
}

/**
 * Mounts a renderer into `element`. Links (see `lib/links.js`) are underlined under the pointer,
 * with `linkHint` as their tooltip, and get a pointer cursor while `linkModifier` says the key
 * that opens them is held; opening one is the caller's (clicks never reach xterm.js).
 *
 * `colors` replaces the page's theme and mode (`termOptions`): then `devc-theme` events are
 * ignored and `setColors` changes them. An OSC 8 hyperlink's http(s) URL (Claude Code's login
 * link) is a link too, found by `linkAt` under the pointer: the caller's mouse handling catches
 * the click before xterm.js would see it. `openUrl` opens one should xterm.js get the click,
 * only when `linkModifier` says the key is down.
 *
 * @param {HTMLElement} element
 * @param {{linkHint?: string,
 *   linkModifier?: (ev: MouseEvent | KeyboardEvent) => boolean,
 *   colors?: TermColors, openUrl?: (url: string) => void}} [opts]
 * @returns {Renderer}
 */
export function createRenderer(
  element,
  { linkHint = '', linkModifier = () => false, colors, openUrl } = {},
) {
  /**
   * The OSC 8 hyperlink under the pointer, as xterm.js reports it: its URL and the cells it covers
   * on one row (1-based, `end` inclusive).
   * @type {{uri: string, y: number, startX: number, endX: number} | null}
   */
  let hyperlink = null;
  let overLink = false;
  let modifierDown = false;
  const term = new Terminal({
    scrollback: SCROLLBACK,
    cursorBlink: false,
    allowProposedApi: false,
    fontFamily:
      'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
    fontSize: cssPx('--code-font-size', 13),
    ...(colors ?? termOptions()),
    // OSC 8 hyperlinks: http(s) only, only with the link key down, never through a `confirm()`.
    linkHandler: {
      allowNonHttpProtocols: false,
      activate(ev, uri) {
        if (!openUrl || !linkModifier(ev)) return;
        try {
          const u = new URL(uri);
          if (u.protocol === 'http:' || u.protocol === 'https:') {
            openUrl(u.href);
          }
        } catch { /* not a URL */ }
      },
      hover(ev, uri, range) {
        hyperlink = {
          uri,
          y: range.start.y,
          startX: range.start.x,
          endX: range.end.x,
        };
        if (linkHint) element.title = linkHint;
        overLink = true;
        onModifier(ev);
      },
      leave() {
        hyperlink = null;
        element.removeAttribute('title');
        overLink = false;
        updateCursor();
      },
    },
  });
  /** @param {TermColors} c */
  const applyColors = (c) => {
    term.options.theme = c.theme;
    term.options.minimumContrastRatio = c.minimumContrastRatio;
  };
  // The page's theme or mode changed (`client.js`): the terminal's colors follow, replaced
  // outright so that no light color survives a switch to dark. Not for given colors.
  const onTheme = () => {
    if (!colors) applyColors(termOptions());
  };
  window.addEventListener('devc-theme', onTheme);
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(element);

  // Typing, pasting and the mouse are the user's: data xterm.js emits while one of those events is
  // being handled is input, anything else (emitted while it parses output) its own reply.
  let userEvent = false;
  const markUser = () => {
    userEvent = true;
    queueMicrotask(() => (userEvent = false));
  };
  for (
    const type of [
      'keydown',
      'keypress',
      'paste',
      'input',
      'compositionend',
      'mousedown',
      'mouseup',
      'mousemove',
      'wheel',
    ]
  ) element.addEventListener(type, markUser, true);
  /** @type {(data: string) => void} */
  let onUser = () => {};
  /** @type {(data: string) => void} */
  let onAuto = () => {};
  term.onData((data) => (userEvent ? onUser : onAuto)(data));
  term.onBinary((data) => onUser(data));

  // The kitty keyboard protocol, which xterm.js ignores (`lib/kitty_keys.js`): its mode is kept
  // here, its query answered as the emulator's own reply, and a modified Enter sent as the
  // protocol encodes it, as typing. Only a terminal fed the program's raw bytes (herdr-core's) can
  // see the program ask; a Herdr frame stream never carries the mode.
  const kitty = createKittyKeys();
  const screenType = () => /** @type {import('./lib/kitty_keys.js').Screen} */ (
    term.buffer.active.type
  );
  /** @param {(number | number[])[]} params @param {number} i @param {number} dflt */
  const param = (params, i, dflt) => {
    const p = params[i];
    const v = Array.isArray(p) ? p[0] : p;
    return v ? v : dflt;
  };
  term.parser.registerCsiHandler({ prefix: '>', final: 'u' }, (params) => {
    kitty.push(screenType(), param(params, 0, 0));
    return true;
  });
  term.parser.registerCsiHandler({ prefix: '<', final: 'u' }, (params) => {
    kitty.pop(screenType(), param(params, 0, 1));
    return true;
  });
  term.parser.registerCsiHandler({ prefix: '=', final: 'u' }, (params) => {
    kitty.set(screenType(), param(params, 0, 0), param(params, 1, 1));
    return true;
  });
  term.parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => {
    // Emitted while parsing output, so it reaches `onAuto`, not `onUser`.
    term.input(`\x1b[?${kitty.flags(screenType())}u`, false);
    return true;
  });
  // RIS resets the terminal, the protocol's mode with it; xterm.js's own handler still runs.
  term.parser.registerEscHandler({ final: 'c' }, () => {
    kitty.reset();
    return false;
  });
  term.buffer.onBufferChange((buf) => {
    if (buf.type === 'normal') kitty.clear('alternate');
  });
  term.attachCustomKeyEventHandler((ev) => {
    const seq = kittyKeySequence(ev, kitty.flags(screenType()));
    if (seq === null) return true;
    if (ev.type === 'keydown') {
      ev.preventDefault();
      term.input(seq, true);
    }
    // The keypress (and keyup) of a key sent here are not xterm.js's either.
    return ev.type === 'keyup';
  });

  /** @type {(text: string) => void} */
  let onClip = () => {};
  term.parser.registerOscHandler(52, (data) => {
    const text = osc52Text(data);
    if (text !== null) onClip(text);
    return true;
  });

  /**
   * Viewport row `y`'s text and the cell each of its characters starts in.
   * @param {number} y @returns {import('./lib/links.js').Row}
   */
  const rowAt = (y) => {
    const line = term.buffer.active.getLine(term.buffer.active.viewportY + y);
    let text = '';
    /** @type {number[]} */
    const cells = [];
    for (let x = 0; line && x < line.length; x++) {
      const cell = line.getCell(x);
      // The right half of a wide character has no text of its own.
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      for (let i = 0; i < chars.length; i++) cells.push(x);
      text += chars;
    }
    return { text, cells };
  };
  /** The screen's links, a URL wrapped over rows whole. */
  const screenLinks = () => {
    const rows = [];
    for (let y = 0; y < term.rows; y++) rows.push(rowAt(y));
    return placeLinks(rows, term.cols);
  };

  // The pointer cursor needs both: the pointer over a link, and the modifier down. Keys are
  // watched on the window, so pressing or releasing it over a link updates the cursor.

  const updateCursor = () => {
    term.element?.classList.toggle(
      'xterm-cursor-pointer',
      overLink && modifierDown,
    );
  };
  /** @param {MouseEvent | KeyboardEvent} ev */
  const onModifier = (ev) => {
    modifierDown = linkModifier(ev);
    updateCursor();
  };
  const onBlur = () => {
    modifierDown = false;
    updateCursor();
  };
  window.addEventListener('keydown', onModifier, true);
  window.addEventListener('keyup', onModifier, true);
  window.addEventListener('blur', onBlur);
  element.addEventListener('mousemove', onModifier);

  term.registerLinkProvider({
    provideLinks(y, callback) {
      // `y` is a buffer line (1-based); the links are found on the viewport.
      const top = term.buffer.active.viewportY;
      const row = y - 1 - top;
      const links = screenLinks().filter((p) =>
        p.from.row <= row && row <= p.to.row
      );
      callback(links.map(({ link, from, to }) => ({
        range: {
          start: { x: from.column + 1, y: from.row + 1 + top },
          end: { x: to.column + 1, y: to.row + 1 + top },
        },
        text: link.kind === 'url' ? link.url : link.path,
        decorations: { underline: true, pointerCursor: false },
        activate() {},
        hover(ev) {
          if (linkHint) element.title = linkHint;
          overLink = true;
          onModifier(ev);
        },
        leave() {
          element.removeAttribute('title');
          overLink = false;
          updateCursor();
        },
      })));
    },
  });

  const screen = () => /** @type {HTMLElement | null} */ (element.querySelector(
    '.xterm-screen',
  ));

  /** @type {(focused: boolean) => void} */
  let onFocusChange = () => {};
  term.textarea?.addEventListener('focus', () => onFocusChange(true));
  term.textarea?.addEventListener('blur', () => onFocusChange(false));

  return {
    write(bytes) {
      term.write(bytes);
    },
    reset() {
      term.reset();
      kitty.reset();
    },
    resize() {
      const dims = fit.proposeDimensions();
      if (!dims || !dims.cols || !dims.rows || !isFinite(dims.cols)) {
        return null;
      }
      const cols = Math.max(2, dims.cols);
      const rows = Math.max(1, dims.rows);
      if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
      return { cols, rows };
    },
    onData(cb) {
      onUser = cb;
    },
    onAutoData(cb) {
      onAuto = cb;
    },
    onFocus(cb) {
      onFocusChange = cb;
    },
    onClipboard(cb) {
      onClip = cb;
    },
    focus() {
      term.focus();
    },
    dispose() {
      window.removeEventListener('devc-theme', onTheme);
      window.removeEventListener('keydown', onModifier, true);
      window.removeEventListener('keyup', onModifier, true);
      window.removeEventListener('blur', onBlur);
      term.dispose();
    },
    metrics() {
      const el = screen();
      if (!el || term.cols === 0 || term.rows === 0) return null;
      const rect = el.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        cellWidth: rect.width / term.cols,
        cellHeight: rect.height / term.rows,
        cols: term.cols,
        rows: term.rows,
      };
    },
    scroll(lines, clientX, clientY) {
      if (
        term.modes.mouseTrackingMode === 'none' &&
        term.buffer.active.type === 'normal'
      ) {
        term.scrollLines(lines);
        return;
      }
      // Wheel events only here: xterm.js's scrollback reads `wheelDeltaY`, 0 on one made in script.
      const target = element.querySelector('.xterm-screen') ?? element;
      for (let i = 0; i < Math.abs(lines); i++) {
        target.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: Math.sign(lines),
            deltaMode: WheelEvent.DOM_DELTA_LINE,
            clientX,
            clientY,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    },
    appCursorKeys() {
      return term.modes.applicationCursorKeysMode;
    },
    selection() {
      return term.hasSelection() ? term.getSelection() : '';
    },
    clearSelection() {
      term.clearSelection();
    },
    setColors(c) {
      if (!colors) return;
      colors = c;
      applyColors(c);
    },
    linkAt({ column, row }) {
      const h = hyperlink;
      const y = row + 1 + term.buffer.active.viewportY;
      if (
        h && h.y === y && h.startX <= column + 1 && column + 1 <= h.endX
      ) {
        return { kind: 'url', url: h.uri, start: 0, end: 0 };
      }
      return placedLinkAt(screenLinks(), { row, column })?.link ?? null;
    },
  };
}
