// Which plugins are on, and their settings. On/off and `device` settings stay in
// localStorage. `synced` settings are one record per plugin in the notes database,
// so they reach the user's other devices like any note.
import type { PluginManifest, SettingDefinition, SettingValue } from '@koop/plugin-api';
import type { DB, KV } from '../core/db';

const KEY = 'koop:plugins';
export const settingsId = (plugin: string) => `x.${plugin}.settings`;

interface Local {
  enabled: Record<string, boolean>;
  settings: Record<string, Record<string, unknown>>;
}

/** `v` if it fits the definition (numbers are brought into range), else the default. Other devices may run other versions. */
export function coerce(def: SettingDefinition, v: unknown): SettingValue {
  switch (def.type) {
    case 'boolean': return typeof v === 'boolean' ? v : def.default;
    case 'text': return typeof v === 'string' ? v : def.default;
    case 'select': return def.options.some((o) => o.value === v) ? (v as string) : def.default;
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return def.default;
      return Math.min(def.max ?? Infinity, Math.max(def.min ?? -Infinity, Math.round(v)));
  }
}

export class PluginSettings {
  private local: Local = { enabled: {}, settings: {} };
  private listeners = new Set<(plugin: string) => void>();

  constructor(private db: DB, private kv: KV) {
    try {
      const saved = JSON.parse(kv.get(KEY) || '{}') as Partial<Local>;
      this.local = { enabled: { ...saved.enabled }, settings: { ...saved.settings } };
    } catch {
      /* start fresh */
    }
    db.subscribe((ids) => {
      for (const id of ids) {
        const m = /^x\.(.+)\.settings$/.exec(id);
        if (m) this.emit(m[1]);
      }
    });
  }

  /** Called with the plugin's id when one of its settings changes, here or on another device. */
  subscribe(fn: (plugin: string) => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  private emit(plugin: string) {
    for (const fn of [...this.listeners]) fn(plugin);
  }
  private save() {
    this.kv.set(KEY, JSON.stringify(this.local));
  }

  isEnabled(m: PluginManifest): boolean {
    return this.local.enabled[m.id] ?? m.enabledByDefault ?? false;
  }
  setEnabled(id: string, on: boolean) {
    this.local.enabled[id] = on;
    this.save();
  }

  get(m: PluginManifest, key: string): SettingValue {
    const def = m.settings?.[key];
    if (!def) throw new Error(`Setting "${key}" isn't in the manifest of ${m.id}`);
    return coerce(def, def.scope === 'synced' ? this.db.get(settingsId(m.id))?.f[key]?.v : this.local.settings[m.id]?.[key]);
  }

  set(m: PluginManifest, key: string, value: SettingValue) {
    const def = m.settings?.[key];
    if (!def) throw new Error(`Setting "${key}" isn't in the manifest of ${m.id}`);
    if (def.scope === 'synced') {
      this.db.set(settingsId(m.id), 'x', { [key]: coerce(def, value) }); // notifies through the database
      return;
    }
    this.local.settings[m.id] = { ...this.local.settings[m.id], [key]: coerce(def, value) };
    this.save();
    this.emit(m.id);
  }

  /** Back to defaults. Synced settings are reset on every device. */
  reset(m: PluginManifest) {
    delete this.local.settings[m.id];
    this.save();
    const synced = Object.keys(this.db.get(settingsId(m.id))?.f ?? {});
    if (synced.length) this.db.set(settingsId(m.id), 'x', Object.fromEntries(synced.map((k) => [k, null])));
    this.emit(m.id);
  }
}
