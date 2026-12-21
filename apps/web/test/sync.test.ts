import { describe, it, expect, afterEach } from 'vitest';
import { DB, MemoryKV } from '../src/core/db';
import { SnapshotBuilder, createNote, updateNote, addItem, itemsOf, createLabel, setNoteLabel, trashNote, convertToList, convertToText, purgeTrash, collectDueReminders, matchesSearch, htmlToLines } from '../src/core/model';
import { SyncEngine } from '../src/sync/engine';
import { Framer, memoryLinkPair } from '../src/sync/link';
import { RelayClient } from '../src/sync/relay';
// @ts-expect-error plain JS package
import { createRelay } from '@koop/relay';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(20);
  }
  throw new Error('timeout');
}

function device(node: string, space = 'space1') {
  const db = new DB(new MemoryKV(), node);
  const snap = new SnapshotBuilder(db);
  const engine = new SyncEngine(db, { space, name: node, platform: 'test' });
  return { db, snap, engine };
}

function connect(a: ReturnType<typeof device>, b: ReturnType<typeof device>) {
  const [la, lb] = memoryLinkPair(`${a.db.node}>${b.db.node}`, `${b.db.node}>${a.db.node}`);
  a.engine.attach(la);
  b.engine.attach(lb);
  return () => la.close();
}

describe('CRDT database', () => {
  it('merges field-wise last-writer-wins regardless of order', () => {
    const a = new DB(new MemoryKV(), 'a');
    const b = new DB(new MemoryKV(), 'b');
    a.set('n1', 'note', { title: 'hello', color: 'mint' });
    b.merge([a.get('n1')!]);
    b.set('n1', 'note', { title: 'hello from b' });
    a.set('n1', 'note', { color: 'coral' });
    const ea = a.get('n1')!;
    const eb = b.get('n1')!;
    a.merge([eb]);
    b.merge([ea]);
    expect(a.get('n1')!.f.title.v).toBe('hello from b');
    expect(a.get('n1')!.f.color.v).toBe('coral');
    expect(JSON.stringify(a.get('n1'))).toBe(JSON.stringify(b.get('n1')));
  });

  it('persists and reloads entities', async () => {
    const kv = new MemoryKV();
    const a = new DB(kv);
    const s = new SnapshotBuilder(a);
    const id = createNote(a, { title: 'persist me', isList: true, items: [{ text: 'one' }, { text: 'two' }] });
    await a.flush();
    const b = new DB(kv);
    expect(b.node).toBe(a.node);
    const sb = new SnapshotBuilder(b).get();
    expect(sb.noteById.get(id)!.title).toBe('persist me');
    expect(itemsOf(sb, id).map((i) => i.text)).toEqual(['one', 'two']);
    expect(s.get().notes.length).toBe(1);
  });
});

describe('note model', () => {
  it('converts between text and checklist', () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const id = createNote(db, { content: '<div>eggs</div><div>milk &amp; honey</div>' });
    convertToList(db, sb.get(), id);
    expect(itemsOf(sb.get(), id).map((i) => i.text)).toEqual(['eggs', 'milk & honey']);
    convertToText(db, sb.get(), id);
    expect(sb.get().noteById.get(id)!.isList).toBe(false);
    expect(htmlToLines(sb.get().noteById.get(id)!.content)).toEqual(['eggs', 'milk & honey']);
  });

  it('purges trash older than 7 days', () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const old = createNote(db, { title: 'old' });
    const fresh = createNote(db, { title: 'fresh' });
    trashNote(db, fresh);
    db.set(old, 'note', { trashed: true, trashedAt: Date.now() - 8 * 86400000 });
    expect(purgeTrash(db, sb.get())).toBe(1);
    expect(sb.get().noteById.has(old)).toBe(false);
    expect(sb.get().noteById.get(fresh)!.trashed).toBe(true);
  });

  it('fires and advances repeating reminders', () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const at = Date.now() - 1000;
    const id = createNote(db, { title: 'r', reminder: { at, repeat: 'daily' } });
    expect(collectDueReminders(db, sb.get()).map((n) => n.id)).toEqual([id]);
    expect(collectDueReminders(db, sb.get())).toEqual([]);
    expect(sb.get().noteById.get(id)!.reminder!.at).toBeGreaterThan(Date.now());
  });

  it('searches text, labels and types', () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const lbl = createLabel(db, sb.get(), 'Groceries')!;
    const a = createNote(db, { title: 'Shopping', isList: true, items: [{ text: 'Bananas' }] });
    setNoteLabel(db, a, lbl, true);
    const b = createNote(db, { title: 'Read https://example.com' });
    const s = sb.get();
    expect(matchesSearch(s, s.noteById.get(a)!, { text: 'banana' })).toBe(true);
    expect(matchesSearch(s, s.noteById.get(a)!, { text: 'groceries' })).toBe(true);
    expect(matchesSearch(s, s.noteById.get(b)!, { text: '', type: 'urls' })).toBe(true);
    expect(matchesSearch(s, s.noteById.get(b)!, { text: '', type: 'lists' })).toBe(false);
    expect(matchesSearch(s, s.noteById.get(a)!, { text: '', label: lbl })).toBe(true);
  });
});

describe('framing', () => {
  it('chunks and reassembles large messages', () => {
    const f = new Framer('x');
    const big = { t: 'ents', data: 'z'.repeat(250_000) };
    const frames = f.encode(big);
    expect(frames.length).toBeGreaterThan(3);
    const g = new Framer('y');
    let out: unknown;
    for (const fr of frames.reverse()) out = g.decode(fr) ?? out;
    expect(out).toEqual(big);
  });
});

describe('sync engine', () => {
  it('initial sync exchanges everything both ways', async () => {
    const a = device('aaa');
    const b = device('bbb');
    const n1 = createNote(a.db, { title: 'from a', isList: true, items: [{ text: 'x' }] });
    const n2 = createNote(b.db, { title: 'from b' });
    connect(a, b);
    await until(() => b.snap.get().noteById.has(n1) && a.snap.get().noteById.has(n2));
    expect(itemsOf(b.snap.get(), n1)[0].text).toBe('x');
    expect(a.engine.peers.get('bbb')?.name).toBe('bbb');
  });

  it('propagates live edits and converges after offline concurrent edits', async () => {
    const a = device('aaa');
    const b = device('bbb');
    const disconnect = connect(a, b);
    const id = createNote(a.db, { title: 'shared' });
    await until(() => b.snap.get().noteById.has(id));
    disconnect();
    await wait(10);
    updateNote(a.db, id, { title: 'edited on a' });
    updateNote(b.db, id, { color: 'mint' });
    addItem(b.db, b.snap.get(), id, 'offline item');
    connect(a, b);
    await until(() => a.snap.get().noteById.get(id)?.color === 'mint' && b.snap.get().noteById.get(id)?.title === 'edited on a');
    expect(a.db.digest()).toEqual(b.db.digest());
  });

  it('gossips through an intermediate device', async () => {
    const a = device('aaa');
    const b = device('bbb');
    const c = device('ccc');
    connect(a, b);
    connect(b, c);
    const id = createNote(a.db, { title: 'hop' });
    await until(() => c.snap.get().noteById.get(id)?.title === 'hop');
    updateNote(c.db, id, { title: 'hop back' });
    await until(() => a.snap.get().noteById.get(id)?.title === 'hop back');
  });

  it('ignores peers from another sync space', async () => {
    const a = device('aaa', 's1');
    const b = device('bbb', 's2');
    createNote(a.db, { title: 'private' });
    connect(a, b);
    await wait(50);
    expect(b.snap.get().notes.length).toBe(0);
    expect(a.engine.peers.size).toBe(0);
  });
});

describe('relay transport (end to end)', () => {
  let relay: { close(): Promise<void>; port: number } | null = null;
  const clients: RelayClient[] = [];
  afterEach(async () => {
    clients.splice(0).forEach((c) => c.stop());
    await relay?.close();
    relay = null;
  });

  it('syncs two devices through a real relay server (WebRTC unavailable → relay fallback)', async () => {
    relay = await createRelay({ port: 0, mdns: false });
    const url = `ws://127.0.0.1:${relay!.port}/koop`;
    const a = device('aaa', 'roomx');
    const b = device('bbb', 'roomx');
    const big = 'data:image/png;base64,' + 'A'.repeat(300_000);
    const id = createNote(a.db, { title: 'over the LAN' });
    a.db.set('att1', 'att', { note: id, type: 'image', data: big, w: 1, h: 1, created: 1 });
    for (const d of [a, b]) {
      const c = new RelayClient({ url, space: 'roomx', node: d.db.node, name: d.db.node, onLink: (l) => d.engine.attach(l) });
      clients.push(c);
      c.start();
    }
    await until(() => b.snap.get().noteById.get(id)?.title === 'over the LAN' && b.snap.get().atts.get(id)?.[0]?.data === big, 8000);
    updateNote(b.db, id, { title: 'edited remotely' });
    await until(() => a.snap.get().noteById.get(id)?.title === 'edited remotely');
    expect(clients[0].status).toBe('online');
  });
});

describe('htmlToLines', () => {
  it('handles browser contenteditable shapes', () => {
    expect(htmlToLines('first<div>second</div>')).toEqual(['first', 'second']);
    expect(htmlToLines('<div>a</div><div><br></div><div>b</div>')).toEqual(['a', '', 'b']);
    expect(htmlToLines('<h1>T</h1>text<br>more')).toEqual(['T', 'text', 'more']);
    expect(htmlToLines('<div>a<br></div>')).toEqual(['a']);
    expect(htmlToLines('x &amp; y')).toEqual(['x & y']);
  });
});
