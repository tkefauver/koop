import { API_VERSION, defineManifest } from '@koop/plugin-api';
import { mdiTextSearch } from '@mdi/js';

export default defineManifest({
  id: 'advanced-search',
  name: 'Advanced search',
  description: 'Search with exact phrases, exclusions, OR, and filters such as label: and before:.',
  icon: mdiTextSearch,
  version: '1.0.0',
  apiVersion: API_VERSION,
});
