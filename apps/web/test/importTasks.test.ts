import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { DB, MemoryKV } from '../src/core/db';
import { SnapshotBuilder, itemsOf, deleteForever, createNote } from '../src/core/model';
import { createNotesApi } from '../src/plugins/notes';
import { importTasks, readTasksFile, reminderTime, inferRepeat } from '../../../plugins/google-tasks-import/import';

// These tests run without a DOM, so the sanitizer is left out.
const api = (db: DB, sb: SnapshotBuilder) => createNotesApi(db, () => sb.get(), (html) => html);

const tasksJson = {
  kind: 'tasks#taskLists',
  items: [
    {
      kind: 'tasks#taskList', id: 'L1', title: 'My Tasks', updated: '2026-12-01T10:00:00.000Z',
      items: [
        { kind: 'tasks#task', id: 't1', title: 'Pay rent', notes: 'Transfer before\nnoon', status: 'needsAction', due: '2027-01-03T00:00:00.000Z', updated: '2026-12-01T09:00:00.000Z', position: '00000000000000000001' },
        { kind: 'tasks#task', id: 't2', title: 'Pack for trip', status: 'needsAction', updated: '2026-12-02T09:00:00.000Z', position: '00000000000000000002' },
        { kind: 'tasks#task', id: 't2a', title: 'Passport', status: 'completed', parent: 't2', position: '00000000000000000001', updated: '2026-12-02T09:00:00.000Z' },
        { kind: 'tasks#task', id: 't2b', title: 'Charger', status: 'needsAction', parent: 't2', position: '00000000000000000002', updated: '2026-12-02T09:00:00.000Z' },
        { kind: 'tasks#task', id: 't3', title: 'Old chore', status: 'completed', due: '2026-11-01T00:00:00.000Z', completed: '2026-11-01T12:00:00.000Z', updated: '2026-11-01T12:00:00.000Z' },
        { kind: 'tasks#task', id: 't4', title: 'Deleted one', status: 'needsAction', deleted: true },
        { kind: 'tasks#task', id: 't5', title: 'Dentist', status: 'needsAction', due: '2027-02-10T00:00:00.000Z', scheduled_time: [{ start: '2027-02-10T15:30:00.000Z', current: true }] },
      ],
    },
    { kind: 'tasks#taskList', id: 'L2', title: 'Work', items: [
      { id: 'w1', title: 'Send report', status: 'needsAction', due: '2027-01-05T00:00:00.000Z' },
      { id: 'w2', title: 'Standup notes', status: 'needsAction', due: '2027-01-04T00:00:00.000Z', recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20270630T000000Z'] },
      { id: 'w3', title: 'Pay card', status: 'needsAction', due: '2027-01-20T00:00:00.000Z', recurrenceInfo: { rule: 'FREQ=MONTHLY' } },
    ] },
  ],
};

const zip = () => new File([zipSync({ 'Takeout/archive_browser.html': strToU8('<html/>'), 'Takeout/Tasks/Tasks.json': strToU8(JSON.stringify(tasksJson)) })], 'takeout.zip', { type: 'application/zip' });

describe('Google Tasks import', () => {
  it('turns tasks into labelled notes with reminders', async () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const lists = await readTasksFile(zip());
    expect(lists.map((l) => l.title)).toEqual(['My Tasks', 'Work']);
    const r = importTasks(api(db, sb), lists, '09:15');
    expect(r).toEqual({ imported: 7, skipped: 0, reminders: 5, recurring: 2, completed: 1, attached: 0, doneSkipped: 0 });
    const s = sb.get();
    const by = (t: string) => s.notes.find((n) => n.title === t)!;
    expect(s.labels.map((l) => l.name).sort()).toEqual(['My Tasks', 'Work']);

    const rent = by('Pay rent');
    expect(new Date(rent.reminder!.at)).toEqual(new Date(2027, 0, 3, 9, 15)); // due date at the morning time, local
    expect(rent.content).toBe('Transfer before<br>noon');
    expect(rent.labels).toEqual([s.labels.find((l) => l.name === 'My Tasks')!.id]);

    const pack = by('Pack for trip');
    expect(pack.isList).toBe(true);
    expect(pack.reminder).toBeNull();
    expect(itemsOf(s, pack.id).map((i) => [i.text, i.checked])).toEqual([['Passport', true], ['Charger', false]]);

    const old = by('Old chore');
    expect(old.archived).toBe(true);
    expect(old.reminder).toBeNull();

    expect(by('Dentist').reminder!.at).toBe(Date.parse('2027-02-10T15:30:00.000Z')); // the task's own time
    expect(s.notes.some((n) => n.title === 'Deleted one')).toBe(false);
    const standup = by('Standup notes').reminder!;
    expect([standup.repeat, standup.every, standup.days]).toEqual(['weekly', 2, [1, 4]]);
    expect(new Date(standup.until!).toDateString()).toBe(new Date(2027, 5, 30).toDateString());
    expect(by('Pay card').reminder!.repeat).toBe('monthly');
    expect(by('Send report').reminder!.repeat).toBe('none');
    expect(s.notes.filter((n) => n.title === 'Passport')).toHaveLength(0); // subtasks aren't separate notes
  });

  it('skips tasks already imported', async () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    importTasks(api(db, sb), await readTasksFile(zip()));
    const again = importTasks(api(db, sb), await readTasksFile(zip()));
    expect(again).toEqual({ imported: 0, skipped: 7, reminders: 0, recurring: 0, completed: 0, attached: 0, doneSkipped: 0 });
    expect(sb.get().notes).toHaveLength(7);
    expect(sb.get().labels).toHaveLength(2);
  });

  it('reads a loose Tasks.json and handles tasks without dates', async () => {
    const lists = await readTasksFile(new File([JSON.stringify(tasksJson)], 'Tasks.json', { type: 'application/json' }));
    expect(lists).toHaveLength(2);
    expect(reminderTime({ title: 'x' }, '08:00')).toBeNull();
  });

  it('imports again after the notes were deleted for good', async () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    importTasks(api(db, sb), await readTasksFile(zip()));
    for (const n of sb.get().notes) deleteForever(db, sb.get(), n.id);
    expect(sb.get().notes).toHaveLength(0);
    const again = importTasks(api(db, sb), await readTasksFile(zip()));
    expect(again.imported).toBe(7);
    const s = sb.get();
    expect(s.notes).toHaveLength(7);
    const pack = s.notes.find((n) => n.title === 'Pack for trip')!;
    expect(itemsOf(s, pack.id).map((i) => i.text)).toEqual(['Passport', 'Charger']);
    expect(s.notes.find((n) => n.title === 'Pay rent')!.reminder).not.toBeNull();
  });

  it('handles exports like real Takeout: repeat copies and Keep reminders', () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const keepId = createNote(db, { id: 'keepabc', title: 'Water plants', content: 'x' });
    createNote(db, { id: 'keepdef', title: 'Old errand', content: 'y' });
    const now = Date.UTC(2027, 0, 10, 12);
    const day = (d: number, h = 15) => new Date(Date.UTC(2027, 0, d, h)).toISOString();
    const keep = [{ type: 'keep', link: 'https://keep.google.com/u/0/#NOTE/zzz' }];
    const items = [
      // A daily repeat exported as one task per day (mostly never ticked off), linked to a Keep note.
      ...[1, 2, 3, 4, 5, 6, 8, 9].map((d) => ({ id: 'w' + d, title: 'Water plants', status: d === 1 ? 'completed' : 'needsAction', task_recurrence_id: 'R1', scheduled_time: [{ start: day(d), current: true }], links: keep })),
      // A monthly repeat with no Keep note.
      ...[1, 2, 3].map((m) => ({ id: 'b' + m, title: 'Pay bills', status: 'needsAction', task_recurrence_id: 'R2', scheduled_time: [{ start: new Date(Date.UTC(2026, 9 + m, 15, 10)).toISOString(), current: true }] })),
      // A finished reminder on a Keep note: nothing to do.
      { id: 'o1', title: 'Old errand', status: 'completed', scheduled_time: [{ start: day(2), current: true }], links: keep },
    ];
    const r = importTasks(api(db, sb), [{ id: 'L', title: 'My Tasks', items }], '08:00', now);
    expect(r).toMatchObject({ attached: 1, imported: 1, doneSkipped: 1, recurring: 2 });
    const s = sb.get();
    // The Keep note got a daily reminder at the next 15:00 instead of eight duplicate notes.
    const water = s.noteById.get(keepId)!;
    expect(water.reminder!.repeat).toBe('daily');
    expect(water.reminder!.at).toBe(Date.UTC(2027, 0, 10, 15));
    expect(s.notes.filter((n) => n.title === 'Water plants')).toHaveLength(1);
    const bills = s.notes.filter((n) => n.title === 'Pay bills');
    expect(bills).toHaveLength(1);
    expect(bills[0].reminder!.repeat).toBe('monthly');
    expect(new Date(bills[0].reminder!.at).getUTCDate()).toBe(15);
    expect(s.noteById.get('keepdef')!.reminder).toBeNull();
    // Importing again changes nothing.
    const again = importTasks(api(db, sb), [{ id: 'L', title: 'My Tasks', items }], '08:00', now);
    expect(again).toMatchObject({ attached: 0, imported: 0 });
    expect(sb.get().notes).toHaveLength(3);
  });

  it('infers repeats from dates', () => {
    const d = (n: number) => n * 86400000;
    expect(inferRepeat([0, d(1), d(2), d(4), d(5)])).toEqual({ repeat: 'daily' });
    expect(inferRepeat([0, d(14), d(28)])).toEqual({ repeat: 'weekly', every: 2 });
    expect(inferRepeat([0, d(31), d(59), d(90), d(345)])).toEqual({ repeat: 'monthly' });
    expect(inferRepeat([0, d(365), d(730)])).toEqual({ repeat: 'yearly' });
    expect(inferRepeat([0])).toBeNull();
  });
});
