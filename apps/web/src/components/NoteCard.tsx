import { memo, useState } from 'react';
import { mdiPin, mdiPinOutline, mdiCheckCircle, mdiCheckboxBlankCircleOutline, mdiCheckboxBlankOutline, mdiCheckboxMarked } from '@mdi/js';
import { Icon, IconButton } from './ui';
import { NoteToolbar } from './NoteToolbar';
import { Attachments, AudioList, Chips, ContentPreview, LinkPreviews } from './NoteBody';
import { db, ui, useUI } from '../state/app';
import * as M from '../core/model';
import * as A from '../lib/actions';
import { noteStyle } from '../lib/colors';
import { linkifyText } from '../lib/html';
import { contributions } from '../plugins/contributions';

const MAX_PREVIEW_ITEMS = 10;

interface Props {
  note: M.Note;
  items: M.Item[];
  atts: M.Att[];
  selected: boolean;
  selecting: boolean;
  focused: boolean;
  dark: boolean;
  moveChecked: boolean;
  hidden?: boolean;
}

export const NoteCard = memo(function NoteCard({ note, items, atts, selected, selecting, focused, dark, moveChecked, hidden }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const toggleSelect = () =>
    ui.set((s) => ({ selected: s.selected.includes(note.id) ? s.selected.filter((x) => x !== note.id) : [...s.selected, note.id] }));

  const open = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('a, button, input, audio')) return;
    if (selecting) toggleSelect();
    else ui.set({ openNote: note.id, focused: note.id });
  };

  const q = useUI((u) => (u.view === 'search' ? u.search.text.trim() : ''));
  let unchecked = moveChecked ? items.filter((i) => !i.checked) : items;
  let checkedCount = moveChecked ? items.length - unchecked.length : 0;
  // Searching: if the first matching item is past the preview (or among the hidden
  // checked items), start the preview at it so the match shows on the card.
  let skipped = 0;
  if (q && note.isList) {
    const words = contributions.parseSearch(q)?.highlight ?? [q.toLowerCase()];
    const hit = items.findIndex((i) => words.some((w) => i.text.toLowerCase().includes(w)));
    const shownIdx = hit >= 0 ? unchecked.indexOf(items[hit]) : -1;
    if (hit >= 0 && (shownIdx < 0 || shownIdx >= MAX_PREVIEW_ITEMS)) {
      skipped = Math.max(0, hit - 1);
      unchecked = items.slice(skipped);
      checkedCount = 0;
    }
  }
  const empty = !note.title && !M.htmlToText(note.content) && !items.length && !atts.length;

  return (
    <div
      className={`note-card ${selected ? 'selected' : ''} ${focused ? 'focused' : ''} ${menuOpen ? 'menu-open' : ''} ${hidden ? 'hidden-open' : ''}`}
      style={noteStyle(note.color, note.bg, dark)}
      data-note={note.id}
      tabIndex={-1}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) ui.set({ openNote: note.id });
      }}
    >
      <button type="button" className="select-check" aria-label={selected ? 'Deselect note' : 'Select note'} onClick={(e) => { e.stopPropagation(); toggleSelect(); }}>
        <Icon path={selected ? mdiCheckCircle : mdiCheckboxBlankCircleOutline} size={24} />
      </button>
      {!note.trashed && (
        <IconButton
          className={`pin-btn ${note.pinned ? 'pinned' : ''}`}
          icon={note.pinned ? mdiPin : mdiPinOutline}
          label={note.pinned ? 'Unpin note' : 'Pin note'}
          onClick={(e) => { e.stopPropagation(); A.togglePin([note.id]); }}
        />
      )}
      <Attachments noteId={note.id} atts={atts} compact />
      <div className="card-body">
        {note.title && <div className="card-title">{note.title}</div>}
        {!note.isList && note.content && <ContentPreview html={note.content} />}
        {note.isList && (
          <div className="card-list">
            {skipped > 0 && <div className="card-more">…</div>}
            {unchecked.slice(0, MAX_PREVIEW_ITEMS).map((it) => (
              <div key={it.id} className={`card-item ${it.checked ? 'checked' : ''}`} style={it.indent ? ({ '--depth': it.indent } as React.CSSProperties) : undefined}>
                <button
                  type="button"
                  className="check-box"
                  role="checkbox"
                  aria-checked={it.checked}
                  disabled={note.trashed}
                  onClick={(e) => { e.stopPropagation(); M.updateItem(db, it.id, { checked: !it.checked }, note.id); }}
                >
                  <Icon path={it.checked ? mdiCheckboxMarked : mdiCheckboxBlankOutline} size={18} />
                </button>
                <span className="card-item-text">
                  {linkifyText(it.text).map((p, i) => (typeof p === 'string' ? p : <a key={i} href={p.url} target="_blank" rel="noopener noreferrer">{p.url}</a>))}
                </span>
              </div>
            ))}
            {unchecked.length > MAX_PREVIEW_ITEMS && <div className="card-more">…</div>}
            {checkedCount > 0 && <div className="card-more">+ {checkedCount} checked item{checkedCount === 1 ? '' : 's'}</div>}
          </div>
        )}
        {empty && <div className="card-empty">Empty note</div>}
        <AudioList noteId={note.id} atts={atts} />
        <Chips note={note} />
      </div>
      <LinkPreviews note={note} items={items} />
      <div className="card-toolbar">
        <NoteToolbar noteId={note.id} ensureId={() => note.id} context="card" onMenuToggle={setMenuOpen} />
      </div>
    </div>
  );
});
