// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { htmlToMarkdown } from '../../../plugins/paste-html/markdown';

describe('paste as Markdown', () => {
  it.each([
    ['headings and emphasis', '<h2>Hi</h2><p>a <b>b</b> <em>c</em> <s>d</s></p>', '## Hi\n\na **b** *c* ~~d~~'],
    ['links', '<p><a href="https://a.b/c">site</a> <a href="https://a.b">https://a.b</a> <a href="#x">jump</a></p>', '[site](https://a.b/c) https://a.b jump'],
    ['nested lists', '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>', '- a\n  - b\n- c'],
    ['numbered lists', '<ol start="3"><li><p>a</p></li><li>b</li></ol>', '3. a\n4. b'],
    ['quotes and code', '<blockquote>q</blockquote><pre><code>x_y  z</code></pre><p>use <code>a|b</code></p>', '> q\n\n```\nx_y  z\n```\n\nuse `a|b`'],
    ['tables', '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><b>1</b></td><td>x|y<br>z</td></tr><tr><td>2</td></tr></tbody></table>', '| A | B |\n| --- | --- |\n| **1** | x\\|y z |\n| 2 |  |'],
    ['images', '<p><b>x</b><img src="https://a.b/i.png" alt="pic"><img src="data:image/png;base64,AAAA" alt="inline"></p>', '**x**![pic](https://a.b/i.png)inline'],
    ['words with underscores', '<p><b>x</b> snake_case_name</p>', '**x** snake_case_name'],
    ['Google Docs', '<b style="font-weight:normal" id="docs-internal-guid-1"><p><span style="font-weight:700">Bold</span><span style="font-style:italic"> it </span></p></b>', '**Bold** *it*'],
    ['scripts', '<p><b>x</b></p><script>alert(1)</script><style>p{}</style>', '**x**'],
  ])('%s', (_name, html, md) => expect(htmlToMarkdown(html)).toBe(md));

  it('leaves unformatted text to the plain paste', () => {
    expect(htmlToMarkdown('<div style="font-family:monospace"><span style="color:red">const</span> x_1 = 1;</div>')).toBeNull();
    expect(htmlToMarkdown('<b style="font-weight:normal"><span>plain</span></b>')).toBeNull();
    expect(htmlToMarkdown('')).toBeNull();
  });
});
