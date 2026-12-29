// Typed views over the CRDT entities plus all note operations.

import { DB, Entity, randomId } from './db';
import { BlobRef, isBlobRef } from './blobs';

export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
export interface Reminder {
  at: number;
  /** Repeat unit; with `every` it means "every N days/weeks/months/years". */
  repeat: Repeat;
  /** Interval for repeat (default 1): every 2 weeks, every 3 months, … */
  every?: number;
  /** Weekly repeats only: the weekdays it fires on (0 = Sunday … 6 = Saturday). */
  days?: number[];
  /** No occurrences after this time (end of the chosen day). */
  until?: number;
  /** First occurrence; kept when `at` moves forward so monthly dates and week parity don't drift. */
  start?: number;
  place?: string;
}

export interface Note {
  id: string;
  title: string;
  content: string; // sanitized HTML (rich text) for text notes
  isList: boolean;
  color: string;
  bg: string;
  pinned: boolean;
  archived: boolean;
  trashed: boolean;
  trashedAt: number;
  reminder: Reminder | null;
  reminderFiredAt: number;
  created: number;
  edited: number;
  order: number;
  labels: string[];
}

export interface Item {
  id: string;
  note: string;
  text: string;
  checked: boolean;
  order: number;
  indent: number;
}

export type AttType = 'image' | 'drawing' | 'audio';
export interface Stroke {
  tool: 'pen' | 'marker' | 'highlighter';
  color: string;
  size: number;
  points: number[]; // flat x,y pairs in drawing coordinates
}
export interface Att {
  id: string;
  note: string;
  type: AttType;
  data: string; // small inline data URL (legacy), or JSON stroke list for drawings; '' when media is in `blob`
  blob?: BlobRef; // image/audio bytes in the blob store (see core/blobs.ts)
  w: number;
  h: number;
  created: number;
}

export interface Label {
  id: string;
  name: string;
}

export const TRASH_DAYS = 7;

const str = (e: Entity, k: string, d = '') => (typeof e.f[k]?.v === 'string' ? (e.f[k].v as string) : d);
const num = (e: Entity, k: string, d = 0) => (typeof e.f[k]?.v === 'number' ? (e.f[k].v as number) : d);
const bool = (e: Entity, k: string) => e.f[k]?.v === true;
const isDeleted = (e: Entity) => e.f.deleted?.v === true;

/** True if a note (or other record) with this id exists and wasn't deleted for good. */
export function existsLive(db: DB, id: string): boolean {
  const e = db.get(id);
  return !!e && !isDeleted(e);
}

function toNote(e: Entity): Note {
  const labels: string[] = [];
  for (const k in e.f) if (k.startsWith('l:') && e.f[k].v === true) labels.push(k.slice(2));
  const rem = e.f.rem?.v as Reminder | null | undefined;
  return {
    id: e.id,
    title: str(e, 'title'),
    content: str(e, 'content'),
    isList: bool(e, 'list'),
    color: str(e, 'color', 'default'),
    bg: str(e, 'bg', 'none'),
    pinned: bool(e, 'pinned'),
    archived: bool(e, 'archived'),
    trashed: bool(e, 'trashed'),
    trashedAt: num(e, 'trashedAt'),
    reminder: rem && typeof rem === 'object' && typeof rem.at === 'number' ? rem : null,
    reminderFiredAt: num(e, 'remFired'),
    created: num(e, 'created'),
    edited: num(e, 'edited'),
    order: num(e, 'order'),
    labels,
  };
}

const toItem = (e: Entity): Item => ({
  id: e.id,
  note: str(e, 'note'),
  text: str(e, 'text'),
  checked: bool(e, 'checked'),
  order: num(e, 'order'),
  indent: num(e, 'indent'),
});

const toAtt = (e: Entity): Att => ({
  id: e.id,
  note: str(e, 'note'),
  type: (str(e, 'type', 'image') as AttType),
  data: str(e, 'data'),
  blob: isBlobRef(e.f.data?.v) ? e.f.data.v : undefined,
  w: num(e, 'w'),
  h: num(e, 'h'),
  created: num(e, 'created'),
});

export interface Snapshot {
  version: number;
  notes: Note[];
  noteById: Map<string, Note>;
  items: Map<string, Item[]>;
  atts: Map<string, Att[]>;
  labels: Label[];
  labelById: Map<string, Label>;
}

const EMPTY_ITEMS: Item[] = [];
const EMPTY_ATTS: Att[] = [];
export const itemsOf = (s: Snapshot, noteId: string) => s.items.get(noteId) ?? EMPTY_ITEMS;
export const attsOf = (s: Snapshot, noteId: string) => s.atts.get(noteId) ?? EMPTY_ATTS;

/** Builds immutable snapshots, reusing view objects for entities that did not change. */
export class SnapshotBuilder {
  private cache = new Map<string, { e: Entity; view: Note | Item | Att | Label | null }>();
  private last: Snapshot | null = null;
  constructor(private db: DB) {}

  get(): Snapshot {
    if (this.last && this.last.version === this.db.version) return this.last;
    const notes: Note[] = [];
    const noteById = new Map<string, Note>();
    const items = new Map<string, Item[]>();
    const atts = new Map<string, Att[]>();
    const labels: Label[] = [];
    const labelById = new Map<string, Label>();
    for (const e of this.db.ents.values()) {
      let c = this.cache.get(e.id);
      if (!c || c.e !== e) {
        let view: Note | Item | Att | Label | null = null;
        if (!isDeleted(e)) {
          if (e.k === 'note') view = toNote(e);
          else if (e.k === 'item') view = toItem(e);
          else if (e.k === 'att') view = toAtt(e);
          else if (e.k === 'label') view = { id: e.id, name: str(e, 'name') };
        }
        c = { e, view };
        this.cache.set(e.id, c);
      }
      const v = c.view;
      if (!v) continue;
      if (e.k === 'note') {
        notes.push(v as Note);
        noteById.set(e.id, v as Note);
      } else if (e.k === 'item') {
        const it = v as Item;
        let arr = items.get(it.note);
        if (!arr) items.set(it.note, (arr = []));
        arr.push(it);
      } else if (e.k === 'att') {
        const a = v as Att;
        let arr = atts.get(a.note);
        if (!arr) atts.set(a.note, (arr = []));
        arr.push(a);
      } else if (e.k === 'label') {
        labels.push(v as Label);
        labelById.set(e.id, v as Label);
      }
    }
    // Keep array identity stable for notes whose children did not change so memoized cards skip re-render.
    const prev = this.last;
    for (const [nid, arr] of items) {
      arr.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
      const old = prev?.items.get(nid);
      if (old && old.length === arr.length && old.every((x, i) => x === arr[i])) items.set(nid, old);
    }
    for (const [nid, arr] of atts) {
      arr.sort((a, b) => a.created - b.created);
      const old = prev?.atts.get(nid);
      if (old && old.length === arr.length && old.every((x, i) => x === arr[i])) atts.set(nid, old);
    }
    notes.sort((a, b) => b.order - a.order);
    labels.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    this.last = { version: this.db.version, notes, noteById, items, atts, labels, labelById };
    return this.last;
  }
}

// ---------------------------------------------------------------- operations

export interface NewNote {
  id?: string;
  title?: string;
  content?: string;
  isList?: boolean;
  items?: { text: string; checked?: boolean; indent?: number }[];
  color?: string;
  bg?: string;
  pinned?: boolean;
  archived?: boolean;
  labels?: string[];
  reminder?: Reminder | null;
}

export function createNote(db: DB, n: NewNote): string {
  const id = n.id ?? randomId();
  const now = Date.now();
  db.batch(() => {
    const patch: Record<string, unknown> = {
      title: n.title ?? '',
      content: n.content ?? '',
      list: !!n.isList,
      color: n.color ?? 'default',
      bg: n.bg ?? 'none',
      pinned: !!n.pinned,
      archived: !!n.archived,
      trashed: false,
      deleted: false, // a re-import brings back a note deleted with the same id
      created: now,
      edited: now,
      order: now,
      rem: n.reminder ?? null,
    };
    for (const l of n.labels ?? []) patch['l:' + l] = true;
    db.set(id, 'note', patch);
    (n.items ?? []).forEach((it, i) => {
      // A note with a fixed id (an import) gets fixed item ids too, so importing the
      // same note on two devices produces the same items instead of two copies.
      db.set(n.id ? `${id}.i${i + 1}` : randomId(), 'item', { note: id, text: it.text, checked: !!it.checked, order: i + 1, indent: it.indent ?? 0, deleted: false });
    });
  });
  return id;
}

/** Fields that count as an "edit" for the Edited timestamp. */
const CONTENT_FIELDS = new Set(['title', 'content', 'list']);

export function updateNote(db: DB, id: string, patch: Partial<Record<'title' | 'content' | 'list' | 'color' | 'bg' | 'pinned' | 'archived' | 'rem' | 'remFired' | 'order', unknown>>) {
  const p: Record<string, unknown> = { ...patch };
  if (Object.keys(patch).some((k) => CONTENT_FIELDS.has(k))) p.edited = Date.now();
  // Pinning an archived note un-archives it (as in Keep); archiving unpins it.
  if (patch.pinned === true) p.archived = false;
  if (patch.archived === true) p.pinned = false;
  db.set(id, 'note', p);
}

export const touchNote = (db: DB, id: string) => db.set(id, 'note', { edited: Date.now() });

export function trashNote(db: DB, id: string) {
  db.set(id, 'note', { trashed: true, trashedAt: Date.now(), pinned: false });
}

export function restoreNote(db: DB, id: string) {
  db.set(id, 'note', { trashed: false, trashedAt: 0 });
}

/** Permanently delete a note and its children; heavy fields are blanked to free storage. */
export function deleteForever(db: DB, s: Snapshot, id: string) {
  db.batch(() => {
    for (const it of itemsOf(s, id)) db.set(it.id, 'item', { deleted: true, text: '' });
    for (const a of attsOf(s, id)) db.set(a.id, 'att', { deleted: true, data: '' });
    db.set(id, 'note', { deleted: true, title: '', content: '' });
  });
}

export function purgeTrash(db: DB, s: Snapshot, olderThanMs = TRASH_DAYS * 86400000) {
  const cutoff = Date.now() - olderThanMs;
  const victims = s.notes.filter((n) => n.trashed && n.trashedAt && n.trashedAt < cutoff);
  if (victims.length) db.batch(() => victims.forEach((n) => deleteForever(db, s, n.id)));
  return victims.length;
}

export function emptyTrash(db: DB, s: Snapshot) {
  db.batch(() => s.notes.filter((n) => n.trashed).forEach((n) => deleteForever(db, s, n.id)));
}

export function setNoteLabel(db: DB, noteId: string, labelId: string, on: boolean) {
  db.set(noteId, 'note', { ['l:' + labelId]: on });
}

export function copyNote(db: DB, s: Snapshot, id: string): string | null {
  const n = s.noteById.get(id);
  if (!n) return null;
  let newId = '';
  db.batch(() => {
    newId = createNote(db, {
      title: n.title,
      content: n.content,
      isList: n.isList,
      items: itemsOf(s, id).map((i) => ({ text: i.text, checked: i.checked, indent: i.indent })),
      color: n.color,
      bg: n.bg,
      labels: n.labels,
      archived: n.archived,
    });
    for (const a of attsOf(s, id)) addAttachment(db, newId, a.type, a.blob ?? a.data, a.w, a.h);
  });
  return newId;
}

// ---- checklist items

export function addItem(db: DB, s: Snapshot, noteId: string, text: string, opts: { after?: string; top?: boolean; indent?: number; checked?: boolean } = {}): string {
  const items = itemsOf(s, noteId);
  let order: number;
  if (opts.after) {
    const idx = items.findIndex((i) => i.id === opts.after);
    const cur = items[idx];
    const next = items[idx + 1];
    order = cur ? (next ? (cur.order + next.order) / 2 : cur.order + 1) : Date.now();
  } else if (opts.top) {
    order = items.length ? items[0].order - 1 : 1;
  } else {
    order = items.length ? items[items.length - 1].order + 1 : 1;
  }
  const id = randomId();
  db.batch(() => {
    db.set(id, 'item', { note: noteId, text, checked: !!opts.checked, order, indent: opts.indent ?? 0 });
    touchNote(db, noteId);
  });
  return id;
}

export function updateItem(db: DB, id: string, patch: Partial<Pick<Item, 'text' | 'checked' | 'order' | 'indent'>>, noteId?: string) {
  db.batch(() => {
    db.set(id, 'item', patch);
    if (noteId) touchNote(db, noteId);
  });
}

export function deleteItem(db: DB, id: string, noteId?: string) {
  db.batch(() => {
    db.set(id, 'item', { deleted: true });
    if (noteId) touchNote(db, noteId);
  });
}

/** Move item to sit between the given neighbours (either may be undefined). */
export function moveItem(db: DB, id: string, before: Item | undefined, after: Item | undefined) {
  let order: number;
  if (before && after) order = (before.order + after.order) / 2;
  else if (before) order = before.order + 1;
  else if (after) order = after.order - 1;
  else order = 1;
  db.set(id, 'item', { order });
}

export function setAllChecked(db: DB, s: Snapshot, noteId: string, checked: boolean) {
  db.batch(() => itemsOf(s, noteId).forEach((i) => db.set(i.id, 'item', { checked })));
}

export function deleteCheckedItems(db: DB, s: Snapshot, noteId: string) {
  db.batch(() => itemsOf(s, noteId).filter((i) => i.checked).forEach((i) => db.set(i.id, 'item', { deleted: true })));
}

// ---- nesting. An item's sub-items are the items after it that are indented further.

export function subtreeOf(items: Item[], id: string): Item[] {
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return [];
  let end = i + 1;
  while (end < items.length && items[end].indent > items[i].indent) end++;
  return items.slice(i, end);
}

/** Indent for a new item between two others: nested when either of them is. */
export function newItemIndent(prev: Item, next: Item | undefined): number {
  return Math.max(prev.indent, Math.min(next?.indent ?? 0, prev.indent + 1));
}

/** Set an item's depth, moving its sub-items along. Sub-items stop at `limit`, but ones already deeper aren't pulled up. */
export function setIndent(db: DB, items: Item[], id: string, indent: number, limit: number) {
  const [head, ...subs] = subtreeOf(items, id);
  if (!head) return;
  const by = indent - head.indent;
  if (!by) return;
  db.batch(() => {
    updateItem(db, id, { indent }, head.note);
    for (const x of subs) updateItem(db, x.id, { indent: by > 0 ? Math.max(x.indent, Math.min(x.indent + by, limit)) : x.indent + by });
  });
}

/** Move an item one level in or out: at most `limit` deep, and one level below `prev`, the item above it. */
export function shiftIndent(db: DB, items: Item[], id: string, dir: 1 | -1, prev: Item | undefined, limit: number) {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  if (dir < 0) setIndent(db, items, id, Math.max(0, it.indent - 1), limit);
  else if (prev) setIndent(db, items, id, Math.max(it.indent, Math.min(it.indent + 1, limit, prev.indent + 1)), limit);
}

// ---- conversions between text and checklist

const BLOCK_TAGS = new Set(['div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'blockquote', 'pre', 'hr', 'table', 'tr']);

/**
 * Splits contenteditable HTML into lines. Browsers emit e.g. "first<div>second</div>"
 * or "<div>a</div><div><br></div>", so block boundaries only break when text precedes them.
 */
export function htmlToLines(html: string): string[] {
  if (!html) return [];
  let out = '';
  let atLineStart = true;
  const re = /<(\/?)([a-z0-9]+)[^>]*>|[^<]+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[2]) {
      const tag = m[2].toLowerCase();
      if (tag === 'br') {
        out += '\n';
        atLineStart = true;
      } else if (BLOCK_TAGS.has(tag) && !atLineStart) {
        out += '\n';
        atLineStart = true;
      } else if ((tag === 'td' || tag === 'th') && !m[1] && !atLineStart) {
        out += '\t'; // keep the cells of a row apart
      }
    } else {
      out += m[0];
      atLineStart = false;
    }
  }
  const lines = decodeEntities(out).replace(/\u00a0/g, ' ').split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

export function decodeEntities(s: string) {
  return s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

export function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function htmlToText(html: string) {
  return htmlToLines(html).join('\n').trim();
}

export function convertToList(db: DB, s: Snapshot, id: string) {
  const n = s.noteById.get(id);
  if (!n || n.isList) return;
  const lines = htmlToLines(n.content).filter((l) => l.trim());
  db.batch(() => {
    for (const it of itemsOf(s, id)) db.set(it.id, 'item', { deleted: true });
    lines.forEach((text, i) => db.set(randomId(), 'item', { note: id, text: text.trim(), checked: false, order: i + 1, indent: 0 }));
    updateNote(db, id, { list: true, content: '' });
  });
}

export function convertToText(db: DB, s: Snapshot, id: string) {
  const n = s.noteById.get(id);
  if (!n || !n.isList) return;
  const items = itemsOf(s, id);
  const html = items.map((i) => `<div>${escapeHtml(i.text) || '<br>'}</div>`).join('');
  db.batch(() => {
    for (const it of items) db.set(it.id, 'item', { deleted: true });
    updateNote(db, id, { list: false, content: html });
  });
}

// ---- labels

export function createLabel(db: DB, s: Snapshot, name: string): string | null {
  const clean = name.trim().slice(0, 50);
  if (!clean) return null;
  const existing = s.labels.find((l) => l.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing.id;
  // Same name gives the same id on every device, so labels created separately
  // (for example by importing one Keep export on two devices) merge in sync.
  const id = labelIdFor(clean);
  db.set(id, 'label', { name: clean, deleted: false });
  return id;
}

export function labelIdFor(name: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (const ch of name.trim().toLowerCase()) {
    const c = ch.codePointAt(0)!;
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return 'lb' + h1.toString(36) + h2.toString(36);
}

export function renameLabel(db: DB, s: Snapshot, id: string, name: string): boolean {
  const clean = name.trim().slice(0, 50);
  if (!clean) return false;
  if (s.labels.some((l) => l.id !== id && l.name.toLowerCase() === clean.toLowerCase())) return false;
  db.set(id, 'label', { name: clean });
  return true;
}

export function deleteLabel(db: DB, s: Snapshot, id: string) {
  db.batch(() => {
    for (const n of s.notes) if (n.labels.includes(id)) setNoteLabel(db, n.id, id, false);
    db.set(id, 'label', { deleted: true });
  });
}

// ---- attachments

/** `data`: a data URL (stored as a blob when large), drawing JSON, or an existing BlobRef. */
export function addAttachment(db: DB, noteId: string, type: AttType, data: string | BlobRef, w = 0, h = 0, fixedId?: string): string {
  const id = fixedId ?? randomId();
  db.batch(() => {
    db.set(id, 'att', { note: noteId, type, data, w, h, created: Date.now(), deleted: false });
    touchNote(db, noteId);
  });
  return id;
}

export function updateAttachment(db: DB, id: string, noteId: string, patch: Partial<Pick<Att, 'data' | 'w' | 'h'>>) {
  db.batch(() => {
    db.set(id, 'att', patch);
    touchNote(db, noteId);
  });
}

export function deleteAttachment(db: DB, id: string, noteId: string) {
  db.batch(() => {
    db.set(id, 'att', { deleted: true, data: '' });
    touchNote(db, noteId);
  });
}

// ---- ordering of notes (drag and drop)

/** Place `id` between notes with higher order `above` and lower order `below`. */
export function moveNote(db: DB, id: string, above: Note | undefined, below: Note | undefined) {
  let order: number;
  if (above && below) order = (above.order + below.order) / 2;
  else if (above) order = above.order - 1000;
  else if (below) order = below.order + 1000;
  else order = Date.now();
  db.set(id, 'note', { order });
}

// ---- reminders

export function nextOccurrence(r: Reminder, after = Date.now()): number | null {
  if (r.repeat === 'none') return null;
  const every = Math.max(1, Math.floor(r.every ?? 1));
  const start = new Date(r.start ?? r.at);
  const ok = (t: number) => (r.until && t > r.until ? null : t);
  if (r.repeat === 'weekly' && r.days?.length) {
    // Step day by day through weeks that are a multiple of `every` from the start week.
    const days = new Set(r.days);
    const weekStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()).getTime();
    const w0 = weekStart(start);
    const d = new Date(start);
    for (let i = 0; i < 366 * every * 7; i++) {
      d.setDate(d.getDate() + 1);
      if (d.getTime() <= after) continue;
      const weeks = Math.round((weekStart(d) - w0) / (7 * 86400000));
      if (weeks % every === 0 && days.has(d.getDay())) return ok(d.getTime());
      if (r.until && d.getTime() > r.until) return null;
    }
    return null;
  }
  // Count whole steps from the start, so months keep their day (Jan 31 → Feb 28 → Mar 31).
  const at = (k: number) => {
    const d = new Date(start);
    if (r.repeat === 'daily') d.setDate(start.getDate() + k * every);
    else if (r.repeat === 'weekly') d.setDate(start.getDate() + k * every * 7);
    else {
      const months = r.repeat === 'monthly' ? k * every : k * every * 12;
      d.setDate(1);
      d.setMonth(start.getMonth() + months);
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(start.getDate(), last));
    }
    return d.getTime();
  };
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(r.repeat)) return null;
  let k = 1;
  // Jump close to `after` first, so old reminders don't loop for years.
  const stepMs = { daily: 86400000, weekly: 7 * 86400000, monthly: 28 * 86400000, yearly: 365 * 86400000 }[r.repeat as 'daily'] * every;
  if (after > start.getTime()) k = Math.max(1, Math.floor((after - start.getTime()) / stepMs) - 2);
  while (at(k) <= after) k++;
  return ok(at(k));
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Daily", "Every 2 weeks on Mon, Thu", "Monthly until Mar 1, 2027", or '' for no repeat. */
export function describeRepeat(r: Reminder | null | undefined): string {
  if (!r || r.repeat === 'none') return '';
  const every = Math.max(1, Math.floor(r.every ?? 1));
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.repeat];
  let text = every === 1 ? { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }[r.repeat] : `Every ${every} ${unit}s`;
  if (r.repeat === 'weekly' && r.days?.length) text += ` on ${[...r.days].sort().map((d) => DAY_NAMES[d]).join(', ')}`;
  if (r.until) text += ` until ${new Date(r.until).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  return text;
}

/** Returns reminders that are due and marks them as fired (advancing repeating ones). */
export function collectDueReminders(db: DB, s: Snapshot, now = Date.now()): Note[] {
  const due = s.notes.filter((n) => n.reminder && !n.trashed && n.reminder.at <= now && n.reminderFiredAt < n.reminder.at);
  if (due.length) {
    db.batch(() => {
      for (const n of due) {
        const next = nextOccurrence(n.reminder!, now);
        if (next) db.set(n.id, 'note', { rem: { ...n.reminder!, start: n.reminder!.start ?? n.reminder!.at, at: next }, remFired: n.reminder!.at });
        else db.set(n.id, 'note', { remFired: n.reminder!.at });
      }
    });
  }
  return due;
}

// ---- search

export interface SearchFilter {
  text: string;
  type?: 'reminders' | 'lists' | 'images' | 'drawings' | 'urls' | 'audio' | null;
  label?: string | null;
  color?: string | null;
}

const URL_RE = /\bhttps?:\/\/[^\s<>"]+/i;

export function noteHasUrl(n: Note, items: Item[]) {
  return URL_RE.test(n.title) || URL_RE.test(n.content) || items.some((i) => URL_RE.test(i.text));
}

// Lower-cased searchable text per note, rebuilt only when the note or its items
// change (snapshots keep those objects stable otherwise). Label names are added
// separately since the label map is rebuilt with every snapshot.
const hayCache = new WeakMap<Note, { items: Item[]; hay: string }>();
export function searchText(s: Snapshot, n: Note, items: Item[]): string {
  let c = hayCache.get(n);
  if (!c || c.items !== items) {
    c = { items, hay: [n.title, htmlToText(n.content), ...items.map((i) => i.text)].join('\n').toLowerCase() };
    hayCache.set(n, c);
  }
  if (!n.labels.length) return c.hay;
  return c.hay + '\n' + n.labels.map((l) => s.labelById.get(l)?.name ?? '').join('\n').toLowerCase();
}

/** `matchText`: decides whether the note matches the typed text, in place of the plain word search. */
export function matchesSearch(s: Snapshot, n: Note, f: SearchFilter, matchText?: (n: Note) => boolean): boolean {
  if (n.trashed) return false;
  const items = itemsOf(s, n.id);
  const atts = attsOf(s, n.id);
  if (f.color && n.color !== f.color) return false;
  if (f.label && !n.labels.includes(f.label)) return false;
  switch (f.type) {
    case 'reminders': if (!n.reminder) return false; break;
    case 'lists': if (!n.isList) return false; break;
    case 'images': if (!atts.some((a) => a.type === 'image')) return false; break;
    case 'drawings': if (!atts.some((a) => a.type === 'drawing')) return false; break;
    case 'audio': if (!atts.some((a) => a.type === 'audio')) return false; break;
    case 'urls': if (!noteHasUrl(n, items)) return false; break;
  }
  const q = f.text.trim().toLowerCase();
  if (!q) return true;
  if (matchText) return matchText(n);
  const hay = searchText(s, n, items);
  return q.split(/\s+/).every((w) => hay.includes(w));
}

export function isNoteEmpty(s: Snapshot, n: Note) {
  return !n.title.trim() && !htmlToText(n.content) && !itemsOf(s, n.id).some((i) => i.text.trim()) && attsOf(s, n.id).length === 0;
}

// ---- export / import

/** A self-contained backup: media blobs are written back inline as data URLs. */
export async function exportData(db: DB) {
  const entities: Entity[] = [];
  for (const e of db.ents.values()) entities.push(await db.hydrate(e));
  return { app: 'koop', version: 1, exportedAt: new Date().toISOString(), entities };
}

export function importData(db: DB, data: unknown): number {
  const d = data as { app?: string; entities?: Entity[] };
  if (!d || d.app !== 'koop' || !Array.isArray(d.entities)) throw new Error('Not a Koop export file');
  return db.merge(d.entities).size;
}

// ---- repair

/**
 * Removes the copies made when the same Google Keep export was imported on more
 * than one device by a version that gave imported items and attachments random ids.
 * Only notes from an import (id starting "keep") are touched. Items count as copies
 * when they have the same text at the same position; attachments when they hold the
 * same media. Every device keeps the same copy (the lowest id), so devices that run
 * this at the same time agree. The kept item takes the most recent checked state.
 * Returns how many copies were removed.
 */
export function removeImportDuplicates(db: DB, s: Snapshot): number {
  let removed = 0;
  const stamp = (id: string, f: string) => db.get(id)?.f[f]?.t ?? '';
  db.batch(() => {
    for (const note of s.notes) {
      if (!note.id.startsWith('keep')) continue;
      const groups = new Map<string, Item[]>();
      for (const it of itemsOf(s, note.id)) {
        const k = `${it.order}\u0000${it.indent}\u0000${it.text}`;
        (groups.get(k) ?? groups.set(k, []).get(k)!).push(it);
      }
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        g.sort((a, b) => (a.id < b.id ? -1 : 1));
        const [keep, ...rest] = g;
        const latest = g.reduce((a, b) => (stamp(b.id, 'checked') > stamp(a.id, 'checked') ? b : a));
        if (latest.checked !== keep.checked) db.set(keep.id, 'item', { checked: latest.checked });
        for (const it of rest) db.set(it.id, 'item', { deleted: true, text: '' });
        removed += rest.length;
      }
      // Re-encoded images differ byte for byte between devices, so first compare the
      // sets each device added: identical type/size sequences are the same import.
      const byNode = new Map<string, Att[]>();
      for (const a of attsOf(s, note.id)) {
        const node = stamp(a.id, 'note').split('.').pop() ?? '';
        (byNode.get(node) ?? byNode.set(node, []).get(node)!).push(a);
      }
      // Compared as a multiset: images added in the same millisecond have no reliable order.
      const shape = (g: Att[]) => g.map((a) => `${a.type}:${a.w}x${a.h}`).sort().join(',');
      const sets = [...byNode.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
      const dropped = new Set<string>();
      for (let i = 0; i < sets.length; i++) {
        if (dropped.has(sets[i][0])) continue;
        for (let j = i + 1; j < sets.length; j++) {
          if (dropped.has(sets[j][0]) || shape(sets[i][1]) !== shape(sets[j][1])) continue;
          for (const a of sets[j][1]) db.set(a.id, 'att', { deleted: true, data: '' });
          removed += sets[j][1].length;
          dropped.add(sets[j][0]);
        }
      }
      const media = new Map<string, Att[]>();
      for (const a of attsOf(s, note.id)) {
        if (dropped.has(stamp(a.id, 'note').split('.').pop() ?? '')) continue;
        const k = `${a.type}\u0000${a.blob?.$blob ?? a.data}`;
        (media.get(k) ?? media.set(k, []).get(k)!).push(a);
      }
      for (const g of media.values()) {
        if (g.length < 2) continue;
        g.sort((a, b) => (a.id < b.id ? -1 : 1));
        for (const a of g.slice(1)) db.set(a.id, 'att', { deleted: true, data: '' });
        removed += g.length - 1;
      }
    }
  });
  removed += mergeDuplicateLabels(db, s);
  return removed;
}

// Labels with the same name (ignoring case) are merged into the one with the
// lowest id: notes are moved onto it and the others are deleted. Every device
// picks the same survivor, so the repair converges.
export function mergeDuplicateLabels(db: DB, s: Snapshot): number {
  const groups = new Map<string, Label[]>();
  for (const l of s.labels) {
    const k = l.name.trim().toLowerCase();
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(l);
  }
  let removed = 0;
  db.batch(() => {
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      g.sort((a, b) => (a.id < b.id ? -1 : 1));
      const [keep, ...rest] = g;
      for (const dup of rest) {
        for (const n of s.notes) {
          if (!n.labels.includes(dup.id)) continue;
          db.set(n.id, 'note', { ['l:' + keep.id]: true, ['l:' + dup.id]: false });
        }
        db.set(dup.id, 'label', { deleted: true });
        removed++;
      }
    }
  });
  return removed;
}
