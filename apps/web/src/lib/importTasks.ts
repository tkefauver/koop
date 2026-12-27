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
// one). Repeating tasks keep their repeat rule (RRULE). Completed tasks are
// archived without a reminder. Subtasks become
// checklist items on their parent's note. Notes get ids derived from the task
// ids, so importing the same export again skips tasks that are already there.
import { unzip } from 'fflate';
import { DB } from '../core/db';
import * as M from '../core/model';

const nextOccurrenceFrom = (r: M.Reminder, after: number) => M.nextOccurrence(r, after);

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
  created?: string;
  task_recurrence_id?: string;
  links?: { type?: string; link?: string }[];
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
  recurring: number;
  completed: number;
  /** Reminders put on existing Keep notes (matched by title). */
  attached: number;
  /** Completed reminders of Keep notes: nothing to import. */
  doneSkipped: number;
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

const FREQ: Record<string, M.Repeat> = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };
const BYDAY: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Find a repeat rule (RRULE text, e.g. "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE") anywhere on a task. */
function findRule(v: unknown, depth = 0): string | null {
  if (typeof v === 'string') return /FREQ=/i.test(v) ? v : null;
  if (depth > 4 || !v || typeof v !== 'object') return null;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const r = findRule(x, depth + 1);
    if (r) return r;
  }
  return null;
}

/** The repeat part of a reminder from a task's recurrence rule, or null if it doesn't repeat (or the rule isn't understood). */
export function taskRepeat(t: object): Pick<M.Reminder, 'repeat' | 'every' | 'days' | 'until'> | null {
  const rule = findRule(t);
  if (!rule) return null;
  const parts = new Map(
    rule.replace(/^.*?RRULE:/is, '').split(/[;\n]/).map((kv) => kv.trim().split('=') as [string, string]).filter(([k, v]) => k && v).map(([k, v]) => [k.toUpperCase(), v.trim()]),
  );
  const repeat = FREQ[(parts.get('FREQ') ?? '').toUpperCase()];
  if (!repeat) return null;
  const out: Pick<M.Reminder, 'repeat' | 'every' | 'days' | 'until'> = { repeat };
  const every = parseInt(parts.get('INTERVAL') ?? '1', 10);
  if (every > 1) out.every = every;
  if (repeat === 'weekly' && parts.get('BYDAY')) {
    const days = parts.get('BYDAY')!.split(',').map((d) => BYDAY[d.trim().toUpperCase()]).filter((d) => d !== undefined);
    if (days.length) out.days = [...new Set(days)].sort();
  }
  const u = /^(\d{4})(\d{2})(\d{2})/.exec(parts.get('UNTIL') ?? '');
  if (u) out.until = new Date(+u[1], +u[2] - 1, +u[3], 23, 59, 59).getTime();
  return out;
}

const time = (s?: string) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? undefined : t;
};

/** Work out a repeat from the dates of a repeating task's exported copies (Takeout lists each occurrence as its own task). */
export function inferRepeat(times: number[]): Pick<M.Reminder, 'repeat' | 'every'> | null {
  const sorted = [...new Set(times)].sort((a, b) => a - b);
  const gaps = sorted.slice(1).map((t, i) => (t - sorted[i]) / 86400000).filter((g) => g > 0.5).sort((a, b) => a - b);
  if (!gaps.length) return null;
  const g = gaps[Math.floor(gaps.length / 2)]; // median, so a skipped or doubled day doesn't matter
  const out = (repeat: M.Repeat, every: number): Pick<M.Reminder, 'repeat' | 'every'> => (every > 1 ? { repeat, every } : { repeat });
  if (g < 1.5) return out('daily', 1);
  if (g < 26 && Math.abs(g / 7 - Math.round(g / 7)) < 0.15) return out('weekly', Math.round(g / 7));
  if (g >= 26 && g < 360) return out('monthly', Math.max(1, Math.round(g / 30.44)));
  if (g >= 360) return out('yearly', Math.max(1, Math.round(g / 365.25)));
  return out('daily', Math.round(g));
}

const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();

export function importTasks(db: DB, snap: () => M.Snapshot, lists: TakeoutList[], morning = '08:00', now = Date.now()): TasksImportResult {
  const result: TasksImportResult = { imported: 0, skipped: 0, reminders: 0, recurring: 0, completed: 0, attached: 0, doneSkipped: 0 };
  // Reminders set on Keep notes come with a link to the note. Keep's export has
  // no note ids, so match by title and put the reminder on the imported note.
  const byTitle = new Map<string, M.Note>();
  for (const n of snap().notes) {
    if (n.trashed || n.id.startsWith('gtask') || !n.title.trim()) continue;
    const k = norm(n.title);
    const had = byTitle.get(k);
    if (!had || (had.archived && !n.archived)) byTitle.set(k, n);
  }
  for (const list of lists) {
    const tasks = (list.items ?? []).filter((t) => t && !t.deleted && (t.title?.trim() || t.notes?.trim()));
    const byPos = (a: TakeoutTask, b: TakeoutTask) => (a.position ?? '').localeCompare(b.position ?? '');
    const subtasks = new Map<string, TakeoutTask[]>();
    for (const t of tasks) if (t.parent) subtasks.set(t.parent, [...(subtasks.get(t.parent) ?? []), t]);
    const ids = new Set(tasks.map((t) => t.id));
    // Top-level tasks, plus subtasks whose parent isn't in the export. Copies
    // of one repeating task (same task_recurrence_id) become one entry.
    const groups = new Map<string, TakeoutTask[]>();
    for (const t of tasks.filter((x) => !x.parent || !ids.has(x.parent)).sort(byPos)) {
      const key = t.task_recurrence_id ? `r:${t.task_recurrence_id}` : `t:${t.id ?? t.title}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    const listName = list.title?.trim();
    let labelId: string | null = null;

    for (const [key, group] of groups) {
      const open = group.filter((t) => t.status !== 'completed');
      const done = open.length === 0;
      const times = group.map((t) => reminderTime(t, morning)).filter((x): x is number => x !== null).sort((a, b) => a - b);
      const rep = open[open.length - 1] ?? group[group.length - 1];
      const rule = taskRepeat(rep) ?? (group.length > 1 ? inferRepeat(times) : null);
      let reminder: M.Reminder | null = null;
      if (!done && rule) {
        const openTimes = open.map((t) => reminderTime(t, morning)).filter((x): x is number => x !== null).sort((a, b) => a - b);
        const first = times[0] ?? openTimes[0];
        if (first !== undefined) {
          const upcoming = openTimes.find((t) => t > now);
          const base: M.Reminder = { at: first, ...rule };
          const at = upcoming ?? nextOccurrenceFrom(base, now);
          if (at) reminder = { ...base, at, start: first };
        }
      } else if (!done) {
        const at = reminderTime(rep, morning);
        if (at) reminder = { at, repeat: 'none' };
      }

      const keepNote = rep.links?.some((l) => l.type === 'keep') ? byTitle.get(norm(rep.title ?? '')) : undefined;
      if (keepNote) {
        if (done) {
          result.doneSkipped++;
        } else if (reminder && !(keepNote.reminder && keepNote.reminder.at === reminder.at && keepNote.reminder.repeat === reminder.repeat)) {
          db.set(keepNote.id, 'note', { rem: reminder, remFired: 0 });
          result.attached++;
          if (reminder.repeat !== 'none') result.recurring++;
        } else {
          result.skipped++;
        }
        continue;
      }

      const id = taskId(list.id ?? listName ?? '', key.startsWith('r:') ? { id: key } : rep);
      if (M.existsLive(db, id)) {
        result.skipped++;
        continue;
      }
      if (listName && !labelId) labelId = M.createLabel(db, snap(), listName);
      const subs = (subtasks.get(rep.id ?? '') ?? []).sort(byPos);
      const created = time(rep.created) ?? time(rep.updated);
      db.batch(() => {
        M.createNote(db, {
          id,
          title: (rep.title ?? '').trim(),
          content: M.escapeHtml((rep.notes ?? '').trim()).replace(/\n/g, '<br>'),
          isList: subs.length > 0,
          items: subs.map((s) => ({ text: [s.title?.trim(), s.notes?.trim()].filter(Boolean).join(' – '), checked: s.status === 'completed' })),
          archived: done,
          labels: labelId ? [labelId] : [],
          reminder,
        });
        if (created) db.set(id, 'note', { created, edited: time(rep.completed) ?? time(rep.updated) ?? created, order: created });
      });
      result.imported++;
      if (reminder) result.reminders++;
      if (reminder && reminder.repeat !== 'none') result.recurring++;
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
      if (!r.imported && !r.attached) {
        notify(r.skipped ? `Nothing new: ${r.skipped} reminder${r.skipped === 1 ? ' was' : 's were'} already imported` : 'No tasks to import');
        return;
      }
      const parts: string[] = [];
      if (r.attached) parts.push(`Added ${r.attached} reminder${r.attached === 1 ? '' : 's'} to your Keep notes`);
      if (r.imported) parts.push(`${r.attached ? 'created' : 'Imported'} ${r.imported} note${r.imported === 1 ? '' : 's'} from Google Tasks${r.reminders ? ` (${r.reminders} with reminders)` : ''}`);
      if (r.recurring) parts.push(`${r.recurring} repeating`);
      if (r.completed) parts.push(`${r.completed} completed (archived)`);
      if (r.skipped) parts.push(`${r.skipped} already imported`);
      notify(parts.join(' • '));
    } catch (e) {
      notify(`Import failed: ${(e as Error).message || e}`);
    }
  };
  input.click();
}
