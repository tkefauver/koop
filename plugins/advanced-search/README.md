---
title: Advanced search
category: Plugin guides
---

# Advanced search

Adds search syntax to the search box. Plain words work as before: a note must contain all of them. The examples also appear in Koop when the search box is empty.

| Type | To find notes |
| --- | --- |
| `"oat milk"` | with exactly this text |
| `-milk` | without this word |
| `milk OR eggs` | with either one. `OR` must be in capitals |
| `title:trip` | with this in the title |
| `label:work` | with a label containing this text |
| `color:mint` | of this color: coral, peach, sand, mint, sage, fog, storm, dusk, blossom, clay, chalk or default |
| `is:pinned` | that are pinned. Also `is:archived` and `is:list` |
| `has:image` | with an image. Also `has:drawing`, `has:audio`, `has:reminder` and `has:link` |
| `after:2026-03` | last edited in or after March 2026 |
| `before:2026-03-15` | last edited before March 15, 2026 |

Dates can be a year, a month (`2026-03`) or a day (`2026-03-15`).

## Combining

- Use quotes for values with spaces: `label:"to do"`.
- `-` works on filters: `-label:work`.
- `OR` joins only the terms on either side. `eggs milk OR butter` finds notes with eggs, and with either milk or butter.

Trashed notes are never found. A filter that isn't finished or has an unknown value is ignored.
