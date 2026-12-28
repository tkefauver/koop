import { API_VERSION, defineManifest } from '@koop/plugin-api';
import { mdiLanguageMarkdownOutline } from '@mdi/js';

export default defineManifest({
  id: 'paste-html',
  name: 'Paste as HTML',
  description: 'Keep headings, lists, links and tables when you paste from a web page or document, written as Markdown.',
  icon: mdiLanguageMarkdownOutline,
  version: '1.0.0',
  apiVersion: API_VERSION,
});
