import { API_VERSION, defineManifest } from '@koop/plugin-api';
import { mdiFileTreeOutline } from '@mdi/js';

export default defineManifest({
  id: 'deeper-nesting',
  name: 'Deeper checklist nesting',
  description: 'Nest checklist items several levels deep instead of one.',
  icon: mdiFileTreeOutline,
  version: '1.0.0',
  apiVersion: API_VERSION,
  settings: {
    depth: {
      type: 'number',
      label: 'Levels of nesting',
      description: 'Lowering this keeps items that are already deeper.',
      default: 5,
      min: 2,
      max: 10,
      scope: 'synced',
    },
  },
});
