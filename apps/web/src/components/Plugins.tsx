// The Plugins screen: turn plugins on and off and change their settings.
import { useReducer, useEffect } from 'react';
import { mdiClose } from '@mdi/js';
import type { SettingDefinition, SettingValue } from '@koop/plugin-api';
import { Icon, IconButton, Modal, Toggle } from './ui';
import { closeDialog } from '../state/app';
import { plugins, pluginSettings, usePlugins } from '../plugins';
import type { PluginState } from '../plugins/host';

const GUIDES = 'https://github.com/tkefauver/koop/blob/main/plugins';

export function PluginsDialog() {
  const list = usePlugins();
  return (
    <Modal onClose={closeDialog} className="settings plugins" label="Plugins">
      <div className="dialog-head">
        <h2>Plugins</h2>
        <IconButton icon={mdiClose} label="Close" onClick={closeDialog} />
      </div>
      <p className="muted small">Plugins add features to Koop. Turning one on or off affects only this device, and never changes your notes.</p>
      {list.map((p) => <PluginRow key={p.manifest.id} plugin={p} />)}
    </Modal>
  );
}

function PluginRow({ plugin: { manifest: m, enabled, status, error } }: { plugin: PluginState }) {
  const defs = Object.entries(m.settings ?? {});
  const [, refresh] = useReducer((x: number) => x + 1, 0);
  useEffect(() => pluginSettings.subscribe((id) => { if (id === m.id) refresh(); }), [m.id]);
  return (
    <div className="plugin" data-plugin={m.id}>
      <div className="plugin-head">
        <Icon path={m.icon} />
        <div className="plugin-main">
          <strong>{m.name}</strong>
          <div className="muted small">{m.description}</div>
        </div>
        <input
          type="checkbox"
          className="switch"
          aria-label={m.name}
          checked={enabled}
          disabled={status === 'unavailable'}
          onChange={(e) => void plugins.setEnabled(m.id, e.target.checked)}
        />
      </div>
      {error && <div className="error" role="alert">{status === 'failed' ? `Couldn't start: ${error}` : error}</div>}
      {enabled && defs.length > 0 && (
        <div className="plugin-body">
          {defs.map(([key, def]) => (
            <Setting key={key} def={def} value={pluginSettings.get(m, key)} onChange={(v) => pluginSettings.set(m, key, v)} />
          ))}
        </div>
      )}
      <div className="plugin-actions">
        <a className="text-btn" href={`${GUIDES}/${m.id}/README.md`} target="_blank" rel="noreferrer">Guide</a>
        {status === 'failed' && <button type="button" className="text-btn" onClick={() => void plugins.retry(m.id)}>Try again</button>}
        {enabled && defs.length > 0 && <button type="button" className="text-btn" onClick={() => pluginSettings.reset(m)}>Reset settings</button>}
      </div>
    </div>
  );
}

function Setting({ def, value, onChange }: { def: SettingDefinition; value: SettingValue; onChange: (v: SettingValue) => void }) {
  const note = [def.description, def.scope === 'synced' ? 'Shared with your other devices.' : ''].filter(Boolean).join(' ');
  return (
    <>
      {def.type === 'boolean' ? (
        <Toggle label={def.label} checked={value as boolean} onChange={onChange} />
      ) : (
        <label className="toggle-row">
          <span>{def.label}</span>
          {def.type === 'select' ? (
            <select value={value as string} onChange={(e) => onChange(e.target.value)}>
              {def.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : def.type === 'number' ? (
            <input type="number" min={def.min} max={def.max} value={value as number} onChange={(e) => e.target.value && onChange(Number(e.target.value))} />
          ) : (
            <input type="text" placeholder={def.placeholder} value={value as string} onChange={(e) => onChange(e.target.value)} />
          )}
        </label>
      )}
      {note && <div className="muted small">{note}</div>}
    </>
  );
}
