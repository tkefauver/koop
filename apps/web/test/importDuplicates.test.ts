import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { DB, MemoryKV } from '../src/core/db';
import { SnapshotBuilder, itemsOf, attsOf, removeImportDuplicates, createNote, addAttachment } from '../src/core/model';
import { importKeep } from '../src/lib/importKeep';

const json = (o: unknown) => strToU8(JSON.stringify(o));
const zip = () => new File([zipSync({
  'Takeout/Keep/List.json': json({ title: 'List', listContent: [{ text: 'Milk', isChecked: false }, { text: 'Eggs', isChecked: true }, { text: 'Milk', isChecked: false }], attachments: [{ filePath: 'a.jpg', mimetype: 'image/jpeg' }], createdTimestampUsec: 1 }),
  'Takeout/Keep/a.jpg': new Uint8Array([0xff, 0xd8, 0xff]),
})], 'takeout.zip', { type: 'application/zip' });

// Each "device" encodes images differently, like a browser and the desktop app do.
const device = (tag: string) => {
  const db = new DB(new MemoryKV());
  const sb = new SnapshotBuilder(db);
  return { db, sb, img: async () => ({ data: `data:image/jpeg;base64,${tag}${'A'.repeat(4000)}`, w: 10, h: 5 }) };
};
const exchange = (a: DB, b: DB) => { b.merge([...a.ents.values()]); a.merge([...b.ents.values()]); };

describe('importing the same Keep export on several devices', () => {
  it('produces the same items and attachments, not copies', async () => {
    const a = device('QQ'), b = device('Ug');
    await importKeep(a.db, () => a.sb.get(), [zip()], { processImage: a.img });
    await importKeep(b.db, () => b.sb.get(), [zip()], { processImage: b.img });
    exchange(a.db, b.db);
    const s = a.sb.get(); const note = s.notes[0];
    expect(itemsOf(s, note.id).map((i) => i.text)).toEqual(['Milk', 'Eggs', 'Milk']);
    expect(attsOf(s, note.id)).toHaveLength(1);
    expect(removeImportDuplicates(a.db, s)).toBe(0);
  });

  it('repairs copies made by older versions, the same way on every device', () => {
    // Old behaviour: the same imported note created on two devices with random item and attachment ids.
    const a = device('QQ'), b = device('Ug');
    for (const [d, tag] of [[a, 'QQ'], [b, 'Ug']] as const) {
      createNote(d.db, { title: 'List', isList: true, items: [{ text: 'Milk' }, { text: 'Eggs' }, { text: 'Milk' }] });
      const legacy = [...d.db.ents.values()].find((e) => e.k === 'note')!;
      // move the random note's content onto the shared Keep id, as older imports did
      createNote(d.db, { id: 'keepabc', title: 'List', isList: true });
      for (const e of [...d.db.ents.values()]) if (e.k === 'item' && e.f.note?.v === legacy.id) d.db.set(e.id, 'item', { note: 'keepabc' });
      d.db.set(legacy.id, 'note', { deleted: true });
      // Same timestamp on purpose: images added in the same millisecond have no reliable order.
      const x1 = addAttachment(d.db, 'keepabc', 'image', `data:image/jpeg;base64,${tag}${'A'.repeat(4000)}`, 10, 5);
      const x2 = addAttachment(d.db, 'keepabc', 'image', `data:image/jpeg;base64,${tag}${'B'.repeat(4000)}`, 20, 8);
      for (const x of [x1, x2]) d.db.set(x, 'att', { created: 1000 });
    }
    // a normal (non-imported) note with repeated text is never touched
    createNote(a.db, { id: 'mine', title: 'Mine', isList: true, items: [{ text: 'Same' }, { text: 'Same' }] });
    exchange(a.db, b.db);
    // On b, the user checked off one copy of "Eggs" before the repair ran.
    const eggsB = itemsOf(b.sb.get(), 'keepabc').filter((i) => i.text === 'Eggs');
    expect(eggsB).toHaveLength(2);
    b.db.set(eggsB[1].id, 'item', { checked: true });
    exchange(a.db, b.db);

    // Both devices repair independently, then sync.
    const ra = removeImportDuplicates(a.db, a.sb.get());
    const rb = removeImportDuplicates(b.db, b.sb.get());
    expect(ra).toBe(5); // 3 items + 2 images
    expect(rb).toBe(5);
    exchange(a.db, b.db);
    for (const d of [a, b]) {
      const s = d.sb.get();
      const items = itemsOf(s, 'keepabc');
      expect(items.map((i) => i.text)).toEqual(['Milk', 'Eggs', 'Milk']);
      expect(items.find((i) => i.text === 'Eggs')!.checked).toBe(true);
      expect(attsOf(s, 'keepabc').map((x) => `${x.w}x${x.h}`)).toEqual(['10x5', '20x8']);
      expect(itemsOf(s, 'mine')).toHaveLength(2);
      expect(removeImportDuplicates(d.db, s)).toBe(0);
    }
    expect(a.db.digest()).toEqual(b.db.digest());
  });
});

describe('duplicate labels', () => {
  it('merges labels with the same name and moves notes onto the survivor', async () => {
    const { mergeDuplicateLabels, createLabel } = await import('../src/core/model');
    const a = device('QQ'), b = device('Ug');
    // Old behaviour: each device made "Work" with its own random id.
    a.db.set('lbzzz', 'label', { name: 'Work' });
    b.db.set('lbaaa', 'label', { name: 'work' });
    const na = createNote(a.db, { title: 'A', labels: ['lbzzz'] });
    const nb = createNote(b.db, { title: 'B', labels: ['lbaaa'] });
    exchange(a.db, b.db);
    expect(mergeDuplicateLabels(a.db, a.sb.get())).toBe(1);
    expect(mergeDuplicateLabels(b.db, b.sb.get())).toBe(1);
    exchange(a.db, b.db);
    const s = a.sb.get();
    expect(s.labels.map((l) => l.id)).toEqual(['lbaaa']);
    expect(s.noteById.get(na)!.labels).toEqual(['lbaaa']);
    expect(s.noteById.get(nb)!.labels).toEqual(['lbaaa']);
    // New labels get the same id on every device, so they never duplicate.
    expect(createLabel(a.db, device('x').sb.get(), 'Home')).toBe(createLabel(b.db, device('y').sb.get(), ' home '));
  });
});
