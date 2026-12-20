// Sync engine: transport-agnostic anti-entropy + live change propagation.
//
// Protocol (JSON messages on a Link):
//   hello  {t:'hello', v, node, name, space, platform}
//   digest {t:'digest', d: {entityId: newestFieldHlc}}
//   need   {t:'need', ids: string[]}
//   ents   {t:'ents', e: Entity[]}
//
// On connect both sides exchange digests. Each side pushes entities the other
// is missing or has older, and requests ones it is missing. After that, every
// local or remote change is broadcast to all other peers (gossip), so devices
// connected through different relays still converge.

import { DB, Entity, entityMaxT } from '../core/db';
import { KIND_PRIORITY, Link } from './link';

export const PROTOCOL_VERSION = 1;
const BATCH_BYTES = 400_000;

export interface PeerInfo {
  node: string;
  name: string;
  platform: string;
  links: Link[];
  lastSync: number;
  via: string;
}

interface Hello {
  t: 'hello';
  v: number;
  node: string;
  name: string;
  space: string;
  platform: string;
}

export interface EngineOptions {
  space: string;
  name: string;
  platform: string;
}

export class SyncEngine {
  private linkNode = new Map<Link, string>();
  readonly peers = new Map<string, PeerInfo>();
  private outbox = new Set<string>();
  private outboxFrom = new Map<string, string | undefined>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private unsub: () => void;
  lastActivity = 0;

  constructor(private readonly db: DB, public opts: EngineOptions) {
    this.unsub = db.subscribe((ids, origin) => {
      const from = origin.local ? undefined : origin.from;
      for (const id of ids) {
        this.outbox.add(id);
        // If several origins touched an id, don't exclude anyone.
        if (this.outboxFrom.has(id) && this.outboxFrom.get(id) !== from) this.outboxFrom.set(id, undefined);
        else this.outboxFrom.set(id, from);
      }
      this.scheduleFlush(origin.local ? 120 : 30);
    });
  }

  get node() {
    return this.db.node;
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  attach(link: Link) {
    link.onmessage = (m) => this.handle(link, m);
    link.onclose = () => this.detach(link);
    const hello: Hello = {
      t: 'hello',
      v: PROTOCOL_VERSION,
      node: this.db.node,
      name: this.opts.name,
      space: this.opts.space,
      platform: this.opts.platform,
    };
    link.send(hello);
  }

  detach(link: Link) {
    const node = this.linkNode.get(link);
    this.linkNode.delete(link);
    if (!node) return;
    const p = this.peers.get(node);
    if (!p) return;
    p.links = p.links.filter((l) => l !== link);
    if (!p.links.length) this.peers.delete(node);
    else p.via = bestLink(p.links).kind;
    this.emit();
  }

  /** Re-run anti-entropy with every connected peer. */
  resync() {
    for (const p of this.peers.values()) this.sendDigest(bestLink(p.links));
  }

  destroy() {
    this.unsub();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    for (const l of [...this.linkNode.keys()]) l.close();
  }

  private handle(link: Link, raw: unknown) {
    const m = raw as { t?: string } & Record<string, unknown>;
    if (!m || typeof m.t !== 'string') return;
    this.lastActivity = Date.now();
    switch (m.t) {
      case 'hello':
        return this.onHello(link, m as unknown as Hello);
      case 'digest':
        if (!this.linkNode.has(link)) return;
        return this.onDigest(link, (m.d as Record<string, string>) || {});
      case 'need':
        if (!this.linkNode.has(link)) return;
        return this.sendEntities(link, (m.ids as string[]) || []);
      case 'ents': {
        const node = this.linkNode.get(link);
        if (!node) return;
        const ents = (m.e as Entity[]) || [];
        this.db.merge(ents, node);
        const p = this.peers.get(node);
        if (p) p.lastSync = Date.now();
        this.emit();
        return;
      }
    }
  }

  private onHello(link: Link, h: Hello) {
    if (h.space !== this.opts.space || h.node === this.db.node || h.v !== PROTOCOL_VERSION) {
      link.close();
      return;
    }
    if (link.remote && link.remote !== h.node) {
      link.close();
      return;
    }
    this.linkNode.set(link, h.node);
    let p = this.peers.get(h.node);
    if (!p) {
      p = { node: h.node, name: h.name, platform: h.platform, links: [], lastSync: 0, via: link.kind };
      this.peers.set(h.node, p);
    }
    p.name = h.name;
    p.platform = h.platform;
    if (!p.links.includes(link)) p.links.push(link);
    p.via = bestLink(p.links).kind;
    this.sendDigest(link);
    this.emit();
  }

  private sendDigest(link: Link) {
    link.send({ t: 'digest', d: this.db.digest() });
  }

  private onDigest(link: Link, theirs: Record<string, string>) {
    const push: string[] = [];
    const need: string[] = [];
    for (const e of this.db.ents.values()) {
      const t = theirs[e.id];
      const mine = entityMaxT(e);
      if (!t || t < mine) push.push(e.id);
    }
    for (const [id, t] of Object.entries(theirs)) {
      const e = this.db.get(id);
      if (!e || entityMaxT(e) < t) need.push(id);
    }
    if (need.length) link.send({ t: 'need', ids: need });
    if (push.length) this.sendEntities(link, push);
    const node = this.linkNode.get(link);
    const p = node && this.peers.get(node);
    if (p) p.lastSync = Date.now();
    this.emit();
  }

  private sendEntities(link: Link, ids: string[]) {
    let batch: Entity[] = [];
    let size = 0;
    for (const id of ids) {
      const e = this.db.get(id);
      if (!e) continue;
      const approx = estimateSize(e);
      if (batch.length && size + approx > BATCH_BYTES) {
        link.send({ t: 'ents', e: batch });
        batch = [];
        size = 0;
      }
      batch.push(e);
      size += approx;
    }
    if (batch.length) link.send({ t: 'ents', e: batch });
  }

  private scheduleFlush(ms: number) {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), ms);
  }

  private flush() {
    this.flushTimer = null;
    if (!this.outbox.size) return;
    const ids = [...this.outbox];
    const from = new Map(this.outboxFrom);
    this.outbox.clear();
    this.outboxFrom.clear();
    for (const p of this.peers.values()) {
      const toSend = ids.filter((id) => from.get(id) !== p.node);
      if (toSend.length) this.sendEntities(bestLink(p.links), toSend);
    }
  }
}

export function bestLink(links: Link[]): Link {
  return links.reduce((a, b) => (KIND_PRIORITY[b.kind] < KIND_PRIORITY[a.kind] ? b : a));
}

function estimateSize(e: Entity): number {
  let n = 64;
  for (const k in e.f) {
    const v = e.f[k].v;
    n += k.length + 40 + (typeof v === 'string' ? v.length : 16);
  }
  return n;
}
