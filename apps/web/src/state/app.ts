// Application singletons and React bindings.
import { useSyncExternalStore } from 'react';
import { openStorage } from './storage';
import { SnapshotBuilder, Snapshot, Note, SearchFilter, removeImportDuplicates } from '../core/model';
import { SyncManager, SyncStatus } from '../sync/manager';

// Loads every note from IndexedDB before the app renders (top-level await).
export const db = await openStorage();
export const snapshots = new SnapshotBuilder(db);
export const sync = new SyncManager(db);

// Handy for debugging from the devtools console.
(globalThis as Record<string, unknown>).__koop = { db, sync, snapshots };

const dbSubscribe = (cb: () => void) => db.subscribe(cb);
export const getSnapshot = () => snapshots.get();
export function useSnapshot(): Snapshot {
  return useSyncExternalStore(dbSubscribe, getSnapshot);
}

/** One note, re-rendering only when that note changes (note objects stay the same otherwise). */
export function useNote(id: string | null | undefined): Note | undefined {
  return useSyncExternalStore(dbSubscribe, () => (id ? getSnapshot().noteById.get(id) : undefined));
}

const syncSubscribe = (cb: () => void) => sync.subscribe(cb);
const syncStatus = () => sync.status();
export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(syncSubscribe, syncStatus);
}

// ---------------------------------------------------------------- tiny store

export interface Store<T> {
  get(): T;
  set(patch: Partial<T> | ((s: T) => Partial<T>)): void;
  subscribe(fn: () => void): () => void;
}

export function createStore<T extends object>(initial: T, persistKey?: string): Store<T> {
  let state = initial;
  if (persistKey) {
    try {
      state = { ...initial, ...JSON.parse(localStorage.getItem(persistKey) || '{}') };
    } catch {
      /* ignore */
    }
  }
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...p };
      if (persistKey) localStorage.setItem(persistKey, JSON.stringify(state));
      listeners.forEach((fn) => fn());
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export function useStore<T, R>(store: Store<T>, select: (s: T) => R): R {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}

// ---------------------------------------------------------------- settings

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  view: 'grid' | 'list';
  addToBottom: boolean;
  moveCheckedToBottom: boolean;
  linkPreviews: boolean;
  morning: string;
  afternoon: string;
  evening: string;
  sidebarPinned: boolean;
  checkUpdates: boolean;
  /** Order of notes: custom (drag to reorder), or sorted by created, modified or title. */
  sort: 'custom' | 'created' | 'edited' | 'title';
}

export const settings = createStore<Settings>(
  {
    theme: 'system',
    view: 'grid',
    addToBottom: true,
    moveCheckedToBottom: true,
    linkPreviews: true,
    morning: '08:00',
    afternoon: '13:00',
    evening: '18:00',
    sidebarPinned: true,
    checkUpdates: true,
    sort: 'custom',
  },
  'koop:settings',
);
export const useSettings = () => useStore(settings, (s) => s);

// ---------------------------------------------------------------- UI state

export type View = 'notes' | 'reminders' | 'archive' | 'trash' | 'label' | 'search';

export interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
}

export type Dialog =
  | null
  | { kind: 'labels' }
  | { kind: 'shortcuts' }
  | { kind: 'about' }
  | { kind: 'settings' }
  | { kind: 'plugins' }
  | { kind: 'sync' }
  | { kind: 'drawing'; noteId: string | null; attId?: string }
  | { kind: 'audio'; noteId: string }
  | { kind: 'lightbox'; noteId: string; attId: string }
  | { kind: 'confirm'; text: string; confirm: string; run: () => void }
  | { kind: 'pair'; space: string; relays: string[] };

export interface UIState {
  view: View;
  labelId: string | null;
  search: SearchFilter;
  openNote: string | null;
  composing: string | null; // id of the note being written in the composer
  selected: string[];
  focused: string | null;
  toast: Toast | null;
  dialog: Dialog;
  drawerOpen: boolean;
}

export const ui = createStore<UIState>({
  view: 'notes',
  labelId: null,
  search: { text: '', type: null, label: null, color: null },
  openNote: null,
  composing: null,
  selected: [],
  focused: null,
  toast: null,
  dialog: null,
  drawerOpen: false,
});
export const useUI = <R,>(sel: (s: UIState) => R) => useStore(ui, sel);

let toastSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
export function toast(text: string, action?: Toast['action']) {
  const id = ++toastSeq;
  ui.set({ toast: { id, text, action } });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (ui.get().toast?.id === id) ui.set({ toast: null });
  }, 6000);
}

export const openDialog = (d: Dialog) => ui.set({ dialog: d });
export const closeDialog = () => ui.set({ dialog: null });

db.onQuotaError = () => toast('Storage is full. Remove large images or drawings to keep saving changes.');

// Clean up copies left by importing the same Keep export on several devices with an
// older version: at startup, and a few seconds after changes arrive from a peer.
let dedupeTimer: ReturnType<typeof setTimeout> | null = null;
const dedupe = () => {
  dedupeTimer = null;
  const n = removeImportDuplicates(db, snapshots.get());
  if (n) console.info(`Koop: removed ${n} duplicate imported item${n === 1 ? '' : 's'}`);
};
setTimeout(dedupe, 1500);
db.subscribe((_ids, origin) => {
  if (origin.local || dedupeTimer) return;
  dedupeTimer = setTimeout(dedupe, 3000);
});

sync.onRemoved = (byName, reason) =>
  toast(`${byName || 'Another device'} ${reason === 'block' ? 'blocked' : 'unpaired'} this device, so it left that sync space. Notes on this device are kept.`);
