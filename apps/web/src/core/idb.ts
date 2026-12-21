// IndexedDB storage: entity records in "ents", media in "blobs".
// IndexedDB is limited by free disk space rather than localStorage's ~5–10 MB,
// and stores Blobs natively (no base64 overhead).

import type { Entity } from './db';
import type { BlobStore } from './blobs';

const DB_NAME = 'koop';
const DB_VERSION = 1;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

export function openIdb(name = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is not available'));
    const r = indexedDB.open(name, DB_VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('ents')) d.createObjectStore('ents', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another tab'));
  });
}

export class IdbEntityStore {
  constructor(private readonly idb: IDBDatabase) {}

  async load(): Promise<Entity[]> {
    return req(this.idb.transaction('ents', 'readonly').objectStore('ents').getAll() as IDBRequest<Entity[]>);
  }

  async write(ents: Entity[]): Promise<void> {
    if (!ents.length) return;
    const tx = this.idb.transaction('ents', 'readwrite');
    const os = tx.objectStore('ents');
    for (const e of ents) os.put(e);
    await done(tx);
  }

  async count(): Promise<number> {
    return req(this.idb.transaction('ents', 'readonly').objectStore('ents').count());
  }
}

export class IdbBlobStore implements BlobStore {
  readonly persistent = true;
  constructor(private readonly idb: IDBDatabase) {}

  async get(hash: string): Promise<Blob | undefined> {
    return req(this.idb.transaction('blobs', 'readonly').objectStore('blobs').get(hash) as IDBRequest<Blob | undefined>);
  }

  async has(hash: string): Promise<boolean> {
    return (await req(this.idb.transaction('blobs', 'readonly').objectStore('blobs').count(hash))) > 0;
  }

  async put(hash: string, blob: Blob): Promise<void> {
    const tx = this.idb.transaction('blobs', 'readwrite');
    tx.objectStore('blobs').put(blob, hash);
    await done(tx);
  }

  async delete(hash: string): Promise<void> {
    const tx = this.idb.transaction('blobs', 'readwrite');
    tx.objectStore('blobs').delete(hash);
    await done(tx);
  }

  async keys(): Promise<string[]> {
    return (await req(this.idb.transaction('blobs', 'readonly').objectStore('blobs').getAllKeys())) as string[];
  }
}
