// Import notes from Google Takeout's Keep export.
//
// Accepts the Takeout .zip itself (any size; only the Keep folder is
// decompressed) or loose files picked from an extracted export: one JSON file
// per note, Labels.txt, and attachment files next to them.
//
// Each note gets an id derived from its Takeout file, so importing the same
// export twice skips notes that are already present instead of duplicating them.
import { unzip, type Unzipped } from 'fflate';
import { DB } from '../core/db';
import * as M from '../core/model';
import { escapeHtml } from '../core/model';
import { fileToImage } from './image';
import { sanitize } from './html';

const COLOR_MAP: Record<string, string> = {
  DEFAULT: 'default', RED: 'coral', ORANGE: 'peach', YELLOW: 'sand', GREEN: 'mint', TEAL: 'sage',
  BLUE: 'fog', CERULEAN: 'storm', PURPLE: 'dusk', PINK: 'blossom', BROWN: 'clay', GRAY: 'chalk',
};

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  '3gp': 'audio/3gpp', m4a: 'audio/mp4', mp3: 'audio/mpeg', amr: 'audio/amr', ogg: 'audio/ogg', wav: 'audio/wav',
  json: 'application/json', txt: 'text/plain', html: 'text/html',
};
const MAX_AUDIO_BYTES = 2_000_000;

interface TakeoutNote {
  title?: string;
  textContent?: string;
  textContentHtml?: string;
  listContent?: { text: string; isChecked: boolean }[];
  color?: string;
  isPinned?: boolean;
  isArchived?: boolean;
  isTrashed?: boolean;
  labels?: { name: string }[];
  attachments?: { filePath: string; mimetype: string }[];
  createdTimestampUsec?: number;
  userEditedTimestampUsec?: number;
}

export interface KeepImportResult {
  imported: number;
  skipped: number;
  attachments: number;
  labels: number;
  failedAttachments: number;
}

export interface KeepImportOptions {
  onProgress?: (done: number, total: number) => void;
  /** Turns an image file into stored data. Defaults to downscaling on a canvas. */
  processImage?: (f: File) => Promise<{ data: string; w: number; h: number }>;
}

const ext = (name: string) => name.split('.').pop()?.toLowerCase() ?? '';
const baseName = (path: string) => path.split('/').pop() ?? path;
const isZip = (f: File) => f.type === 'application/zip' || f.type === 'application/x-zip-compressed' || ext(f.name) === 'zip';

/** Extract the Keep part of a Takeout zip as File objects. */
export async function readTakeoutZip(zip: File | Blob): Promise<File[]> {
  const buf = new Uint8Array(await zip.arrayBuffer());
  const inKeep = (name: string) => /(^|\/)Keep\//i.test(name);
  const run = (filter: (name: string, size: number) => boolean) =>
    new Promise<Unzipped>((resolve, reject) =>
      unzip(buf, { filter: (f) => !f.name.endsWith('/') && filter(f.name, f.originalSize) }, (err, data) => (err ? reject(err) : resolve(data))),
    );
  let entries = await run((name) => inKeep(name));
  if (!Object.keys(entries).length) {
    // Takeout folder names can be localized; fall back to anything that looks like Keep data.
    entries = await run((name, size) => ext(name) in MIME && size < 50_000_000);
  }
  return Object.entries(entries).map(([path, data]) => new File([data as BlobPart], baseName(path), { type: MIME[ext(path)] ?? '' }));
}

/** Stable id for a Takeout note so re-imports are detected. */
function keepId(fileName: string, n: TakeoutNote): string {
  const key = `${fileName}|${n.createdTimestampUsec ?? ''}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return `keep${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

function noteContent(n: TakeoutNote): string {
  if (n.textContentHtml && typeof document !== 'undefined') {
    const html = sanitize(n.textContentHtml);
    if (html.trim()) return html;
  }
  if (!n.textContent) return '';
  return n.textContent.split('\n').map((l) => `<div>${escapeHtml(l) || '<br>'}</div>`).join('');
}

const defaultProcessImage = (f: File) => fileToImage(f);

async function toDataUrl(f: Blob, type: string): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type || f.type || 'application/octet-stream'};base64,${btoa(bin)}`;
}

export async function importKeep(db: DB, snap: () => M.Snapshot, input: File[], opts: KeepImportOptions = {}): Promise<KeepImportResult> {
  const files: File[] = [];
  for (const f of input) {
    if (isZip(f)) files.push(...(await readTakeoutZip(f)));
    else files.push(f);
  }
  const byName = new Map(files.map((f) => [f.name, f]));
  const result: KeepImportResult = { imported: 0, skipped: 0, attachments: 0, labels: 0, failedAttachments: 0 };
  const processImage = opts.processImage ?? defaultProcessImage;

  // Labels.txt lists every label, including ones not used by any note.
  const labelsFile = files.find((f) => f.name.toLowerCase() === 'labels.txt');
  if (labelsFile) {
    for (const name of (await labelsFile.text()).split(/\r?\n/)) {
      if (!name.trim()) continue;
      const before = snap().labels.length;
      M.createLabel(db, snap(), name);
      if (snap().labels.length > before) result.labels++;
    }
  }

  const jsons = files.filter((f) => ext(f.name) === 'json');
  let done = 0;
  for (const f of jsons) {
    opts.onProgress?.(done++, jsons.length);
    let n: TakeoutNote;
    try {
      n = JSON.parse(await f.text());
    } catch {
      continue;
    }
    if (!n || typeof n !== 'object' || (n.textContent === undefined && !n.listContent && n.title === undefined)) continue;

    const id = keepId(f.name, n);
    if (M.existsLive(db, id)) {
      result.skipped++;
      continue;
    }

    const labels = (n.labels ?? []).map((l) => {
      const before = snap().labels.length;
      const lid = M.createLabel(db, snap(), l.name);
      if (snap().labels.length > before) result.labels++;
      return lid;
    }).filter((x): x is string => !!x);
    const created = n.createdTimestampUsec ? Math.round(n.createdTimestampUsec / 1000) : undefined;
    const edited = n.userEditedTimestampUsec ? Math.round(n.userEditedTimestampUsec / 1000) : undefined;

    db.batch(() => {
      M.createNote(db, {
        id,
        title: n.title ?? '',
        content: n.listContent ? '' : noteContent(n),
        isList: !!n.listContent,
        items: (n.listContent ?? []).map((i) => ({ text: i.text ?? '', checked: !!i.isChecked })),
        color: COLOR_MAP[n.color ?? 'DEFAULT'] ?? 'default',
        pinned: !!n.isPinned && !n.isArchived,
        archived: n.isArchived,
        labels,
      });
      db.set(id, 'note', { created, edited, order: edited ?? created, ...(n.isTrashed ? { trashed: true, trashedAt: Date.now() } : {}) });
    });

    for (const [ai, a] of (n.attachments ?? []).entries()) {
      const attId = `${id}.a${ai + 1}`; // fixed, like the note's id, so re-imports on other devices match
      const name = baseName(a.filePath);
      const file = byName.get(name) ?? byName.get(name.replace(/\.jpeg$/i, '.jpg')) ?? byName.get(name.replace(/\.jpg$/i, '.jpeg'));
      if (!file) {
        result.failedAttachments++;
        continue;
      }
      try {
        if (a.mimetype.startsWith('image/')) {
          const img = await processImage(file);
          M.addAttachment(db, id, 'image', img.data, img.w, img.h, attId);
          result.attachments++;
        } else if (a.mimetype.startsWith('audio/') && file.size <= MAX_AUDIO_BYTES) {
          M.addAttachment(db, id, 'audio', await toDataUrl(file, a.mimetype), 0, 0, attId);
          result.attachments++;
        } else {
          result.failedAttachments++;
        }
      } catch {
        result.failedAttachments++;
      }
    }
    // Attachments touch the note's edited time; restore the original.
    if (edited) db.set(id, 'note', { edited });
    result.imported++;
  }
  opts.onProgress?.(jsons.length, jsons.length);
  return result;
}

/** Opens a file picker and imports the chosen Takeout zip or files. */
export function pickKeepImport(db: DB, snap: () => M.Snapshot, notify: (text: string) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.zip,application/zip,.json,.txt,image/*,audio/*';
  input.onchange = async () => {
    const files = [...(input.files ?? [])];
    if (!files.length) return;
    notify(files.some(isZip) ? 'Reading Takeout archive…' : 'Importing Keep notes…');
    try {
      const r = await importKeep(db, snap, files, {
        onProgress: (d, t) => t > 20 && d % 25 === 0 && d < t && notify(`Importing Keep notes… ${d}/${t}`),
      });
      if (!r.imported && !r.skipped) {
        notify('No Keep notes found. Choose the Takeout .zip, or the .json files from Takeout/Keep.');
        return;
      }
      if (!r.imported) {
        notify(`Nothing new: ${r.skipped} note${r.skipped === 1 ? ' was' : 's were'} already imported`);
        return;
      }
      const parts = [`Imported ${r.imported} note${r.imported === 1 ? '' : 's'} from Keep`];
      if (r.attachments) parts.push(`${r.attachments} attachment${r.attachments === 1 ? '' : 's'}`);
      if (r.skipped) parts.push(`${r.skipped} already imported`);
      if (r.failedAttachments) parts.push(`${r.failedAttachments} attachment${r.failedAttachments === 1 ? '' : 's'} skipped`);
      notify(parts.join(' • '));
    } catch (e) {
      notify(`Import failed: ${(e as Error).message || e}`);
    }
  };
  input.click();
}
