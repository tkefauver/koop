// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createElement } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect } from 'vitest';
import { sanitize } from '../src/lib/html';
import { htmlToLines } from '../src/core/model';

const RICH = '<h3>Plan</h3><blockquote>quote</blockquote><pre><code>a  b</code></pre><table><tbody><tr><th colspan="2">H</th></tr><tr><td>1</td><td>2</td></tr></tbody></table><p><s>x</s><mark>y</mark></p><hr>';

describe('note format', () => {
  it('keeps every supported tag', () => {
    expect(sanitize(RICH)).toBe(RICH);
  });
  it('drops scripts, handlers, styles and images', () => {
    expect(sanitize('<p style="color:red" class="a" onclick="x()">hi<img src=x onerror=alert(1)><script>1</script></p><a href="javascript:x()">l</a>')).toBe('<p>hi</p><a>l</a>');
  });
  it('splits rows into lines and keeps cells apart', () => {
    expect(htmlToLines(RICH)).toEqual(['Plan', 'quote', 'a  b', 'H', '1\t2', 'xy']);
  });

  it('sanitizes stored content before showing it in the editor', async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const { RichText } = await import('../src/components/NoteBody');
    const root = document.body.appendChild(document.createElement('div'));
    const html = '<b>ok</b><img src="x" onerror="globalThis.hacked = true"><table><tbody><tr><td>1</td></tr></tbody></table>';
    await act(async () => createRoot(root).render(createElement(RichText, { noteId: 'n', ensureId: () => 'n', html, placeholder: '' })));
    expect(root.querySelector('.rich')!.innerHTML).toBe('<b>ok</b><table><tbody><tr><td>1</td></tr></tbody></table>');
  });
});
