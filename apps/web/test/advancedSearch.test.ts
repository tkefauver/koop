import { describe, it, expect } from 'vitest';
import type { NewNote } from '@koop/plugin-api';
import { DB, MemoryKV } from '../src/core/db';
import { SnapshotBuilder, addAttachment, matchesSearch } from '../src/core/model';
import { createNotesApi } from '../src/plugins/notes';
import { parseDate, parseQuery } from '../../../plugins/advanced-search/query';

const db = new DB(new MemoryKV());
const sb = new SnapshotBuilder(db);
const api = createNotesApi(db, () => sb.get(), (h) => h);
const add = (n: NewNote) => api.create({ edited: new Date(2026, 2, 15).getTime(), ...n, id: n.title });
add({ title: 'Milk run', content: 'buy oat milk and eggs', labels: [api.ensureLabel('To do')!], color: 'mint', pinned: true });
add({ title: 'Trip', content: 'eggs over easy', archived: true, labels: [api.ensureLabel('Work')!], edited: new Date(2026, 3, 1).getTime() });
add({ title: 'Chores', isList: true, items: [{ text: 'milk eggs' }], reminder: { at: 1, repeat: 'none' }, edited: new Date(2025, 11, 31).getTime() });
add({ title: 'Links', content: 'see https://koop.app/a at 5:30' });
addAttachment(db, 'Trip', 'image', '');
db.set('Trip', 'note', { edited: new Date(2026, 3, 1).getTime() });

const find = (q: string) => api.list().filter(parseQuery(q).matches).map((n) => n.title).sort();
const ALL = ['Chores', 'Links', 'Milk run', 'Trip'];

describe('advanced search', () => {
  it('treats plain words exactly like the built-in search', () => {
    const s = sb.get();
    for (const text of ['milk', 'eggs milk', 'work', 'MILK Run', 'https://koop.app', '5:30', 'nothing', 'a-b']) {
      expect(find(text), text).toEqual(s.notes.filter((n) => matchesSearch(s, n, { text })).map((n) => n.title).sort());
    }
  });

  it.each([
    ['"milk eggs"', ['Chores']],
    ['"oat milk', ['Milk run']],
    ['eggs -milk', ['Trip']],
    ['-eggs', ['Links']],
    ['oat OR easy', ['Milk run', 'Trip']],
    ['eggs oat OR easy', ['Milk run', 'Trip']],
    ['title:trip OR title:links', ['Links', 'Trip']],
    ['label:"to do"', ['Milk run']],
    ['-label:work eggs', ['Chores', 'Milk run']],
    ['COLOR:Mint', ['Milk run']],
    ['is:pinned', ['Milk run']],
    ['is:archived', ['Trip']],
    ['is:list', ['Chores']],
    ['has:image', ['Trip']],
    ['has:reminder', ['Chores']],
    ['has:link', ['Links']],
    ['after:2026-04', ['Trip']],
    ['before:2026', ['Chores']],
    ['after:2026 before:2026-03-16', ['Links', 'Milk run']],
  ])('%s', (q, want) => expect(find(q)).toEqual(want));

  it.each(['label:', '-label:', 'is:', 'is:pin', 'is:constructor', 'before:20', 'after:2026-13', '-', '"', 'OR'])('ignores the unfinished %s', (q) => {
    expect(find(q)).toEqual(ALL);
    expect(find(`${q} trip`)).toEqual(['Trip']);
  });

  it('highlights what was looked for, not what was excluded or filtered', () => {
    expect(parseQuery('Milk "oat Milk" -eggs title:run label:work').highlight).toEqual(['milk', 'oat milk', 'run']);
  });

  it('reads dates', () => {
    expect(parseDate('2026-02')).toBe(new Date(2026, 1, 1).getTime());
    expect(parseDate('2026-02-30')).toBeNull();
  });
});
