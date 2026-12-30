// `devc web`'s token: minted afresh by every run (`mintToken`) and held in memory, so the URL
// printed by one run never works for another. In live mode the supervisor hands it to each
// server it starts through the environment, never argv. `--desktop-channel` adds a second one,
// devc-desktop's, printed only on stdout (`desktopLine`).

import { CONFIG_DIR } from '@devc-tools/core/default_config.ts';

/**
 * The token of the page at `webHost` (the phone's), which outlives a run so that its bookmark
 * keeps working. Good only for requests to that name, never localhost's. Only this user can read
 * it, and no container mounts it; deleting it makes the next run mint another.
 */
export const REMOTE_TOKEN_PATH = `${CONFIG_DIR}/web-remote-token`;

/**
 * The token of the page at `webLan`, kept as {@link REMOTE_TOKEN_PATH} is. One of its own, since it
 * crosses the network unencrypted: read there, it is no use at `webHost`.
 */
export const LAN_TOKEN_PATH = `${CONFIG_DIR}/web-lan-token`;

/** What devc web answers to besides localhost, `webHost` or `webLan`, and the token it takes there. */
export interface RemoteAccess {
  /** `https` for `webHost`, `http` for `webLan`. */
  scheme: 'https' | 'http';
  /** The Host header: `box.tail1234.ts.net` or `192.168.1.10:48228`, no port when the scheme's own. */
  host: string;
  token: string;
}

/** The token kept at `path`, minted and written (0600) when there is none or it is malformed. */
export async function remoteToken(
  mint: () => string,
  path = REMOTE_TOKEN_PATH,
): Promise<string> {
  const kept = await Deno.readTextFile(path).then((t) => t.trim(), (e) => {
    if (e instanceof Deno.errors.NotFound) return undefined;
    throw e;
  });
  if (tokenWellFormed(kept)) {
    await Deno.chmod(path, 0o600);
    return kept;
  }
  const token = mint();
  // Written aside and renamed: it is never readable by others, nor half written.
  const tmp = `${path}.${crypto.randomUUID()}`;
  await Deno.writeTextFile(tmp, `${token}\n`, { mode: 0o600, createNew: true });
  await Deno.rename(tmp, path);
  return token;
}

/** The link that opens the phone page, to be bookmarked there. */
export function phoneUrl(remote: RemoteAccess): string {
  return `${remote.scheme}://${remote.host}/phone#token=${remote.token}`;
}

/** Where earlier versions kept the token; removed on start, never read. */
export const LEGACY_TOKEN_PATH = `${CONFIG_DIR}/web-token`;

/** Whether `s` has the shape `mintToken` produces: 64 lowercase hex characters. */
export function tokenWellFormed(s: string | undefined): s is string {
  return s !== undefined && /^[0-9a-f]{64}$/.test(s);
}

/**
 * The line `devc web --desktop-channel` prints on stdout after its URL line: devc-desktop's own
 * token (`desktopToken` in `startWeb`). Only stdout carries it; devc-desktop reads it there.
 */
export function desktopLine(token: string): string {
  return `devc web: desktop ${token}`;
}

/**
 * The first line of `stream`, at most 128 characters, without its newline: how `--live-yolo`'s
 * supervisor hands its child the desktop token (stdin, never the environment, which host
 * projects inherit). `undefined` when the stream ends first or the line is longer.
 */
export async function readTokenLine(
  stream: ReadableStream<Uint8Array>,
): Promise<string | undefined> {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  try {
    while (!buf.includes('\n') && buf.length <= 128) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const nl = buf.indexOf('\n');
  return nl >= 0 && nl <= 128 ? buf.slice(0, nl) : undefined;
}
