import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  mdiClose, mdiCheck, mdiPlus, mdiLabel, mdiDeleteOutline, mdiPencilOutline, mdiContentCopy, mdiQrcodeScan, mdiMicrophone, mdiStop,
  mdiLanConnect, mdiDesktopClassic, mdiCellphone, mdiWeb, mdiTab, mdiDotsVertical, mdiDownload,
} from '@mdi/js';
import { Icon, IconButton, MenuItem, Modal, Popover, Toggle, usePopover } from './ui';
import { closeDialog, openDialog, db, getSnapshot, settings, sync, toast, ui, useSettings, useSnapshot, useSyncStatus, useUI } from '../state/app';
import * as M from '../core/model';
import { download, blobToDataUrl, saveFile } from '../lib/image';
import { pickKeepImport } from '../lib/importKeep';
import { useContributions } from '../plugins/contributions';
import { PluginsDialog } from './Plugins';
import { fmtAgo } from '../lib/time';
import { StorageUsage, storageUsage, resetKoop } from '../state/storage';
import { useMediaSrc } from '../lib/media';

const fmtBytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 2 : 0)} MB`);
import { parsePairing } from '../sync/manager';
import { isMac, platformName } from '../lib/platform';
import { Logo } from './Chrome';
import { DrawingDialog } from './Drawing';

export function Dialogs() {
  const d = useUI((u) => u.dialog);
  if (!d) return null;
  switch (d.kind) {
    case 'labels': return <EditLabels />;
    case 'shortcuts': return <Shortcuts />;
    case 'about': return <About />;
    case 'settings': return <SettingsDialog />;
    case 'plugins': return <PluginsDialog />;
    case 'sync': return <SyncDialog />;
    case 'drawing': return <DrawingDialog noteId={d.noteId} attId={d.attId} />;
    case 'audio': return <AudioRecorder noteId={d.noteId} />;
    case 'lightbox': return <Lightbox noteId={d.noteId} attId={d.attId} />;
    case 'confirm':
      return (
        <Modal onClose={closeDialog} className="confirm top" label="Confirm">
          <p>{d.text}</p>
          <div className="dialog-actions">
            <button type="button" className="text-btn" onClick={closeDialog}>Cancel</button>
            <button type="button" className="text-btn primary" autoFocus onClick={() => { closeDialog(); d.run(); }}>{d.confirm}</button>
          </div>
        </Modal>
      );
    case 'pair':
      return (
        <Modal onClose={closeDialog} className="confirm" label="Join sync space">
          <h2>Sync with another device?</h2>
          <p>This device will join the sync space from the link{d.relays.length ? ` and connect through ${d.relays.join(', ')}` : ''}. Notes already on this device are kept and merged.</p>
          <div className="dialog-actions">
            <button type="button" className="text-btn" onClick={closeDialog}>Cancel</button>
            <button type="button" className="text-btn primary" onClick={() => { sync.join(d.space, d.relays); closeDialog(); toast('Joined sync space'); }}>Join</button>
          </div>
        </Modal>
      );
  }
}

// ------------------------------------------------------------------ labels

function EditLabels() {
  const s = useSnapshot();
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const create = () => {
    if (!name.trim()) return;
    if (s.labels.some((l) => l.name.toLowerCase() === name.trim().toLowerCase())) {
      setErr('Label already exists');
      return;
    }
    M.createLabel(db, s, name);
    setName('');
    setErr('');
  };
  return (
    <Modal onClose={closeDialog} className="edit-labels" label="Edit labels">
      <h2>Edit labels</h2>
      <div className="label-edit-row">
        <IconButton small icon={name ? mdiClose : mdiPlus} label={name ? 'Cancel' : 'Create label'} onClick={() => setName('')} />
        <input autoFocus placeholder="Create new label" value={name} maxLength={50} onChange={(e) => { setName(e.target.value); setErr(''); }} onKeyDown={(e) => e.key === 'Enter' && create()} />
        <IconButton small icon={mdiCheck} label="Create label" onClick={create} />
      </div>
      {err && <div className="error">{err}</div>}
      <div className="label-edit-list">
        {s.labels.map((l) => <LabelRow key={l.id} label={l} />)}
      </div>
      <div className="dialog-actions">
        <button type="button" className="text-btn" onClick={closeDialog}>Done</button>
      </div>
    </Modal>
  );
}

function LabelRow({ label }: { label: M.Label }) {
  const [v, setV] = useState(label.name);
  const [hover, setHover] = useState(false);
  useEffect(() => setV(label.name), [label.name]);
  const commit = () => {
    if (v.trim() === label.name) return;
    if (!M.renameLabel(db, getSnapshot(), label.id, v)) {
      toast('Label name is empty or already exists');
      setV(label.name);
    }
  };
  return (
    <div className="label-edit-row" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <IconButton
        small
        icon={hover ? mdiDeleteOutline : mdiLabel}
        label="Delete label"
        onClick={() => ui.set({ dialog: { kind: 'confirm', text: "We'll delete this label and remove it from all of your notes. Your notes won't be deleted.", confirm: 'Delete', run: () => { M.deleteLabel(db, getSnapshot(), label.id); ui.set({ dialog: { kind: 'labels' } }); } } })}
      />
      <input value={v} maxLength={50} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} aria-label="Label name" />
      <IconButton small icon={mdiPencilOutline} label="Rename label" onClick={(e) => ((e.currentTarget.previousSibling as HTMLInputElement)?.focus())} />
    </div>
  );
}

// ------------------------------------------------------------------ shortcuts

const MOD = isMac ? '⌘' : 'Ctrl';
const SHORTCUTS: [string, [string, string][]][] = [
  ['Navigation', [['j / k', 'Next / previous note'], ['Shift + j / k', 'Move note to next / previous position'], ['Enter', 'Open focused note'], ['↑ / ↓', 'Previous / next list item']]],
  ['Application', [['c', 'Compose a new note'], ['l', 'Compose a new list'], ['/', 'Search notes'], [`${MOD} + a`, 'Select all notes'], [`${MOD} + g`, 'Toggle grid / list view'], ['?', 'Open keyboard shortcuts']]],
  ['Actions', [['e', 'Archive note'], ['#', 'Delete note'], ['f', 'Pin or unpin note'], ['x', 'Select note'], [`${MOD} + Shift + 8`, 'Toggle checkboxes'], [`Esc or ${MOD} + Enter`, 'Finish editing']]],
  ['Editing', [[`${MOD} + ] / [`, 'Indent / dedent list item'], ['Tab / Shift + Tab', 'Indent / dedent list item'], [`${MOD} + b / i / u`, 'Bold / italic / underline']]],
];

const REPO = 'https://github.com/tkefauver/koop';
const PLATFORM_LABEL: Record<string, string> = { electron: 'Desktop app', android: 'Android app', ios: 'iOS app', web: 'Web' };

function About() {
  const commit = __KOOP_COMMIT__;
  const built = new Date(__KOOP_BUILT__);
  const platform = PLATFORM_LABEL[platformName()] ?? platformName();
  const info = `Koop ${__KOOP_VERSION__}${commit ? ` (${commit})` : ''} · ${platform} · built ${built.toISOString().slice(0, 10)}`;
  return (
    <Modal onClose={closeDialog} className="about" label="About Koop">
      <div className="dialog-head">
        <span className="logo about-logo"><Logo /></span>
        <IconButton icon={mdiClose} label="Close" onClick={closeDialog} />
      </div>
      <p className="about-version">Version {__KOOP_VERSION__}</p>
      <p className="muted small">Local-first notes that sync directly between your devices on your own network. No cloud, no account.</p>
      <dl className="about-facts">
        <dt>Build</dt><dd>{commit ? <a href={`${REPO}/commit/${commit}`} target="_blank" rel="noreferrer"><code>{commit}</code></a> : 'local'}</dd>
        <dt>Built</dt><dd>{built.toLocaleString()}</dd>
        <dt>Platform</dt><dd>{platform}</dd>
      </dl>
      <div className="dialog-actions">
        <a className="text-btn" href={`${REPO}/releases/tag/v${__KOOP_VERSION__}`} target="_blank" rel="noreferrer">Release notes</a>
        <button type="button" className="text-btn" onClick={() => navigator.clipboard?.writeText(info).then(() => toast('Version info copied'))}>Copy version info</button>
        <button type="button" className="text-btn primary" autoFocus onClick={closeDialog}>Close</button>
      </div>
    </Modal>
  );
}

function Shortcuts() {
  return (
    <Modal onClose={closeDialog} className="shortcuts" label="Keyboard shortcuts">
      <div className="dialog-head">
        <h2>Keyboard shortcuts</h2>
        <IconButton icon={mdiClose} label="Close" onClick={closeDialog} />
      </div>
      <div className="shortcut-cols">
        {SHORTCUTS.map(([group, list]) => (
          <section key={group}>
            <h3>{group}</h3>
            {list.map(([k, d]) => (
              <div className="shortcut" key={k}>
                <span>{d}</span>
                <kbd>{k}</kbd>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ settings

function SettingsDialog() {
  const st = useSettings();
  const fileRef = useRef<HTMLInputElement>(null);
  const contrib = useContributions();
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  useEffect(() => {
    void storageUsage(db).then(setUsage);
  }, []);
  return (
    <Modal onClose={closeDialog} className="settings" label="Settings">
      <div className="dialog-head">
        <h2>Settings</h2>
        <IconButton icon={mdiClose} label="Close" onClick={closeDialog} />
      </div>
      <section>
        <h3>Notes and lists</h3>
        <Toggle label="Add new items to the bottom" checked={st.addToBottom} onChange={(v) => settings.set({ addToBottom: v })} />
        <Toggle label="Move checked items to the bottom" checked={st.moveCheckedToBottom} onChange={(v) => settings.set({ moveCheckedToBottom: v })} />
        <Toggle label="Display rich link previews" checked={st.linkPreviews} onChange={(v) => settings.set({ linkPreviews: v })} />
        <Toggle label="Notify me when a new version is available" checked={st.checkUpdates} onChange={(v) => settings.set({ checkUpdates: v })} />
      </section>
      <section>
        <h3>Theme</h3>
        <label className="toggle-row">
          <span>Theme</span>
          <select value={st.theme} onChange={(e) => settings.set({ theme: e.target.value as typeof st.theme })}>
            <option value="system">System default</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      </section>
      <section>
        <h3>Reminder defaults</h3>
        {(['morning', 'afternoon', 'evening'] as const).map((k) => (
          <label className="toggle-row" key={k}>
            <span>{k[0].toUpperCase() + k.slice(1)}</span>
            <input type="time" value={st[k]} onChange={(e) => e.target.value && settings.set({ [k]: e.target.value })} />
          </label>
        ))}
      </section>
      <section>
        <h3>Plugins</h3>
        <div className="toggle-row">
          <span>Turn extra features on or off</span>
          <button type="button" className="text-btn" onClick={() => openDialog({ kind: 'plugins' })}>Manage plugins</button>
        </div>
      </section>
      <section>
        <h3>Data</h3>
        <div className="toggle-row">
          <span>Storage used on this device</span>
          <span className="muted">
            {usage?.used == null ? '…' : fmtBytes(usage.used)}
            {usage?.quota ? ` of ${fmtBytes(usage.quota)} available` : ''}
          </span>
        </div>
        {usage && (
          <div className="muted small">
            {usage.kind === 'localstorage'
              ? 'This browser has no IndexedDB, so notes are kept in localStorage (about 5 MB).'
              : usage.persisted === null
                ? 'Stored in IndexedDB in the app’s data on this device.'
                : usage.persisted
                ? 'Stored in IndexedDB. The browser keeps it permanently.'
                : 'Stored in IndexedDB. The browser may clear it if the device runs low on space; installing Koop as an app makes that less likely.'}
          </div>
        )}
        <div className="button-row">
          <button type="button" className="text-btn" onClick={async () => download(`koop-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await M.exportData(db)))}>Export backup</button>
          <button type="button" className="text-btn" onClick={() => fileRef.current?.click()}>Import backup</button>
          <button type="button" className="text-btn" onClick={() => pickKeepImport(db, getSnapshot, toast)}>Import from Google Keep (Takeout zip)</button>
          {contrib.importers().map((i) => <button key={i.key} type="button" className="text-btn" onClick={i.run}>{i.longTitle}</button>)}
        </div>
        <h3 className="reset-heading">Reset</h3>
        <div className="muted small">Resets affect only this device. Your other devices keep their notes.</div>
        <div className="button-row">
          {RESETS.map(([what, label, text]) => (
            <button key={what} type="button" className="text-btn danger" onClick={() => ui.set({ dialog: { kind: 'confirm', text, confirm: label, run: () => resetKoop(what) } })}>{label}</button>
          ))}
        </div>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            const n = M.importData(db, JSON.parse(await f.text()));
            toast(`Imported ${n} records`);
          } catch (err) {
            toast(String((err as Error).message || err));
          }
        }} />
      </section>
    </Modal>
  );
}

// ------------------------------------------------------------------ devices & sync

const platformIcon = (p: string) => (p === 'electron' ? mdiDesktopClassic : p === 'ios' || p === 'android' ? mdiCellphone : mdiWeb);
const VIA: Record<string, string> = { rtc: 'Direct (WebRTC)', relay: 'Via relay', tab: 'Same device', mem: 'Memory' };

function DeviceMenu({ node, name, platform }: { node: string; name: string; platform: string }) {
  const pop = usePopover();
  const confirm = (text: string, label: string, run: () => void) =>
    ui.set({ dialog: { kind: 'confirm', text, confirm: label, run: () => { run(); ui.set({ dialog: { kind: 'sync' } }); } } });
  return (
    <>
      <IconButton ref={pop.ref} small icon={mdiDotsVertical} label={`Options for ${name}`} onClick={pop.toggle} />
      <Popover anchor={pop.ref.current} open={pop.open} onClose={pop.close} placement="bottom-end">
        <MenuItem onClick={() => { pop.close(); confirm(`Unpair ${name}? It leaves this sync space and stops syncing with your devices. Its notes stay on it, and you can pair it again later.`, 'Unpair', () => { sync.unpair(node); toast(`${name} unpaired`); }); }}>
          Unpair
        </MenuItem>
        <MenuItem onClick={() => { pop.close(); confirm(`Block ${name}? It's unpaired and none of your devices will sync with it again, even if it scans a pairing code, until you unblock it.`, 'Block', () => { sync.block(node, name, platform); toast(`${name} blocked`); }); }}>
          Block
        </MenuItem>
      </Popover>
    </>
  );
}

function SyncDialog() {
  const status = useSyncStatus();
  useSnapshot(); // re-render when the block list changes
  const blocked = sync.blockedDevices();
  const cfg = sync.config;
  const [name, setName] = useState(cfg.name);
  const [relay, setRelay] = useState('');
  const [pairInput, setPairInput] = useState('');
  const [link, setLink] = useState('');
  const [appLink, setAppLink] = useState('');
  const [qrFor, setQrFor] = useState<'app' | 'browser'>('app');
  const [qr, setQr] = useState('');
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    let live = true;
    void Promise.all([sync.pairingLink(), sync.appPairingLink()]).then(async ([web, app]) => {
      if (!live) return;
      setLink(web);
      setAppLink(app);
      setQr(await QRCode.toDataURL(qrFor === 'app' ? app : web, { margin: 1, width: 220 }));
    });
    return () => {
      live = false;
    };
  }, [cfg.space, status.relays.length, qrFor]);
  // The link box shows the same link as the QR code.
  const shown = qrFor === 'app' ? appLink : link;
  const hosts = [...new Set(decodeURIComponent(appLink.split('&r=')[1] ?? '').split(',').map((u) => u.replace(/^wss?:\/\//, '').replace(/\/koop$/, '')).filter(Boolean))];

  const join = (text: string) => {
    const p = parsePairing(text);
    if (!p) {
      toast('That is not a Koop pairing link or code');
      return;
    }
    sync.join(p.space, p.relays);
    setPairInput('');
    toast('Joined sync space — notes will merge');
  };

  return (
    <Modal onClose={closeDialog} className="sync-dialog" label="Devices and sync">
      <div className="dialog-head">
        <h2>Devices &amp; sync</h2>
        <IconButton icon={mdiClose} label="Close" onClick={closeDialog} />
      </div>
      <p className="muted small">
        Koop keeps every note on this device and syncs directly with your other devices on the same network — no cloud account. Devices in the same <b>sync space</b> exchange changes through a Koop relay (the desktop app runs one automatically) and switch to a direct WebRTC connection when possible.
      </p>

      <section>
        <Toggle label="Sync enabled" checked={cfg.enabled} onChange={(v) => sync.update({ enabled: v })} />
        <label className="toggle-row">
          <span>This device's name</span>
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== cfg.name && sync.update({ name: name.trim() })} />
        </label>
      </section>

      <section>
        <h3>Connected devices</h3>
        {status.peers.length === 0 && <div className="muted small">No other devices connected yet.</div>}
        {status.peers.map((p) => (
          <div className="device-row" key={p.node}>
            <Icon path={p.via === 'tab' ? mdiTab : platformIcon(p.platform)} />
            <div className="grow">
              <div>{p.name}</div>
              <div className="muted small">{VIA[p.via] ?? p.via} • synced {fmtAgo(p.lastSync)}</div>
            </div>
            {p.via !== 'tab' && <DeviceMenu node={p.node} name={p.name} platform={p.platform} />}
          </div>
        ))}
      </section>

      {blocked.length > 0 && (
        <section>
          <h3>Blocked devices</h3>
          <p className="muted small">These devices can't sync with any of your devices, even with a pairing link. Unblock one to allow it to pair again.</p>
          {blocked.map((b) => (
            <div className="device-row" key={b.node}>
              <Icon path={platformIcon(b.platform)} />
              <div className="grow">
                <div>{b.name}</div>
                <div className="muted small">Blocked {fmtAgo(b.at)}</div>
              </div>
              <button type="button" className="text-btn" onClick={() => { sync.unblock(b.node); toast(`${b.name} unblocked. Pair it again to resume syncing.`); }}>
                Unblock
              </button>
            </div>
          ))}
        </section>
      )}

      <section className="pair-section">
        <h3>Add a device</h3>
        <div className="pair-grid">
          {qr && <img className="qr" src={qr} alt="Pairing QR code" width={180} height={180} />}
          <div className="grow">
            <div className="seg" role="radiogroup" aria-label="QR code is for">
              <button type="button" role="radio" aria-checked={qrFor === 'app'} className={qrFor === 'app' ? 'on' : ''} onClick={() => setQrFor('app')}>Koop app</button>
              <button type="button" role="radio" aria-checked={qrFor === 'browser'} className={qrFor === 'browser' ? 'on' : ''} onClick={() => setQrFor('browser')}>Web browser</button>
            </div>
            <p className="small">
              {qrFor === 'app'
                ? 'Scan with the camera on a device that has the Koop app installed. It opens Koop and joins this sync space.'
                : 'For a device without the app: scanning opens Koop in its web browser and joins this sync space.'}
            </p>
            {link && !link.includes('&r=') && (
              <p className="small warn" role="note">
                <b>Other devices can't reach this one yet.</b> It isn't connected to a Koop relay, so a device that scans this code joins the sync space but has nothing to connect to. On this computer, run the Koop desktop app (it has a relay built in), or run <code>npm run relay</code> and open Koop from the address it prints, then scan again.
              </p>
            )}
            <div className="copy-row">
              <input readOnly value={shown} aria-label="Pairing link" onFocus={(e) => e.currentTarget.select()} />
              <IconButton small icon={mdiContentCopy} label="Copy link" onClick={() => navigator.clipboard?.writeText(shown).then(() => toast('Link copied'))} />
            </div>
            <div className="muted small">Sync space: <code>{cfg.space}</code></div>
            {hosts.length > 0 && (
              <p className="muted small">
                Other devices reach this one at <code>{hosts.join(', ')}</code>. If they can't connect, check that they're on the same Wi-Fi network and that this computer's firewall allows Koop (TCP port {hosts[0].split(':')[1] ?? '47474'}). To test, open <code>http://{hosts[0]}/koop/info</code> in the other device's browser.
              </p>
            )}
          </div>
        </div>
        <h3>Join another device</h3>
        <div className="copy-row">
          <input placeholder="Paste a pairing link or sync code" value={pairInput} onChange={(e) => setPairInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && join(pairInput)} />
          <button type="button" className="text-btn" onClick={() => join(pairInput)}>Join</button>
          {'BarcodeDetector' in window && !!navigator.mediaDevices && (
            <IconButton small icon={mdiQrcodeScan} label="Scan QR code" onClick={() => setScanning(true)} />
          )}
        </div>
        {scanning && <QrScanner onResult={(t) => { setScanning(false); join(t); }} onCancel={() => setScanning(false)} />}
        <button type="button" className="text-btn small-btn" onClick={() => ui.set({ dialog: { kind: 'confirm', text: 'Start a new, empty sync space? This device will stop syncing with your other devices until you pair them again. Notes on this device are kept.', confirm: 'Start new space', run: () => sync.newSpace() } })}>
          Leave and start a new sync space
        </button>
      </section>

      <section>
        <h3>Relays</h3>
        {status.relays.length === 0 && (
          <div className="muted small">
            No relay yet. Install the Koop desktop app on a computer on your network, or run <code>npx koop-relay</code> (from this project: <code>npm run relay</code>) and add its address below.
          </div>
        )}
        {status.relays.map((r) => (
          <div className="device-row" key={r.url}>
            <Icon path={mdiLanConnect} className={`relay-${r.status}`} />
            <div className="grow">
              <div>{r.name || r.url}</div>
              <div className="muted small">{r.url} • {r.source} • {r.status}{r.status === 'online' ? ` • ${r.peers} peer${r.peers === 1 ? '' : 's'}` : ''}</div>
            </div>
            {r.source === 'manual' && <IconButton small icon={mdiDeleteOutline} label="Remove relay" onClick={() => sync.removeRelay(r.url)} />}
          </div>
        ))}
        <div className="copy-row">
          <input placeholder="Add relay, e.g. 192.168.1.20:47474" value={relay} onChange={(e) => setRelay(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { if (sync.addRelay(relay)) setRelay(''); else toast('Invalid relay address'); } }} />
          <button type="button" className="text-btn" onClick={() => { if (sync.addRelay(relay)) setRelay(''); else toast('Invalid relay address'); }}>Add</button>
        </div>
        <Toggle label="Connect to relays discovered on the network" checked={cfg.useDiscovered} onChange={(v) => sync.update({ useDiscovered: v })} />
        <Toggle label="Use direct WebRTC connections" checked={cfg.webrtc} onChange={(v) => sync.update({ webrtc: v })} />
      </section>
    </Modal>
  );
}

function QrScanner({ onResult, onCancel }: { onResult: (t: string) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let done = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const detector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
        timer = setInterval(async () => {
          if (done || !video.current) return;
          const codes = await detector.detect(video.current).catch(() => []);
          if (codes[0]?.rawValue) {
            done = true;
            onResult(codes[0].rawValue);
          }
        }, 300);
      } catch {
        toast('Camera not available');
        onCancel();
      }
    })();
    return () => {
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult, onCancel]);
  return (
    <div className="qr-scanner">
      <video ref={video} playsInline muted />
      <button type="button" className="text-btn" onClick={onCancel}>Cancel</button>
    </div>
  );
}

// ------------------------------------------------------------------ media

function LightboxImage({ att }: { att: M.Att }) {
  const src = useMediaSrc(att);
  return src ? <img src={src} alt="" /> : <div className="att-pending" role="img" aria-label="Image syncing from another device" />;
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };

async function downloadImage(att: M.Att, title: string, idx: number) {
  const hash = att.blob?.$blob;
  const blob = hash ? await db.blobs.get(hash) : att.data ? await (await fetch(att.data)).blob() : null;
  if (!blob) {
    toast('This image is still syncing from another device');
    return;
  }
  const base = (title.trim() || 'Koop image').replace(/[\\/:*?"<>|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Koop image';
  try {
    await saveFile(`${base} ${idx + 1}.${EXT[blob.type] ?? 'jpg'}`, blob);
  } catch {
    toast("Couldn't save the image");
  }
}

const KEEP_BACKUP = ' Export a backup first if you might want them back.';
const RESETS: ['settings' | 'data' | 'all', string, string][] = [
  ['settings', 'Reset settings', 'Reset all settings on this device to their defaults? Your notes and sync pairing are kept.'],
  ['data', 'Erase data', 'Erase all notes, labels, images and recordings on this device and unpair it from your other devices? Notes that only exist here are lost for good. Your other devices keep their notes.' + KEEP_BACKUP],
  ['all', 'Reset everything', 'Reset Koop on this device to a fresh install? This erases all notes and media, unpairs the device and resets every setting. Your other devices keep their notes.' + KEEP_BACKUP],
];

function Lightbox({ noteId, attId }: { noteId: string; attId: string }) {
  const s = useSnapshot();
  const atts = M.attsOf(s, noteId).filter((a) => a.type === 'image');
  const [idx, setIdx] = useState(Math.max(0, atts.findIndex((a) => a.id === attId)));
  const att = atts[idx];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setIdx((i) => Math.min(atts.length - 1, i + 1));
      if (e.key === 'ArrowLeft') setIdx((i) => Math.max(0, i - 1));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [atts.length]);
  if (!att) {
    closeDialog();
    return null;
  }
  return (
    <Modal onClose={closeDialog} className="lightbox top" label="Image">
      <div className="lightbox-bar">
        <IconButton icon={mdiClose} label="Close" onClick={closeDialog} />
        <span className="grow">{idx + 1} / {atts.length}</span>
        <IconButton icon={mdiDownload} label="Download image" onClick={() => void downloadImage(att, s.noteById.get(noteId)?.title ?? '', idx)} />
        <IconButton icon={mdiDeleteOutline} label="Delete image" onClick={() => { M.deleteAttachment(db, att.id, noteId); if (atts.length <= 1) closeDialog(); else setIdx((i) => Math.max(0, i - 1)); }} />
      </div>
      <LightboxImage att={att} />
    </Modal>
  );
}

function AudioRecorder({ noteId }: { noteId: string }) {
  const [state, setState] = useState<'idle' | 'recording' | 'error'>('idle');
  const [secs, setSecs] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const MAX = 120;

  useEffect(() => () => rec.current?.stream.getTracks().forEach((t) => t.stop()), []);
  useEffect(() => {
    if (state !== 'recording') return;
    const t = setInterval(() => setSecs((s) => {
      if (s + 1 >= MAX) rec.current?.stop();
      return s + 1;
    }), 1000);
    return () => clearInterval(t);
  }, [state]);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported(m));
      const r = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 24000 });
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const data = await blobToDataUrl(new Blob(chunks, { type: r.mimeType }));
        M.addAttachment(db, noteId, 'audio', data);
        closeDialog();
      };
      rec.current = r;
      r.start();
      setSecs(0);
      setState('recording');
    } catch {
      setState('error');
    }
  };

  return (
    <Modal onClose={() => { rec.current?.state === 'recording' ? rec.current.stop() : closeDialog(); }} className="confirm top" label="Record audio">
      <h2>Add recording</h2>
      {state === 'error' && <p>Microphone is not available. Koop needs a secure context (https, localhost or the app) to record.</p>}
      {state === 'idle' && <p>Recordings are stored on this device and synced to your others (up to {MAX / 60} minutes).</p>}
      {state === 'recording' && <p className="recording"><span className="rec-dot" /> Recording… {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</p>}
      <div className="dialog-actions">
        <button type="button" className="text-btn" onClick={closeDialog}>Cancel</button>
        {state !== 'recording' ? (
          <button type="button" className="text-btn primary" onClick={start}><Icon path={mdiMicrophone} size={18} /> Record</button>
        ) : (
          <button type="button" className="text-btn primary" onClick={() => rec.current?.stop()}><Icon path={mdiStop} size={18} /> Stop &amp; save</button>
        )}
      </div>
    </Modal>
  );
}
