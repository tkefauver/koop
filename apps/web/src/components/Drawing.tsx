import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mdiArrowLeft, mdiUndo, mdiRedo, mdiPen, mdiMarker, mdiFormatColorHighlight, mdiEraser, mdiDeleteSweepOutline, mdiDownload } from '@mdi/js';
import { IconButton } from './ui';
import { closeDialog, db, getSnapshot, ui } from '../state/app';
import * as M from '../core/model';
import { drawStrokes, parseStrokes } from '../lib/drawing';
import { newNoteDefaults } from './Composer';

type Tool = M.Stroke['tool'] | 'eraser';
const PALETTE = ['#000000', '#e53935', '#fb8c00', '#fdd835', '#43a047', '#00acc1', '#1e88e5', '#8e24aa', '#d81b60', '#6d4c41', '#9e9e9e', '#ffffff'];
const SIZES = [2, 4, 8, 14];

export function DrawingDialog({ noteId, attId }: { noteId: string | null; attId?: string }) {
  const existing = attId ? getSnapshot().atts.get(noteId ?? '')?.find((a) => a.id === attId) : undefined;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [strokes, setStrokes] = useState<M.Stroke[]>(() => (existing ? parseStrokes(existing.data) : []));
  const [redo, setRedo] = useState<M.Stroke[][]>([]);
  const [undoStack, setUndoStack] = useState<M.Stroke[][]>([]);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState('#000000');
  const [size, setSize] = useState(4);
  const [dims, setDims] = useState<{ w: number; h: number; scale: number } | null>(null);
  const current = useRef<M.Stroke | null>(null);
  const logical = useRef<{ w: number; h: number }>({ w: existing?.w || 0, h: existing?.h || 0 });

  // Logical drawing size is fixed at creation; the canvas scales it to fit the screen.
  useLayoutEffect(() => {
    const fit = () => {
      const el = wrap.current;
      if (!el) return;
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      if (!logical.current.w) logical.current = { w: Math.round(cw), h: Math.round(ch) };
      const scale = Math.min(cw / logical.current.w, ch / logical.current.h);
      setDims({ w: logical.current.w * scale, h: logical.current.h * scale, scale });
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const redraw = () => {
    const c = canvas.current;
    if (!c || !dims) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(dims.w * dpr);
    c.height = Math.round(dims.h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, dims.w, dims.h);
    drawStrokes(ctx, current.current ? [...strokes, current.current] : strokes, dims.scale);
  };
  useEffect(redraw);

  const pt = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / dims!.scale, (e.clientY - r.top) / dims!.scale];
  };

  const commit = (next: M.Stroke[]) => {
    setUndoStack((u) => [...u, strokes]);
    setRedo([]);
    setStrokes(next);
  };

  const eraseAt = (x: number, y: number) => {
    const r = 10 / (dims?.scale ?? 1);
    const keep = strokes.filter((s) => {
      for (let i = 0; i < s.points.length; i += 2) if (Math.hypot(s.points[i] - x, s.points[i + 1] - y) < r + s.size) return false;
      return true;
    });
    if (keep.length !== strokes.length) commit(keep);
  };

  const down = (e: React.PointerEvent) => {
    if (!dims) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const [x, y] = pt(e);
    if (tool === 'eraser') {
      eraseAt(x, y);
      return;
    }
    current.current = { tool, color, size, points: [round(x), round(y)] };
    redraw();
  };
  const move = (e: React.PointerEvent) => {
    if (!dims || !(e.buttons & 1)) return;
    const [x, y] = pt(e);
    if (tool === 'eraser') {
      eraseAt(x, y);
      return;
    }
    const s = current.current;
    if (!s) return;
    const lx = s.points[s.points.length - 2];
    const ly = s.points[s.points.length - 1];
    if (Math.hypot(x - lx, y - ly) < 1.5) return;
    s.points.push(round(x), round(y));
    redraw();
  };
  const up = () => {
    const s = current.current;
    current.current = null;
    if (s) commit([...strokes, s]);
  };

  const save = () => {
    const data = JSON.stringify(strokes);
    const { w, h } = logical.current;
    if (existing && noteId) {
      if (!strokes.length) M.deleteAttachment(db, existing.id, noteId);
      else if (data !== existing.data) M.updateAttachment(db, existing.id, noteId, { data, w, h });
    } else if (strokes.length) {
      let id = noteId;
      if (!id) {
        id = M.createNote(db, newNoteDefaults());
        M.addAttachment(db, id, 'drawing', data, w, h);
        closeDialog();
        ui.set({ openNote: id });
        return;
      }
      M.addAttachment(db, id, 'drawing', data, w, h);
    }
    closeDialog();
  };

  const exportPng = () => {
    const a = document.createElement('a');
    a.href = canvas.current!.toDataURL('image/png');
    a.download = 'drawing.png';
    a.click();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        save();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  const doUndo = () => {
    const prev = undoStack[undoStack.length - 1];
    if (!prev) return;
    setUndoStack((u) => u.slice(0, -1));
    setRedo((r) => [...r, strokes]);
    setStrokes(prev);
  };
  const doRedo = () => {
    const next = redo[redo.length - 1];
    if (!next) return;
    setRedo((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, strokes]);
    setStrokes(next);
  };

  const tools: { id: Tool; icon: string; label: string }[] = [
    { id: 'pen', icon: mdiPen, label: 'Pen' },
    { id: 'marker', icon: mdiMarker, label: 'Marker' },
    { id: 'highlighter', icon: mdiFormatColorHighlight, label: 'Highlighter' },
    { id: 'eraser', icon: mdiEraser, label: 'Eraser' },
  ];

  return createPortal(
    <div className="drawing-screen modal-backdrop" role="dialog" aria-label="Drawing">
      <div className="drawing-bar">
        <IconButton icon={mdiArrowLeft} label="Save and close" onClick={save} />
        <span className="grow">Drawing</span>
        <IconButton icon={mdiUndo} label="Undo" disabled={!undoStack.length} onClick={doUndo} />
        <IconButton icon={mdiRedo} label="Redo" disabled={!redo.length} onClick={doRedo} />
        <IconButton icon={mdiDownload} label="Export image" onClick={exportPng} />
        <IconButton icon={mdiDeleteSweepOutline} label="Clear canvas" onClick={() => strokes.length && commit([])} />
      </div>
      <div className="drawing-wrap" ref={wrap}>
        {dims && (
          <canvas
            ref={canvas}
            style={{ width: dims.w, height: dims.h, cursor: tool === 'eraser' ? 'cell' : 'crosshair' }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          />
        )}
      </div>
      <div className="drawing-tools">
        {tools.map((t) => (
          <IconButton key={t.id} icon={t.icon} label={t.label} active={tool === t.id} onClick={() => setTool(t.id)} />
        ))}
        <span className="sep" />
        {SIZES.map((s) => (
          <button key={s} type="button" className={`size-dot ${size === s ? 'active' : ''}`} aria-label={`Size ${s}`} onClick={() => setSize(s)}>
            <span style={{ width: s + 4, height: s + 4 }} />
          </button>
        ))}
        <span className="sep" />
        {PALETTE.map((c) => (
          <button key={c} type="button" className={`color-dot ${color === c ? 'active' : ''}`} style={{ background: c }} aria-label={`Color ${c}`} onClick={() => { setColor(c); if (tool === 'eraser') setTool('pen'); }} />
        ))}
      </div>
    </div>,
    document.body,
  );
}

const round = (n: number) => Math.round(n * 10) / 10;
