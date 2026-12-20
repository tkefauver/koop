import { useRef } from 'react';
import {
  mdiBellPlusOutline, mdiPaletteOutline, mdiImageOutline, mdiArchiveArrowDownOutline, mdiArchiveArrowUpOutline, mdiDotsVertical,
  mdiDeleteForeverOutline, mdiDeleteRestore, mdiUndo, mdiRedo, mdiFormatColorText,
} from '@mdi/js';
import { IconButton, MenuItem, Popover, usePopover } from './ui';
import { ColorPicker, LabelPicker, ReminderPicker } from './pickers';
import { db, getSnapshot, openDialog, toast, useSnapshot } from '../state/app';
import * as A from '../lib/actions';
import * as M from '../core/model';
import { fileToImage } from '../lib/image';

export async function addImages(noteId: string, files: FileList | File[]) {
  for (const f of Array.from(files)) {
    if (!f.type.startsWith('image/')) continue;
    try {
      const img = await fileToImage(f);
      M.addAttachment(db, noteId, 'image', img.data, img.w, img.h);
    } catch {
      toast("Can't upload this image");
    }
  }
}

interface Props {
  ensureId: () => string;
  noteId: string | null;
  context: 'card' | 'editor' | 'composer';
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onFormat?: (anchor: HTMLElement) => void;
  onMenuToggle?: (open: boolean) => void;
}

export function NoteToolbar({ ensureId, noteId, context, onUndo, onRedo, canUndo, canRedo, onFormat, onMenuToggle }: Props) {
  const s = useSnapshot();
  const note = noteId ? s.noteById.get(noteId) : undefined;
  const rem = usePopover();
  const col = usePopover();
  const more = usePopover();
  const lbl = usePopover();
  const fileRef = useRef<HTMLInputElement>(null);
  const fmtRef = useRef<HTMLButtonElement>(null);

  const setOpen = (p: ReturnType<typeof usePopover>, v: boolean) => {
    p.setOpen(v);
    onMenuToggle?.(v);
  };

  if (note?.trashed) {
    return (
      <div className="note-toolbar">
        <IconButton small icon={mdiDeleteForeverOutline} label="Delete forever" onClick={(e) => { e.stopPropagation(); A.deleteForever([note.id]); }} />
        <IconButton small icon={mdiDeleteRestore} label="Restore" onClick={(e) => { e.stopPropagation(); A.restore([note.id]); }} />
      </div>
    );
  }

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const color = note?.color ?? 'default';
  const bg = note?.bg ?? 'none';

  return (
    <div className="note-toolbar" onClick={stop}>
      {onFormat && (
        <IconButton ref={fmtRef} small icon={mdiFormatColorText} label="Formatting options" onMouseDown={(e) => e.preventDefault()} onClick={() => fmtRef.current && onFormat(fmtRef.current)} />
      )}
      <IconButton ref={rem.ref} small icon={mdiBellPlusOutline} label="Remind me" onClick={() => setOpen(rem, !rem.open)} />
      <IconButton ref={col.ref} small icon={mdiPaletteOutline} label="Background options" onClick={() => setOpen(col, !col.open)} />
      <IconButton small icon={mdiImageOutline} label="Add image" onClick={() => fileRef.current?.click()} />
      <IconButton
        small
        icon={note?.archived ? mdiArchiveArrowUpOutline : mdiArchiveArrowDownOutline}
        label={note?.archived ? 'Unarchive' : 'Archive'}
        onClick={() => {
          const id = ensureId();
          A.archive([id], !getSnapshot().noteById.get(id)?.archived);
        }}
      />
      <IconButton ref={more.ref} small icon={mdiDotsVertical} label="More" onClick={() => setOpen(more, !more.open)} />
      {context === 'editor' && (
        <>
          <IconButton small icon={mdiUndo} label="Undo" disabled={!canUndo} onClick={onUndo} />
          <IconButton small icon={mdiRedo} label="Redo" disabled={!canRedo} onClick={onRedo} />
        </>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={async (e) => {
          const files = e.target.files;
          if (files?.length) await addImages(ensureId(), files);
          e.target.value = '';
        }}
      />

      <Popover anchor={rem.ref.current} open={rem.open} onClose={() => setOpen(rem, false)}>
        <ReminderPicker current={note?.reminder ?? null} onSet={(r) => A.setReminder([ensureId()], r)} onClose={() => setOpen(rem, false)} />
      </Popover>
      <Popover anchor={col.ref.current} open={col.open} onClose={() => setOpen(col, false)}>
        <ColorPicker color={color} bg={bg} onColor={(c) => A.setColor([ensureId()], c)} onBg={(b) => A.setBackground([ensureId()], b)} />
      </Popover>
      <Popover anchor={more.ref.current} open={more.open} onClose={() => setOpen(more, false)} className="menu">
        <MenuItem onClick={() => { setOpen(more, false); if (noteId) A.trash([noteId]); }} disabled={!noteId}>Delete note</MenuItem>
        <MenuItem onClick={() => { setOpen(more, false); setOpen(lbl, true); }}>{note?.labels.length ? 'Change labels' : 'Add label'}</MenuItem>
        <MenuItem onClick={() => { setOpen(more, false); A.addDrawing(ensureId()); }}>Add drawing</MenuItem>
        <MenuItem onClick={() => { setOpen(more, false); openDialog({ kind: 'audio', noteId: ensureId() }); }}>Add recording</MenuItem>
        <MenuItem onClick={() => { setOpen(more, false); if (noteId) A.copy([noteId]); }} disabled={!noteId}>Make a copy</MenuItem>
        <MenuItem onClick={() => { setOpen(more, false); A.toggleChecklist(ensureId()); }}>{note?.isList ? 'Hide checkboxes' : 'Show checkboxes'}</MenuItem>
        {note?.isList && (
          <>
            <MenuItem onClick={() => { setOpen(more, false); M.setAllChecked(db, getSnapshot(), note.id, false); }}>Uncheck all items</MenuItem>
            <MenuItem onClick={() => { setOpen(more, false); M.deleteCheckedItems(db, getSnapshot(), note.id); }}>Delete checked items</MenuItem>
          </>
        )}
        <MenuItem onClick={() => { setOpen(more, false); if (noteId) void A.copyToClipboard(noteId); }} disabled={!noteId}>Copy to clipboard</MenuItem>
        <MenuItem onClick={() => { setOpen(more, false); if (noteId) A.downloadNote(noteId); }} disabled={!noteId}>Download as Markdown</MenuItem>
      </Popover>
      {lbl.open && (
        <Popover anchor={more.ref.current} open onClose={() => setOpen(lbl, false)}>
          <LabelPicker noteIds={[ensureId()]} />
        </Popover>
      )}
    </div>
  );
}
