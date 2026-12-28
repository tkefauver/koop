// A tiny state-based CRDT database.
//
// Every record ("entity") is a map of fields. Each field is a last-writer-wins
// register stamped with a hybrid logical clock. Merging two replicas takes, per
// field, the value with the greater timestamp — merges are commutative,
// associative and idempotent, so devices converge no matter the order in which
// they exchange data or how often they reconnect.
//
// Entities are persisted one record per entity (IndexedDB in the app, a
// key-value map in tests) so that an edit only rewrites the record that
// changed. Media data URLs are moved out of the records into a content-addressed
// BlobStore (see blobs.ts); the record keeps a small BlobRef.

import { Clock } from './hlc';
import { BlobRef, BlobStore, MemoryBlobStore, dataUrlToBlob, hashDataUrl, isBlobRef, isLargeDataUrl, refToDataUrl } from './blobs';

/** 'x' records belong to plugins (ids `x.<plugin>.<name>`); versions without plugins store and forward them. */
export type Kind = 'note' | 'item' | 'label' | 'att' | 'block' | 'x';

export interface Field {
  v: unknown;
  t: string;
}

export interface Entity {
  id: string;
  k: Kind;
  f: Record<string, Field>;
}

export interface KV {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  keys(): string[];
}

export class MemoryKV implements KV {
  map = new Map<string, string>();
  get(k: string) { return this.map.get(k) ?? null; }
  set(k: string, v: string) { this.map.set(k, v); }
  remove(k: string) { this.map.delete(k); }
  keys() { return [...this.map.keys()]; }
}

export class LocalStorageKV implements KV {
  get(k: string) { return localStorage.getItem(k); }
  set(k: string, v: string) { localStorage.setItem(k, v); }
  remove(k: string) { localStorage.removeItem(k); }
  keys() {
    const out: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) out.push(k);
    }
    return out;
  }
}

/** Where entity records are kept. `load` may be synchronous (tests, localStorage) or async (IndexedDB). */
export interface EntityStore {
  load(): Entity[] | Promise<Entity[]>;
  write(ents: Entity[]): void | Promise<void>;
}

/** Stores entities in a KV, one key per entity (the original localStorage layout). */
export class KVEntityStore implements EntityStore {
  constructor(readonly kv: KV) {}
  load(): Entity[] {
    const out: Entity[] = [];
    for (const key of this.kv.keys()) {
      if (!key.startsWith(PREFIX)) continue;
      try {
        out.push(JSON.parse(this.kv.get(key)!) as Entity);
      } catch {
        /* skip corrupt record */
      }
    }
    return out;
  }
  write(ents: Entity[]) {
    for (const e of ents) this.kv.set(PREFIX + e.id, JSON.stringify(e));
  }
}

export interface DBOptions {
  /** Media store. Default: in memory and non-persistent, which keeps data URLs inline. */
  blobs?: BlobStore;
  /** Where the node id lives. Default: the KV passed as the store, if any. */
  nodeKV?: KV;
}

export type ChangeOrigin = { local: true } | { local: false; from?: string };
export type ChangeListener = (ids: Set<string>, origin: ChangeOrigin) => void;

export const PREFIX = 'koop:e:';
const NODE_KEY = 'koop:node';

export function randomId(len = 12): string {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += chars[b % 36];
  return s;
}

export function entityMaxT(e: Entity): string {
  let max = '';
  for (const k in e.f) if (e.f[k].t > max) max = e.f[k].t;
  return max;
}

export class DB {
  readonly ents = new Map<string, Entity>();
  readonly clock: Clock;
  readonly node: string;
  version = 0;
  private listeners = new Set<ChangeListener>();
  private dirty = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private batchDepth = 0;
  private pending: Set<string> | null = null;
  private pendingOrigin: ChangeOrigin = { local: true };
  onQuotaError?: (err: unknown) => void;
  readonly store: EntityStore;
  readonly blobs: BlobStore;
  /** Resolves once stored entities are loaded. */
  readonly ready: Promise<void>;
  private blobWrites = new Set<Promise<void>>();
  private blobListeners = new Set<(hash: string) => void>();
  private gcTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(store: EntityStore | KV, node?: string, opts: DBOptions = {}) {
    const isKV = typeof (store as KV).keys === 'function' && typeof (store as KV).get === 'function';
    this.store = isKV ? new KVEntityStore(store as KV) : (store as EntityStore);
    this.blobs = opts.blobs ?? new MemoryBlobStore(false);
    const nodeKV = opts.nodeKV ?? (isKV ? (store as KV) : undefined);
    let n = node ?? nodeKV?.get(NODE_KEY) ?? null;
    if (!n) {
      n = randomId(8);
      nodeKV?.set(NODE_KEY, n);
    }
    this.node = n;
    this.clock = new Clock(n);
    const loaded = this.store.load();
    if (Array.isArray(loaded)) {
      this.load(loaded);
      this.ready = Promise.resolve();
    } else {
      this.ready = loaded.then((ents) => this.load(ents));
    }
  }

  private load(ents: Entity[]) {
    for (const raw of ents) {
      if (!raw || !raw.id || !raw.f) continue;
      let e = raw;
      // Older records (localStorage, or before media moved to blobs) still hold data URLs.
      for (const [name, fld] of Object.entries(raw.f)) {
        const v = this.externalize(fld.v);
        if (v !== fld.v) {
          if (e === raw) e = { ...raw, f: { ...raw.f } };
          e.f[name] = { v, t: fld.t };
          this.dirty.add(e.id);
        }
      }
      this.ents.set(e.id, e);
      for (const fld of Object.values(e.f)) this.clock.observe(fld.t);
    }
    if (this.dirty.size) this.scheduleFlush();
  }

  /** Replace a large data URL with a BlobRef, saving its bytes to the blob store. */
  private externalize(v: unknown): unknown {
    if (!this.blobs.persistent || !isLargeDataUrl(v)) return v;
    const { ref, blob } = dataUrlToBlob(v);
    this.trackBlobWrite(this.blobs.put(ref.$blob, blob).then(() => this.emitBlob(ref.$blob)));
    return ref;
  }

  private trackBlobWrite(p: Promise<void>) {
    const tracked = p.catch((err) => this.onQuotaError?.(err)).finally(() => this.blobWrites.delete(tracked));
    this.blobWrites.add(tracked);
  }

  // ---- media blobs

  /** Called when a blob becomes available locally. */
  subscribeBlobs(fn: (hash: string) => void): () => void {
    this.blobListeners.add(fn);
    return () => this.blobListeners.delete(fn);
  }

  private emitBlob(hash: string) {
    for (const fn of this.blobListeners) fn(hash);
  }

  /** Every BlobRef held by a live (non-deleted) entity, by hash. */
  referencedBlobs(): Map<string, BlobRef> {
    const out = new Map<string, BlobRef>();
    for (const e of this.ents.values()) {
      if (e.f.deleted?.v === true) continue;
      for (const fld of Object.values(e.f)) if (isBlobRef(fld.v)) out.set(fld.v.$blob, fld.v);
    }
    return out;
  }

  /** Referenced blobs this device doesn't have yet (to fetch from peers). */
  async missingBlobs(): Promise<string[]> {
    const out: string[] = [];
    for (const h of this.referencedBlobs().keys()) if (!(await this.blobs.has(h))) out.push(h);
    return out;
  }

  /** Store a blob received from a peer, after checking it matches its hash. */
  async receiveBlob(head: string, base64: string): Promise<string | null> {
    const dataUrl = `${head},${base64}`;
    const hash = hashDataUrl(dataUrl);
    if (!this.referencedBlobs().has(hash) || (await this.blobs.has(hash))) return null;
    const { blob } = dataUrlToBlob(dataUrl);
    await this.blobs.put(hash, blob);
    this.emitBlob(hash);
    return hash;
  }

  /** The entity with BlobRefs swapped back to data URLs (for older peers and exports). */
  async hydrate(e: Entity): Promise<Entity> {
    let out = e;
    for (const [name, fld] of Object.entries(e.f)) {
      if (!isBlobRef(fld.v)) continue;
      const blob = await this.blobs.get(fld.v.$blob);
      if (!blob) continue;
      if (out === e) out = { ...e, f: { ...e.f } };
      out.f[name] = { v: await refToDataUrl(fld.v, blob), t: fld.t };
    }
    return out;
  }

  /** Delete stored blobs that no entity references any more. */
  async gcBlobs(): Promise<number> {
    await Promise.all(this.blobWrites);
    const live = this.referencedBlobs();
    let n = 0;
    for (const h of await this.blobs.keys()) {
      if (!live.has(h)) {
        await this.blobs.delete(h);
        n++;
      }
    }
    return n;
  }

  private scheduleGc() {
    if (this.gcTimer || !this.blobs.persistent) return;
    this.gcTimer = setTimeout(() => {
      this.gcTimer = null;
      void this.gcBlobs().catch(() => {});
    }, 5000);
  }

  subscribe(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get(id: string): Entity | undefined {
    return this.ents.get(id);
  }

  /** Group several writes into one change notification. */
  batch<T>(fn: () => T): T {
    this.batchDepth++;
    try {
      return fn();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0) this.emitPending();
    }
  }

  /** Write fields locally. Unchanged values are skipped. */
  set(id: string, k: Kind, patch: Record<string, unknown>) {
    let e = this.ents.get(id);
    if (!e) {
      e = { id, k, f: {} };
    } else {
      e = { ...e, f: { ...e.f } };
    }
    let changed = !this.ents.has(id);
    for (const [name, raw] of Object.entries(patch)) {
      if (raw === undefined) continue;
      const v = this.externalize(raw);
      const cur = e.f[name];
      if (cur && isBlobRef(cur.v) && !isBlobRef(v)) this.scheduleGc();
      if (cur && sameValue(cur.v, v)) continue;
      e.f[name] = { v, t: this.clock.now() };
      changed = true;
    }
    if (!changed) return;
    this.ents.set(id, e);
    this.markChanged(id, { local: true });
  }

  /** Merge remote entities. Returns the ids that actually changed. */
  merge(remote: Entity[], from?: string): Set<string> {
    const changedIds = new Set<string>();
    for (const r of remote) {
      if (!r || typeof r.id !== 'string' || !r.f || typeof r.f !== 'object') continue;
      const cur = this.ents.get(r.id);
      let next: Entity | null = null;
      for (const [name, fld] of Object.entries(r.f)) {
        if (!fld || typeof fld.t !== 'string') continue;
        const mine = (next ?? cur)?.f[name];
        if (!mine || fld.t > mine.t) {
          if (!next) next = cur ? { ...cur, f: { ...cur.f } } : { id: r.id, k: r.k, f: {} };
          if (mine && isBlobRef(mine.v) && !isBlobRef(fld.v)) this.scheduleGc();
          next.f[name] = { v: this.externalize(fld.v), t: fld.t };
          this.clock.observe(fld.t);
        }
      }
      if (next) {
        this.ents.set(r.id, next);
        changedIds.add(r.id);
      }
    }
    if (changedIds.size) {
      this.batch(() => {
        for (const id of changedIds) this.markChanged(id, { local: false, from });
      });
    }
    return changedIds;
  }

  /** id -> newest field timestamp, used for anti-entropy sync. */
  digest(): Record<string, string> {
    const d: Record<string, string> = {};
    for (const e of this.ents.values()) d[e.id] = entityMaxT(e);
    return d;
  }

  private markChanged(id: string, origin: ChangeOrigin) {
    this.version++;
    this.dirty.add(id);
    this.scheduleFlush();
    if (!this.pending) this.pending = new Set();
    this.pending.add(id);
    this.pendingOrigin = origin;
    if (this.batchDepth === 0) this.emitPending();
  }

  private emitPending() {
    const ids = this.pending;
    if (!ids || !ids.size) return;
    this.pending = null;
    for (const fn of this.listeners) fn(ids, this.pendingOrigin);
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), 150);
  }

  /** Write changed entities. Media blobs are written first, so a stored ref's bytes are already saved. */
  async flush(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const ents: Entity[] = [];
    for (const id of this.dirty) {
      const e = this.ents.get(id);
      if (e) ents.push(e);
    }
    this.dirty.clear();
    if (this.blobWrites.size) await Promise.all(this.blobWrites);
    try {
      await this.store.write(ents);
    } catch (err) {
      for (const e of ents) this.dirty.add(e.id);
      this.onQuotaError?.(err);
    }
  }

  /** Approximate size of the entity records, in bytes (media blobs not included). */
  entityBytes(): number {
    let n = 0;
    for (const e of this.ents.values()) n += JSON.stringify(e).length;
    return n;
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'object' && typeof b === 'object' && a && b) return JSON.stringify(a) === JSON.stringify(b);
  return false;
}
