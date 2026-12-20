// UI-level note actions with toasts and undo.
import * as M from '../core/model';
import { db, getSnapshot, toast, ui, openDialog, settings } from '../state/app';
import { native } from './platform';
import { htmlToText } from '../core/model';
import { download } from './image';

const plural = (n: number, w: string) => (n === 1 ? `${w}` : `${n} ${w}s`);

export function archive(ids: string[], on = true) {
  const prev = ids.map((id) => ({ id, pinned: getSnapshot().noteById.get(id)?.pinned }));
  db.batch(() => ids.forEach((id) => M.updateNote(db, id, { archived: on })));
  toast(`${plural(ids.length, 'Note')} ${on ? 'archived' : 'unarchived'}`, {
    label: 'Undo',
    run: () => db.batch(() => prev.forEach((p) => db.set(p.id, 'note', { archived: !on, pinned: !!p.pinned }))),
  });
}

export function trash(ids: string[]) {
  const prev = ids.map((id) => ({ id, pinned: getSnapshot().noteById.get(id)?.pinned }));
  db.batch(() => ids.forEach((id) => M.trashNote(db, id)));
  if (ids.includes(ui.get().openNote ?? '')) ui.set({ openNote: null });
  toast(`${plural(ids.length, 'Note')} moved to Trash`, {
    label: 'Undo',
    run: () => db.batch(() => prev.forEach((p) => db.set(p.id, 'note', { trashed: false, trashedAt: 0, pinned: !!p.pinned }))),
  });
}

export function restore(ids: string[]) {
  db.batch(() => ids.forEach((id) => M.restoreNote(db, id)));
  toast(`${plural(ids.length, 'Note')} restored`, { label: 'Undo', run: () => db.batch(() => ids.forEach((id) => M.trashNote(db, id))) });
}

export function deleteForever(ids: string[]) {
  openDialog({
    kind: 'confirm',
    text: ids.length === 1 ? 'Delete note forever?' : `Delete ${ids.length} notes forever?`,
    confirm: 'Delete',
    run: () => {
      const s = getSnapshot();
      db.batch(() => ids.forEach((id) => M.deleteForever(db, s, id)));
      if (ids.includes(ui.get().openNote ?? '')) ui.set({ openNote: null });
      ui.set({ selected: [] });
    },
  });
}

export function emptyTrash() {
  openDialog({
    kind: 'confirm',
    text: 'Empty trash? All notes in Trash will be permanently deleted.',
    confirm: 'Empty Trash',
    run: () => M.emptyTrash(db, getSnapshot()),
  });
}

export function togglePin(ids: string[]) {
  const s = getSnapshot();
  const allPinned = ids.every((id) => s.noteById.get(id)?.pinned);
  db.batch(() => ids.forEach((id) => M.updateNote(db, id, { pinned: !allPinned })));
  const wasArchived = ids.some((id) => s.noteById.get(id)?.archived);
  if (!allPinned && wasArchived) toast(`${plural(ids.length, 'Note')} unarchived and pinned`);
}

export function setColor(ids: string[], color: string) {
  db.batch(() => ids.forEach((id) => M.updateNote(db, id, { color })));
}
export function setBackground(ids: string[], bg: string) {
  db.batch(() => ids.forEach((id) => M.updateNote(db, id, { bg })));
}

export function setReminder(ids: string[], r: M.Reminder | null) {
  db.batch(() => ids.forEach((id) => M.updateNote(db, id, { rem: r, remFired: 0 })));
  if (r) void ensureNotificationPermission();
}

export function copy(ids: string[]) {
  const s = getSnapshot();
  let last: string | null = null;
  db.batch(() => ids.forEach((id) => (last = M.copyNote(db, s, id))));
  toast(`${plural(ids.length, 'Note')} copied`);
  return last;
}

export function toggleChecklist(id: string) {
  const s = getSnapshot();
  const n = s.noteById.get(id);
  if (!n) return;
  if (n.isList) M.convertToText(db, s, id);
  else M.convertToList(db, s, id);
}

export function noteAsText(id: string): string {
  const s = getSnapshot();
  const n = s.noteById.get(id);
  if (!n) return '';
  const body = n.isList
    ? M.itemsOf(s, id).map((i) => `${'  '.repeat(i.indent)}${i.checked ? '[x]' : '[ ]'} ${i.text}`).join('\n')
    : htmlToText(n.content);
  return [n.title, body].filter(Boolean).join('\n\n');
}

export async function copyToClipboard(id: string) {
  try {
    await navigator.clipboard.writeText(noteAsText(id));
    toast('Note copied to clipboard');
  } catch {
    toast('Clipboard is not available');
  }
}

export function downloadNote(id: string) {
  const n = getSnapshot().noteById.get(id);
  const name = (n?.title || 'note').replace(/[^\w\- ]+/g, '').slice(0, 60) || 'note';
  download(`${name}.md`, noteAsText(id).replace(/^\[( |x)\]/gm, '- [$1]'), 'text/markdown');
}

export function addDrawing(noteId: string | null) {
  openDialog({ kind: 'drawing', noteId });
}

export async function ensureNotificationPermission() {
  if (native()?.scheduleNotification) return true;
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}

export async function notify(n: M.Note) {
  const title = n.title || 'Reminder';
  const s = getSnapshot();
  const body = n.isList ? M.itemsOf(s, n.id).filter((i) => !i.checked).map((i) => '• ' + i.text).join('\n') : htmlToText(n.content);
  toast(`Reminder: ${title}`, { label: 'Open', run: () => ui.set({ openNote: n.id }) });
  const nat = native();
  if (nat?.notify) return nat.notify(title, body, n.id);
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, icon: './icon.svg', tag: n.id, data: { noteId: n.id } });
    else new Notification(title, { body, tag: n.id }).onclick = () => ui.set({ openNote: n.id });
  } catch {
    /* ignore */
  }
}

/** Preset reminder times like Keep's menu. */
export function reminderPresets(now = new Date()) {
  const st = settings.get();
  const at = (d: Date, hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    const x = new Date(d);
    x.setHours(h, m, 0, 0);
    return x;
  };
  const out: { label: string; sub: string; at: Date }[] = [];
  const laterToday = at(now, '20:00');
  if (laterToday.getTime() - now.getTime() > 30 * 60000) out.push({ label: 'Later today', sub: '8:00 PM', at: laterToday });
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  out.push({ label: 'Tomorrow', sub: fmtShortTime(at(tomorrow, st.morning)), at: at(tomorrow, st.morning) });
  const nextWeek = new Date(now);
  nextWeek.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7));
  out.push({ label: 'Next week', sub: `${nextWeek.toLocaleDateString(undefined, { weekday: 'short' })}, ${fmtShortTime(at(nextWeek, st.morning))}`, at: at(nextWeek, st.morning) });
  return out;
}

const fmtShortTime = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** Default reminder for notes created in the Reminders view. */
export function defaultReminder(): M.Reminder {
  return { at: reminderPresets()[0].at.getTime(), repeat: 'none' };
}
