// Keeps the text caret visible while typing in the composer or an open note,
// including when the on-screen keyboard opens and shrinks the visible area.

const EDITABLE = 'textarea, input[type="text"], input:not([type]), [contenteditable="true"]';
const MARGIN = 16;

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null; // the page itself scrolls
}

function caretRect(el: HTMLElement): DOMRect | null {
  if (el.isContentEditable) {
    const sel = getSelection();
    if (sel?.rangeCount && el.contains(sel.focusNode)) {
      const range = sel.getRangeAt(0).cloneRange();
      range.collapse(false);
      const r = range.getClientRects()[0] ?? range.getBoundingClientRect();
      if (r && (r.height || r.top)) return r;
      // Empty line: the caret sits at the top of the block it is in, so use
      // just that block's first line (the block may be tall, e.g. min-height).
      const node = sel.focusNode;
      const block = (node instanceof HTMLElement ? node : node?.parentElement) ?? el;
      const b = block.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(block).lineHeight) || 24;
      return new DOMRect(b.left, b.top, b.width, Math.min(b.height, lh));
    }
  }
  const r = el.getBoundingClientRect();
  if (el.isContentEditable) {
    // No selection inside yet: the caret goes to the start.
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
    return new DOMRect(r.left, r.top, r.width, Math.min(r.height, lh));
  }
  if (el instanceof HTMLTextAreaElement && r.height > 80) {
    // Tall auto-sized textarea: estimate the caret's line from its position in the text.
    const lines = el.value.slice(0, el.selectionEnd ?? el.value.length).split('\n').length;
    const total = Math.max(1, el.value.split('\n').length);
    const y = r.top + (r.height * lines) / total;
    return new DOMRect(r.left, y - 24, r.width, 24);
  }
  return r;
}

export function revealCaret() {
  const el = document.activeElement as HTMLElement | null;
  if (!el || !el.matches(EDITABLE) || !el.closest('.composer, .editor-modal')) return;
  const rect = caretRect(el);
  if (!rect) return;
  const vv = window.visualViewport;
  const viewTop = vv ? vv.offsetTop : 0;
  const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const container = scrollParent(el);
  let top = viewTop, bottom = viewBottom;
  if (container) {
    const c = container.getBoundingClientRect();
    top = Math.max(top, c.top);
    bottom = Math.min(bottom, c.bottom);
    // The open note's sticky back/pin bar covers the top of its scroll area.
    const bar = container.querySelector<HTMLElement>('.editor-topbar');
    if (bar && getComputedStyle(bar).position === 'sticky') top += bar.offsetHeight;
  } else {
    const header = document.querySelector<HTMLElement>('.app-header');
    if (header) top = Math.max(top, header.getBoundingClientRect().bottom);
  }
  let delta = 0;
  // In the new-note box, keep its top (frame and title) in view too, as long
  // as the caret's line still fits above the keyboard.
  const frame = el.closest('.composer');
  if (frame && !container) {
    const up = Math.max(frame.getBoundingClientRect().top - (top + 8), -window.scrollY);
    if (up < -1 && rect.bottom - up <= bottom - MARGIN) {
      window.scrollBy({ top: up });
      return;
    }
  }
  // Scroll down only as far as keeps the caret's line below the top edge.
  if (rect.bottom > bottom - MARGIN) delta = Math.min(rect.bottom - (bottom - MARGIN), Math.max(0, rect.top - (top + MARGIN)));
  else if (rect.top < top + MARGIN) delta = rect.top - (top + MARGIN);
  if (Math.abs(delta) < 1) return;
  if (container) container.scrollBy({ top: delta });
  else window.scrollBy({ top: delta });
}

export function startCaretReveal() {
  let raf = 0;
  const schedule = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(revealCaret);
  };
  // The keyboard animates in, so check again once it has settled.
  const onFocus = () => {
    schedule();
    setTimeout(schedule, 350);
  };
  document.addEventListener('focusin', onFocus);
  document.addEventListener('input', schedule);
  document.addEventListener('selectionchange', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  return () => {
    cancelAnimationFrame(raf);
    document.removeEventListener('focusin', onFocus);
    document.removeEventListener('input', schedule);
    document.removeEventListener('selectionchange', schedule);
    window.visualViewport?.removeEventListener('resize', schedule);
  };
}
