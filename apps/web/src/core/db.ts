// A tiny state-based CRDT database.
//
// Every record ("entity") is a map of fields. Each field is a last-writer-wins
// register stamped with a hybrid logical clock. Merging two replicas takes, per
// field, the value with the greater timestamp — merges are commutative,
// associative and idempotent, so devices converge no matter the order in which
// they exchange data or how often they reconnect.
//
// Entities are persisted one-per-key in localStorage so that an edit only
// rewrites the record that changed.

import { Clock } from './hlc';

export type Kind = 'note' | 'item' | 'label' | 'att';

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

export type ChangeOrigin = { local: true } | { local: false; from?: string };
export type ChangeListener = (ids: Set<string>, origin: ChangeOrigin) => void;

const PREFIX = 'koop:e:';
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

  constructor(private readonly kv: KV, node?: string) {
    let n = node ?? kv.get(NODE_KEY);
    if (!n) {
      n = randomId(8);
      kv.set(NODE_KEY, n);
    }
    this.node = n;
    this.clock = new Clock(n);
    this.load();
  }

  private load() {
    for (const key of this.kv.keys()) {
      if (!key.startsWith(PREFIX)) continue;
      try {
        const e = JSON.parse(this.kv.get(key)!) as Entity;
        if (e && e.id && e.f) {
          this.ents.set(e.id, e);
          for (const fld of Object.values(e.f)) this.clock.observe(fld.t);
        }
      } catch {
        /* skip corrupt record */
      }
    }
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
    for (const [name, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      const cur = e.f[name];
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
          next.f[name] = { v: fld.v, t: fld.t };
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

  flush() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    for (const id of this.dirty) {
      const e = this.ents.get(id);
      if (!e) continue;
      try {
        this.kv.set(PREFIX + id, JSON.stringify(e));
      } catch (err) {
        this.onQuotaError?.(err);
      }
    }
    this.dirty.clear();
  }

  /** Approximate storage used by Koop, in bytes (UTF-16). */
  storageBytes(): number {
    let n = 0;
    for (const key of this.kv.keys()) if (key.startsWith('koop:')) n += (key.length + (this.kv.get(key)?.length ?? 0)) * 2;
    return n;
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'object' && typeof b === 'object' && a && b) return JSON.stringify(a) === JSON.stringify(b);
  return false;
}
