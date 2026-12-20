import DOMPurify from 'dompurify';

const ALLOWED_TAGS = ['b', 'strong', 'i', 'em', 'u', 'h1', 'h2', 'div', 'p', 'br', 'span', 'a', 'ul', 'ol', 'li'];

export function sanitize(html: string): string {
  return DOMPurify.sanitize(html, { ALLOWED_TAGS, ALLOWED_ATTR: ['href'] });
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;

/** Turns bare URLs inside text nodes into links (for read-only card previews). */
export function linkify(html: string): string {
  if (typeof document === 'undefined') return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  while (walker.nextNode()) {
    const t = walker.currentNode as Text;
    if (t.parentElement?.closest('a')) continue;
    URL_RE.lastIndex = 0;
    if (URL_RE.test(t.data)) targets.push(t);
  }
  for (const t of targets) {
    const frag = document.createDocumentFragment();
    let last = 0;
    t.data.replace(URL_RE, (m, idx: number) => {
      frag.append(t.data.slice(last, idx));
      const a = document.createElement('a');
      a.href = m;
      a.textContent = m;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      frag.append(a);
      last = idx + m.length;
      return m;
    });
    frag.append(t.data.slice(last));
    t.replaceWith(frag);
  }
  return tpl.innerHTML;
}

export function extractUrls(text: string): string[] {
  return [...new Set(text.match(URL_RE) ?? [])];
}

export function linkifyText(text: string) {
  const parts: (string | { url: string })[] = [];
  let last = 0;
  text.replace(URL_RE, (m, idx: number) => {
    parts.push(text.slice(last, idx), { url: m });
    last = idx + m.length;
    return m;
  });
  parts.push(text.slice(last));
  return parts;
}
