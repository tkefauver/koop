---
title: Paste as HTML
category: Plugin guides
---

# Paste as HTML

Koop normally pastes plain text. With this plugin, text copied from a web page or document keeps its structure, written as Markdown:

| Copied | Pasted |
| --- | --- |
| Heading | `## Heading` |
| Bold, italic, strikethrough | `**bold**`, `*italic*`, `~~struck~~` |
| Link | `[text](https://example.com)` |
| Lists | `- item` or `1. item` |
| Quote, code | `> quote`, `` `code` `` |
| Table | A Markdown table |

Koop doesn't display Markdown as formatted text yet, so you will see the symbols in your notes.

- To paste without formatting, use **Ctrl+Shift+V** (**Cmd+Shift+V** on a Mac).
- Text with no real formatting, such as code copied from an editor, is pasted as plain text.
- It works in the body of text notes. Checklists and titles still get plain text.
- Images inside copied text become links to the original image. A copied image on its own is added to the note as before.
