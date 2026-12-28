// What enabled plugins have added to the app. Core components read this and never
// know which plugin a contribution came from. Calls into plugin code go through
// `guard`, so a plugin that throws is reported and Koop carries on without it.
import { useSyncExternalStore } from 'react';
import type { Importer, PasteData, PluginContext, SearchProvider, SearchQuery } from '@koop/plugin-api';

/** How deep checklists nest without plugins, as in Keep. */
export const CORE_MAX_INDENT = 1;

interface Slots {
  importer: Importer;
  maxIndent: number;
  search: SearchProvider;
  paste: Parameters<PluginContext['editor']['onPaste']>[0];
}
type Entry = { [K in keyof Slots]: { plugin: string; slot: K; value: Slots[K] } }[keyof Slots];

export class Contributions {
  private entries: Entry[] = [];
  private listeners = new Set<() => void>();
  private lastSearch: { text: string; query: SearchQuery | null } | null = null;
  version = 0;
  onError: (plugin: string, err: unknown) => void = (plugin, err) => console.error(`Koop plugin ${plugin}:`, err);

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private changed() {
    this.version++;
    this.lastSearch = null;
    for (const fn of this.listeners) fn();
  }

  add<K extends keyof Slots>(plugin: string, slot: K, value: Slots[K]) {
    this.entries.push({ plugin, slot, value } as Entry);
    this.changed();
  }

  /** Remove one kind of contribution from a plugin, or everything it added. */
  remove(plugin: string, slot?: keyof Slots) {
    const left = this.entries.filter((e) => e.plugin !== plugin || (slot && e.slot !== slot));
    if (left.length === this.entries.length) return;
    this.entries = left;
    this.changed();
  }

  private of<K extends keyof Slots>(slot: K) {
    return this.entries.filter((e) => e.slot === slot) as unknown as { plugin: string; value: Slots[K] }[];
  }

  private guard<T>(plugin: string, fn: () => T, fallback: T): T {
    try {
      return fn();
    } catch (err) {
      // Later, because this can run while React renders.
      queueMicrotask(() => this.onError(plugin, err));
      return fallback;
    }
  }

  maxIndent(): number {
    return Math.max(CORE_MAX_INDENT, ...this.of('maxIndent').map((e) => e.value));
  }

  importers(): { key: string; title: string; longTitle: string; run: () => void }[] {
    return this.of('importer').map(({ plugin, value }) => ({
      key: `${plugin}/${value.id}`,
      title: value.title,
      longTitle: value.longTitle ?? value.title,
      run: () => {
        const done = this.guard(plugin, () => value.run(), undefined);
        if (done) done.catch((err) => this.onError(plugin, err));
      },
    }));
  }

  /** Text a plugin wants inserted for this paste, or null when none handles it. */
  paste(data: PasteData): string | null {
    for (const { plugin, value } of this.of('paste')) {
      const text = this.guard(plugin, () => value(data), null);
      if (typeof text === 'string') return text;
    }
    return null;
  }

  searchHelp() {
    return this.of('search')[0]?.value.help ?? [];
  }

  /** The typed text as understood by a plugin; null means plain word search. The same text gives the same object. */
  parseSearch(text: string): SearchQuery | null {
    const provider = this.of('search')[0];
    if (!provider || !text) return null;
    if (this.lastSearch?.text === text) return this.lastSearch.query;
    const { plugin, value } = provider;
    const query = this.guard(plugin, () => {
      const q = value.parse(text);
      const highlight = q.highlight.map((w) => w.toLowerCase()).filter(Boolean);
      return { highlight, matches: (n) => this.guard(plugin, () => q.matches(n), false) } as SearchQuery;
    }, null);
    this.lastSearch = { text, query };
    return query;
  }
}

export const contributions = new Contributions();

/** The contributions, re-rendering when a plugin adds or removes one. */
export function useContributions(): Contributions {
  useSyncExternalStore(contributions.subscribe, () => contributions.version);
  return contributions;
}
