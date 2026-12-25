import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mdiCheckboxMarkedOutline, mdiBrushVariant, mdiImageOutline } from '@mdi/js';
import { IconButton } from './ui';
import { NoteForm } from './NoteForm';
import { addImages } from './NoteToolbar';
import { db, getSnapshot, openDialog, toast, ui, useSnapshot, useUI } from '../state/app';
import * as M from '../core/model';
import { defaultReminder } from '../lib/actions';

/** Notes created from the current view inherit its context (label, reminder). */
export function newNoteDefaults(): M.NewNote {
  const u = ui.get();
  const d: M.NewNote = {};
  if (u.view === 'label' && u.labelId) d.labels = [u.labelId];
  if (u.view === 'reminders') d.reminder = defaultReminder();
  return d;
}

export function finishComposing() {
  const id = ui.get().composing;
  if (!id) return;
  const s = getSnapshot();
  const n = s.noteById.get(id);
  if (n && M.isNoteEmpty(s, n)) M.deleteForever(db, s, id);
  ui.set({ composing: null });
}

export function startComposing(kind: 'note' | 'list', fresh = false) {
  // A specific note type was picked while a draft is open: finish that draft
  // (an empty one is discarded) and start the new one.
  if (fresh && document.querySelector('.composer.open')) {
    composerSignal.close?.();
    setTimeout(() => composerSignal.fire(kind), 0);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  // Already open (for example left open after the keyboard was dismissed):
  // bring it back into view and focus it, keeping the draft as it is.
  const open = document.querySelector<HTMLElement>('.composer.open');
  if (open) {
    // The composer sits at the top of the page, under the app header.
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const field = open.querySelector<HTMLElement>('[contenteditable="true"]') ?? open.querySelector<HTMLElement>('textarea');
    field?.focus({ preventScroll: true });
    return;
  }
  composerSignal.fire(kind);
}

// Lets keyboard shortcuts open the composer.
const composerSignal = {
  fn: null as ((k: 'note' | 'list') => void) | null,
  close: null as (() => void) | null,
  fire(k: 'note' | 'list') {
    this.fn?.(k);
  },
};

export function Composer() {
  const composing = useUI((u) => u.composing);
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<'title' | 'body' | 'list'>('body');
  const [isListDraft, setIsListDraft] = useState(false);
  const [session, setSession] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const ensureId = useCallback(() => {
    const cur = ui.get().composing;
    if (cur && getSnapshot().noteById.has(cur)) return cur;
    const id = M.createNote(db, { ...newNoteDefaults(), isList: isListDraft });
    ui.set({ composing: id });
    return id;
  }, [isListDraft]);

  const close = useCallback(() => {
    const id = ui.get().composing;
    finishComposing();
    setOpen(false);
    setIsListDraft(false);
    if (id && getSnapshot().noteById.get(id)?.archived) toast('Note archived');
  }, []);

  const begin = (k: 'note' | 'list') => {
    setIsListDraft(k === 'list');
    setFocus(k === 'list' ? 'list' : 'body');
    setSession((x) => x + 1);
    setOpen(true);
  };

  useEffect(() => {
    composerSignal.fn = begin;
    composerSignal.close = close;
    return () => {
      composerSignal.fn = null;
      composerSignal.close = null;
    };
  });

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (box.current?.contains(t) || t.closest?.('.popover, .modal-backdrop, .toast')) return;
      close();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open, close]);

  // If the draft is archived or trashed from its toolbar, end composing.
  const note = useUI((u) => u.composing);
  useEffect(() => {
    if (!note) return;
    const n = getSnapshot().noteById.get(note);
    if (n && (n.trashed || n.archived)) close();
  });

  if (!open) {
    return (
      <div className="composer collapsed">
        <button type="button" className="composer-placeholder" onClick={() => begin('note')}>
          Take a note…
        </button>
        <IconButton icon={mdiCheckboxMarkedOutline} label="New list" onClick={() => begin('list')} />
        <IconButton icon={mdiBrushVariant} label="New note with drawing" onClick={() => openDialog({ kind: 'drawing', noteId: null })} />
        <IconButton icon={mdiImageOutline} label="New note with image" onClick={() => fileRef.current?.click()} />
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={async (e) => {
            const files = e.target.files;
            if (!files?.length) return;
            setIsListDraft(false);
            const id = M.createNote(db, newNoteDefaults());
            ui.set({ composing: id });
            setFocus('title');
            setOpen(true);
            await addImages(id, files);
            e.target.value = '';
          }}
        />
      </div>
    );
  }

  return (
    <div className="composer open" ref={box} onKeyDown={(e) => e.key === 'Escape' && !document.querySelector('.popover') && close()}>
      <NoteForm key={session} noteId={composing} ensureId={ensureId} mode="composer" onClose={close} focus={focus} />
    </div>
  );
}

export function EditorModal() {
  const openNote = useUI((u) => u.openNote);
  const snap = useSnapshot();
  const note = openNote ? snap.noteById.get(openNote) : undefined;
  const close = useCallback(() => {
    const id = ui.get().openNote;
    if (id) {
      const s = getSnapshot();
      const n = s.noteById.get(id);
      if (n && !n.trashed && M.isNoteEmpty(s, n)) {
        M.deleteForever(db, s, id);
        toast('Empty note discarded');
      }
    }
    ui.set({ openNote: null });
  }, []);

  useEffect(() => {
    if (!openNote) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.popover') && !document.querySelector('.modal-backdrop')) {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [openNote, close]);

  // Note deleted on another device while open.
  useEffect(() => {
    if (openNote && !note) ui.set({ openNote: null });
  }, [openNote, note]);

  if (!openNote || !note) return null;
  return createPortal(
    <div className="editor-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="editor-modal" role="dialog" aria-modal="true" aria-label="Edit note">
        <NoteForm key={openNote} noteId={openNote} ensureId={() => openNote} mode="editor" onClose={close} />
      </div>
    </div>,
    document.body,
  );
}
