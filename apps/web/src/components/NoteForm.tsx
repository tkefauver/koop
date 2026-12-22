// The editable note surface used by both the composer and the editor modal.
import { useCallback, useEffect, useRef, useState } from 'react';
import { mdiArrowLeft, mdiPin, mdiPinOutline } from '@mdi/js';
import { AutoTextarea, IconButton } from './ui';
import { Attachments, AudioList, Checklist, Chips, FormatMenu, LinkPreviews, RichText } from './NoteBody';
import { NoteToolbar, addImages } from './NoteToolbar';
import { db, getSnapshot, useSnapshot } from '../state/app';
import * as M from '../core/model';
import * as A from '../lib/actions';
import { fmtEdited, fmtFull } from '../lib/time';
import { noteStyle } from '../lib/colors';
import { useDark } from '../lib/theme';

interface Snap {
  title: string;
  content: string;
  isList: boolean;
  items: M.Item[];
}

function capture(noteId: string): Snap | null {
  const s = getSnapshot();
  const n = s.noteById.get(noteId);
  if (!n) return null;
  return { title: n.title, content: n.content, isList: n.isList, items: M.itemsOf(s, noteId) };
}

/** Per-session undo/redo for one note. */
function useHistory(noteId: string | null) {
  const past = useRef<Snap[]>([]);
  const future = useRef<Snap[]>([]);
  const current = useRef<Snap | null>(null);
  const applying = useRef(false);
  const [, force] = useState(0);

  useEffect(() => {
    past.current = [];
    future.current = [];
    current.current = noteId ? capture(noteId) : null;
    if (!noteId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = db.subscribe((ids, origin) => {
      if (!origin.local || applying.current) return;
      const relevant = [...ids].some((id) => id === noteId || db.get(id)?.f.note?.v === noteId);
      if (!relevant) return;
      if (timer) return; // coalesce a burst of typing into one undo step
      const before = current.current;
      timer = setTimeout(() => {
        timer = null;
        if (before) past.current.push(before);
        if (past.current.length > 100) past.current.shift();
        future.current = [];
        current.current = capture(noteId);
        force((x) => x + 1);
      }, 600);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [noteId]);

  const apply = (target: Snap) => {
    if (!noteId) return;
    applying.current = true;
    const s = getSnapshot();
    db.batch(() => {
      M.updateNote(db, noteId, { title: target.title, content: target.content, list: target.isList });
      const keep = new Set(target.items.map((i) => i.id));
      for (const it of M.itemsOf(s, noteId)) if (!keep.has(it.id)) db.set(it.id, 'item', { deleted: true });
      for (const it of target.items) db.set(it.id, 'item', { note: noteId, text: it.text, checked: it.checked, order: it.order, indent: it.indent, deleted: false });
    });
    applying.current = false;
    current.current = capture(noteId);
    force((x) => x + 1);
  };

  return {
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    undo: () => {
      const prev = past.current.pop();
      if (!prev || !current.current) return;
      future.current.push(current.current);
      apply(prev);
    },
    redo: () => {
      const next = future.current.pop();
      if (!next || !current.current) return;
      past.current.push(current.current);
      apply(next);
    },
  };
}

export function NoteForm({ noteId, ensureId, mode, onClose, focus }: {
  noteId: string | null;
  ensureId: () => string;
  mode: 'editor' | 'composer';
  onClose: () => void;
  focus?: 'title' | 'body' | 'list';
}) {
  const [scrolled, setScrolled] = useState(false);
  const s = useSnapshot();
  const dark = useDark();
  const note = noteId ? s.noteById.get(noteId) : undefined;
  const [draftList, setDraftList] = useState(focus === 'list');
  const isList = note ? note.isList : draftList;
  const atts = noteId ? M.attsOf(s, noteId) : [];
  const items = noteId ? M.itemsOf(s, noteId) : [];
  const hist = useHistory(mode === 'editor' ? noteId : null);
  const [fmtAnchor, setFmtAnchor] = useState<HTMLElement | null>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const readOnly = !!note?.trashed;
  const ensure = useCallback(() => {
    const id = ensureId();
    if (draftList && !getSnapshot().noteById.get(id)?.isList) M.updateNote(db, id, { list: true });
    return id;
  }, [ensureId, draftList]);

  useEffect(() => {
    if (focus === 'title') titleRef.current?.focus();
  }, [focus]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      onClose();
    } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === '8' || e.key === '*')) {
      e.preventDefault();
      if (noteId) A.toggleChecklist(noteId);
      else setDraftList((v) => !v);
    } else if (mode === 'editor' && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !(e.target as HTMLElement).isContentEditable && (e.target as HTMLElement).tagName !== 'TEXTAREA') {
      e.preventDefault();
      hist.undo();
    }
  };

  return (
    <div
      className={`note-form mode-${mode}`}
      style={note ? noteStyle(note.color, note.bg, dark) : undefined}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length || readOnly) return;
        e.preventDefault();
        void addImages(ensure(), e.dataTransfer.files);
      }}
    >
      <div className="form-scroll" onScroll={mode === 'editor' ? (e) => setScrolled(e.currentTarget.scrollTop > 0) : undefined}>
        {mode === 'editor' && (
          // Phone layout: back on the left, pin on the right, title on the line below.
          <div className={`editor-topbar ${scrolled ? 'scrolled' : ''}`}>
            <IconButton icon={mdiArrowLeft} label="Back" onClick={onClose} />
            {!readOnly && (
              <IconButton
                className={`pin-btn ${note?.pinned ? 'pinned' : ''}`}
                icon={note?.pinned ? mdiPin : mdiPinOutline}
                label={note?.pinned ? 'Unpin note' : 'Pin note'}
                onClick={() => A.togglePin([ensure()])}
              />
            )}
          </div>
        )}
        {noteId && <Attachments noteId={noteId} atts={atts} editable={!readOnly} />}
        <div className="form-title-row">
          <AutoTextarea
            ref={titleRef}
            className="note-title"
            placeholder="Title"
            aria-label="Title"
            value={note?.title ?? ''}
            readOnly={readOnly}
            maxLength={999}
            onChange={(e) => M.updateNote(db, ensure(), { title: e.target.value.replace(/\n/g, ' ') })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const body = (e.currentTarget.closest('.note-form') as HTMLElement)?.querySelector<HTMLElement>('.note-content.rich, .new-item input, .check-text');
                body?.focus();
              }
            }}
          />
          {!readOnly && (
            <IconButton
              className={`pin-btn ${note?.pinned ? 'pinned' : ''}`}
              icon={note?.pinned ? mdiPin : mdiPinOutline}
              label={note?.pinned ? 'Unpin note' : 'Pin note'}
              onClick={() => A.togglePin([ensure()])}
            />
          )}
        </div>
        {isList ? (
          <Checklist noteId={noteId} ensureId={ensure} readOnly={readOnly} autoFocus={focus === 'list'} />
        ) : (
          <RichText noteId={noteId} ensureId={ensure} html={note?.content ?? ''} placeholder="Take a note…" readOnly={readOnly} autoFocus={focus === 'body'} />
        )}
        {noteId && <AudioList noteId={noteId} atts={atts} editable={!readOnly} />}
        {note && <Chips note={note} editable />}
        {note && <LinkPreviews note={note} items={items} />}
        {mode === 'editor' && note && (
          <div className="edited" title={`Created ${fmtFull(note.created)}\nEdited ${fmtFull(note.edited)}`}>
            {note.trashed ? 'Note in Trash • ' : ''}Edited {fmtEdited(note.edited)}
          </div>
        )}
      </div>
      <div className="form-footer">
        <NoteToolbar
          noteId={noteId}
          ensureId={ensure}
          context={mode}
          canUndo={hist.canUndo}
          canRedo={hist.canRedo}
          onUndo={hist.undo}
          onRedo={hist.redo}
          onFormat={!isList && !readOnly ? (a) => setFmtAnchor(a) : undefined}
        />
        <button type="button" className="text-btn close-btn" onClick={onClose}>Close</button>
      </div>
      <FormatMenu anchor={fmtAnchor} open={!!fmtAnchor} onClose={() => setFmtAnchor(null)} />
    </div>
  );
}
