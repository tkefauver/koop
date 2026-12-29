import { describe, it, expect } from 'vitest';
import { DB, MemoryKV } from '../src/core/db';
import { SnapshotBuilder, createNote, itemsOf, newItemIndent, setIndent, shiftIndent, subtreeOf } from '../src/core/model';

function list(...indents: number[]) {
  const db = new DB(new MemoryKV());
  const sb = new SnapshotBuilder(db);
  const id = createNote(db, { id: 'n', isList: true, items: indents.map((indent, i) => ({ text: String(i), indent })) });
  const items = () => itemsOf(sb.get(), id);
  const shift = (i: number, dir: 1 | -1, limit: number) => shiftIndent(db, items(), items()[i].id, dir, items()[i - 1], limit);
  return { db, items, shift, indents: () => items().map((x) => x.indent) };
}

describe('checklist nesting', () => {
  it('finds an item with everything nested under it', () => {
    const l = list(0, 1, 2, 1, 0, 1);
    expect(subtreeOf(l.items(), l.items()[0].id).map((x) => x.text)).toEqual(['0', '1', '2', '3']);
    expect(subtreeOf(l.items(), l.items()[1].id).map((x) => x.text)).toEqual(['1', '2']);
    expect(subtreeOf(l.items(), 'missing')).toEqual([]);
  });

  it('nests one level only by default, like Keep', () => {
    const l = list(0, 0, 1, 1);
    l.shift(1, 1, 1);
    expect(l.indents()).toEqual([0, 1, 1, 1]);
    l.shift(1, 1, 1);
    expect(l.indents()).toEqual([0, 1, 1, 1]);
    l.shift(1, -1, 1);
    expect(l.indents()).toEqual([0, 0, 1, 1]);
    l.shift(0, 1, 1); // nothing above it
    expect(l.indents()[0]).toBe(0);
  });

  it('moves sub-items along, and never skips a level', () => {
    const l = list(0, 0, 1, 0);
    l.shift(1, 1, 5);
    expect(l.indents()).toEqual([0, 1, 2, 0]);
    l.shift(1, 1, 5); // already one below the item above
    expect(l.indents()).toEqual([0, 1, 2, 0]);
    l.shift(1, -1, 5);
    expect(l.indents()).toEqual([0, 0, 1, 0]);
  });

  it('nests a new item when the item above or below it is nested', () => {
    const at = (prev: number, next?: number) => {
      const [a, b] = list(prev, ...(next === undefined ? [] : [next])).items();
      return newItemIndent(a, b);
    };
    expect(at(0)).toBe(0);
    expect(at(0, 0)).toBe(0);
    expect(at(0, 1)).toBe(1); // between a parent and its sub-item
    expect(at(1, 0)).toBe(1); // after the last sub-item
    expect(at(1, 2)).toBe(2);
    expect(at(2, 1)).toBe(2);
    expect(at(0, 3)).toBe(1); // never skips a level
  });

  it('keeps deeper items when the limit is lower', () => {
    const l = list(0, 1, 2, 3);
    l.shift(3, 1, 1);
    expect(l.indents()).toEqual([0, 1, 2, 3]);
    setIndent(l.db, l.items(), l.items()[1].id, 0, 1);
    expect(l.indents()).toEqual([0, 0, 1, 2]);
    setIndent(l.db, l.items(), l.items()[1].id, 1, 1);
    expect(l.indents()).toEqual([0, 1, 1, 2]);
  });
});
