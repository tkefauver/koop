import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { DB, MemoryKV } from '../src/core/db';
import { SnapshotBuilder, itemsOf, attsOf, htmlToLines } from '../src/core/model';
import { importKeep, readTakeoutZip } from '../src/lib/importKeep';

const json = (o: unknown) => strToU8(JSON.stringify(o));

function takeoutZip() {
  return new File(
    [
      zipSync({
        'Takeout/archive_browser.html': strToU8('<html></html>'),
        'Takeout/Drive/huge.bin': new Uint8Array(1000),
        'Takeout/Keep/Labels.txt': strToU8('Groceries\nUnused label\n'),
        'Takeout/Keep/Shopping.json': json({
          title: 'Shopping', color: 'GREEN', isPinned: true, isArchived: false, isTrashed: false,
          listContent: [{ text: 'Milk', isChecked: false }, { text: 'Eggs', isChecked: true }],
          labels: [{ name: 'Groceries' }],
          createdTimestampUsec: 1700000000000000, userEditedTimestampUsec: 1700000500000000,
        }),
        'Takeout/Keep/Idea.json': json({
          title: 'Idea', textContent: 'line one\nline two & more', color: 'BLUE', isArchived: true,
          attachments: [{ filePath: 'photo.jpeg', mimetype: 'image/jpeg' }, { filePath: 'memo.3gp', mimetype: 'audio/3gpp' }, { filePath: 'missing.png', mimetype: 'image/png' }],
          createdTimestampUsec: 1690000000000000, userEditedTimestampUsec: 1690000000000000,
        }),
        'Takeout/Keep/Old.json': json({ title: 'Old', textContent: 'bye', isTrashed: true, createdTimestampUsec: 1 }),
        'Takeout/Keep/Idea.html': strToU8('<html>ignored</html>'),
        'Takeout/Keep/photo.jpg': new Uint8Array([0xff, 0xd8, 0xff]),
        'Takeout/Keep/memo.3gp': new Uint8Array([1, 2, 3]),
      }),
    ],
    'takeout-20261219.zip',
    { type: 'application/zip' },
  );
}

const fakeImage = async (f: File) => ({ data: `data:${f.type};base64,AAAA`, w: 10, h: 5 });

describe('Google Keep Takeout import', () => {
  it('extracts only the Keep folder from a Takeout zip', async () => {
    const names = (await readTakeoutZip(takeoutZip())).map((f) => f.name).sort();
    expect(names).toEqual(['Idea.html', 'Idea.json', 'Labels.txt', 'Old.json', 'Shopping.json', 'memo.3gp', 'photo.jpg']);
  });

  it('imports notes, lists, labels, colours, states and attachments', async () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const r = await importKeep(db, () => sb.get(), [takeoutZip()], { processImage: fakeImage });
    expect(r).toMatchObject({ imported: 3, skipped: 0, attachments: 2, failedAttachments: 1, labels: 2 });

    const s = sb.get();
    expect(s.labels.map((l) => l.name)).toEqual(['Groceries', 'Unused label']);
    const shop = s.notes.find((n) => n.title === 'Shopping')!;
    expect(shop).toMatchObject({ isList: true, color: 'mint', pinned: true, archived: false, edited: 1700000500000 });
    expect(shop.labels).toEqual([s.labels[0].id]);
    expect(itemsOf(s, shop.id).map((i) => [i.text, i.checked])).toEqual([['Milk', false], ['Eggs', true]]);

    const idea = s.notes.find((n) => n.title === 'Idea')!;
    expect(idea).toMatchObject({ color: 'fog', archived: true, edited: 1690000000000 });
    expect(htmlToLines(idea.content)).toEqual(['line one', 'line two & more']);
    expect(attsOf(s, idea.id).map((a) => a.type).sort()).toEqual(['audio', 'image']);

    expect(s.notes.find((n) => n.title === 'Old')!.trashed).toBe(true);
  });

  it('skips notes that were already imported', async () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    await importKeep(db, () => sb.get(), [takeoutZip()], { processImage: fakeImage });
    const r = await importKeep(db, () => sb.get(), [takeoutZip()], { processImage: fakeImage });
    expect(r).toMatchObject({ imported: 0, skipped: 3, labels: 0 });
    expect(sb.get().notes.length).toBe(3);
  });

  it('also accepts loose files from an extracted export', async () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const f = new File([JSON.stringify({ title: 'Loose', textContent: 'hi' })], 'Loose.json', { type: 'application/json' });
    const r = await importKeep(db, () => sb.get(), [f]);
    expect(r.imported).toBe(1);
    expect(sb.get().notes[0].title).toBe('Loose');
  });
});
