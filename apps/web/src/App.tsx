import { useDeferredValue, useEffect, useMemo, useRef } from 'react';
import { mdiBellOutline, mdiArchiveArrowDownOutline, mdiTrashCanOutline, mdiLabelOutline, mdiMagnify } from '@mdi/js';
import { Header, Sidebar, SelectionBar, SearchFilters, ActiveFilters, ToastView, UpdateBanner } from './components/Chrome';
import { startUpdateChecks } from './lib/updates';
import { Composer, EditorModal, startComposing } from './components/Composer';
import { NoteGrid } from './components/NoteGrid';
import { AddButton } from './components/AddButton';
import { useSearchHighlight } from './lib/searchHighlight';
import { startCaretReveal } from './lib/caret';
import { Dialogs } from './components/Dialogs';
import { Icon } from './components/ui';
import { db, getSnapshot, openDialog, settings, sync, ui, useSettings, useSnapshot, useUI, View } from './state/app';
import * as M from './core/model';
import * as A from './lib/actions';
import { useApplyTheme } from './lib/theme';
import { native } from './lib/platform';
import { parsePairing } from './sync/manager';
import { useContributions } from './plugins/contributions';
import { noteView } from './plugins/notes';

// ------------------------------------------------------------------ routing

function parseHash(): { view: View; labelId: string | null } {
  const h = decodeURIComponent(location.hash.replace(/^#/, ''));
  if (h.startsWith('label/')) {
    const key = h.slice(6);
    const s = getSnapshot();
    const l = s.labels.find((x) => x.name === key) ?? s.labelById.get(key);
    return l ? { view: 'label', labelId: l.id } : { view: 'notes', labelId: null };
  }
  if (h === 'reminders' || h === 'archive' || h === 'trash') return { view: h, labelId: null };
  return { view: 'notes', labelId: null };
}

function hashFor(view: View, labelId: string | null): string {
  if (view === 'label' && labelId) {
    const l = getSnapshot().labelById.get(labelId);
    return `#label/${encodeURIComponent(l?.name ?? labelId)}`;
  }
  if (view === 'search') return '#search';
  return view === 'notes' ? '#home' : `#${view}`;
}

function useRouting() {
  const view = useUI((u) => u.view);
  const labelId = useUI((u) => u.labelId);
  useEffect(() => startUpdateChecks(), []);
  useEffect(() => startCaretReveal(), []);
  const searchText = useUI((u) => u.search.text);
  useSearchHighlight(view === 'search', searchText);
  // Android back: close whatever is on top (menu, dialog, open note, new note,
  // drawer, selection), the same as pressing Escape.
  useEffect(() => {
    native()?.onBack?.(() => {
      const u = ui.get();
      if (u.drawerOpen && !document.querySelector('.popover, .modal-backdrop, .editor-backdrop')) {
        ui.set({ drawerOpen: false });
        return true;
      }
      const open = document.querySelector('.popover, .fab-menu, .modal-backdrop, .editor-backdrop, .composer.open') || u.selected.length;
      if (!open) return false;
      const target = (document.activeElement as HTMLElement | null) ?? document.body;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      return true;
    });
  }, []);

  useEffect(() => {
    const h = location.hash;
    if (h.startsWith('#pair=')) {
      const p = parsePairing(h);
      history.replaceState(null, '', '#home');
      if (p && p.space !== sync.config.space) openDialog({ kind: 'pair', space: p.space, relays: p.relays });
    } else if (h.startsWith('#note/')) {
      const id = h.slice(6);
      history.replaceState(null, '', '#home');
      if (getSnapshot().noteById.has(id)) ui.set({ openNote: id });
    } else {
      ui.set(parseHash());
    }
    const params = new URLSearchParams(location.search);
    const n = params.get('new');
    if (n === 'note' || n === 'list') setTimeout(() => startComposing(n), 50);
    const onHash = () => {
      if (location.hash.startsWith('#pair=')) {
        const p = parsePairing(location.hash);
        if (p) openDialog({ kind: 'pair', space: p.space, relays: p.relays });
        history.replaceState(null, '', '#home');
        return;
      }
      if (location.hash === '#search') return;
      const r = parseHash();
      const u = ui.get();
      if (r.view !== u.view || r.labelId !== u.labelId) ui.set({ ...r, selected: [] });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    const h = hashFor(view, labelId);
    if (location.hash !== h) history.pushState(null, '', h);
  }, [view, labelId]);
}

// ------------------------------------------------------------------ background jobs

function useBackgroundJobs() {
  useEffect(() => {
    void sync.start();
    const tick = () => {
      const due = M.collectDueReminders(db, getSnapshot());
      due.forEach((n) => void A.notify(n));
    };
    const purge = () => M.purgeTrash(db, getSnapshot());
    tick();
    purge();
    const t1 = setInterval(tick, 15000);
    const t2 = setInterval(purge, 3600000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        tick();
        sync.syncNow();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    const onSw = (e: MessageEvent) => {
      if (e.data?.type === 'open-note' && e.data.noteId) ui.set({ openNote: e.data.noteId });
    };
    navigator.serviceWorker?.addEventListener('message', onSw);
    const nat = native();
    nat?.onOpenNote?.((id) => getSnapshot().noteById.has(id) && ui.set({ openNote: id }));
    nat?.onOpenUrl?.((url) => {
      const p = parsePairing(url);
      if (p && p.space !== sync.config.space) openDialog({ kind: 'pair', space: p.space, relays: p.relays });
    });
    nat?.onNew?.((kind) => {
      ui.set({ view: 'notes', labelId: null, openNote: null });
      setTimeout(() => startComposing(kind), 50);
    });
    const flush = () => db.flush();
    window.addEventListener('pagehide', flush);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onSw);
      window.removeEventListener('pagehide', flush);
    };
  }, []);

  // Native (Capacitor) devices get OS-scheduled reminders so they fire when the app is closed.
  const s = useSnapshot();
  const scheduled = useRef(new Map<string, number>());
  useEffect(() => {
    const nat = native();
    if (!nat?.scheduleNotification) return;
    const want = new Map<string, M.Note>();
    for (const n of s.notes) if (n.reminder && !n.trashed && n.reminder.at > Date.now()) want.set(n.id, n);
    for (const [id] of scheduled.current) {
      if (!want.has(id)) {
        nat.cancelNotification?.(id);
        scheduled.current.delete(id);
      }
    }
    for (const [id, n] of want) {
      if (scheduled.current.get(id) === n.reminder!.at) continue;
      nat.scheduleNotification(id, n.title || 'Reminder', M.htmlToText(n.content).slice(0, 200), n.reminder!.at);
      scheduled.current.set(id, n.reminder!.at);
    }
  }, [s]);
}

// ------------------------------------------------------------------ keyboard shortcuts

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  return t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
}

function useShortcuts(visible: React.MutableRefObject<M.Note[][]>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const u = ui.get();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        settings.set((s) => ({ view: s.view === 'grid' ? 'list' : 'grid' }));
        return;
      }
      if (isTyping(e) || u.openNote || u.dialog || document.querySelector('.popover, .composer.open')) return;
      const flat = visible.current.flat();
      const focusedIdx = flat.findIndex((n) => n.id === u.focused);
      const targets = u.selected.length ? u.selected : u.focused ? [u.focused] : [];
      const focusNote = (id: string | undefined) => {
        if (!id) return;
        ui.set({ focused: id });
        document.querySelector(`[data-note="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        (document.querySelector(`[data-note="${id}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
      };
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        ui.set({ selected: flat.map((n) => n.id) });
        return;
      }
      if (mod || e.altKey) return;
      switch (e.key) {
        case 'c': e.preventDefault(); startComposing('note'); break;
        case 'l': e.preventDefault(); startComposing('list'); break;
        case '/': e.preventDefault(); window.dispatchEvent(new Event('koop:focus-search')); break;
        case '?': e.preventDefault(); openDialog({ kind: 'shortcuts' }); break;
        case 'j': focusNote(flat[Math.min(flat.length - 1, focusedIdx + 1)]?.id); break;
        case 'k': focusNote(flat[Math.max(0, focusedIdx - 1)]?.id); break;
        case 'J':
        case 'K': {
          // move within its section
          const section = visible.current.find((sec) => sec.some((n) => n.id === u.focused));
          if (!section) break;
          const i = section.findIndex((n) => n.id === u.focused);
          if (e.key === 'J' && i < section.length - 1) M.moveNote(db, section[i].id, section[i + 1], section[i + 2]);
          if (e.key === 'K' && i > 0) M.moveNote(db, section[i].id, section[i - 2], section[i - 1]);
          break;
        }
        case 'Enter': if (u.focused) { e.preventDefault(); ui.set({ openNote: u.focused }); } break;
        case 'e': if (targets.length) { A.archive(targets, !getSnapshot().noteById.get(targets[0])?.archived); ui.set({ selected: [] }); } break;
        case '#': if (targets.length) { A.trash(targets); ui.set({ selected: [] }); } break;
        case 'f': if (targets.length) A.togglePin(targets); break;
        case 'x': if (u.focused) ui.set((s) => ({ selected: s.selected.includes(u.focused!) ? s.selected.filter((x) => x !== u.focused) : [...s.selected, u.focused!] })); break;
        case 'Escape': if (u.selected.length) ui.set({ selected: [] }); break;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [visible]);
}

// ------------------------------------------------------------------ main

function Empty({ icon, text }: { icon: string; text: string }) {
  return (
    <div className={icon === 'logo' ? 'empty-state brand' : 'empty-state'}>
      {icon === 'logo' ? <img className="empty-logo" src="./icon.svg" alt="" width={120} height={120} /> : <Icon path={icon} size={120} />}
      <p>{text}</p>
    </div>
  );
}

export default function App() {
  useApplyTheme();
  useRouting();
  useBackgroundJobs();
  const s = useSnapshot();
  const st = useSettings();
  const view = useUI((u) => u.view);
  const labelId = useUI((u) => u.labelId);
  // Filtering follows typing at low priority, so the search box never waits on it.
  const search = useDeferredValue(useUI((u) => u.search));
  const query = useContributions().parseSearch(search.text.trim());
  const composing = useUI((u) => u.composing);
  const selecting = useUI((u) => u.selected.length > 0);
  const visible = useRef<M.Note[][]>([]);
  useShortcuts(visible);

  const content = useMemo(() => {
    const notes = s.notes.filter((n) => n.id !== composing);
    const live = notes.filter((n) => !n.trashed);
    type Sec = { label?: string; notes: M.Note[]; sortable: boolean };
    let sections: Sec[] = [];
    let empty: { icon: string; text: string } | null = null;
    let composer = false;
    let banner: 'trash' | 'filters' | null = null;
    // Sorted views replace the custom (drag) order, so dragging is off there.
    const sortMode = st.sort;
    const sorted = (list: M.Note[]) => {
      if (sortMode === 'created') return [...list].sort((a, b) => b.created - a.created);
      if (sortMode === 'edited') return [...list].sort((a, b) => b.edited - a.edited);
      if (sortMode === 'title') return [...list].sort((a, b) => (a.title.trim() || '\uffff').localeCompare(b.title.trim() || '\uffff', undefined, { sensitivity: 'base', numeric: true }) || b.edited - a.edited);
      return list;
    };
    const pinOthers = (list: M.Note[]): Sec[] => {
      const pinned = list.filter((n) => n.pinned);
      const others = list.filter((n) => !n.pinned);
      return pinned.length
        ? [{ label: 'Pinned', notes: pinned, sortable: true }, { label: others.length ? 'Others' : undefined, notes: others, sortable: true }]
        : [{ notes: others, sortable: true }];
    };
    switch (view) {
      case 'notes': {
        composer = true;
        sections = pinOthers(live.filter((n) => !n.archived));
        empty = { icon: 'logo', text: 'Notes you add appear here' };
        break;
      }
      case 'reminders': {
        composer = true;
        const withRem = live.filter((n) => n.reminder);
        const now = Date.now();
        const upcoming = withRem.filter((n) => n.reminder!.at > now || n.reminder!.repeat !== 'none').sort((a, b) => a.reminder!.at - b.reminder!.at);
        const sent = withRem.filter((n) => !upcoming.includes(n)).sort((a, b) => b.reminder!.at - a.reminder!.at);
        sections = [
          { label: sent.length && upcoming.length ? 'Upcoming' : undefined, notes: upcoming, sortable: false },
          { label: sent.length ? 'Sent' : undefined, notes: sent, sortable: false },
        ];
        empty = { icon: mdiBellOutline, text: 'Notes with upcoming reminders appear here' };
        break;
      }
      case 'label': {
        composer = true;
        const withLabel = live.filter((n) => labelId && n.labels.includes(labelId));
        sections = [...pinOthers(withLabel.filter((n) => !n.archived)), { label: 'Archive', notes: withLabel.filter((n) => n.archived), sortable: true }];
        empty = { icon: mdiLabelOutline, text: 'No notes with this label yet' };
        break;
      }
      case 'archive':
        sections = [{ notes: live.filter((n) => n.archived), sortable: true }];
        empty = { icon: mdiArchiveArrowDownOutline, text: 'Your archived notes appear here' };
        break;
      case 'trash':
        banner = 'trash';
        sections = [{ notes: notes.filter((n) => n.trashed).sort((a, b) => b.trashedAt - a.trashedAt), sortable: false }];
        empty = { icon: mdiTrashCanOutline, text: 'No notes in Trash' };
        break;
      case 'search': {
        const filtering = search.text.trim() || search.type || search.label || search.color;
        if (!filtering) {
          banner = 'filters';
        } else {
          const results = live.filter((n) => M.matchesSearch(s, n, search, query ? (x) => query.matches(noteView(s, x)) : undefined));
          sections = [
            { label: results.some((n) => n.pinned) ? 'Pinned' : undefined, notes: results.filter((n) => n.pinned), sortable: false },
            { label: results.some((n) => n.pinned) ? 'Others' : undefined, notes: results.filter((n) => !n.pinned), sortable: false },
          ];
          empty = { icon: mdiMagnify, text: 'No matching results.' };
        }
        break;
      }
    }
    if (sortMode !== 'custom') sections = sections.map((x) => (x.sortable ? { ...x, notes: sorted(x.notes), sortable: false } : x));
    sections = sections.filter((x) => x.notes.length);
    return { sections, empty, composer, banner };
  }, [s, view, labelId, search, query, composing, st.sort]);

  visible.current = content.sections.map((x) => x.notes);
  const trashCount = content.banner === 'trash' && content.sections[0]?.notes.length;

  return (
    <div className={`app ${st.sidebarPinned ? 'sidebar-expanded' : 'sidebar-collapsed'} ${selecting ? 'selecting' : ''}`}>
      <Header />
      <SelectionBar visible={visible.current.flat()} />
      <div className="app-body">
        <Sidebar />
        <main className="main" id="main">
          {content.composer && <Composer />}
          {view === 'search' && <ActiveFilters />}
          {content.banner === 'filters' && <SearchFilters />}
          {content.banner === 'trash' && (
            <div className="trash-banner">
              <span>Notes in Trash are deleted after {M.TRASH_DAYS} days.</span>
              {trashCount ? <button type="button" className="text-btn primary" onClick={A.emptyTrash}>Empty Trash</button> : null}
            </div>
          )}
          {content.sections.map((sec, i) => (
            <NoteGrid key={`${view}-${sec.label ?? i}`} notes={sec.notes} sortable={sec.sortable} label={sec.label} />
          ))}
          {!content.sections.length && content.empty && content.banner !== 'filters' && <Empty {...content.empty} />}
        </main>
      </div>
      {content.composer && <AddButton />}
      <EditorModal />
      <Dialogs />
      <UpdateBanner />
      <ToastView />
    </div>
  );
}
