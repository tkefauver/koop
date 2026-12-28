// Clipboard HTML to Markdown.
import TurndownService from 'turndown';

const FORMATTED = 'h1,h2,h3,h4,h5,h6,b,strong,i,em,s,del,a[href],ul,ol,table,blockquote,pre,code,hr';

const td = new TurndownService({ headingStyle: 'atx', hr: '---', bulletListMarker: '-', codeBlockStyle: 'fenced', emDelimiter: '*' });
td.remove(['script', 'style', 'title', 'noscript']);

// Underscores inside a word (snake_case) have no meaning in Markdown: leave them alone.
const escape = td.escape.bind(td);
td.escape = (s) => escape(s).replace(/(\w)\\_(?=\w)/g, '$1_');

const style = (n: Node) => (n as HTMLElement).style;
const wrap = (mark: string, content: string) => {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(content)!;
  return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : content;
};

// Google Docs wraps everything in <b style="font-weight:normal">, and marks real bold and italics with styled spans.
td.addRule('notBold', {
  filter: (n) => (n.nodeName === 'B' || n.nodeName === 'STRONG') && /^(normal|[1-4]00)$/.test(style(n).fontWeight),
  replacement: (content) => content,
});
td.addRule('styledSpan', {
  filter: (n) => n.nodeName === 'SPAN' && !n.closest('h1,h2,h3,h4,h5,h6,pre,code,th') && (/^(bold|[6-9]00)$/.test(style(n).fontWeight) || style(n).fontStyle === 'italic'),
  replacement: (content, n) => {
    const out = style(n).fontStyle === 'italic' ? wrap('*', content) : content;
    return /^(bold|[6-9]00)$/.test(style(n).fontWeight) ? wrap('**', out) : out;
  },
});
td.addRule('strike', { filter: ['s', 'del'], replacement: (content) => wrap('~~', content) });
// A link that shows its own address, or that goes nowhere useful outside its page.
td.addRule('plainLink', {
  filter: (n) => n.nodeName === 'A' && (!/^(https?|mailto|tel):/i.test(n.getAttribute('href') ?? '') || n.textContent?.trim() === n.getAttribute('href')),
  replacement: (content, n) => (/^https?:/i.test(n.textContent?.trim() ?? '') ? n.textContent!.trim() : content),
});
td.addRule('image', {
  filter: 'img',
  replacement: (_c, n) => {
    const src = (n as HTMLElement).getAttribute('src') ?? '';
    const alt = ((n as HTMLElement).getAttribute('alt') ?? '').replace(/\s+/g, ' ');
    return /^https?:/i.test(src) ? `![${alt}](${src})` : alt;
  },
});
td.addRule('listItem', {
  filter: 'li',
  replacement: (content, n, options) => {
    const list = n.parentNode as HTMLElement | null;
    const index = list ? [...list.children].indexOf(n as Element) : 0;
    const marker = list?.nodeName === 'OL' ? `${Number(list.getAttribute('start') ?? 1) + index}. ` : `${options.bulletListMarker} `;
    const body = content.trim().replace(/\n{2,}/g, '\n').replace(/\n/g, `\n${' '.repeat(marker.length)}`);
    return `${marker}${body}${n.nextSibling ? '\n' : ''}`;
  },
});
td.addRule('table', {
  filter: 'table',
  replacement: (_c, n) => {
    const rows = [...(n as HTMLTableElement).rows].map((r) =>
      [...r.cells].map((c) => td.turndown(c.innerHTML).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()),
    );
    const width = Math.max(0, ...rows.map((r) => r.length));
    if (!width) return '';
    // One column, or a table inside a table: used for layout rather than data.
    if (width === 1) return `\n\n${rows.map((r) => r[0] ?? '').filter(Boolean).join('\n\n')}\n\n`;
    const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
    return `\n\n${[line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n')}\n\n`;
  },
});

/** Markdown for the HTML, or null when it has no formatting worth keeping (for example, code copied from an editor). */
export function htmlToMarkdown(html: string): string | null {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const formatted = [...body.querySelectorAll(FORMATTED)].some((n) => !/^(B|STRONG)$/.test(n.nodeName) || !/^(normal|[1-4]00)$/.test(style(n).fontWeight));
  const styled = [...body.querySelectorAll<HTMLElement>('p span, li span')].some((n) => /^(bold|[6-9]00)$/.test(n.style.fontWeight) || n.style.fontStyle === 'italic');
  if (!formatted && !styled) return null;
  return td.turndown(body).trim() || null;
}
