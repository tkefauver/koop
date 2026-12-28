import { definePlugin } from '@koop/plugin-api';
import { runTasksImport } from './import';

export default definePlugin({
  activate(ctx) {
    ctx.importers.register({
      id: 'takeout',
      title: 'Import from Google Tasks',
      longTitle: 'Import reminders from Google Tasks (Takeout zip)',
      run: () => runTasksImport(ctx),
    });
  },
});
