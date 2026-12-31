// Splits text pasted into a checklist into items: one per line, except that
// prose wrapped at a fixed width (terminals, emails, text files) is rejoined.

const MIN_WRAP = 60; // shorter lines are taken as real ones
const BULLET = /^\s*([-*+•◦▪–—]|\d+[.)]|\[[ xX]?\])\s/;

export function pasteLines(text: string): string[] {
  const lines = text.split(/\r\n?|\n/).map((l) => l.trimEnd());
  const width = Math.max(...lines.map((l) => l.length));
  // A break came from wrapping if the next word wouldn't have fitted on the line.
  const wrapped = (a: string, b: string) =>
    width >= MIN_WRAP && !!a && !!b && !BULLET.test(b) && a.length + 1 + b.trimStart().split(/\s/)[0].length > width;

  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const run = [lines[i]];
    while (i + 1 < lines.length && wrapped(lines[i], lines[i + 1])) run.push(lines[++i]);
    // The longest line of a real list looks wrapped too, so also expect a line that carries on mid-sentence.
    const prose = run.slice(1).some((l) => /^\s*\p{Ll}/u.test(l));
    out.push(...(prose ? [run.map((l) => l.trim()).join(' ')] : run.map((l) => l.trim())));
  }
  return out.filter(Boolean);
}
