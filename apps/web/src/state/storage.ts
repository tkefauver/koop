// Opens Koop's storage: IndexedDB for notes and media, with a one-time move of
// data from localStorage (versions before 0.2), and localStorage as a fallback
// where IndexedDB isn't available.

import { DB, KVEntityStore, LocalStorageKV, PREFIX } from '../core/db';
import { IdbBlobStore, IdbEntityStore, openIdb } from '../core/idb';

export type StorageKind = 'indexeddb' | 'localstorage';
export let storageKind: StorageKind = 'indexeddb';

const WIPE_KEY = 'koop:wipe';

/**
 * Reset Koop on this device: 'settings' clears preferences; 'data' erases notes,
 * labels and media, this device's identity and its sync pairing (otherwise the
 * paired devices would send everything straight back); 'all' does both and
 * clears every other Koop key. The database is deleted on the next start,
 * before it is opened, so the app reloads.
 */
export function resetKoop(what: 'settings' | 'data' | 'all') {
  const keys = Object.keys(localStorage).filter((k) => k.startsWith('koop:'));
  const drop = what === 'all' ? keys : what === 'settings' ? ['koop:settings', 'koop:plugins'] : keys.filter((k) => k === 'koop:sync' || k === 'koop:node' || k.startsWith(PREFIX));
  for (const k of drop) localStorage.removeItem(k);
  if (what !== 'settings') localStorage.setItem(WIPE_KEY, '1');
  location.reload();
}

function deleteIdb(name: string): Promise<void> {
  return new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

export async function openStorage(): Promise<DB> {
  const local = new LocalStorageKV();
  if (localStorage.getItem(WIPE_KEY)) {
    if (typeof indexedDB !== 'undefined') await deleteIdb('koop');
    localStorage.removeItem(WIPE_KEY);
  }
  let db: DB;
  try {
    const idb = await openIdb();
    db = new DB(new IdbEntityStore(idb), undefined, { blobs: new IdbBlobStore(idb), nodeKV: local });
    await db.ready;
  } catch (err) {
    console.warn('Koop: IndexedDB unavailable, using localStorage', err);
    storageKind = 'localstorage';
    return new DB(local);
  }
  await migrateFromLocalStorage(db, local);
  void requestPersistence();
  // Media that no note references any more (deleted on another device, etc.).
  setTimeout(() => void db.gcBlobs().catch(() => {}), 15_000);
  return db;
}

/**
 * Move entities kept in localStorage into IndexedDB. Merging keeps every field's
 * timestamp, media data URLs become blobs on the way, and the localStorage keys
 * are only removed once the IndexedDB write has succeeded.
 */
async function migrateFromLocalStorage(db: DB, local: LocalStorageKV): Promise<number> {
  const legacy = new KVEntityStore(local).load();
  if (!legacy.length) return 0;
  db.merge(legacy);
  await db.flush();
  for (const key of local.keys()) if (key.startsWith(PREFIX)) local.remove(key);
  return legacy.length;
}

/** Ask the browser not to evict Koop's data under storage pressure. */
async function requestPersistence() {
  try {
    if (navigator.storage?.persisted && !(await navigator.storage.persisted())) await navigator.storage.persist?.();
  } catch {
    /* not supported */
  }
}

function mediaBytes(db: DB): number {
  let n = 0;
  for (const ref of db.referencedBlobs().values()) n += ref.size;
  return n;
}

export interface StorageUsage {
  kind: StorageKind;
  used: number | null;
  quota: number | null;
  persisted: boolean | null;
}

export async function storageUsage(db: DB): Promise<StorageUsage> {
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  const persisted = (await navigator.storage?.persisted?.().catch(() => null)) ?? null;
  return {
    kind: storageKind,
    // No StorageManager (e.g. Electron's app:// isn't a secure context): count Koop's own data.
    used: est?.usage ?? (storageKind === 'localstorage' ? db.entityBytes() * 2 : db.entityBytes() + mediaBytes(db)),
    quota: est?.quota ?? null,
    persisted,
  };
}
