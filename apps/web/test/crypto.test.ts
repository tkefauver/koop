import { describe, it, expect } from 'vitest';
import { DB, MemoryKV } from '../src/core/db';
import { SyncEngine } from '../src/sync/engine';
import { memoryLinkPair, Link } from '../src/sync/link';
import { deriveSpaceKeys, SecureLink, seal, open } from '../src/sync/crypto';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(20); }
  throw new Error('timeout');
}
const device = (node: string, space: string) => {
  const db = new DB(new MemoryKV(), node);
  return { db, engine: new SyncEngine(db, { space, name: node, platform: 'test' }) };
};
// Records everything that crosses the "network" between two devices.
function tappedPair(wire: unknown[]): [Link, Link] {
  const [a, b] = memoryLinkPair('a>b', 'b>a');
  const tap = (l: Link) => { const send = l.send.bind(l); l.send = (m) => { wire.push(m); send(m); }; return l; };
  return [tap(a), tap(b)];
}

describe('end-to-end encryption', () => {
  const SPACE = 'kqlk70e7rrwwd9nmfaub';

  it('derives a room name that does not reveal the sync code', async () => {
    const k = await deriveSpaceKeys(SPACE);
    expect(k.room).toMatch(/^[0-9a-f]{32}$/);
    expect(k.room).not.toContain(SPACE);
    expect((await deriveSpaceKeys(SPACE)).room).toBe(k.room);
    expect((await deriveSpaceKeys('otherspace0000000000')).room).not.toBe(k.room);
  });

  it('syncs through encrypted links, and nothing readable crosses the wire', async () => {
    const keys = await deriveSpaceKeys(SPACE);
    const a = device('aaaa', SPACE), b = device('bbbb', SPACE);
    const wire: unknown[] = [];
    const [la, lb] = tappedPair(wire);
    a.engine.attach(new SecureLink(la, keys));
    b.engine.attach(new SecureLink(lb, keys));
    a.db.set('n1', 'note', { title: 'Secret plans', content: 'tell no one' });
    await until(() => b.db.get('n1')?.f.title.v === 'Secret plans');
    const sent = JSON.stringify(wire);
    expect(wire.length).toBeGreaterThan(2);
    expect(wire.every((m) => (m as { t: string }).t === 'enc')).toBe(true);
    for (const plain of ['Secret plans', 'tell no one', SPACE, 'hello', 'aaaa']) expect(sent).not.toContain(plain);
  });

  it('a device with a different sync code cannot connect or read anything', async () => {
    const a = device('aaaa', SPACE), b = device('bbbb', SPACE);
    const [la, lb] = memoryLinkPair('a>b', 'b>a');
    a.engine.attach(new SecureLink(la, await deriveSpaceKeys(SPACE)));
    b.engine.attach(new SecureLink(lb, await deriveSpaceKeys('guessedcode000000000')));
    a.db.set('n1', 'note', { title: 'Secret' });
    await wait(300);
    expect(b.db.get('n1')).toBeUndefined();
    expect(a.engine.peers.size).toBe(0);
    expect(b.engine.peers.size).toBe(0);
  });

  it('rejects tampered and plain-text messages', async () => {
    const keys = await deriveSpaceKeys(SPACE);
    const box = await seal(keys, { t: 'ents', e: [] });
    expect(await open(keys, box)).toEqual({ t: 'ents', e: [] });
    const flipped = { ...box, c: (box.c[0] === 'A' ? 'B' : 'A') + box.c.slice(1) };
    expect(await open(keys, flipped)).toBeUndefined();
    expect(await open(keys, { t: 'ents', e: [] })).toBeUndefined();
  });
});
