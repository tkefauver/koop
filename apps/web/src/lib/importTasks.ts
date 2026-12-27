// Import reminders from Google Takeout's Tasks export.
//
// Takeout puts every task list in one file, Takeout/Tasks/Tasks.json:
//   { items: [ { title: 'My Tasks', items: [ { id, title, notes, status, due,
//     updated, completed, parent, position, deleted, hidden, scheduled_time } ] } ] }
// Accepts the Takeout .zip (only the Tasks folder is decompressed) or the
// Tasks.json file itself.
//
// Each task becomes a note labelled with its list's name. Open tasks with a due
// date get a reminder: Tasks stores only the date, so it fires at the "Morning"
// reminder time from Settings (or at the task's own time when the export has
// one). Completed tasks are archived without a reminder. Subtasks become
// checklist items on their parent's note. Notes get ids derived from the task
// ids, so importing the same export again skips tasks that are already there.
import { unzip } from 'fflate';
import { DB } from '../core/db';
import * as M from '../core/model';

interface TakeoutTask {
  id?: string;
  title?: string;
  notes?: string;
  status?: string;
  due?: string;
  updated?: string;
  completed?: string;
  parent?: string;
  position?: string;
  deleted?: boolean;
  scheduled_time?: { start?: string; current?: boolean }[];
}
interface TakeoutList {
  id?: string;
  title?: string;
  items?: TakeoutTask[];
}

export interface TasksImportResult {
  imported: number;
  skipped: number;
  reminders: number;
  completed: number;
}

const isZip = (f: File) => f.type === 'application/zip' || f.type === 'application/x-zip-compressed' || /\.zip$/i.test(f.name);

/** Read the task lists out of a Takeout zip or a Tasks.json file. */
export async function readTasksFile(file: File | Blob, zip = file instanceof File ? isZip(file) : false): Promise<TakeoutList[]> {
  let text: string;
  if (zip) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) =>
      unzip(buf, { filter: (f) => /(^|\/)Tasks\/[^/]*\.json$/i.test(f.name) || /(^|\/)Tasks\.json$/i.test(f.name) }, (err, data) => (err ? reject(err) : resolve(data))),
    );
    const found = Object.values(entries)[0];
    if (!found) return [];
    text = new TextDecoder().decode(found);
  } else {
    text = await file.text();
  }
  const data = JSON.parse(text) as { items?: TakeoutList[] };
  return Array.isArray(data?.items) ? data.items.filter((l) => l && Array.isArray(l.items)) : [];
}

function taskId(listId: string, t: TakeoutTask): string {
  const key = `${listId}|${t.id ?? t.title ?? ''}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return `gtask${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/** When the reminder fires: the task's own time if the export has one, else its due date at `morning` (HH:MM, local time). */
export function reminderTime(t: TakeoutTask, morning: string): number | null {
  const sched = t.scheduled_time?.find((s) => s.current !== false && s.start) ?? t.scheduled_time?.[0];
  if (sched?.start) {
    const at = Date.parse(sched.start);
    if (!Number.isNaN(at)) return at;
  }
  if (!t.due) return null;
  // `due` is the date at midnight UTC ("2026-01-15T00:00:00.000Z"): keep the date, use local time.
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t.due);
  if (!m) return null;
  const [h, min] = morning.split(':').map((x) => parseInt(x, 10));
  return new Date(+m[1], +m[2] - 1, +m[3], Number.isFinite(h) ? h : 8, Number.isFinite(min) ? min : 0).getTime();
}

const time = (s?: string) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? undefined : t;
};

export function importTasks(db: DB, snap: () => M.Snapshot, lists: TakeoutList[], morning = '08:00'): TasksImportResult {
  const result: TasksImportResult = { imported: 0, skipped: 0, reminders: 0, completed: 0 };
  for (const list of lists) {
    const tasks = (list.items ?? []).filter((t) => t && !t.deleted && (t.title?.trim() || t.notes?.trim()));
    const byPos = (a: TakeoutTask, b: TakeoutTask) => (a.position ?? '').localeCompare(b.position ?? '');
    const subtasks = new Map<string, TakeoutTask[]>();
    for (const t of tasks) if (t.parent) subtasks.set(t.parent, [...(subtasks.get(t.parent) ?? []), t]);
    const ids = new Set(tasks.map((t) => t.id));
    // Top-level tasks, plus subtasks whose parent isn't in the export.
    const tops = tasks.filter((t) => !t.parent || !ids.has(t.parent)).sort(byPos);
    const listName = list.title?.trim();
    let labelId: string | null = null;

    for (const t of tops) {
      const id = taskId(list.id ?? listName ?? '', t);
      if (db.get(id)) {
        result.skipped++;
        continue;
      }
      if (listName && !labelId) labelId = M.createLabel(db, snap(), listName);
      const done = t.status === 'completed';
      const subs = (subtasks.get(t.id ?? '') ?? []).sort(byPos);
      const at = done ? null : reminderTime(t, morning);
      const updated = time(t.updated);
      db.batch(() => {
        M.createNote(db, {
          id,
          title: (t.title ?? '').trim(),
          content: M.escapeHtml((t.notes ?? '').trim()).replace(/\n/g, '<br>'),
          isList: subs.length > 0,
          items: subs.map((s) => ({ text: [s.title?.trim(), s.notes?.trim()].filter(Boolean).join(' – '), checked: s.status === 'completed' })),
          archived: done,
          labels: labelId ? [labelId] : [],
          reminder: at ? { at, repeat: 'none' } : null,
        });
        if (updated) db.set(id, 'note', { created: updated, edited: time(t.completed) ?? updated, order: updated });
      });
      result.imported++;
      if (at) result.reminders++;
      if (done) result.completed++;
    }
  }
  return result;
}

export function pickTasksImport(db: DB, snap: () => M.Snapshot, morning: string, notify: (text: string) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.zip,application/zip,.json,application/json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    notify('Reading Google Tasks export…');
    try {
      const lists = await readTasksFile(file);
      if (!lists.length) {
        notify('No Google Tasks found. Choose the Takeout .zip, or Tasks.json from Takeout/Tasks.');
        return;
      }
      const r = importTasks(db, snap, lists, morning);
      if (!r.imported) {
        notify(r.skipped ? `Nothing new: ${r.skipped} task${r.skipped === 1 ? ' was' : 's were'} already imported` : 'No tasks to import');
        return;
      }
      const parts = [`Imported ${r.imported} task${r.imported === 1 ? '' : 's'} from Google Tasks`];
      if (r.reminders) parts.push(`${r.reminders} with reminders`);
      if (r.completed) parts.push(`${r.completed} completed (archived)`);
      if (r.skipped) parts.push(`${r.skipped} already imported`);
      notify(parts.join(' • '));
    } catch (e) {
      notify(`Import failed: ${(e as Error).message || e}`);
    }
  };
  input.click();
}
