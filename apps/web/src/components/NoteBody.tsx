import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { mdiClose, mdiDragVertical, mdiPlus, mdiChevronDown, mdiChevronRight, mdiAlarm, mdiRepeat, mdiDeleteOutline, mdiLinkVariant, mdiCheckboxBlankOutline, mdiCheckboxMarked, mdiFormatHeader1, mdiFormatHeader2, mdiFormatText, mdiFormatBold, mdiFormatItalic, mdiFormatUnderline, mdiFormatClear, mdiPencilOutline } from '@mdi/js';
import { AutoTextarea, Icon, IconButton, Popover, usePopover } from './ui';
import { ReminderPicker } from './pickers';
import { useMediaSrc } from '../lib/media';
import { db, getSnapshot, openDialog, settings, ui, useSettings, useSnapshot } from '../state/app';
import { pasteLines } from '../lib/pasteLines';
import { suggestItems } from '../lib/suggest';
import * as M from '../core/model';
import * as A from '../lib/actions';
import { sanitize, linkify, extractUrls } from '../lib/html';
import { fmtReminder } from '../lib/time';
import { addImages } from './NoteToolbar';
import { renderDrawing } from '../lib/drawing';
import { contributions, useContributions } from '../plugins/contributions';

// ------------------------------------------------------------------ rich text

export function RichText({ noteId, ensureId, html, placeholder, autoFocus, readOnly, editorRef }: {
  noteId: string | null;
  ensureId: () => string;
  html: string;
  placeholder: string;
  autoFocus?: boolean;
  readOnly?: boolean;
  editorRef?: React.MutableRefObject<HTMLDivElement | null>;
}) {
  const el = useRef<HTMLDivElement | null>(null);
  const last = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!el.current) return;
    if (html !== last.current) {
      // Synced and imported notes may hold anything: never put them in the page as they are.
      el.current.innerHTML = sanitize(html);
      last.current = html;
    }
  }, [html, noteId]);

  useEffect(() => {
    if (autoFocus && el.current) {
      el.current.focus();
      placeCaretAtEnd(el.current);
    }
  }, [autoFocus]);

  const save = () => {
    const node = el.current!;
    if (node.innerHTML === '<br>' || node.innerHTML === '<div><br></div>') node.innerHTML = '';
    const clean = sanitize(node.innerHTML);
    last.current = node.innerHTML;
    M.updateNote(db, ensureId(), { content: clean });
  };

  return (
    <div
      ref={(n) => {
        el.current = n;
        if (editorRef) editorRef.current = n;
      }}
      className="note-content rich"
      contentEditable={!readOnly}
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label="Note"
      data-placeholder={placeholder}
      onInput={save}
      onPaste={(e) => {
        const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
        if (files.length) {
          e.preventDefault();
          void addImages(ensureId(), files);
          return;
        }
        const plain = e.clipboardData.getData('text/plain');
        const text = contributions.paste({ html: e.clipboardData.getData('text/html'), text: plain }) ?? plain;
        if (text) {
          e.preventDefault();
          document.execCommand('insertText', false, text);
        }
      }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a');
        if (a && (e.ctrlKey || e.metaKey)) window.open(a.href, '_blank', 'noopener');
      }}
    />
  );
}

function placeCaretAtEnd(node: HTMLElement) {
  const r = document.createRange();
  r.selectNodeContents(node);
  r.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

export function FormatMenu({ anchor, open, onClose }: { anchor: HTMLElement | null; open: boolean; onClose: () => void }) {
  const cmd = (c: string, v?: string) => document.execCommand(c, false, v);
  const B = ({ icon, label, run }: { icon: string; label: string; run: () => void }) => (
    <IconButton small icon={icon} label={label} onMouseDown={(e) => e.preventDefault()} onClick={run} />
  );
  return (
    <Popover anchor={anchor} open={open} onClose={onClose} placement="top-start" className="format-menu">
      <B icon={mdiFormatHeader1} label="Heading 1" run={() => cmd('formatBlock', '<h1>')} />
      <B icon={mdiFormatHeader2} label="Heading 2" run={() => cmd('formatBlock', '<h2>')} />
      <B icon={mdiFormatText} label="Normal text" run={() => cmd('formatBlock', '<div>')} />
      <span className="sep" />
      <B icon={mdiFormatBold} label="Bold" run={() => cmd('bold')} />
      <B icon={mdiFormatItalic} label="Italic" run={() => cmd('italic')} />
      <B icon={mdiFormatUnderline} label="Underline" run={() => cmd('underline')} />
      <B icon={mdiFormatClear} label="Clear formatting" run={() => { cmd('removeFormat'); cmd('formatBlock', '<div>'); }} />
    </Popover>
  );
}

// ------------------------------------------------------------------ checklist

/** Width of one nesting level; also in styles.css. */
const INDENT_PX = 24;

interface Focus {
  id: string;
  caret: number | 'end';
}

export function Checklist({ noteId, ensureId, readOnly, autoFocus }: { noteId: string | null; ensureId: () => string; readOnly?: boolean; autoFocus?: boolean }) {
  const s = useSnapshot();
  const st = useSettings();
  const maxIndent = useContributions().maxIndent();
  const items = noteId ? M.itemsOf(s, noteId) : [];
  const refs = useRef(new Map<string, HTMLTextAreaElement>());
  const pendingFocus = useRef<Focus | null>(null);
  const newRef = useRef<HTMLInputElement>(null);
  const [showChecked, setShowChecked] = useState(true);
  const [drag, setDrag] = useState<{ id: string; ids: string[]; y0: number; x0: number; dy: number; dx: number; target: number; rects: DOMRect[] } | null>(null);

  const unchecked = st.moveCheckedToBottom ? items.filter((i) => !i.checked) : items;
  const checked = st.moveCheckedToBottom ? items.filter((i) => i.checked) : [];

  useLayoutEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    const ta = refs.current.get(f.id);
    if (ta) {
      ta.focus();
      const pos = f.caret === 'end' ? ta.value.length : f.caret;
      ta.setSelectionRange(pos, pos);
      pendingFocus.current = null;
    }
  });

  // Suggestions for the item being typed. Nothing is highlighted (-1) until an arrow
  // key is pressed, so Enter still adds a new item.
  const [typing, setTyping] = useState<{ id: string; active: number } | null>(null);
  const [typingEl, setTypingEl] = useState<HTMLElement | null>(null);
  const suggestions = typing && !readOnly ? suggestItems(items, typing.id) : [];
  useLayoutEffect(() => setTypingEl((typing && refs.current.get(typing.id)) || null)); // the row may be new in this render
  const pick = (text: string) => {
    if (!typing || !noteId) return;
    M.updateItem(db, typing.id, { text }, noteId);
    pendingFocus.current = { id: typing.id, caret: 'end' };
    setTyping(null);
  };

  useEffect(() => {
    if (autoFocus) newRef.current?.focus();
  }, [autoFocus]);

  const focusItem = (id: string, caret: number | 'end' = 'end') => {
    pendingFocus.current = { id, caret };
    const ta = refs.current.get(id);
    if (ta) {
      ta.focus();
      const pos = caret === 'end' ? ta.value.length : caret;
      ta.setSelectionRange(pos, pos);
      pendingFocus.current = null;
    }
  };

  const setChecked = (it: M.Item, value: boolean) => {
    db.batch(() => {
      M.updateItem(db, it.id, { checked: value }, it.note);
      // checking a parent checks its sub-items
      for (const x of M.subtreeOf(M.itemsOf(getSnapshot(), it.note), it.id).slice(1)) M.updateItem(db, x.id, { checked: value });
    });
  };

  const shift = (it: M.Item, dir: 1 | -1, list: M.Item[]) =>
    M.shiftIndent(db, M.itemsOf(getSnapshot(), it.note), it.id, dir, list[list.findIndex((x) => x.id === it.id) - 1], maxIndent);

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>, it: M.Item, list: M.Item[]) => {
    const ta = e.currentTarget;
    const idx = list.findIndex((x) => x.id === it.id);
    if (typing && suggestions.length) {
      const { active } = typing;
      if (e.key === 'ArrowDown' || (e.key === 'ArrowUp' && active >= 0)) {
        e.preventDefault();
        setTyping({ ...typing, active: Math.min(suggestions.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)) });
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && suggestions[active]) {
        e.preventDefault();
        pick(suggestions[active]);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const before = ta.value.slice(0, ta.selectionStart);
      const after = ta.value.slice(ta.selectionEnd);
      db.batch(() => {
        if (after) M.updateItem(db, it.id, { text: before });
        // Enter before an item's text puts a blank item above it, so the text keeps its level and sub-items.
        const indent = after && !before ? it.indent : M.newItemIndent(it, list[idx + 1]);
        const nid = M.addItem(db, getSnapshot(), it.note, after, { after: it.id, indent, checked: it.checked && !st.moveCheckedToBottom });
        pendingFocus.current = { id: nid, caret: 0 };
      });
    } else if (e.key === 'Backspace' && ta.selectionStart === 0 && ta.selectionEnd === 0) {
      if (it.indent > 0) {
        e.preventDefault();
        shift(it, -1, list);
        return;
      }
      const prev = list[idx - 1];
      if (!prev && it.text) return;
      e.preventDefault();
      db.batch(() => {
        if (prev) {
          const caret = prev.text.length;
          M.updateItem(db, prev.id, { text: prev.text + it.text });
          pendingFocus.current = { id: prev.id, caret };
        }
        M.deleteItem(db, it.id, it.note);
      });
      if (!prev) newRef.current?.focus();
    } else if (e.key === 'Delete' && ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length) {
      const next = list[idx + 1];
      if (!next) return;
      e.preventDefault();
      const caret = it.text.length;
      db.batch(() => {
        M.updateItem(db, it.id, { text: it.text + next.text });
        M.deleteItem(db, next.id, it.note);
      });
      focusItem(it.id, caret);
    } else if (e.key === 'ArrowUp' && ta.selectionStart === 0 && list[idx - 1]) {
      e.preventDefault();
      focusItem(list[idx - 1].id);
    } else if (e.key === 'ArrowDown' && ta.selectionEnd === ta.value.length) {
      e.preventDefault();
      if (list[idx + 1]) focusItem(list[idx + 1].id, 0);
      else newRef.current?.focus();
    } else if ((e.key === 'Tab' && !e.shiftKey) || ((e.ctrlKey || e.metaKey) && e.key === ']')) {
      if (idx === 0 && e.key === 'Tab') return;
      e.preventDefault();
      shift(it, 1, list);
    } else if ((e.key === 'Tab' && e.shiftKey) || ((e.ctrlKey || e.metaKey) && e.key === '[')) {
      e.preventDefault();
      shift(it, -1, list);
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>, it: M.Item, list: M.Item[]) => {
    const text = e.clipboardData.getData('text/plain');
    if (!text.includes('\n')) return;
    e.preventDefault();
    const lines = pasteLines(text);
    if (!lines.length) return;
    const ta = e.currentTarget;
    const head = ta.value.slice(0, ta.selectionStart);
    const tail = ta.value.slice(ta.selectionEnd);
    if (lines.length === 1) {
      M.updateItem(db, it.id, { text: head + lines[0] + tail }, it.note);
      pendingFocus.current = { id: it.id, caret: head.length + lines[0].length };
      return;
    }
    db.batch(() => {
      M.updateItem(db, it.id, { text: head + lines[0] }, it.note);
      let after = it.id;
      const indent = M.newItemIndent(it, list[list.findIndex((x) => x.id === it.id) + 1]);
      for (let i = 1; i < lines.length; i++) {
        after = M.addItem(db, getSnapshot(), it.note, lines[i] + (i === lines.length - 1 ? tail : ''), { after, indent });
      }
      pendingFocus.current = { id: after, caret: 'end' };
    });
  };

  // ---- drag to reorder / indent
  const startDrag = (e: React.PointerEvent, it: M.Item) => {
    if (readOnly) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const list = unchecked;
    const idx = list.findIndex((x) => x.id === it.id);
    const ids = M.subtreeOf(list, it.id).map((x) => x.id);
    // Row positions are measured once the nested items are hidden (below).
    setDrag({ id: it.id, ids, y0: e.clientY, x0: e.clientX, dy: 0, dx: 0, target: idx, rects: [] });
  };
  // While dragging, only the dragged item shows; its nested items are hidden
  // (they still move with it). Measure the rows after that layout change.
  useLayoutEffect(() => {
    if (!drag || drag.rects.length) return;
    const rowRect = (id: string) => refs.current.get(id)?.closest('.check-row')?.getBoundingClientRect() ?? new DOMRect();
    const head = rowRect(drag.id);
    const rects = unchecked.map((x) => (x.id !== drag.id && drag.ids.includes(x.id) ? new DOMRect(head.left, head.bottom, head.width, 0) : rowRect(x.id)));
    setDrag({ ...drag, rects });
  }, [drag, unchecked]);
  const moveDrag = (e: React.PointerEvent) => {
    if (!drag || !drag.rects.length) return;
    const y = e.clientY;
    let target = drag.rects.findIndex((r) => y < r.top + r.height / 2);
    if (target < 0) target = drag.rects.length;
    setDrag({ ...drag, dy: e.clientY - drag.y0, dx: e.clientX - drag.x0, target });
  };
  const endDrag = () => {
    if (!drag) return;
    const list = unchecked;
    const block = list.filter((x) => drag.ids.includes(x.id));
    const rest = list.filter((x) => !drag.ids.includes(x.id));
    const origIdx = list.findIndex((x) => x.id === drag.id);
    let insertAt = drag.target;
    // translate target index (in full list) to index within `rest`
    insertAt -= list.slice(0, drag.target).filter((x) => drag.ids.includes(x.id)).length;
    const before = rest[insertAt - 1];
    const after = rest[insertAt];
    const moved = insertAt !== origIdx || Math.abs(drag.dx) > 24;
    if (moved) {
      db.batch(() => {
        const lo = before?.order ?? (after ? after.order - block.length - 1 : 0);
        const hi = after?.order ?? lo + block.length + 1;
        block.forEach((b, i) => M.updateItem(db, b.id, { order: lo + ((hi - lo) * (i + 1)) / (block.length + 1) }));
        const head = block[0];
        const steps = Math.abs(drag.dx) > INDENT_PX ? Math.trunc(drag.dx / INDENT_PX) : 0;
        const wanted = steps > 0 ? Math.max(head.indent, Math.min(head.indent + steps, maxIndent)) : head.indent + steps;
        const indent = before ? Math.max(0, Math.min(wanted, before.indent + 1)) : 0;
        M.setIndent(db, M.itemsOf(getSnapshot(), head.note), head.id, indent, maxIndent);
        M.touchNote(db, head.note);
      });
    }
    setDrag(null);
  };

  const row = (it: M.Item, list: M.Item[], i: number) => {
    const dragging = drag?.id === it.id;
    if (drag && !dragging && drag.ids.includes(it.id)) return null; // nested under the dragged item
    const reach = 16 + INDENT_PX * maxIndent; // how far a dragged row follows the pointer sideways
    const showLine = drag && !dragging && list === unchecked && drag.target === i;
    return (
      <div
        key={it.id}
        className={`check-row ${it.checked ? 'checked' : ''} ${dragging ? 'dragging' : ''} ${showLine ? 'drop-before' : ''}`}
        style={{
          ...(it.indent ? { '--depth': it.indent } : {}),
          ...(dragging ? { transform: `translate(${Math.max(-reach, Math.min(reach, drag!.dx))}px, ${drag!.dy}px)` } : {}),
        } as React.CSSProperties}
      >
        {!readOnly && (!it.checked || !st.moveCheckedToBottom) ? (
          <span className="drag-handle" onPointerDown={(e) => startDrag(e, it)} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={() => setDrag(null)} title="Drag to reorder">
            <Icon path={mdiDragVertical} size={28} />
          </span>
        ) : (
          <span className="drag-handle placeholder" />
        )}
        <button type="button" className="check-box" role="checkbox" aria-checked={it.checked} disabled={readOnly} onClick={() => setChecked(it, !it.checked)}>
          <Icon path={it.checked ? mdiCheckboxMarked : mdiCheckboxBlankOutline} size={20} />
        </button>
        <AutoTextarea
          ref={(el) => {
            if (el) refs.current.set(it.id, el);
            else refs.current.delete(it.id);
          }}
          className="check-text"
          value={it.text}
          readOnly={readOnly}
          aria-label="List item"
          onChange={(e) => {
            M.updateItem(db, it.id, { text: e.target.value.replace(/\n/g, ' ') }, it.note);
            setTyping(e.target.selectionEnd === e.target.value.length ? { id: it.id, active: -1 } : null);
          }}
          onBlur={() => setTyping((t) => (t?.id === it.id ? null : t))}
          onKeyDown={(e) => onKey(e, it, list)}
          onPaste={(e) => onPaste(e, it, list)}
        />
        {!readOnly && (
          <IconButton small className="item-delete" icon={mdiClose} label="Delete" tabIndex={-1} onPointerDown={(e) => e.preventDefault()} onClick={() => M.deleteItem(db, it.id, it.note)} />
        )}
      </div>
    );
  };

  const newRow = !readOnly && (
    <div className="check-row new-item">
      <span className="drag-handle placeholder" />
      <Icon path={mdiPlus} size={20} className="plus" />
      <input
        ref={newRef}
        className="check-text"
        placeholder="List item"
        aria-label="New list item"
        value=""
        onChange={(e) => {
          const v = e.target.value;
          if (!v) return;
          const id = ensureId();
          const last = unchecked[unchecked.length - 1];
          const nid = M.addItem(db, getSnapshot(), id, v, !settings.get().addToBottom ? { top: true } : last?.indent ? { after: last.id, indent: last.indent } : {});
          pendingFocus.current = { id: nid, caret: 'end' };
          setTyping({ id: nid, active: -1 });
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' && unchecked.length) {
            e.preventDefault();
            focusItem(unchecked[unchecked.length - 1].id);
          }
        }}
      />
    </div>
  );

  return (
    <div className="checklist">
      {!st.addToBottom && newRow}
      {unchecked.map((it, i) => row(it, unchecked, i))}
      {drag && drag.target === unchecked.length && <div className="drop-line" />}
      {st.addToBottom && newRow}
      <Popover anchor={typingEl} open={!!typingEl && suggestions.length > 0} onClose={() => setTyping(null)} className="menu suggestions">
        <div role="listbox" aria-label="Suggestions">
          {suggestions.map((text, i) => (
            // preventDefault keeps the focus, and the on-screen keyboard, on the item
            <button key={text} type="button" role="option" aria-selected={i === typing?.active} tabIndex={-1} className={`menu-item ${i === typing?.active ? 'active' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(text)}>
              <span>{text}</span>
            </button>
          ))}
        </div>
      </Popover>
      {checked.length > 0 && (
        <>
          <button type="button" className="checked-toggle" onClick={() => setShowChecked((v) => !v)}>
            <Icon path={showChecked ? mdiChevronDown : mdiChevronRight} size={20} />
            {checked.length} checked item{checked.length === 1 ? '' : 's'}
          </button>
          {showChecked && checked.map((it, i) => row(it, checked, i))}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ attachments

export const Attachments = memo(function Attachments({ noteId, atts, editable, compact }: { noteId: string; atts: M.Att[]; editable?: boolean; compact?: boolean }) {
  const visual = atts.filter((a) => a.type !== 'audio');
  if (!visual.length) return null;
  const shown = compact ? visual.slice(0, 6) : visual;
  const rows: M.Att[][] = [];
  for (let i = 0; i < shown.length; i += 3) rows.push(shown.slice(i, i + 3));
  return (
    <div className="att-grid">
      {rows.map((r, ri) => (
        <div className="att-row" key={ri}>
          {r.map((a) => (
            <AttImage key={a.id} noteId={noteId} att={a} editable={editable} />
          ))}
        </div>
      ))}
    </div>
  );
});

function AttImage({ noteId, att, editable }: { noteId: string; att: M.Att; editable?: boolean }) {
  const media = useMediaSrc(att);
  const src = att.type === 'drawing' ? renderDrawing(att.data, att.w, att.h) : media;
  const ratio = att.w && att.h ? att.w / att.h : 1.5;
  return (
    <div className="att" style={{ flex: `${ratio} 1 0`, aspectRatio: String(ratio) }}>
      {src ? <img
        src={src}
        alt={att.type === 'drawing' ? 'Drawing' : 'Image'}
        draggable={false}
        onClick={(e) => {
          if (!editable) return;
          e.stopPropagation();
          if (att.type === 'drawing') openDialog({ kind: 'drawing', noteId, attId: att.id });
          else openDialog({ kind: 'lightbox', noteId, attId: att.id });
        }}
      /> : <div className="att-pending" role="img" aria-label="Image syncing from another device" />}
      {editable && (
        <div className="att-actions">
          {att.type === 'drawing' && <IconButton small icon={mdiPencilOutline} label="Edit drawing" onClick={(e) => { e.stopPropagation(); openDialog({ kind: 'drawing', noteId, attId: att.id }); }} />}
          <IconButton small icon={mdiDeleteOutline} label="Delete" onClick={(e) => { e.stopPropagation(); M.deleteAttachment(db, att.id, noteId); }} />
        </div>
      )}
    </div>
  );
}

export function AudioList({ noteId, atts, editable }: { noteId: string; atts: M.Att[]; editable?: boolean }) {
  const audio = atts.filter((a) => a.type === 'audio');
  if (!audio.length) return null;
  return (
    <div className="audio-list" onClick={(e) => e.stopPropagation()}>
      {audio.map((a) => (
        <div className="audio-item" key={a.id}>
          <AudioPlayer att={a} />
          {editable && <IconButton small icon={mdiDeleteOutline} label="Delete recording" onClick={() => M.deleteAttachment(db, a.id, noteId)} />}
        </div>
      ))}
    </div>
  );
}

function AudioPlayer({ att }: { att: M.Att }) {
  const src = useMediaSrc(att);
  return src ? <audio controls src={src} preload="none" /> : <span className="muted small">Recording syncing from another device…</span>;
}

// ------------------------------------------------------------------ chips

export function Chips({ note, editable }: { note: M.Note; editable?: boolean }) {
  const s = useSnapshot();
  const rem = usePopover();
  const labels = note.labels.map((l) => s.labelById.get(l)).filter((l): l is M.Label => !!l);
  if (!labels.length && !note.reminder) return null;
  const past = note.reminder && note.reminder.repeat === 'none' && note.reminder.at < Date.now();
  return (
    <div className="chips" onClick={(e) => e.stopPropagation()}>
      {note.reminder && (
        <span className={`chip ${past ? 'past' : ''}`}>
          <button ref={rem.ref} type="button" className="chip-main" onClick={() => !note.trashed && rem.toggle()} title={note.reminder.repeat !== 'none' ? `Repeats: ${M.describeRepeat(note.reminder)}` : undefined}>
            <Icon path={note.reminder.repeat !== 'none' ? mdiRepeat : mdiAlarm} size={16} />
            {fmtReminder(note.reminder)}
          </button>
          {!note.trashed && <button type="button" className="chip-x" aria-label="Remove reminder" onClick={() => A.setReminder([note.id], null)}><Icon path={mdiClose} size={14} /></button>}
          <Popover anchor={rem.ref.current} open={rem.open} onClose={rem.close}>
            <ReminderPicker current={note.reminder} onSet={(r) => A.setReminder([note.id], r)} onClose={rem.close} />
          </Popover>
        </span>
      )}
      {labels.map((l) => (
        <span className="chip" key={l.id}>
          <button type="button" className="chip-main" onClick={() => ui.set({ view: 'label', labelId: l.id, openNote: null })}>
            {l.name}
          </button>
          {editable && !note.trashed && (
            <button type="button" className="chip-x" aria-label={`Remove label ${l.name}`} onClick={() => M.setNoteLabel(db, note.id, l.id, false)}>
              <Icon path={mdiClose} size={14} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

export function LinkPreviews({ note, items }: { note: M.Note; items: M.Item[] }) {
  const st = useSettings();
  if (!st.linkPreviews) return null;
  const urls = extractUrls([note.title, note.content.replace(/<[^>]+>/g, ' '), ...items.map((i) => i.text)].join(' ')).slice(0, 3);
  if (!urls.length) return null;
  return (
    <div className="link-previews" onClick={(e) => e.stopPropagation()}>
      {urls.map((u) => {
        let host = u;
        try {
          host = new URL(u).hostname.replace(/^www\./, '');
        } catch {
          /* ignore */
        }
        return (
          <a key={u} className="link-preview" href={u} target="_blank" rel="noopener noreferrer">
            <span className="lp-icon"><LinkIcon url={u} /></span>
            <span className="lp-text">
              <span className="lp-host">{host}</span>
              <span className="lp-url">{u}</span>
            </span>
          </a>
        );
      })}
    </div>
  );
}

/** Read-only rich content for cards, with clickable links. */
export function ContentPreview({ html }: { html: string }) {
  return <div className="note-content preview" dangerouslySetInnerHTML={{ __html: linkify(sanitize(html)) }} />;
}

// The site's own favicon when it has one, the generic link icon otherwise.
// Sites whose favicon failed to load are remembered so they aren't retried.
const failedFavicons = new Set<string>();
function LinkIcon({ url }: { url: string }) {
  let src = '';
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') src = `${u.origin}/favicon.ico`;
  } catch {
    /* not a URL */
  }
  const [failed, setFailed] = useState(() => !src || failedFavicons.has(src));
  if (failed) return <Icon path={mdiLinkVariant} size={20} />;
  return (
    <img
      className="lp-favicon"
      src={src}
      alt=""
      width={20}
      height={20}
      loading="lazy"
      referrerPolicy="no-referrer"
      onLoad={(e) => {
        // Some servers answer with an empty or 1x1 image instead of a 404.
        if (e.currentTarget.naturalWidth < 2) {
          failedFavicons.add(src);
          setFailed(true);
        }
      }}
      onError={() => {
        failedFavicons.add(src);
        setFailed(true);
      }}
    />
  );
}
