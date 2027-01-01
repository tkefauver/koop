---
title: Writing a plugin
category: Guides
---

# Writing a plugin

Plugins live in this repository and ship with Koop. Installing plugins from elsewhere isn't supported yet.

**The API is experimental.** While `API_VERSION` is 0, any release may change it.

## Principles

1. **Extend, don't replace.** Koop must work the same without your plugin.
2. **Leave notes intact when turned off.** Anything you put in a note must make sense to a device without the plugin.
3. **Use only the API.** Import `@koop/plugin-api`, your own files, and packages listed in your `package.json`. A test checks this.

## A worked example

This plugin adds a command that creates a packing list. A plugin is a folder in `plugins/`, named after its id.

`plugins/packing-list/package.json`

```json
{
  "name": "@koop/plugin-packing-list",
  "private": true,
  "version": "0.1.13",
  "type": "module",
  "main": "index.ts",
  "dependencies": { "@koop/plugin-api": "0.1.13", "@mdi/js": "^7.4.47" }
}
```

Use the repository's current version for `version` and `@koop/plugin-api`.

`plugins/packing-list/manifest.ts` describes the plugin. Koop loads every manifest at startup, so keep it free of other code.

```ts
import { API_VERSION, defineManifest } from '@koop/plugin-api';
import { mdiBagSuitcaseOutline } from '@mdi/js';

export default defineManifest({
  id: 'packing-list',
  name: 'Packing list',
  description: 'Create a packing list from your usual items.',
  icon: mdiBagSuitcaseOutline,
  version: '1.0.0',
  apiVersion: API_VERSION,
  settings: {
    items: {
      type: 'text',
      label: 'Usual items',
      description: 'Separated by commas.',
      default: 'Passport, Charger',
      scope: 'synced',
    },
  },
});
```

`plugins/packing-list/index.ts` is loaded only while the plugin is on.

```ts
import { definePlugin } from '@koop/plugin-api';

export default definePlugin({
  activate(ctx) {
    ctx.importers.register({
      id: 'create',
      title: 'New packing list',
      run() {
        const items = ctx.settings.get<string>('items').split(',').map((s) => s.trim()).filter(Boolean);
        ctx.notes.create({ title: 'Packing', isList: true, items: items.map((text) => ({ text })) });
        ctx.ui.toast('Packing list created');
      },
    });
  },
});
```

Add a `README.md` with the user guide, starting with the same `title` and `category` lines as the other plugins. Link to it from [Using plugins](user-guide.md). Then run:

```bash
npm install     # links the new package
npm run dev     # turn the plugin on under Settings menu → Plugins
npm test
```

There is no list of plugins to update: Koop finds the folder by itself.

## Lifecycle

`activate(ctx)` runs when the user turns the plugin on, and at startup while it stays on. Everything registered through `ctx` is removed when it is turned off. Use `ctx.onDispose` for anything else, such as timers or event listeners. After that, registering through `ctx` throws.

If `activate` throws, the plugin is stopped and the error is shown in the Plugins screen. Errors in your callbacks are reported there too, and Koop carries on as if the plugin hadn't handled the call.

## What a plugin can do

| | |
| --- | --- |
| `ctx.notes` | Read, create and update notes |
| `ctx.importers` | Add commands to the settings menu and Settings → Data |
| `ctx.checklist` | Raise the nesting limit |
| `ctx.search` | Interpret the search box |
| `ctx.editor` | Handle pastes into a note |
| `ctx.settings` | Read the settings declared in the manifest |
| `ctx.ui` | Show a message, ask for a file |
| `ctx.app` | Platform and default reminder times |

The API reference covers each one. The API grows as plugins need it: if yours needs something that isn't here, add it along with the plugin.

## Things to know

- **Note content is HTML**, limited to the tags in `apps/web/src/lib/html.ts`. Koop removes everything else.
- **Settings always have a valid value.** A missing or unusable one is replaced by the default.
- **Give imported notes a fixed `id`** derived from the source, so importing on two devices doesn't make copies.
- **`matches` in a search provider runs for every note** each time the search changes. Do the work in `parse`.
- **Every device runs its own copy of a plugin.** Something that happens on a schedule would happen once per device.
- **Plugins aren't sandboxed.** They run with full access to the app, so review them like any other code in the repository.
