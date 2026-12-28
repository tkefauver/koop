import { definePlugin } from '@koop/plugin-api';
import { htmlToMarkdown } from './markdown';

export default definePlugin({
  activate(ctx) {
    ctx.editor.onPaste(({ html }) => (html ? htmlToMarkdown(html) : null));
  },
});
