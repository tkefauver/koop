import { definePlugin } from '@koop/plugin-api';

export default definePlugin({
  activate(ctx) {
    const apply = () => ctx.checklist.setMaxIndent(ctx.settings.get<number>('depth'));
    apply();
    ctx.settings.onChange(apply);
  },
});
