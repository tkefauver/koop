import { describe, it, expect } from 'vitest';
import { nextOccurrence, describeRepeat, type Reminder } from '../src/core/model';

const at = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h).getTime();
const next = (r: Reminder, after: number) => {
  const t = nextOccurrence(r, after);
  return t === null ? null : new Date(t).toDateString();
};

describe('repeating reminders', () => {
  it('handles plain repeats as before', () => {
    expect(next({ at: at(2027, 1, 1), repeat: 'daily' }, at(2027, 1, 1))).toBe(new Date(2027, 0, 2).toDateString());
    expect(next({ at: at(2027, 1, 1), repeat: 'weekly' }, at(2027, 1, 1))).toBe(new Date(2027, 0, 8).toDateString());
    expect(next({ at: at(2027, 1, 1), repeat: 'yearly' }, at(2027, 1, 1))).toBe(new Date(2028, 0, 1).toDateString());
    expect(nextOccurrence({ at: at(2027, 1, 1), repeat: 'none' }, at(2027, 1, 1))).toBeNull();
  });

  it('repeats every N units', () => {
    expect(next({ at: at(2027, 1, 1), repeat: 'daily', every: 3 }, at(2027, 1, 1))).toBe(new Date(2027, 0, 4).toDateString());
    expect(next({ at: at(2027, 1, 1), repeat: 'weekly', every: 2 }, at(2027, 1, 1))).toBe(new Date(2027, 0, 15).toDateString());
    expect(next({ at: at(2027, 1, 15), repeat: 'monthly', every: 3 }, at(2027, 1, 15))).toBe(new Date(2027, 3, 15).toDateString());
  });

  it('keeps the day of the month', () => {
    const r: Reminder = { at: at(2027, 1, 31), repeat: 'monthly' };
    expect(next(r, at(2027, 1, 31))).toBe(new Date(2027, 1, 28).toDateString());
    // After firing, `at` moves to Feb 28 but `start` keeps the 31st.
    expect(next({ ...r, at: at(2027, 2, 28), start: r.at }, at(2027, 2, 28))).toBe(new Date(2027, 2, 31).toDateString());
  });

  it('repeats on chosen weekdays, every other week', () => {
    // Fri Jan 1 2027; Mondays and Wednesdays, every 2 weeks.
    const r: Reminder = { at: at(2027, 1, 1), repeat: 'weekly', every: 2, days: [1, 3] };
    const seen: string[] = [];
    let t = r.at;
    for (let i = 0; i < 4; i++) {
      t = nextOccurrence(r, t)!;
      seen.push(new Date(t).toDateString());
    }
    // The week of Jan 1 has no Mon/Wed left; skip the week of Jan 3; then Jan 11, 13, 25, 27.
    expect(seen).toEqual([new Date(2027, 0, 11), new Date(2027, 0, 13), new Date(2027, 0, 25), new Date(2027, 0, 27)].map((d) => d.toDateString()));
  });

  it('stops after the end date', () => {
    const r: Reminder = { at: at(2027, 1, 1), repeat: 'daily', until: new Date(2027, 0, 2, 23, 59, 59).getTime() };
    expect(next(r, at(2027, 1, 1))).toBe(new Date(2027, 0, 2).toDateString());
    expect(nextOccurrence(r, at(2027, 1, 2))).toBeNull();
  });

  it('catches up on old reminders quickly', () => {
    const t = nextOccurrence({ at: at(2000, 1, 1), repeat: 'daily' }, at(2027, 6, 10, 12));
    expect(new Date(t!).toDateString()).toBe(new Date(2027, 5, 11).toDateString());
  });

  it('describes repeats', () => {
    expect(describeRepeat({ at: 0, repeat: 'none' })).toBe('');
    expect(describeRepeat({ at: 0, repeat: 'daily' })).toBe('Daily');
    expect(describeRepeat({ at: 0, repeat: 'weekly', every: 2, days: [4, 1] })).toBe('Every 2 weeks on Mon, Thu');
  });
});
