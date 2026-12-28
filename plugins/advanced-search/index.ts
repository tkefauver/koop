import { definePlugin } from '@koop/plugin-api';
import { parseQuery } from './query';

export default definePlugin({
  activate(ctx) {
    ctx.search.setProvider({
      parse: parseQuery,
      help: [
        { example: '"exact phrase"', description: 'These words, in this order' },
        { example: '-word', description: 'Leave out notes with this word. Works with filters too: -label:work' },
        { example: 'milk OR eggs', description: 'Either one' },
        { example: 'title:trip', description: 'In the title' },
        { example: 'label:work', description: 'Labels containing this text. Use quotes for spaces: label:"to do"' },
        { example: 'color:mint', description: 'Notes of this color' },
        { example: 'is:pinned', description: 'Also is:archived and is:list' },
        { example: 'has:image', description: 'Also has:drawing, has:audio, has:reminder and has:link' },
        { example: 'after:2026-03', description: 'Edited in or after March 2026. Also before:, with a year, month or day' },
      ],
    });
  },
});
