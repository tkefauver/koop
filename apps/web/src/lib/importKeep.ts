// Import notes from a Google Takeout export of Keep (one JSON file per note,
// with attachments as sibling files).
import { DB } from '../core/db';
import * as M from '../core/model';
import { escapeHtml } from '../core/model';
import { fileToImage, blobToDataUrl } from './image';

const COLOR_MAP: Record<string, string> = {
  DEFAULT: 'default', RED: 'coral', ORANGE: 'peach', YELLOW: 'sand', GREEN: 'mint', TEAL: 'sage',
  BLUE: 'fog', CERULEAN: 'storm', PURPLE: 'dusk', PINK: 'blossom', BROWN: 'clay', GRAY: 'chalk',
};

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

export async function importTakeout(db: DB, snap: () => M.Snapshot, files: File[]): Promise<number> {
  const byName = new Map(files.map((f) => [f.name, f]));
  let count = 0;
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    let n: TakeoutNote;
    try {
      n = JSON.parse(await f.text());
    } catch {
      continue;
    }
    if (!n || (n.textContent === undefined && !n.listContent && n.title === undefined)) continue;
    const labels = (n.labels ?? []).map((l) => M.createLabel(db, snap(), l.name)).filter((x): x is string => !!x);
    const content = n.textContent ? n.textContent.split('\n').map((l) => `<div>${escapeHtml(l) || '<br>'}</div>`).join('') : '';
    const id = M.createNote(db, {
      title: n.title ?? '',
      content,
      isList: !!n.listContent,
      items: (n.listContent ?? []).map((i) => ({ text: i.text, checked: i.isChecked })),
      color: COLOR_MAP[n.color ?? 'DEFAULT'] ?? 'default',
      pinned: n.isPinned,
      archived: n.isArchived,
      labels,
    });
    const created = n.createdTimestampUsec ? Math.round(n.createdTimestampUsec / 1000) : undefined;
    const edited = n.userEditedTimestampUsec ? Math.round(n.userEditedTimestampUsec / 1000) : undefined;
    db.set(id, 'note', { created, edited, order: edited ?? created, ...(n.isTrashed ? { trashed: true, trashedAt: Date.now() } : {}) });
    for (const a of n.attachments ?? []) {
      const file = byName.get(a.filePath.split('/').pop() ?? '') ?? byName.get(a.filePath.replace(/\.jpeg$/, '.jpg'));
      if (!file) continue;
      try {
        if (a.mimetype.startsWith('image/')) {
          const img = await fileToImage(file);
          M.addAttachment(db, id, 'image', img.data, img.w, img.h);
        } else if (a.mimetype.startsWith('audio/') && file.size < 2_000_000) {
          M.addAttachment(db, id, 'audio', await blobToDataUrl(file));
        }
      } catch {
        /* skip unreadable attachment */
      }
    }
    count++;
  }
  return count;
}
