import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { API_VERSION, type Plugin, type PluginContext, type PluginManifest } from '@koop/plugin-api';
import { DB, MemoryKV } from '../src/core/db';
import { SnapshotBuilder } from '../src/core/model';
import { Contributions } from '../src/plugins/contributions';
import { PluginHost } from '../src/plugins/host';
import { createNotesApi } from '../src/plugins/notes';
import { PluginSettings, settingsId } from '../src/plugins/settings';

const manifest = (over: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'demo', name: 'Demo', description: '', icon: '', version: '1', apiVersion: API_VERSION,
  settings: {
    depth: { type: 'number', label: 'Depth', default: 3, min: 1, max: 9, scope: 'synced' },
    here: { type: 'boolean', label: 'Here', default: false, scope: 'device' },
  },
  ...over,
});

function setup(plugin: Plugin | (() => Promise<Plugin>), over: Partial<PluginManifest> = {}, kv = new MemoryKV()) {
  const db = new DB(new MemoryKV());
  const sb = new SnapshotBuilder(db);
  const contributions = new Contributions();
  const settings = new PluginSettings(db, kv);
  const toast = vi.fn();
  const m = manifest(over);
  const host = new PluginHost([{ manifest: m, load: typeof plugin === 'function' ? plugin : async () => plugin }], {
    app: { platform: 'web', reminderTimes: () => ({ morning: '08:00', afternoon: '13:00', evening: '18:00' }) },
    notes: createNotesApi(db, () => sb.get(), (h) => h.replace(/<script.*?<\/script>/g, '')),
    ui: { toast, pickFile: async () => null },
    settings,
    contributions,
  });
  return { db, sb, kv, contributions, settings, toast, host, m, state: () => host.list()[0] };
}

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe('plugin host', () => {
  const full: Plugin = {
    activate(ctx) {
      ctx.importers.register({ id: 'i', title: 'Import', run() {} });
      ctx.checklist.setMaxIndent(4);
      ctx.search.setProvider({ parse: () => ({ matches: () => true, highlight: ['X'] }), help: [{ example: 'a', description: 'b' }] });
      ctx.editor.onPaste(({ html }) => (html ? 'from plugin' : null));
    },
  };

  it('adds everything on enable and removes it on disable', async () => {
    const t = setup(full);
    const c = t.contributions;
    const nothing = () => {
      expect([c.maxIndent(), c.importers(), c.searchHelp(), c.parseSearch('q'), c.paste({ html: 'h', text: 't' })]).toEqual([1, [], [], null, null]);
    };
    await t.host.start();
    nothing(); // off unless enabledByDefault
    await t.host.setEnabled('demo', true);
    expect(t.state().status).toBe('on');
    expect(c.maxIndent()).toBe(4);
    expect(c.importers().map((i) => i.title)).toEqual(['Import']);
    expect(c.searchHelp()).toHaveLength(1);
    expect(c.parseSearch('q')!.highlight).toEqual(['x']);
    expect(c.parseSearch('q')).toBe(c.parseSearch('q'));
    expect(c.paste({ html: 'h', text: 't' })).toBe('from plugin');
    expect(c.paste({ html: '', text: 't' })).toBeNull();
    await t.host.setEnabled('demo', false);
    nothing();
  });

  it('remembers the choice on this device, over the default', async () => {
    const t = setup(full, { enabledByDefault: true });
    await t.host.start();
    expect(t.state().status).toBe('on');
    await t.host.setEnabled('demo', false);
    const again = setup(full, { enabledByDefault: true }, t.kv);
    await again.host.start();
    expect(again.state()).toMatchObject({ enabled: false, status: 'off' });
  });

  it('runs cleanup once and refuses late registrations', async () => {
    const dispose = vi.fn();
    let ctx!: PluginContext;
    const t = setup({ activate(c) { ctx = c; c.onDispose(dispose); } });
    await t.host.setEnabled('demo', true);
    await t.host.setEnabled('demo', false);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(() => ctx.checklist.setMaxIndent(9)).toThrow();
    expect(t.contributions.maxIndent()).toBe(1);
  });

  it('ignores code that arrives after the plugin was turned off', async () => {
    let arrive!: (p: Plugin) => void;
    const t = setup(() => new Promise<Plugin>((r) => (arrive = r)));
    const on = t.host.setEnabled('demo', true);
    expect(t.state().status).toBe('loading');
    await t.host.setEnabled('demo', false);
    arrive(full);
    await on;
    expect(t.state().status).toBe('off');
    expect(t.contributions.maxIndent()).toBe(1);
  });

  it('contains a plugin that fails to start, and can retry it', async () => {
    let broken = true;
    const t = setup({ activate(c) { c.checklist.setMaxIndent(4); if (broken) throw new Error('nope'); } });
    await t.host.setEnabled('demo', true);
    expect(t.state()).toMatchObject({ enabled: true, status: 'failed', error: 'nope' });
    expect(t.contributions.maxIndent()).toBe(1);
    broken = false;
    await t.host.retry('demo');
    expect(t.state()).toMatchObject({ status: 'on', error: '' });
  });

  it('contains errors while running and reports each once', async () => {
    const t = setup({
      activate(c) {
        c.editor.onPaste(() => { throw new Error('bad paste'); });
        c.search.setProvider({ parse: () => ({ matches: () => { throw new Error('bad match'); }, highlight: [] }) });
        c.importers.register({ id: 'i', title: 'I', run: async () => { throw new Error('bad import'); } });
      },
    });
    await t.host.setEnabled('demo', true);
    expect(t.contributions.paste({ html: 'x', text: 'x' })).toBeNull();
    t.contributions.paste({ html: 'x', text: 'x' });
    await Promise.resolve();
    expect(t.toast).toHaveBeenCalledTimes(1);
    expect(t.state().error).toBe('bad paste');
    const note = createNotesApi(t.db, () => t.sb.get(), (h) => h);
    expect(t.contributions.parseSearch('q')!.matches(note.get(note.create({ title: 'a' }))!)).toBe(false);
    t.contributions.importers()[0].run();
    await new Promise((r) => setTimeout(r));
    expect(t.state().error).toBe('bad import');
  });

  it("doesn't load plugins for another API version or platform", async () => {
    for (const over of [{ apiVersion: 99 }, { platforms: ['ios' as const] }]) {
      const load = vi.fn(async () => full);
      const t = setup(load, { ...over, enabledByDefault: true });
      await t.host.start();
      await t.host.setEnabled('demo', true);
      expect(t.state().status).toBe('unavailable');
      expect(load).not.toHaveBeenCalled();
    }
  });
});

describe('plugin settings', () => {
  it('syncs synced settings and keeps device settings here', () => {
    const a = setup({ activate() {} });
    a.settings.set(a.m, 'depth', 7);
    a.settings.set(a.m, 'here', true);
    expect([a.settings.get(a.m, 'depth'), a.settings.get(a.m, 'here')]).toEqual([7, true]);

    // Through a device that knows nothing about plugins, and on to a third.
    const plain = new DB(new MemoryKV());
    plain.merge([...a.db.ents.values()]);
    expect(new SnapshotBuilder(plain).get().notes).toEqual([]);
    const b = setup({ activate() {} });
    const changed = vi.fn();
    b.settings.subscribe(changed);
    b.db.merge([...plain.ents.values()]);
    expect(changed).toHaveBeenCalledWith('demo');
    expect([b.settings.get(b.m, 'depth'), b.settings.get(b.m, 'here')]).toEqual([7, false]);
  });

  it('tells the running plugin, and stops when it is disabled', async () => {
    const seen: number[] = [];
    const t = setup({ activate(c) { c.settings.onChange(() => seen.push(c.settings.get<number>('depth'))); } });
    await t.host.setEnabled('demo', true);
    t.settings.set(t.m, 'depth', 5);
    await t.host.setEnabled('demo', false);
    t.settings.set(t.m, 'depth', 6);
    expect(seen).toEqual([5]);
  });

  it('replaces unusable values and resets', () => {
    const t = setup({ activate() {} });
    t.settings.set(t.m, 'depth', 50);
    expect(t.settings.get(t.m, 'depth')).toBe(9);
    t.db.set(settingsId('demo'), 'x', { depth: 'junk' });
    expect(t.settings.get(t.m, 'depth')).toBe(3);
    t.settings.set(t.m, 'depth', 8);
    t.settings.set(t.m, 'here', true);
    t.settings.reset(t.m);
    expect([t.settings.get(t.m, 'depth'), t.settings.get(t.m, 'here')]).toEqual([3, false]);
    expect(() => t.settings.get(t.m, 'other')).toThrow();
  });
});

describe('notes API', () => {
  it('creates, reads and updates notes', () => {
    const db = new DB(new MemoryKV());
    const sb = new SnapshotBuilder(db);
    const notes = createNotesApi(db, () => sb.get(), (h) => h.replace(/<script.*?<\/script>/g, ''));
    const label = notes.ensureLabel('Work')!;
    const id = notes.create({ title: 'T', content: 'a<script>x</script><br>b', labels: [label], created: 1000 });
    expect(notes.get(id)).toMatchObject({ title: 'T', content: 'a<br>b', text: 'a\nb', labels: [{ id: label, name: 'Work' }], created: 1000, edited: 1000 });
    expect(notes.get(id)!.searchText).toContain('work');
    expect(notes.get(id)).toBe(notes.list()[0]); // unchanged notes aren't rebuilt
    notes.update(id, { color: 'mint' });
    expect(notes.get(id)).toMatchObject({ color: 'mint', title: 'T', edited: 1000 }); // a color isn't an edit
    notes.update(id, { content: '' });
    expect(notes.get(id)!.content).toBe('');
    expect(notes.get(id)!.edited).toBeGreaterThan(1000);
    notes.update('missing', { title: 'x' });
    expect(notes.list()).toHaveLength(1);
  });
});

describe('plugins in the repository', () => {
  const root = path.resolve(__dirname, '../../../plugins');
  const web = path.resolve(__dirname, '../src');
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.name === 'node_modules' ? [] : f.isDirectory() ? files(path.join(dir, f.name)) : [path.join(dir, f.name)]));
  const imports = (file: string) => [...fs.readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'([^'\n]+)'/g)].map((m) => m[1]);

  it.each(fs.readdirSync(root))('%s follows the rules', async (id) => {
    const dir = path.join(root, id);
    const { default: m } = (await import(path.join(dir, 'manifest.ts'))) as { default: PluginManifest };
    expect(m).toMatchObject({ id, apiVersion: API_VERSION });
    expect(id).toMatch(/^[a-z0-9-]+$/);
    expect(fs.existsSync(path.join(dir, 'README.md'))).toBe(true);
    const allowed = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).dependencies);
    for (const file of files(dir).filter((f) => /\.tsx?$/.test(f))) {
      for (const from of imports(file)) {
        if (from.startsWith('.')) expect(path.resolve(path.dirname(file), from).startsWith(dir + path.sep), `${file} imports ${from}`).toBe(true);
        else {
          expect(builtinModules).not.toContain(from);
          expect(allowed, `${file} imports ${from}`).toContain(from.split('/').slice(0, from.startsWith('@') ? 2 : 1).join('/'));
        }
      }
    }
  });

  it('are never named by the app', () => {
    for (const file of files(web).filter((f) => /\.tsx?$/.test(f))) {
      for (const id of fs.readdirSync(root)) expect(fs.readFileSync(file, 'utf8').includes(id), `${file} mentions ${id}`).toBe(false);
    }
  });
});
