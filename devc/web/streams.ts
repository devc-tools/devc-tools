// Terminal streams for `devc web` (`.plans/devc-web-hc.md` C8): one herdr-core attach stream per
// open browser terminal. herdr-core lets any number of clients watch a terminal, so every browser
// connection that opens a pane gets its own stream, sized by its own tile; the output (the first
// paint included) goes to it as `output` messages.

import type { HcStream } from '@devc-tools/core/hc.ts';
import type { EnvTerminals } from './hc_terminals.ts';

/** A browser connection, as far as the streams are concerned. */
export interface Subscriber {
  send(text: string): void;
}

/** What the page sends into an open terminal. */
export type StreamCommand =
  | { type: 'input' | 'input_auto'; bytes: Uint8Array }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'focus'; focused: boolean };

/** Lines of scrollback an attach starts with. */
export const ATTACH_HISTORY = 1000;

interface Entry {
  container: string;
  paneId: string;
  sub: Subscriber;
  stream: HcStream | null;
  /** Set once devc itself closed it: its own close is not reported. */
  ending: boolean;
}

function key(container: string, paneId: string): string {
  return `${container}\n${paneId}`;
}

export class StreamManager {
  #bySub = new Map<Subscriber, Map<string, Entry>>();

  #entries(sub: Subscriber): Map<string, Entry> {
    let m = this.#bySub.get(sub);
    if (!m) {
      m = new Map();
      this.#bySub.set(sub, m);
    }
    return m;
  }

  /**
   * Attaches `sub` to the pane (again, when it had it open). Resolves once attached; rejects
   * with herdr-core's reason.
   */
  async open(
    sub: Subscriber,
    env: EnvTerminals,
    paneId: string,
    cols: number,
    rows: number,
  ): Promise<void> {
    const container = env.record.id;
    const k = key(container, paneId);
    const entries = this.#entries(sub);
    const old = entries.get(k);
    if (old) {
      old.ending = true;
      old.stream?.close();
    }
    const entry: Entry = {
      container,
      paneId,
      sub,
      stream: null,
      ending: false,
    };
    entries.set(k, entry);
    try {
      entry.stream = await env.attach(paneId, {
        cols,
        rows,
        history: ATTACH_HISTORY,
      }, {
        data: (bytes) => {
          if (entry.ending) return;
          sub.send(JSON.stringify({
            type: 'output',
            container,
            pane_id: paneId,
            bytes: bytes.toBase64(),
          }));
        },
        closed: (why) => {
          if (entries.get(k) === entry) entries.delete(k);
          if (entry.ending) return;
          entry.ending = true;
          sub.send(JSON.stringify({
            type: 'pane_closed',
            container,
            pane_id: paneId,
            reason: closedText(why),
          }));
        },
      });
    } catch (e) {
      if (entries.get(k) === entry) entries.delete(k);
      throw e;
    }
    if (entry.ending) entry.stream.close();
  }

  /** Detaches `sub` from the pane. */
  close(sub: Subscriber, container: string, paneId: string): void {
    const entries = this.#bySub.get(sub);
    const entry = entries?.get(key(container, paneId));
    if (!entries || !entry) return;
    entries.delete(key(container, paneId));
    entry.ending = true;
    entry.stream?.close();
  }

  /** Whether `sub` has the pane open. */
  isOpen(sub: Subscriber, container: string, paneId: string): boolean {
    return this.#bySub.get(sub)?.has(key(container, paneId)) ?? false;
  }

  /** Sends a command into the pane's stream, if `sub` has it open. */
  send(
    sub: Subscriber,
    container: string,
    paneId: string,
    cmd: StreamCommand,
  ): void {
    const stream = this.#bySub.get(sub)?.get(key(container, paneId))
      ?.stream;
    if (!stream) return;
    switch (cmd.type) {
      case 'input':
        stream.input(cmd.bytes);
        return;
      case 'input_auto':
        stream.automaticInput(cmd.bytes);
        return;
      case 'resize':
        stream.resize(cmd.cols, cmd.rows);
        return;
      case 'focus':
        stream.focus(cmd.focused);
        return;
    }
  }

  /** Closes everything `sub` has open (its WebSocket closed). */
  closeAll(sub: Subscriber): void {
    const entries = this.#bySub.get(sub);
    this.#bySub.delete(sub);
    for (const e of entries?.values() ?? []) {
      e.ending = true;
      e.stream?.close();
    }
  }

  /** Drops every stream of `container`, telling its viewers `reason`. */
  closeContainer(container: string, reason: string): void {
    for (const [sub, entries] of this.#bySub) {
      for (const [k, e] of entries) {
        if (e.container !== container) continue;
        entries.delete(k);
        if (!e.ending) {
          sub.send(JSON.stringify({
            type: 'pane_closed',
            container,
            pane_id: e.paneId,
            reason,
          }));
        }
        e.ending = true;
        e.stream?.close();
      }
    }
  }

  /** Closes every stream (shutdown). */
  releaseAll(): void {
    for (const sub of [...this.#bySub.keys()]) this.closeAll(sub);
  }
}

/** A stream's end as the page shows it. */
export function closedText(
  why: { reason: string; exit_code?: number | null; signal?: number | null },
): string {
  if (typeof why.exit_code === 'number') {
    return `${why.reason || 'exited'} (exit ${why.exit_code})`;
  }
  if (typeof why.signal === 'number') {
    return `${why.reason || 'killed'} (signal ${why.signal})`;
  }
  return why.reason || 'closed';
}
