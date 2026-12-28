// The notes API given to plugins: a facade over the core model, so plugins never
// hold the database.
import type { NewNote, Note, NotePatch, NotesApi } from '@koop/plugin-api';
import type { DB } from '../core/db';
import * as M from '../core/model';

const cache = new WeakMap<M.Note, { items: M.Item[]; atts: M.Att[]; labels: string; view: Note }>();

/** A read-only view of a note, rebuilt only when the note, its items, its attachments or its label names change. */
export function noteView(s: M.Snapshot, n: M.Note): Note {
  const items = M.itemsOf(s, n.id);
  const atts = M.attsOf(s, n.id);
  const labelList = n.labels.flatMap((id) => s.labelById.get(id) ?? []);
  const labels = labelList.map((l) => l.name).join('\n');
  const hit = cache.get(n);
  if (hit && hit.items === items && hit.atts === atts && hit.labels === labels) return hit.view;
  let text: string | undefined;
  let hay: string | undefined;
  const view: Note = {
    id: n.id,
    title: n.title,
    content: n.content,
    get text() { return (text ??= M.htmlToText(n.content)); },
    get searchText() { return (hay ??= M.searchText(s, n, items)); },
    isList: n.isList,
    items: items.map(({ id, text: t, checked, indent }) => ({ id, text: t, checked, indent })),
    labels: labelList.map(({ id, name }) => ({ id, name })),
    attachments: atts.map((a) => a.type),
    color: n.color,
    pinned: n.pinned,
    archived: n.archived,
    trashed: n.trashed,
    reminder: n.reminder && { ...n.reminder },
    created: n.created,
    edited: n.edited,
  };
  cache.set(n, { items, atts, labels, view });
  return view;
}

export function createNotesApi(db: DB, snap: () => M.Snapshot, sanitize: (html: string) => string): NotesApi {
  const get = (id: string) => {
    const s = snap();
    const n = s.noteById.get(id);
    return n && noteView(s, n);
  };
  return {
    list: () => {
      const s = snap();
      return s.notes.map((n) => noteView(s, n));
    },
    get,
    create: ({ created, edited, ...note }: NewNote) => {
      let id = '';
      db.batch(() => {
        id = M.createNote(db, { ...note, content: note.content && sanitize(note.content) });
        if (created !== undefined || edited !== undefined) {
          db.set(id, 'note', { created, edited: edited ?? created, order: created });
        }
      });
      return id;
    },
    update: (id: string, patch: NotePatch) => {
      if (!M.existsLive(db, id)) return;
      const { reminder, title, content, color, pinned, archived } = patch;
      // Only fields that were given: a title or content key counts as an edit.
      const fields = Object.entries({ title, content: content && sanitize(content), color, pinned, archived }).filter(([, v]) => v !== undefined);
      M.updateNote(db, id, { ...Object.fromEntries(fields), ...(reminder === undefined ? {} : { rem: reminder, remFired: 0 }) });
    },
    ensureLabel: (name) => M.createLabel(db, snap(), name),
    batch: (fn) => db.batch(fn),
    nextOccurrence: (r, after) => M.nextOccurrence(r, after),
  };
}
