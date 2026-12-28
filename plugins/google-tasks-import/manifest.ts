import { API_VERSION, defineManifest } from '@koop/plugin-api';
import { mdiCheckboxMarkedCirclePlusOutline } from '@mdi/js';

export default defineManifest({
  id: 'google-tasks-import',
  name: 'Google Tasks import',
  description: 'Bring in tasks and reminders from a Google Takeout export.',
  icon: mdiCheckboxMarkedCirclePlusOutline,
  version: '1.0.0',
  apiVersion: API_VERSION,
  enabledByDefault: true, // it was built in before Koop 0.2
});
