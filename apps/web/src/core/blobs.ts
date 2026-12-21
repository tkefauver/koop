// Media (images, audio) lives outside the entity records, as content-addressed
// Blobs. An attachment's `data` field then holds a small BlobRef instead of a
// multi-megabyte data URL, so entities stay small in memory and on disk.
//
// The hash is computed from the data URL text, so every device derives the
// same reference for the same media: replicas still compare field values
// exactly, and the CRDT is unaffected. The original data URL can always be
// rebuilt from the ref's `head` plus the Blob bytes (needed for older peers
// and for exports).

export interface BlobRef {
  $blob: string; // content hash (hex)
  head: string; // data URL prefix before the comma, e.g. "data:image/jpeg;base64"
  size: number; // bytes
}

export interface BlobStore {
  /** True when blobs survive a reload. Data URLs are only externalized into a persistent store. */
  readonly persistent: boolean;
  get(hash: string): Promise<Blob | undefined>;
  has(hash: string): Promise<boolean>;
  put(hash: string, blob: Blob): Promise<void>;
  delete(hash: string): Promise<void>;
  keys(): Promise<string[]>;
}

export class MemoryBlobStore implements BlobStore {
  readonly persistent: boolean;
  readonly map = new Map<string, Blob>();
  constructor(persistent = true) {
    this.persistent = persistent;
  }
  async get(h: string) { return this.map.get(h); }
  async has(h: string) { return this.map.has(h); }
  async put(h: string, b: Blob) { this.map.set(h, b); }
  async delete(h: string) { this.map.delete(h); }
  async keys() { return [...this.map.keys()]; }
}

/** Data URLs at least this long are stored as blobs. */
export const EXTERNALIZE_MIN = 2048;

export const isBlobRef = (v: unknown): v is BlobRef =>
  !!v && typeof v === 'object' && typeof (v as BlobRef).$blob === 'string' && typeof (v as BlobRef).head === 'string';

export const isLargeDataUrl = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= EXTERNALIZE_MIN && v.startsWith('data:') && v.indexOf(',') > 0;

// Two independent 53-bit hashes (cyrb53) over the data URL text: fast,
// synchronous and deterministic everywhere. Not a security boundary; peers
// are trusted members of the same sync space.
function cyrb53(str: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export function hashDataUrl(dataUrl: string): string {
  return cyrb53(dataUrl, 1).toString(16).padStart(14, '0') + cyrb53(dataUrl, 2).toString(16).padStart(14, '0');
}

export function mimeOf(head: string): string {
  return head.slice(5).split(';')[0] || 'application/octet-stream';
}

/** Split a data URL into a ref and the Blob holding its bytes. */
export function dataUrlToBlob(dataUrl: string): { ref: BlobRef; blob: Blob } {
  const comma = dataUrl.indexOf(',');
  const head = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  let bytes: Uint8Array;
  if (head.endsWith(';base64')) {
    const bin = atob(body);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(body));
  }
  const blob = new Blob([bytes as BlobPart], { type: mimeOf(head) });
  return { ref: { $blob: hashDataUrl(dataUrl), head, size: bytes.length }, blob };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Rebuild the exact data URL a ref was made from. */
export async function refToDataUrl(ref: BlobRef, blob: Blob): Promise<string> {
  if (ref.head.endsWith(';base64')) return `${ref.head},${await blobToBase64(blob)}`;
  return `${ref.head},${encodeURIComponent(await blob.text())}`;
}
