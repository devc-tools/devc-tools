// `appPort` in the user's devcontainer files: the ports of servers in the sandbox opened on this
// machine. Docker publishes nothing on the sandbox's internal network, so a forwarder container
// (`devc-sbx-<name>-forward`, commands.ts) publishes them and pipes to the sandbox.

import { isIPv4, isIPv6 } from 'node:net';
import { usageError } from './errors.ts';

/** One opened port. */
export interface AppPort {
  /** The address listened on, on this machine: an IP literal without brackets. */
  hostIp: string;
  hostPort: number;
  sandboxPort: number;
}

const DEFAULT_HOST_IP = '127.0.0.1';
/** The forwarder's own ports: unprivileged ones, whatever the sandbox's port is. */
const FIRST_LISTEN_PORT = 20000;

function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 65535 ? n : null;
}

function parseEntry(entry: unknown): AppPort | null {
  if (typeof entry !== 'number' && typeof entry !== 'string') return null;
  const text = String(entry);
  const m = /^(?:(?:\[([^\]]+)\]|([^:[\]]+)):)?([^:]+):([^:]+)$/.exec(text);
  if (m === null) {
    const port = parsePort(text);
    return port === null
      ? null
      : { hostIp: DEFAULT_HOST_IP, hostPort: port, sandboxPort: port };
  }
  const [, v6, v4, host, sandbox] = m;
  if (v6 !== undefined && !isIPv6(v6)) return null;
  if (v4 !== undefined && !isIPv4(v4)) return null;
  const hostPort = parsePort(host);
  const sandboxPort = parsePort(sandbox);
  if (hostPort === null || sandboxPort === null) return null;
  return { hostIp: v6 ?? v4 ?? DEFAULT_HOST_IP, hostPort, sandboxPort };
}

function isWildcard(ip: string): boolean {
  return ip === '0.0.0.0' || ip === '::';
}

function hostText(ip: string): string {
  return ip.includes(':') ? `[${ip}]` : ip;
}

/** `127.0.0.1:3000:3000`, as Docker's `-p` takes it. */
export function appPortText(p: AppPort): string {
  return `${hostText(p.hostIp)}:${p.hostPort}:${p.sandboxPort}`;
}

/** The canonical text of a parsed list: what the forwarder's label holds. */
export function appPortsText(ports: readonly AppPort[]): string {
  return ports.map(appPortText).join(',');
}

/**
 * `appPort` (a number, a string or an array of them), sorted and without duplicates. An address
 * is kept as written; without one the port opens on loopback only. A problem is exit 2 naming
 * `where`.
 */
export function parseAppPorts(value: unknown, where: string): AppPort[] {
  if (value === undefined || value === null) return [];
  const ports = new Map<string, AppPort>();
  for (const entry of Array.isArray(value) ? value : [value]) {
    const port = parseEntry(entry);
    if (port === null) {
      throw usageError(
        `${where}: appPort: ${
          JSON.stringify(entry)
        } is not PORT, HOST_PORT:PORT or IP:HOST_PORT:PORT`,
      );
    }
    ports.set(appPortText(port), port);
  }
  const sorted = [...ports.values()].sort((a, b) =>
    a.hostPort - b.hostPort || (appPortText(a) < appPortText(b) ? -1 : 1)
  );
  for (const [i, a] of sorted.entries()) {
    for (const b of sorted.slice(i + 1)) {
      if (
        a.hostPort === b.hostPort &&
        (a.hostIp === b.hostIp || isWildcard(a.hostIp) || isWildcard(b.hostIp))
      ) {
        throw usageError(
          `${where}: appPort: "${appPortText(a)}" and "${
            appPortText(b)
          }" both need port ${a.hostPort} on this machine`,
        );
      }
    }
  }
  return sorted;
}

/** The forwarder's `-p` arguments, and its `LISTEN:TARGET` ones. */
export function forwardArgs(
  ports: readonly AppPort[],
): { publish: string[]; pairs: string[] } {
  const listen = (i: number) => FIRST_LISTEN_PORT + i;
  return {
    publish: ports.flatMap((p, i) => [
      '-p',
      `${hostText(p.hostIp)}:${p.hostPort}:${listen(i)}`,
    ]),
    pairs: ports.map((p, i) => `${listen(i)}:${p.sandboxPort}`),
  };
}

/** `http://localhost:5184 → 5184`, noting an address other devices can reach. */
export function appPortLine(p: AppPort): string {
  const host = p.hostIp === '127.0.0.1' || isWildcard(p.hostIp)
    ? 'localhost'
    : hostText(p.hostIp);
  const loopback = p.hostIp.startsWith('127.') || p.hostIp === '::1';
  const note = loopback
    ? ''
    : ` (${
      isWildcard(p.hostIp) ? 'all interfaces' : p.hostIp
    }: other devices on your network can reach it)`;
  return `port http://${host}:${p.hostPort} → ${p.sandboxPort}${note}`;
}
