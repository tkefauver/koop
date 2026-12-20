import { useMemo, useState } from 'react';
import { mdiCheck, mdiPlus, mdiWaterOffOutline, mdiImageOffOutline, mdiChevronLeft, mdiClockOutline } from '@mdi/js';
import { BACKGROUNDS, COLORS, noteStyle } from '../lib/colors';
import { Icon } from './ui';
import { db, getSnapshot, settings, useSnapshot } from '../state/app';
import * as M from '../core/model';
import { reminderPresets } from '../lib/actions';
import { atTime, toDateInput, toTimeInput } from '../lib/time';
import { useDark } from '../lib/theme';

export function ColorPicker({ color, bg, onColor, onBg }: { color: string; bg: string; onColor: (c: string) => void; onBg: (b: string) => void }) {
  const dark = useDark();
  return (
    <div className="color-picker" role="group" aria-label="Background options">
      <div className="swatches">
        {COLORS.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`swatch ${c.id === color ? 'selected' : ''} ${c.id === 'default' ? 'default' : ''}`}
            style={c.id === 'default' ? undefined : { background: dark ? c.dark : c.light }}
            title={c.name}
            aria-label={c.name}
            onClick={() => onColor(c.id)}
          >
            {c.id === 'default' && <Icon path={mdiWaterOffOutline} size={18} />}
            {c.id === color && c.id !== 'default' && <Icon path={mdiCheck} size={16} className="swatch-check" />}
          </button>
        ))}
      </div>
      <div className="swatches bgs">
        {BACKGROUNDS.map((b) => (
          <button
            key={b.id}
            type="button"
            className={`swatch bg-swatch ${b.id === bg ? 'selected' : ''} ${b.id === 'none' ? 'default' : ''}`}
            style={b.id === 'none' ? undefined : { ...noteStyle('default', b.id, dark), backgroundSize: '48px', backgroundPosition: 'center' }}
            title={b.name}
            aria-label={b.name}
            onClick={() => onBg(b.id)}
          >
            {b.id === 'none' && <Icon path={mdiImageOffOutline} size={18} />}
            {b.id === bg && b.id !== 'none' && <Icon path={mdiCheck} size={16} className="swatch-check" />}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Label checklist for one or many notes. */
export function LabelPicker({ noteIds }: { noteIds: string[] }) {
  const s = useSnapshot();
  const [q, setQ] = useState('');
  const labels = s.labels.filter((l) => l.name.toLowerCase().includes(q.trim().toLowerCase()));
  const exact = s.labels.some((l) => l.name.toLowerCase() === q.trim().toLowerCase());
  const state = (lid: string) => {
    const n = noteIds.filter((id) => s.noteById.get(id)?.labels.includes(lid)).length;
    return n === 0 ? 'none' : n === noteIds.length ? 'all' : 'some';
  };
  const toggle = (lid: string) => {
    const on = state(lid) !== 'all';
    db.batch(() => noteIds.forEach((id) => M.setNoteLabel(db, id, lid, on)));
  };
  const create = () => {
    const id = M.createLabel(db, getSnapshot(), q);
    if (id) db.batch(() => noteIds.forEach((nid) => M.setNoteLabel(db, nid, id, true)));
    setQ('');
  };
  return (
    <div className="label-picker">
      <div className="picker-title">Label note</div>
      <div className="label-search">
        <input
          autoFocus
          placeholder="Enter label name"
          value={q}
          maxLength={50}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && q.trim() && !exact) create();
          }}
        />
      </div>
      <div className="label-list">
        {labels.map((l) => {
          const st = state(l.id);
          return (
            <label key={l.id} className="label-option">
              <input
                type="checkbox"
                checked={st === 'all'}
                ref={(el) => {
                  if (el) el.indeterminate = st === 'some';
                }}
                onChange={() => toggle(l.id)}
              />
              <span>{l.name}</span>
            </label>
          );
        })}
      </div>
      {q.trim() && !exact && (
        <button type="button" className="menu-item create-label" onClick={create}>
          <Icon path={mdiPlus} size={18} /> Create "<b>{q.trim()}</b>"
        </button>
      )}
    </div>
  );
}

const REPEATS: { id: M.Repeat; label: string }[] = [
  { id: 'none', label: 'Does not repeat' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'yearly', label: 'Yearly' },
];

export function ReminderPicker({ current, onSet, onClose }: { current: M.Reminder | null; onSet: (r: M.Reminder | null) => void; onClose: () => void }) {
  const [custom, setCustom] = useState(false);
  const presets = useMemo(() => reminderPresets(), []);
  const initial = current ? new Date(current.at) : presets[0].at;
  const [date, setDate] = useState(toDateInput(initial));
  const [time, setTime] = useState(toTimeInput(initial));
  const [repeat, setRepeat] = useState<M.Repeat>(current?.repeat ?? 'none');
  const st = settings.get();
  const timeOptions = [
    { label: 'Morning', v: st.morning },
    { label: 'Afternoon', v: st.afternoon },
    { label: 'Evening', v: st.evening },
    { label: 'Night', v: '20:00' },
  ];

  if (!custom) {
    return (
      <div className="reminder-picker">
        <div className="picker-title">Reminder:</div>
        {presets.map((p) => (
          <button key={p.label} type="button" className="menu-item split" onClick={() => { onSet({ at: p.at.getTime(), repeat: 'none' }); onClose(); }}>
            <span>{p.label}</span>
            <span className="muted">{p.sub}</span>
          </button>
        ))}
        <button type="button" className="menu-item" onClick={() => setCustom(true)}>
          <Icon path={mdiClockOutline} size={18} /> Pick date &amp; time
        </button>
        {current && (
          <button type="button" className="menu-item" onClick={() => { onSet(null); onClose(); }}>
            Remove reminder
          </button>
        )}
      </div>
    );
  }
  const save = () => {
    const [y, m, d] = date.split('-').map(Number);
    const at = atTime(new Date(y, (m || 1) - 1, d || 1), time);
    onSet({ at: at.getTime(), repeat });
    onClose();
  };
  return (
    <div className="reminder-picker custom">
      <div className="picker-title with-back">
        <button type="button" className="icon-btn small" aria-label="Back" onClick={() => setCustom(false)}>
          <Icon path={mdiChevronLeft} size={20} />
        </button>
        Pick date &amp; time
      </div>
      <label className="field">
        <span>Date</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label className="field">
        <span>Time</span>
        <div className="time-row">
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          <select value="" onChange={(e) => e.target.value && setTime(e.target.value)} aria-label="Preset times">
            <option value="">Presets</option>
            {timeOptions.map((o) => (
              <option key={o.label} value={o.v}>{o.label} ({o.v})</option>
            ))}
          </select>
        </div>
      </label>
      <label className="field">
        <span>Repeat</span>
        <select value={repeat} onChange={(e) => setRepeat(e.target.value as M.Repeat)}>
          {REPEATS.map((r) => (
            <option key={r.id} value={r.id}>{r.label}</option>
          ))}
        </select>
      </label>
      <div className="picker-actions">
        <button type="button" className="text-btn primary" onClick={save}>Save</button>
      </div>
    </div>
  );
}
