// Masonry grid of note cards with pointer-based drag & drop reordering
// (mouse drag). On touch, holding a note selects it, and moving while holding drags it.
import { useLayoutEffect, useMemo, useRef, useState, useEffect } from 'react';
import { NoteCard } from './NoteCard';
import { db, ui, useSettings, useSnapshot, useUI } from '../state/app';
import * as M from '../core/model';
import { useDark } from '../lib/theme';

const CARD_W = 240;
const GAP = 16;

interface DragState {
  id: string;
  offX: number;
  offY: number;
  x: number;
  y: number;
  over: number;
}

export function NoteGrid({ notes, sortable, label }: { notes: M.Note[]; sortable: boolean; label?: string }) {
  const s = useSnapshot();
  const st = useSettings();
  const dark = useDark();
  const selected = useUI((u) => u.selected);
  const focused = useUI((u) => u.focused);
  const openNote = useUI((u) => u.openNote);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [drag, setDrag] = useState<DragState | null>(null);
  const pending = useRef<{ id: string; x0: number; y0: number; timer: ReturnType<typeof setTimeout> | null; touch: boolean; el: HTMLElement; pointerId: number; held?: boolean; added?: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [holding, setHolding] = useState(false); // a touch hold selected a note and the finger is still down

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Card heights. One ResizeObserver reports size changes (edits, images loading);
  // only cards that have never been measured are read synchronously after a render,
  // so typing in one note doesn't force a layout of every card on the page.
  const heightsRef = useRef(heights);
  heightsRef.current = heights;
  const ro = useRef<ResizeObserver | null>(null);
  const observed = useRef(new Set<Element>());
  useLayoutEffect(() => {
    const pendingH: Record<string, number> = {};
    let flush = 0;
    ro.current = new ResizeObserver((entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        const id = el.dataset.id;
        if (!id) continue;
        const h = Math.round(e.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight);
        if (heightsRef.current[id] !== h) pendingH[id] = h;
      }
      if (!flush && Object.keys(pendingH).length) {
        flush = requestAnimationFrame(() => {
          flush = 0;
          const add = { ...pendingH };
          for (const k of Object.keys(pendingH)) delete pendingH[k];
          setHeights((cur) => ({ ...cur, ...add }));
        });
      }
    });
    return () => { ro.current?.disconnect(); observed.current.clear(); if (flush) cancelAnimationFrame(flush); };
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !ro.current) return;
    let next: Record<string, number> | null = null;
    const seen = new Set<Element>();
    el.querySelectorAll<HTMLElement>(':scope > .grid-item').forEach((n) => {
      seen.add(n);
      if (!observed.current.has(n)) { ro.current!.observe(n); observed.current.add(n); }
      const id = n.dataset.id!;
      if (heightsRef.current[id] === undefined) (next ??= { ...heightsRef.current })[id] = n.offsetHeight;
    });
    for (const n of observed.current) if (!seen.has(n)) { ro.current.unobserve(n); observed.current.delete(n); }
    if (next) setHeights(next);
  });

  const list = st.view === 'list';
  const narrow = width < CARD_W * 2 + GAP;
  const cols = list ? 1 : narrow ? (width >= 300 ? 2 : 1) : Math.max(1, Math.floor((width + GAP) / (CARD_W + GAP)));
  const gap = narrow && !list ? 8 : GAP;
  const colW = list ? Math.min(600, width) : narrow ? (width - gap * (cols - 1)) / cols : CARD_W;
  const totalW = cols * colW + (cols - 1) * gap;
  const left0 = Math.max(0, (width - totalW) / 2);

  const order = useMemo(() => {
    if (!drag) return notes;
    const without = notes.filter((n) => n.id !== drag.id);
    const dragged = notes.find((n) => n.id === drag.id)!;
    without.splice(drag.over, 0, dragged);
    return without;
  }, [notes, drag]);

  const layout = useMemo(() => {
    const colH = new Array(cols).fill(0);
    const pos = new Map<string, { x: number; y: number }>();
    for (const n of order) {
      let c = 0;
      for (let i = 1; i < cols; i++) if (colH[i] < colH[c] - 1) c = i;
      pos.set(n.id, { x: left0 + c * (colW + gap), y: colH[c] });
      colH[c] += (heights[n.id] ?? 120) + gap;
    }
    return { pos, height: Math.max(0, ...colH) - gap };
  }, [order, cols, colW, gap, left0, heights]);

  // While holding or dragging on touch screens, stop the page from scrolling.
  const dragging = !!drag || holding;
  useEffect(() => {
    if (!dragging) return;
    const h = (e: TouchEvent) => e.preventDefault();
    document.addEventListener('touchmove', h, { passive: false });
    return () => document.removeEventListener('touchmove', h);
  }, [dragging]);

  // ---- drag and drop
  const beginDrag = (id: string, clientX: number, clientY: number, el: HTMLElement, pointerId: number) => {
    const r = el.getBoundingClientRect();
    const idx = notes.findIndex((n) => n.id === id);
    try {
      el.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }
    setDrag({ id, offX: clientX - r.left, offY: clientY - r.top, x: clientX, y: clientY, over: idx });
  };

  const hold = (p: NonNullable<typeof pending.current>) => {
    p.held = true;
    p.added = !ui.get().selected.includes(p.id);
    if (p.added) ui.set((u) => ({ selected: [...u.selected, p.id] }));
    setHolding(true);
    navigator.vibrate?.(15);
  };

  const onPointerDown = (e: React.PointerEvent, id: string) => {
    suppressClick.current = false;
    const touch = e.pointerType !== 'mouse';
    if ((!sortable && !touch) || e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (t.closest('button, a, input, textarea, audio, .card-toolbar')) return;
    const el = e.currentTarget as HTMLElement;
    const p: NonNullable<typeof pending.current> = { id, x0: e.clientX, y0: e.clientY, timer: null, touch, el, pointerId: e.pointerId };
    if (touch) p.timer = setTimeout(() => { if (pending.current === p) hold(p); }, 450);
    pending.current = p;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = pending.current;
    if (!drag && p) {
      const dist = Math.hypot(e.clientX - p.x0, e.clientY - p.y0);
      if (p.held) {
        if (dist <= 8 || !sortable) return;
        // Moving means reordering, not selecting.
        if (p.added) ui.set((u) => ({ selected: u.selected.filter((x) => x !== p.id) }));
        beginDrag(p.id, p.x0, p.y0, p.el, p.pointerId);
      } else if (p.touch && dist > 8) {
        if (p.timer) clearTimeout(p.timer);
        pending.current = null;
      } else if (!p.touch && dist > 6) {
        beginDrag(p.id, e.clientX, e.clientY, p.el, e.pointerId);
      }
      return;
    }
    if (!drag || !box.current) return;
    e.preventDefault();
    const r = box.current.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    let over = drag.over;
    for (const [i, n] of order.entries()) {
      if (n.id === drag.id) continue;
      const pos = layout.pos.get(n.id)!;
      const h = heights[n.id] ?? 120;
      if (px >= pos.x && px <= pos.x + colW && py >= pos.y && py <= pos.y + h) {
        over = i;
        break;
      }
    }
    setDrag({ ...drag, x: e.clientX, y: e.clientY, over });
  };

  const onPointerUp = () => {
    const p = pending.current;
    if (p?.timer) clearTimeout(p.timer);
    pending.current = null;
    setHolding(false);
    if (p?.held) {
      // The tap that ends a hold mustn't also toggle or open the note. Cleared by the next touch.
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 400);
    }
    if (!drag) return;
    const idx = order.findIndex((n) => n.id === drag.id);
    const origIdx = notes.findIndex((n) => n.id === drag.id);
    if (idx !== origIdx) M.moveNote(db, drag.id, order[idx - 1], order[idx + 1]);
    if (!p?.held) {
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
    }
    setDrag(null);
  };

  const boxRect = box.current?.getBoundingClientRect();

  return (
    <section className="note-section" aria-label={label}>
      {label && <h2 className="section-label" style={{ paddingLeft: left0 + 8 }}>{label}</h2>}
      <div
        ref={box}
        className={`grid ${list ? 'list' : ''} ${drag ? 'dragging' : ''}`}
        style={{ height: layout.height > 0 ? layout.height : undefined }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={(e) => {
          if (pending.current?.touch || drag) e.preventDefault();
        }}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            e.stopPropagation();
            e.preventDefault();
          }
        }}
      >
        {notes.map((n) => {
          const pos = layout.pos.get(n.id) ?? { x: 0, y: 0 };
          const isDrag = drag?.id === n.id;
          const style: React.CSSProperties = isDrag && boxRect
            ? { width: colW, transform: `translate(${drag.x - drag.offX - boxRect.left}px, ${drag.y - drag.offY - boxRect.top}px)`, zIndex: 50, transition: 'none' }
            : { width: colW, transform: `translate(${pos.x}px, ${pos.y}px)`, visibility: heights[n.id] === undefined && width === 0 ? 'hidden' : undefined };
          return (
            <div key={n.id} data-id={n.id} className={`grid-item ${isDrag ? 'is-dragging' : ''}`} style={style} onPointerDown={(e) => onPointerDown(e, n.id)}>
              <NoteCard
                note={n}
                items={M.itemsOf(s, n.id)}
                atts={M.attsOf(s, n.id)}
                selected={selected.includes(n.id)}
                selecting={selected.length > 0}
                focused={focused === n.id}
                dark={dark}
                moveChecked={st.moveCheckedToBottom}
                hidden={openNote === n.id}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
