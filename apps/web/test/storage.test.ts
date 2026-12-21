import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { DB, MemoryKV, LocalStorageKV, PREFIX } from '../src/core/db';
import { MemoryBlobStore, isBlobRef, hashDataUrl } from '../src/core/blobs';
import { IdbBlobStore, IdbEntityStore, openIdb } from '../src/core/idb';
import { SnapshotBuilder, createNote, addAttachment, attsOf, deleteAttachment, copyNote, exportData } from '../src/core/model';
import { SyncEngine } from '../src/sync/engine';
import { Link, memoryLinkPair } from '../src/sync/link';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean | Promise<boolean>, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await wait(20);
  }
  throw new Error('timeout');
}

// A ~6 KB fake "JPEG" data URL, different per seed.
function image(seed = 1): string {
  const bytes = new Uint8Array(4500).map((_, i) => (i * 31 + seed * 7) & 255);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:image/jpeg;base64,${btoa(bin)}`;
}

// localStorage for Node, so the migration code can run.
class MemStorage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}

function blobDevice(node: string, opts: { legacy?: boolean } = {}) {
  // A legacy (v0.1.x) device keeps data URLs inline: non-persistent blob store.
  const db = new DB(new MemoryKV(), node, { blobs: new MemoryBlobStore(!opts.legacy) });
  const engine = new SyncEngine(db, { space: 's', name: node, platform: 'test' });
  return { db, engine, snap: new SnapshotBuilder(db) };
}

/** Connect two devices; `legacyB` makes B's hello look like an old version (no caps). */
function connect(a: ReturnType<typeof blobDevice>, b: ReturnType<typeof blobDevice>, legacyB = false) {
  const [la, lb] = memoryLinkPair(`${a.db.node}>${b.db.node}`, `${b.db.node}>${a.db.node}`);
  if (legacyB) {
    const send = lb.send.bind(lb);
    (lb as Link).send = (m: unknown) => {
      const msg = m as { t: string; caps?: unknown };
      if (msg.t === 'hello') delete msg.caps;
      if (msg.t === 'bget' || msg.t === 'blob') return; // old peers don't speak these
      send(m);
    };
  }
  a.engine.attach(la);
  b.engine.attach(lb);
}

describe('media blobs', () => {
  it('stores large data URLs as blobs and rebuilds them exactly', async () => {
    const db = new DB(new MemoryKV(), 'a', { blobs: new MemoryBlobStore() });
    const snap = new SnapshotBuilder(db);
    const note = createNote(db, { title: 'pic' });
    const url = image();
    const id = addAttachment(db, note, 'image', url, 10, 10);
    const field = db.get(id)!.f.data.v;
    expect(isBlobRef(field)).toBe(true);
    expect((field as { $blob: string }).$blob).toBe(hashDataUrl(url));
    expect(JSON.stringify(db.get(id)).length).toBeLessThan(600);
    const att = attsOf(snap.get(), note)[0];
    expect(att.data).toBe('');
    expect(att.blob?.$blob).toBe(hashDataUrl(url));
    await db.flush();
    expect((await db.hydrate(db.get(id)!)).f.data.v).toBe(url);
    const backup = await exportData(db);
    expect(JSON.stringify(backup)).toContain(url);
  });

  it('copies reuse the blob, and unreferenced blobs are cleaned up', async () => {
    const db = new DB(new MemoryKV(), 'a', { blobs: new MemoryBlobStore() });
    const snap = new SnapshotBuilder(db);
    const note = createNote(db, { title: 'pic' });
    const att = addAttachment(db, note, 'image', image(), 10, 10);
    const copy = copyNote(db, snap.get(), note)!;
    await db.flush();
    expect(await db.blobs.keys()).toHaveLength(1);
    deleteAttachment(db, att, note);
    expect(await db.gcBlobs()).toBe(0); // the copy still uses it
    deleteAttachment(db, attsOf(snap.get(), copy)[0].id, copy);
    expect(await db.gcBlobs()).toBe(1);
    expect(await db.blobs.keys()).toHaveLength(0);
  });
});

describe('IndexedDB storage', () => {
  it('round-trips notes and media across a reload', async () => {
    const idb = await openIdb('koop-test-roundtrip');
    const a = new DB(new IdbEntityStore(idb), 'n1', { blobs: new IdbBlobStore(idb) });
    await a.ready;
    const note = createNote(a, { title: 'saved' });
    const url = image(3);
    addAttachment(a, note, 'image', url, 4, 3);
    await a.flush();
    idb.close();

    const idb2 = await openIdb('koop-test-roundtrip');
    const b = new DB(new IdbEntityStore(idb2), 'n1', { blobs: new IdbBlobStore(idb2) });
    await b.ready;
    const s = new SnapshotBuilder(b).get();
    expect(s.noteById.get(note)!.title).toBe('saved');
    const att = attsOf(s, note)[0];
    expect(await b.blobs.has(att.blob!.$blob)).toBe(true);
    expect((await b.hydrate(b.get(att.id)!)).f.data.v).toBe(url);
    idb2.close();
  });

  it('moves localStorage data into IndexedDB once, keeping the device id', async () => {
    (globalThis as { localStorage?: unknown }).localStorage = new MemStorage();
    // Data written by v0.1.x: entities in localStorage with inline data URLs.
    const old = new DB(new LocalStorageKV());
    const note = createNote(old, { title: 'from localStorage' });
    const url = image(5);
    const oldAtt = addAttachment(old, note, 'image', url, 2, 2);
    await old.flush();
    expect(localStorage.getItem(PREFIX + oldAtt)).toContain('data:image/jpeg');

    const { openStorage } = await import('../src/state/storage');
    const db = await openStorage();
    expect(db.node).toBe(old.node);
    const s = new SnapshotBuilder(db).get();
    expect(s.noteById.get(note)!.title).toBe('from localStorage');
    const att = attsOf(s, note)[0];
    expect(att.blob?.$blob).toBe(hashDataUrl(url));
    expect(await db.blobs.has(att.blob!.$blob)).toBe(true);
    // Field timestamps are unchanged, so peers see no new edits.
    expect(db.get(note)!.f.title.t).toBe(old.get(note)!.f.title.t);
    // localStorage no longer holds entities, only small settings like the node id.
    const left = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
    expect(left.some((k) => k.startsWith(PREFIX))).toBe(false);
    expect(left).toContain('koop:node');
  });
});

describe('syncing media', () => {
  beforeEach(() => undefined);

  it('sends refs between new devices and fetches the bytes', async () => {
    const a = blobDevice('a');
    const b = blobDevice('b');
    const note = createNote(a.db, { title: 'pic' });
    const url = image(7);
    const att = addAttachment(a.db, note, 'image', url, 1, 1);
    connect(a, b);
    await until(() => !!b.db.get(att));
    expect(isBlobRef(b.db.get(att)!.f.data.v)).toBe(true);
    await until(() => b.db.blobs.has(hashDataUrl(url)));
    expect((await b.db.hydrate(b.db.get(att)!)).f.data.v).toBe(url);
  });

  it('fetches blobs added after connecting', async () => {
    const a = blobDevice('a');
    const b = blobDevice('b');
    connect(a, b);
    await until(() => a.engine.peers.size === 1 && b.engine.peers.size === 1);
    const note = createNote(a.db, { title: 'later' });
    const url = image(8);
    addAttachment(a.db, note, 'image', url, 1, 1);
    await until(() => b.db.blobs.has(hashDataUrl(url)));
  });

  it('sends data URLs to older devices, and stores theirs as blobs', async () => {
    const a = blobDevice('a');
    const old = blobDevice('old', { legacy: true });
    const url = image(9);
    const att = addAttachment(a.db, createNote(a.db, { title: 'new→old' }), 'image', url, 1, 1);
    const oldUrl = image(10);
    const oldAtt = addAttachment(old.db, createNote(old.db, { title: 'old→new' }), 'image', oldUrl, 1, 1);
    connect(a, old, true);
    // The old device gets the full data URL, as v0.1.x expects.
    await until(() => old.db.get(att)?.f.data?.v === url);
    // Its own data URL arrives at the new device and is stored as a blob with the same ref.
    await until(() => isBlobRef(a.db.get(oldAtt)?.f.data?.v));
    expect((a.db.get(oldAtt)!.f.data.v as { $blob: string }).$blob).toBe(hashDataUrl(oldUrl));
    await until(() => a.db.blobs.has(hashDataUrl(oldUrl)));
    // Same timestamps on both sides: nothing to resend.
    expect(a.db.get(oldAtt)!.f.data.t).toBe(old.db.get(oldAtt)!.f.data.t);
  });

  it('rejects blobs that do not match their hash', async () => {
    const db = new DB(new MemoryKV(), 'a', { blobs: new MemoryBlobStore() });
    const note = createNote(db, { title: 'x' });
    const url = image(11);
    const id = addAttachment(db, note, 'image', url, 1, 1);
    const ref = db.get(id)!.f.data.v as { $blob: string };
    await db.blobs.delete(ref.$blob);
    expect(await db.receiveBlob('data:image/jpeg;base64', btoa('tampered'))).toBeNull();
    expect(await db.blobs.has(ref.$blob)).toBe(false);
    expect(await db.receiveBlob('data:image/jpeg;base64', url.split(',')[1])).toBe(ref.$blob);
  });
});
