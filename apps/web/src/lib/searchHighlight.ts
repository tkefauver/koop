// Search highlighting. Marks every match of the search text on note cards and in an
// open note using the CSS Custom Highlight API (no DOM changes, so editable text is
// safe), scrolls each card's clipped preview to its first match, and scrolls an
// opened note to its first match once. Text inside textareas and inputs (checklist
// items, titles in the editor) can't be painted, so their rows get a class instead.
import { useEffect } from 'react';
import { useContributions } from '../plugins/contributions';

const NAME = 'koop-search';
const NAME_NOTE = 'koop-search-note';
const FIELDS = '.editor-modal textarea, .editor-modal input[type="text"], .editor-modal .title-input';

type HighlightCtor = new (...ranges: AbstractRange[]) => unknown;
const supported = () => typeof CSS !== 'undefined' && 'highlights' in CSS && typeof (window as unknown as { Highlight?: HighlightCtor }).Highlight === 'function';

function textRanges(root: Element, words: string[]): StaticRange[] {
  const out: StaticRange[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('.card-toolbar, .chips, button, .link-previews, .editor-topbar, .note-toolbar, .form-toolbar') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const hay = n.data.toLowerCase();
    for (const q of words) {
      for (let i = hay.indexOf(q); i >= 0; i = hay.indexOf(q, i + q.length)) {
        // StaticRange: the browser doesn't have to keep it updated on every DOM change.
        out.push(new StaticRange({ startContainer: n, startOffset: i, endContainer: n, endOffset: i + q.length }));
      }
    }
  }
  return out;
}

const rectOf = (r: StaticRange) => {
  const live = document.createRange();
  live.setStart(r.startContainer, r.startOffset);
  live.setEnd(r.endContainer, r.endOffset);
  return live.getBoundingClientRect();
};

/** Scrolls `box` so `top` (a viewport y) sits a little below its top edge. */
function scrollBoxTo(box: Element, top: number, pad = 24, force = false) {
  const b = box.getBoundingClientRect();
  if (force || top < b.top + pad || top > b.bottom - pad) box.scrollTop += top - b.top - pad;
}

export function useSearchHighlight(active: boolean, text: string) {
  const parsed = useContributions().parseSearch(active ? text.trim() : '');
  useEffect(() => {
    const q = active ? text.trim().toLowerCase() : '';
    const words = parsed ? parsed.highlight : q.split(/\s+/).filter(Boolean);
    const H = (window as unknown as { Highlight?: HighlightCtor }).Highlight;
    const registry = supported() ? (CSS as unknown as { highlights: Map<string, unknown> }).highlights : null;
    const clear = () => {
      registry?.delete(NAME);
      registry?.delete(NAME_NOTE);
      document.querySelectorAll('.search-hit').forEach((el) => el.classList.remove('search-hit'));
    };
    if (!words.length) { clear(); return; }

    let scrolledNote: Element | null = null;
    let frame = 0;
    // Each card's matches are cached and rescanned only when that card changes, so
    // typing in a note rescans just the open note and its own card.
    const perCard = new Map<Element, StaticRange[]>();
    let allDirty = true;
    const dirty = new Set<Element>();
    const scanCard = (root: Element) => {
      const found = textRanges(root, words);
      perCard.set(root, found);
      // Card text previews are clipped: bring the first match into view.
      const preview = root.querySelector('.note-content.preview');
      const first = found.find((r) => preview?.contains(r.startContainer));
      if (preview && first) {
        const before = found.some((r) => !preview.contains(r.startContainer) && (r.startContainer.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING));
        if (!before) scrollBoxTo(preview, rectOf(first).top);
      }
    };
    let editorWasOpen = false;
    const run = () => {
      frame = 0;
      // While a note is open the cards behind it are covered: leave their highlights
      // alone and refresh them once the note closes.
      const editorOpen = !!document.querySelector('.editor-modal .note-form');
      if (editorWasOpen !== editorOpen) allDirty = true;
      editorWasOpen = editorOpen;
      const cardsChanged = !editorOpen && (allDirty || dirty.size > 0);
      if (editorOpen) {
        /* keep card highlights as they are */
      } else if (allDirty) {
        allDirty = false;
        dirty.clear();
        perCard.clear();
        document.querySelectorAll('.note-card').forEach(scanCard);
      } else {
        for (const c of dirty) if (c.isConnected) scanCard(c); else perCard.delete(c);
        dirty.clear();
      }
      const ranges: StaticRange[] = [];
      document.querySelectorAll('.editor-modal .note-form').forEach((root) => {
        const found = textRanges(root, words);
        ranges.push(...found);
      });
      // Fields can't be painted: tint the row that holds a match.
      document.querySelectorAll('.search-hit').forEach((el) => el.classList.remove('search-hit'));
      const hitFields: Element[] = [];
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(FIELDS).forEach((f) => {
        if (words.some((w) => f.value.toLowerCase().includes(w))) {
          const row = f.closest('.check-row') ?? f;
          row.classList.add('search-hit');
          hitFields.push(row);
        }
      });
      if (registry && H) {
        // Card highlights make every repaint of the grid costly, so they're dropped
        // while a note is open on top (the cards are covered then anyway).
        if (editorOpen) registry.delete(NAME);
        else if (cardsChanged || !registry.has(NAME)) registry.set(NAME, new H(...[...perCard.values()].flat()));
        registry.set(NAME_NOTE, new H(...ranges));
      }
      // An opened note scrolls to its first match once.
      const form = document.querySelector('.editor-modal .note-form');
      if (form && form !== scrolledNote) {
        scrolledNote = form;
        const scroller = form.querySelector('.form-scroll');
        const tops = [
          ...ranges.map((r) => rectOf(r).top),
          ...hitFields.filter((el) => form.contains(el)).map((el) => el.getBoundingClientRect().top),
        ];
        if (scroller && tops.length) scrollBoxTo(scroller, Math.min(...tops), 96, true);
      } else if (!form) scrolledNote = null;
    };
    // Wait for a pause in typing or rendering before rescanning.
    const schedule = () => { clearTimeout(frame); frame = window.setTimeout(run, 150); };
    schedule();
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target instanceof Element ? r.target : r.target.parentElement;
        if (el?.closest('.editor-modal')) continue;
        const card = el?.closest('.note-card');
        if (card) dirty.add(card);
        else allDirty = true;
      }
      schedule();
    });
    mo.observe(document.body, { subtree: true, childList: true, characterData: true });
    return () => { mo.disconnect(); clearTimeout(frame); clear(); };
  }, [active, text, parsed]);
}
