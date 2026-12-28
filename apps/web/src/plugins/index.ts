// The app's plugin host, with every plugin in the repository's plugins/ folder.
import { useSyncExternalStore } from 'react';
import type { Plugin, PluginManifest } from '@koop/plugin-api';
import { LocalStorageKV } from '../core/db';
import { sanitize } from '../lib/html';
import { platformName } from '../lib/platform';
import { db, getSnapshot, settings, toast } from '../state/app';
import { contributions } from './contributions';
import { PluginHost, type PluginState } from './host';
import { createNotesApi } from './notes';
import { PluginSettings } from './settings';

// Manifests are part of the main bundle; each plugin's code is its own file, fetched when enabled.
const manifests = import.meta.glob<PluginManifest>('../../../../plugins/*/manifest.ts', { eager: true, import: 'default' });
const modules = import.meta.glob<Plugin>('../../../../plugins/*/index.ts', { import: 'default' });

export const pluginSettings = new PluginSettings(db, new LocalStorageKV());

export const plugins = new PluginHost(
  Object.entries(manifests).map(([path, manifest]) => ({ manifest, load: modules[path.replace(/manifest\.ts$/, 'index.ts')] })),
  {
    app: {
      platform: platformName() as 'web' | 'electron' | 'ios' | 'android',
      reminderTimes: () => {
        const { morning, afternoon, evening } = settings.get();
        return { morning, afternoon, evening };
      },
    },
    notes: createNotesApi(db, getSnapshot, sanitize),
    ui: { toast: (text) => toast(text), pickFile },
    settings: pluginSettings,
    contributions,
  },
);

export function usePlugins(): PluginState[] {
  return useSyncExternalStore(plugins.subscribe, plugins.list);
}

function pickFile({ accept = '' }: { accept?: string } = {}): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}
