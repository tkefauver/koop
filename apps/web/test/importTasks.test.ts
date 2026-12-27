import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { DB, MemoryKV } from '../src/core/db';
import { SnapshotBuilder, itemsOf } from '../src/core/model';
import { importTasks, readTasksFile, reminderTime } from '../src/lib/importTasks';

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
    { kind: 'tasks#taskList', id: 'L2', title: 'Work', items: [{ id: 'w1', title: 'Send report', status: 'needsAction', due: '2027-01-05T00:00:00.000Z' }] },
  ],
};

const zip = () => new File([zipSync({ 'Takeout/archive_browser.html': strToU8('<html/>'), 'Takeout/Tasks/Tasks.json': strToU8(JSON.stringify(tasksJson)) })], 'takeout.zip', { type: 'application/zip' });

describe('Google Tasks import', () => {
  it('turns tasks into labelled notes with reminders', async () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const lists = await readTasksFile(zip());
    expect(lists.map((l) => l.title)).toEqual(['My Tasks', 'Work']);
    const r = importTasks(db, () => sb.get(), lists, '09:15');
    expect(r).toEqual({ imported: 5, skipped: 0, reminders: 3, completed: 1 });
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
    expect(s.notes.filter((n) => n.title === 'Passport')).toHaveLength(0); // subtasks aren't separate notes
  });

  it('skips tasks already imported', async () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    importTasks(db, () => sb.get(), await readTasksFile(zip()));
    const again = importTasks(db, () => sb.get(), await readTasksFile(zip()));
    expect(again).toEqual({ imported: 0, skipped: 5, reminders: 0, completed: 0 });
    expect(sb.get().notes).toHaveLength(5);
    expect(sb.get().labels).toHaveLength(2);
  });

  it('reads a loose Tasks.json and handles tasks without dates', async () => {
    const lists = await readTasksFile(new File([JSON.stringify(tasksJson)], 'Tasks.json', { type: 'application/json' }));
    expect(lists).toHaveLength(2);
    expect(reminderTime({ title: 'x' }, '08:00')).toBeNull();
  });
});
