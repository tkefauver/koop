import type { Item } from '../core/model';

/**
 * Completions for what's typed in a checklist item: the other items of the same
 * note (checked ones too) that start with it, ignoring case.
 */
export function suggestItems(items: Item[], id: string, limit = 5): string[] {
  const typed = items.find((i) => i.id === id)?.text.trimStart().toLowerCase() ?? '';
  if (!typed) return [];
  const seen = new Set([typed.trim()]);
  const out: string[] = [];
  for (const it of items) {
    const text = it.text.trim();
    const low = text.toLowerCase();
    if (it.id === id || seen.has(low) || !low.startsWith(typed)) continue;
    seen.add(low);
    out.push(text);
    if (out.length === limit) break;
  }
  return out;
}
