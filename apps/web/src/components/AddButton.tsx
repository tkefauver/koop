import { useEffect, useRef, useState } from 'react';
import { mdiPlus, mdiClose, mdiTextBoxOutline, mdiCheckboxMarkedOutline, mdiBrushVariant, mdiImageOutline, mdiMicrophoneOutline } from '@mdi/js';
import { Icon } from './ui';
import { startComposing, newNoteDefaults } from './Composer';
import { addImages } from './NoteToolbar';
import { db, openDialog, ui } from '../state/app';
import * as M from '../core/model';

const phone = () => window.matchMedia('(max-width: 767px)').matches;

// Floating "+" button. On phones it opens a menu of note types, like Keep's
// app; on larger screens, where the full composer bar is visible, it starts a
// text note straight away.
export function AddButton() {
  const [menu, setMenu] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu]);

  const text = (kind: 'note' | 'list', fresh: boolean) => {
    setMenu(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    startComposing(kind, fresh);
  };
  // Drawings, images and recordings open as a new note in the editor.
  const inEditor = () => {
    const id = M.createNote(db, newNoteDefaults());
    ui.set({ openNote: id });
    return id;
  };
  const items = [
    { label: 'Text', icon: mdiTextBoxOutline, run: () => text('note', true) },
    { label: 'List', icon: mdiCheckboxMarkedOutline, run: () => text('list', true) },
    { label: 'Drawing', icon: mdiBrushVariant, run: () => { setMenu(false); openDialog({ kind: 'drawing', noteId: null }); } },
    { label: 'Image', icon: mdiImageOutline, run: () => { setMenu(false); fileRef.current?.click(); } },
    { label: 'Audio', icon: mdiMicrophoneOutline, run: () => { setMenu(false); openDialog({ kind: 'audio', noteId: inEditor() }); } },
  ];

  return (
    <>
      {menu && <div className="fab-scrim" onPointerDown={(e) => e.stopPropagation()} onClick={() => setMenu(false)} />}
      {menu && (
        <div className="fab-menu" role="menu" aria-label="New note">
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" className="fab-item" onPointerDown={(e) => e.stopPropagation()} onClick={it.run}>
              <span className="fab-item-label">{it.label}</span>
              <span className="fab-item-icon"><Icon path={it.icon} size={22} /></span>
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        className={`fab ${menu ? 'open' : ''}`}
        aria-label={menu ? 'Close menu' : 'Add note'}
        aria-haspopup={phone() ? 'menu' : undefined}
        aria-expanded={phone() ? menu : undefined}
        title="Add note"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => (menu ? setMenu(false) : phone() ? setMenu(true) : text('note', false))}
      >
        <Icon path={menu ? mdiClose : mdiPlus} size={32} />
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={async (e) => {
          const files = e.target.files;
          if (!files?.length) return;
          await addImages(inEditor(), files);
          e.target.value = '';
        }}
      />
    </>
  );
}
