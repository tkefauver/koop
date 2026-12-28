// Loads, runs and stops plugins. It has no knowledge of particular plugins: they are
// handed to it as manifests plus a function that loads their code.
import { API_VERSION, type AppApi, type NotesApi, type Plugin, type PluginContext, type PluginManifest, type UiApi } from '@koop/plugin-api';
import type { Contributions } from './contributions';
import type { PluginSettings } from './settings';

export interface PluginSource {
  manifest: PluginManifest;
  load: () => Promise<Plugin>;
}

export type PluginStatus = 'off' | 'loading' | 'on' | 'failed' | 'unavailable';
export interface PluginState {
  manifest: PluginManifest;
  enabled: boolean;
  status: PluginStatus;
  /** Why it failed or isn't available, or the last error while running. */
  error: string;
}

export interface HostDeps {
  app: AppApi;
  notes: NotesApi;
  ui: UiApi;
  settings: PluginSettings;
  contributions: Contributions;
}

interface Running {
  dispose: () => void;
}

const message = (err: unknown) => (err instanceof Error && err.message) || String(err);

export class PluginHost {
  private sources = new Map<string, PluginSource>();
  private states = new Map<string, PluginState>();
  private running = new Map<string, Running>();
  private listeners = new Set<() => void>();
  private cached: PluginState[] | null = null;

  constructor(sources: PluginSource[], private deps: HostDeps) {
    for (const src of [...sources].sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))) {
      const m = src.manifest;
      const unavailable = m.apiVersion !== API_VERSION
        ? 'Made for a different version of Koop'
        : m.platforms && !m.platforms.includes(deps.app.platform)
          ? 'Not available on this device'
          : '';
      this.sources.set(m.id, src);
      this.states.set(m.id, { manifest: m, enabled: !unavailable && deps.settings.isEnabled(m), status: unavailable ? 'unavailable' : 'off', error: unavailable });
    }
    deps.contributions.onError = (id, err) => {
      console.error(`Koop plugin ${id}:`, err);
      const st = this.states.get(id);
      if (st && st.error !== message(err)) {
        deps.ui.toast(`${st.manifest.name} ran into a problem: ${message(err)}`);
        this.patch(id, { error: message(err) });
      }
    };
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  /** Every plugin, by name. The same array is returned until something changes. */
  list = (): PluginState[] => (this.cached ??= [...this.states.values()]);

  private patch(id: string, patch: Partial<PluginState>) {
    this.states.set(id, { ...this.states.get(id)!, ...patch });
    this.cached = null;
    for (const fn of this.listeners) fn();
  }

  /** Start the enabled plugins. */
  async start() {
    await Promise.all(this.list().filter((p) => p.enabled).map((p) => this.run(p.manifest.id)));
  }

  /** Turn a plugin on or off on this device. */
  async setEnabled(id: string, on: boolean) {
    const st = this.states.get(id);
    if (!st || st.status === 'unavailable') return;
    this.deps.settings.setEnabled(id, on);
    this.patch(id, { enabled: on });
    if (on) await this.run(id);
    else this.stop(id);
  }

  private stop(id: string) {
    this.running.get(id)?.dispose();
    this.patch(id, { status: 'off', error: '' });
  }

  private async run(id: string) {
    if (this.running.has(id)) return;
    const { manifest, load } = this.sources.get(id)!;
    const { contributions, settings, app, notes, ui } = this.deps;
    const cleanups: (() => void)[] = [];
    let live = true;
    const self: Running = {
      dispose: () => {
        if (!live) return;
        live = false;
        this.running.delete(id);
        contributions.remove(id);
        for (const fn of cleanups.reverse()) {
          try {
            fn();
          } catch (err) {
            console.error(`Koop plugin ${id}:`, err);
          }
        }
      },
    };
    this.running.set(id, self);
    // Code that finishes late, after the plugin was turned off, must not add anything.
    const add = (fn: () => void) => {
      if (!live) throw new Error(`${manifest.name} is turned off`);
      fn();
    };
    const ctx: PluginContext = {
      app,
      notes,
      ui,
      importers: { register: (importer) => add(() => contributions.add(id, 'importer', importer)) },
      checklist: {
        setMaxIndent: (depth) => add(() => {
          contributions.remove(id, 'maxIndent');
          contributions.add(id, 'maxIndent', depth);
        }),
      },
      search: {
        setProvider: (provider) => add(() => {
          contributions.remove(id, 'search');
          contributions.add(id, 'search', provider);
        }),
      },
      editor: { onPaste: (handler) => add(() => contributions.add(id, 'paste', handler)) },
      settings: {
        get: <T,>(key: string) => settings.get(manifest, key) as T,
        onChange: (fn) => add(() => {
          cleanups.push(settings.subscribe((changed) => {
            if (changed !== id) return;
            try {
              fn();
            } catch (err) {
              contributions.onError(id, err);
            }
          }));
        }),
      },
      onDispose: (fn) => add(() => cleanups.push(fn)),
    };
    this.patch(id, { status: 'loading', error: '' });
    try {
      const plugin = await load();
      if (!live) return;
      await plugin.activate(ctx);
      if (live) this.patch(id, { status: 'on' });
    } catch (err) {
      if (!live) return;
      self.dispose();
      console.error(`Koop plugin ${id}:`, err);
      this.patch(id, { status: 'failed', error: message(err) });
    }
  }

  /** Try again after a failure. */
  async retry(id: string) {
    if (this.states.get(id)?.enabled) await this.run(id);
  }
}
