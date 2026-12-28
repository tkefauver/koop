// The search language: terms separated by spaces must all match; OR between two
// terms means either; a leading "-" excludes. A term is a word, a "quoted phrase"
// or a filter (name:value). Filters whose value isn't usable (yet) are ignored, so
// results don't vanish while something like "before:20" is being typed.
import type { Note, SearchQuery } from '@koop/plugin-api';

type Test = (n: Note) => boolean;
interface Term {
  test: Test;
  /** Text to highlight. */
  mark: string[];
}

const LINK = /\bhttps?:\/\/[^\s<>"]+/i;
const IS: Record<string, Test> = {
  pinned: (n) => n.pinned,
  archived: (n) => n.archived,
  list: (n) => n.isList,
};
const HAS: Record<string, Test> = {
  image: (n) => n.attachments.includes('image'),
  drawing: (n) => n.attachments.includes('drawing'),
  audio: (n) => n.attachments.includes('audio'),
  reminder: (n) => !!n.reminder,
  link: (n) => LINK.test(n.searchText),
};

/** Start of a year, month or day given as YYYY, YYYY-MM or YYYY-MM-DD, in local time. */
export function parseDate(s: string): number | null {
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2] ?? 1), Number(m[3] ?? 1)];
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? date.getTime() : null;
}

/** The test for a filter; null when its value isn't usable; undefined when there is no such filter. */
function filter(name: string, value: string): Term | null | undefined {
  const of = (test: Test | undefined | false, mark: string[] = []): Term | null => (test ? { test, mark } : null);
  switch (name) {
    case 'title': return of(!!value && ((n) => n.title.toLowerCase().includes(value)), [value]);
    case 'label': return of(!!value && ((n) => n.labels.some((l) => l.name.toLowerCase().includes(value))));
    case 'color': return of(!!value && ((n) => n.color === value));
    case 'is': return of(Object.hasOwn(IS, value) && IS[value]);
    case 'has': return of(Object.hasOwn(HAS, value) && HAS[value]);
    case 'before':
    case 'after': {
      const at = parseDate(value);
      return of(at !== null && ((n) => (name === 'before' ? n.edited < at : n.edited >= at)));
    }
  }
  return undefined;
}

// -  name:  "quoted" or bare. The value may be missing after a name, and a missing closing quote runs to the end.
const TOKEN = /(-)?(?:([a-z]+):(?=\s|$)|(?:([a-z]+):)?(?:"([^"]*)(?:"|$)|([^\s"]+)))/gi;

export function parseQuery(text: string): SearchQuery {
  /** Every group must match; a group matches when one of its terms does. */
  const groups: Test[][] = [];
  const highlight = new Set<string>();
  let or = false;
  for (const m of text.matchAll(TOKEN)) {
    if (m[0] === 'OR') {
      or = groups.length > 0;
      continue;
    }
    const joined = or;
    or = false;
    const not = !!m[1];
    const name = (m[2] ?? m[3])?.toLowerCase();
    const value = (m[4] ?? m[5] ?? '').trim().toLowerCase();
    let term = name ? filter(name, value) : undefined;
    if (term === null) continue;
    if (!term) {
      // Plain text, including things that only look like filters, such as a web address.
      const word = name ? `${name}:${value}` : value;
      if (!word || word === '-') continue;
      term = { test: (n) => n.searchText.includes(word), mark: [word] };
    }
    const { test, mark } = term;
    if (!not) for (const w of mark) highlight.add(w);
    const t: Test = not ? (n) => !test(n) : test;
    if (joined) groups[groups.length - 1].push(t);
    else groups.push([t]);
  }
  return {
    matches: (n) => groups.every((g) => g.some((t) => t(n))),
    highlight: [...highlight],
  };
}
