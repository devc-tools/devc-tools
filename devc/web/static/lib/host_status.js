// Pure helpers for the `devc web` host status strip at the foot of the sidebar: host-level
// indicators: the account-wide agent usage limits (`usage`), devc-bridge's status
// (`bridge_status`) and devc web's own keep-awake (`keepawake`). Shared with the Deno tests
// (`devc/tests/web_host_status_test.ts`). No DOM access here.
//
// Marker names come from the host's filesystem and usage labels from whatever wrote the usage
// file: the page inserts every `text` and `title` as text, never HTML.

/**
 * What the connection dot says in each connection state (`onConnectionChange`), as its tooltip:
 * the host status strip's on `/`, the sidebar header's on `/sidebar`.
 */
export const CONN_TEXT = {
  'no-token': 'No token: open the URL devc web printed, with its #token=… part',
  connecting: 'Connecting to brIDE',
  open: 'Connected to brIDE',
  closed: 'Disconnected from brIDE: reconnecting',
};

/** The active marker keepawake's default command leaves while it holds the host awake. */
export const AWAKE_MARKER = 'caffeinate';

/**
 * A `bridge_status` message's fields, checked: `null` when it isn't one this page understands.
 * @param {any} msg
 * @returns {{running: boolean, active: string[]} | null}
 */
export function parseBridgeStatus(msg) {
  if (typeof msg?.running !== 'boolean' || !Array.isArray(msg.active)) {
    return null;
  }
  return {
    running: msg.running,
    active: msg.active.filter((a) => typeof a === 'string'),
  };
}

/**
 * A `keepawake` message's state (devc web's own keep-awake), checked: `null` when it isn't one
 * this page understands.
 * @param {any} msg
 * @returns {'on' | 'off' | 'unavailable' | null}
 */
export function parseKeepawake(msg) {
  const s = msg?.state;
  return s === 'on' || s === 'off' || s === 'unavailable' ? s : null;
}

/**
 * The strip's items for devc-bridge's status and devc web's own keep-awake, in order: the bridge
 * itself (when its status is known), then `☕ awake` when either holds the host awake (the
 * tooltip says which), then any other bridge marker by name.
 * @param {{running: boolean, active: string[]} | null} status
 * @param {'on' | 'off' | 'unavailable' | null} [keepawake] devc web's own state
 * @returns {{key: string, state: string, text: string, title: string}[]}
 */
export function bridgeStatusItems(status, keepawake = null) {
  /** @type {{key: string, state: string, text: string, title: string}[]} */
  const items = [];
  if (status) {
    items.push(
      status.running
        ? {
          key: 'bridge',
          state: 'on',
          text: 'bridge ●',
          title: 'devc-bridge is running',
        }
        : {
          key: 'bridge',
          state: 'off',
          text: 'bridge ○ off',
          title: 'devc-bridge is not running',
        },
    );
  }
  const holders = [];
  if (status?.active.includes(AWAKE_MARKER)) {
    holders.push('devc-bridge keepawake (agent hooks)');
  }
  if (keepawake === 'on') holders.push('devc web (an agent is working)');
  if (holders.length) {
    items.push({
      key: 'awake',
      state: 'awake',
      text: '☕ awake',
      title: `Holding the host awake (caffeinate):\n${holders.join('\n')}`,
    });
  }
  for (const name of status?.active ?? []) {
    if (name === AWAKE_MARKER) continue;
    items.push({
      key: `marker:${name}`,
      state: 'marker',
      text: name,
      title: `devc-bridge active marker: ${name}`,
    });
  }
  return items;
}

/**
 * @typedef {{id: string, label: string, usedPercentage: number, resetsAt: number | null}} UsageWindow
 * @typedef {{agent: string, observedAt: number, windows: UsageWindow[]}} UsageSource
 */

/** An observation older than this (seconds) is de-emphasized. */
export const USAGE_STALE_S = 15 * 60;
/** A window at or above this share used is highlighted. */
export const USAGE_HIGH_PERCENT = 90;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v !== '';

/**
 * A `usage` message's sources, checked: `null` when it isn't one this page understands. A
 * malformed source or window is dropped.
 * @param {any} msg
 * @returns {UsageSource[] | null}
 */
export function parseUsage(msg) {
  if (!Array.isArray(msg?.sources)) return null;
  /** @type {UsageSource[]} */
  const sources = [];
  for (const s of msg.sources) {
    if (!isStr(s?.agent) || !isNum(s.observedAt) || !Array.isArray(s.windows)) {
      continue;
    }
    const windows = s.windows.filter((w) =>
      isStr(w?.id) && isStr(w.label) && isNum(w.usedPercentage) &&
      (w.resetsAt === null || isNum(w.resetsAt))
    ).map((w) => ({
      id: w.id,
      label: w.label,
      usedPercentage: w.usedPercentage,
      resetsAt: w.resetsAt,
    }));
    sources.push({ agent: s.agent, observedAt: s.observedAt, windows });
  }
  return sources;
}

/**
 * How long until something, tersely, from seconds ahead: `12m`, `2h`, `2h5m`, `3d`, `3d4h`.
 * @param {number} seconds
 */
export function formatIn(seconds) {
  const m = Math.max(0, Math.floor(seconds / 60));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d${h % 24}h` : `${d}d`;
}

/**
 * The strip's items for the usage sources, one per source. The text is one window, the source's
 * `5h` window (picked by label, else its first window), as used percentage / time to reset,
 * `33%/3h10m` (prefixed by the agent when there is more than one source). The tooltip has one
 * row per window in the source's order, `5h 33%/3h10m`, after the agent's name when there are
 * several sources. A window whose reset has passed with no newer report is `—`, never the old
 * percentage; an unknown reset is `?`. The item is `high` when any window not yet reset is near
 * its limit, even one the text doesn't show. Re-evaluate as `now` moves on.
 * @param {UsageSource[]} sources
 * @param {number} now epoch seconds
 * @returns {{key: string, state: string, text: string, title: string}[]}
 */
export function usageItems(sources, now) {
  const multi = sources.length > 1;
  const passed = (/** @type {UsageWindow} */ w) =>
    w.resetsAt !== null && w.resetsAt <= now;
  const cell = (/** @type {UsageWindow} */ w) =>
    passed(w)
      ? '—'
      : `${Math.round(w.usedPercentage)}%/${
        w.resetsAt === null ? '?' : formatIn(w.resetsAt - now)
      }`;
  const items = [];
  for (const s of sources) {
    if (s.windows.length === 0) continue;
    const strip = s.windows.find((w) => w.label === '5h') ?? s.windows[0];
    const high = s.windows.some((w) =>
      !passed(w) && Math.round(w.usedPercentage) >= USAGE_HIGH_PERCENT
    );
    const stale = now - s.observedAt > USAGE_STALE_S;
    const rows = s.windows.map((w) => `${w.label} ${cell(w)}`);
    items.push({
      key: `usage:${s.agent}`,
      state: high
        ? 'high'
        : passed(strip)
        ? 'reset'
        : stale
        ? 'stale'
        : 'usage',
      text: `${multi ? `${s.agent} ` : ''}${cell(strip)}`,
      title: (multi ? [s.agent, ...rows] : rows).join('\n'),
    });
  }
  return items;
}
