// A Link is one bidirectional message pipe to one remote device. Transports
// (BroadcastChannel, relay WebSocket, WebRTC data channel) all produce Links.
// Framer handles JSON encoding and splits large messages into chunks so they
// fit through WebRTC data channels.

export type LinkKind = 'tab' | 'rtc' | 'relay' | 'mem';

export interface Link {
  readonly id: string;
  readonly kind: LinkKind;
  /** Remote node id when known by the transport (otherwise learned from hello). */
  remote?: string;
  send(msg: unknown): void;
  close(): void;
  onmessage?: (msg: unknown) => void;
  onclose?: () => void;
}

export const KIND_PRIORITY: Record<LinkKind, number> = { mem: 0, tab: 0, rtc: 1, relay: 2 };

const CHUNK = 60_000;

export class Framer {
  private partial = new Map<string, { parts: string[]; got: number; ts: number }>();
  private seq = 0;
  constructor(private readonly prefix: string) {}

  encode(msg: unknown): string[] {
    const s = JSON.stringify(msg);
    if (s.length <= CHUNK) return [s];
    const id = `${this.prefix}${++this.seq}`;
    const n = Math.ceil(s.length / CHUNK);
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(JSON.stringify({ $c: id, i, n, d: s.slice(i * CHUNK, (i + 1) * CHUNK) }));
    return out;
  }

  /** Returns the decoded message once complete, else undefined. */
  decode(raw: string): unknown {
    let m: unknown;
    try {
      m = JSON.parse(raw);
    } catch {
      return undefined;
    }
    const c = m as { $c?: string; i: number; n: number; d: string };
    if (!c || typeof c.$c !== 'string') return m;
    let p = this.partial.get(c.$c);
    if (!p) {
      p = { parts: new Array(c.n), got: 0, ts: Date.now() };
      this.partial.set(c.$c, p);
      this.gc();
    }
    if (p.parts[c.i] === undefined) {
      p.parts[c.i] = c.d;
      p.got++;
    }
    if (p.got < c.n) return undefined;
    this.partial.delete(c.$c);
    try {
      return JSON.parse(p.parts.join(''));
    } catch {
      return undefined;
    }
  }

  private gc() {
    const cutoff = Date.now() - 120_000;
    for (const [k, v] of this.partial) if (v.ts < cutoff) this.partial.delete(k);
  }
}

/** A pair of in-memory links, used by tests. */
export function memoryLinkPair(a = 'a', b = 'b'): [Link, Link] {
  const mk = (id: string): Link & { peer?: Link; closed?: boolean } => ({
    id,
    kind: 'mem',
    send(msg) {
      const peer = (this as { peer?: Link }).peer;
      const copy = JSON.parse(JSON.stringify(msg));
      queueMicrotask(() => peer?.onmessage?.(copy));
    },
    close() {
      const self = this as { peer?: Link; closed?: boolean };
      if (self.closed) return;
      self.closed = true;
      this.onclose?.();
      self.peer?.close();
    },
  });
  const la = mk(a);
  const lb = mk(b);
  la.peer = lb;
  lb.peer = la;
  return [la, lb];
}
