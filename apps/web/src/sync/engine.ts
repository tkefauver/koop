// Sync engine: transport-agnostic anti-entropy + live change propagation.
//
// Protocol (JSON messages on a Link):
//   hello  {t:'hello', v, node, name, space, platform}
//   digest {t:'digest', d: {entityId: newestFieldHlc}}
//   need   {t:'need', ids: string[]}
//   ents   {t:'ents', e: Entity[]}
//   bget   {t:'bget', h: string[]}               (peers with the 'blobs' capability)
//   blob   {t:'blob', head: string, b64: string}
//
// On connect both sides exchange digests. Each side pushes entities the other
// is missing or has older, and requests ones it is missing. After that, every
// local or remote change is broadcast to all other peers (gossip), so devices
// connected through different relays still converge.
//
// Media: entities hold BlobRefs instead of data URLs (core/blobs.ts). Peers that
// advertise caps:['blobs'] in hello receive the refs and fetch missing bytes
// with bget/blob. Older peers without it get entities with the refs hydrated
// back into data URLs, exactly as before.

import { DB, Entity, entityMaxT } from '../core/db';
import { blobToBase64, isBlobRef } from '../core/blobs';
import { KIND_PRIORITY, Link } from './link';

// 2: messages between devices are end-to-end encrypted (see crypto.ts).
export const PROTOCOL_VERSION = 2;
const BATCH_BYTES = 400_000;
const CAPS = ['blobs'];

export interface PeerInfo {
  node: string;
  name: string;
  platform: string;
  links: Link[];
  lastSync: number;
  via: string;
  blobs: boolean;
}

interface Hello {
  t: 'hello';
  v: number;
  node: string;
  name: string;
  space: string;
  platform: string;
  caps?: string[];
}

export interface EngineOptions {
  space: string;
  name: string;
  platform: string;
}

/** Id of the entity that marks a device as blocked; it syncs to your own devices. */
export const blockId = (node: string) => `blk-${node}`;

export class SyncEngine {
  private linkNode = new Map<Link, string>();
  readonly peers = new Map<string, PeerInfo>();
  private outbox = new Set<string>();
  private outboxFrom = new Map<string, string | undefined>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private unsub: () => void;
  private unsubBlobs: () => void;
  /** Blob hashes requested from peers and not yet received. */
  private requested = new Set<string>();
  lastActivity = 0;
  /** Called when a peer asks this device to leave the sync space (unpair or block). */
  onLeaveRequest: ((from: { node: string; name: string }, reason: string) => void) | null = null;

  isBlocked(node: string) {
    const e = this.db.get(blockId(node));
    return !!e && e.f.deleted?.v !== true;
  }

  /** Ask a peer to leave this sync space, then disconnect it. */
  removePeer(node: string, reason: 'unpair' | 'block') {
    const p = this.peers.get(node);
    if (!p) return;
    for (const l of p.links) l.send({ t: 'leave', reason });
    // Give the message a moment to go out before closing.
    setTimeout(() => this.dropPeer(node), 300);
  }

  private dropPeer(node: string) {
    const p = this.peers.get(node);
    if (!p) return;
    for (const l of [...p.links]) l.close();
    this.peers.delete(node);
    this.emit();
  }

  constructor(private readonly db: DB, public opts: EngineOptions) {
    this.unsub = db.subscribe((ids, origin) => {
      // A device was blocked here or on another of your devices: disconnect it.
      for (const id of ids) if (id.startsWith('blk-') && this.isBlocked(id.slice(4))) this.dropPeer(id.slice(4));
      const from = origin.local ? undefined : origin.from;
      for (const id of ids) {
        this.outbox.add(id);
        // If several origins touched an id, don't exclude anyone.
        if (this.outboxFrom.has(id) && this.outboxFrom.get(id) !== from) this.outboxFrom.set(id, undefined);
        else this.outboxFrom.set(id, from);
      }
      this.scheduleFlush(origin.local ? 120 : 30);
    });
    this.unsubBlobs = db.subscribeBlobs((h) => this.requested.delete(h));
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
      caps: CAPS,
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

  /** Forget every connection, for example when leaving a sync space. */
  disconnectAll() {
    const links = [...this.linkNode.keys()];
    this.linkNode.clear();
    this.peers.clear();
    for (const l of links) l.close();
    this.emit();
  }

  /** Re-run anti-entropy with every connected peer. */
  resync() {
    for (const p of this.peers.values()) this.sendDigest(bestLink(p.links));
  }

  destroy() {
    this.unsub();
    this.unsubBlobs();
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
        const changed = this.db.merge(ents, node);
        const p = this.peers.get(node);
        if (p) p.lastSync = Date.now();
        if (p?.blobs && changed.size) this.requestMissingFrom(link, ents);
        this.emit();
        return;
      }
      case 'leave': {
        const node = this.linkNode.get(link);
        const p = node ? this.peers.get(node) : undefined;
        if (!node || !p) return;
        this.onLeaveRequest?.({ node, name: p.name }, String(m.reason ?? 'unpair'));
        return;
      }
      case 'bget':
        if (!this.linkNode.has(link)) return;
        return void this.sendBlobs(link, Array.isArray(m.h) ? (m.h as string[]) : []);
      case 'blob':
        if (!this.linkNode.has(link) || typeof m.head !== 'string' || typeof m.b64 !== 'string') return;
        return void this.db.receiveBlob(m.head, m.b64).catch(() => {});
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
    if (this.isBlocked(h.node)) {
      // Tell it to leave so it doesn't keep trying, then disconnect.
      link.send({ t: 'leave', reason: 'block' });
      setTimeout(() => link.close(), 300);
      return;
    }
    this.linkNode.set(link, h.node);
    let p = this.peers.get(h.node);
    if (!p) {
      p = { node: h.node, name: h.name, platform: h.platform, links: [], lastSync: 0, via: link.kind, blobs: false };
      this.peers.set(h.node, p);
    }
    p.blobs = Array.isArray(h.caps) && h.caps.includes('blobs');
    p.name = h.name;
    p.platform = h.platform;
    if (!p.links.includes(link)) p.links.push(link);
    p.via = bestLink(p.links).kind;
    this.sendDigest(link);
    if (p.blobs) void this.requestAllMissing(link);
    this.emit();
  }

  /** Ask this peer for every blob we reference but don't have. */
  private async requestAllMissing(link: Link) {
    const missing = await this.db.missingBlobs();
    if (missing.length) link.send({ t: 'bget', h: missing });
  }

  /** Ask for blobs referenced by just-merged entities that we don't have. */
  private async requestMissingFrom(link: Link, ents: Entity[]) {
    const want: string[] = [];
    for (const e of ents) {
      for (const fld of Object.values(e.f ?? {})) {
        if (isBlobRef(fld.v) && !this.requested.has(fld.v.$blob) && !(await this.db.blobs.has(fld.v.$blob))) want.push(fld.v.$blob);
      }
    }
    if (!want.length) return;
    for (const h of want) this.requested.add(h);
    link.send({ t: 'bget', h: want });
  }

  /** Ask every capable peer for a blob (e.g. when the UI needs one that's missing). */
  requestBlob(hash: string) {
    for (const p of this.peers.values()) if (p.blobs) bestLink(p.links).send({ t: 'bget', h: [hash] });
  }

  private async sendBlobs(link: Link, hashes: string[]) {
    const refs = this.db.referencedBlobs();
    for (const h of hashes) {
      const ref = refs.get(h);
      const blob = ref && (await this.db.blobs.get(h));
      if (!ref || !blob) continue;
      link.send({ t: 'blob', head: ref.head, b64: await blobToBase64(blob) });
    }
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
    const node = this.linkNode.get(link);
    const p = node ? this.peers.get(node) : undefined;
    let batch: Entity[] = [];
    let size = 0;
    const legacy: Entity[] = [];
    for (const id of ids) {
      const e = this.db.get(id);
      if (!e) continue;
      // Older peers don't understand BlobRefs: send them the data URLs instead.
      if (p && !p.blobs && hasBlobRef(e)) {
        legacy.push(e);
        continue;
      }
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
    if (legacy.length) void this.sendHydrated(link, legacy);
  }

  private async sendHydrated(link: Link, ents: Entity[]) {
    for (const e of ents) link.send({ t: 'ents', e: [await this.db.hydrate(e)] });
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

function hasBlobRef(e: Entity): boolean {
  for (const k in e.f) if (isBlobRef(e.f[k].v)) return true;
  return false;
}

function estimateSize(e: Entity): number {
  let n = 64;
  for (const k in e.f) {
    const v = e.f[k].v;
    n += k.length + 40 + (typeof v === 'string' ? v.length : 16);
  }
  return n;
}
