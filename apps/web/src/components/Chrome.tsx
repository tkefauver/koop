// App chrome: header, sidebar, selection bar, search filters, toast.
import { useEffect, useRef } from 'react';
import {
  mdiMenu, mdiSortVariant, mdiCheck, mdiMagnify, mdiClose, mdiRefresh, mdiViewGridOutline, mdiViewAgendaOutline, mdiCogOutline, mdiLightbulbOutline,
  mdiBellOutline, mdiLabelOutline, mdiPencilOutline, mdiArchiveArrowDownOutline, mdiTrashCanOutline, mdiAccessPointNetwork,
  mdiAccessPointNetworkOff, mdiPin, mdiPinOutline, mdiBellPlusOutline, mdiPaletteOutline, mdiDotsVertical, mdiArchiveArrowUpOutline,
  mdiCheckboxMarkedOutline, mdiImageOutline, mdiBrushVariant, mdiLinkVariant, mdiMicrophoneOutline, mdiArrowLeft, mdiDeleteForeverOutline, mdiDeleteRestore, mdiUpdate,
} from '@mdi/js';
import { Icon, IconButton, MenuItem, Popover, usePopover } from './ui';
import { ColorPicker, LabelPicker, ReminderPicker } from './pickers';
import { db, getSnapshot, toast, openDialog, settings, sync, ui, useSettings, useSnapshot, useSyncStatus, useUI, View, type Settings } from '../state/app';
import * as A from '../lib/actions';
import { dismissUpdate, useUpdate } from '../lib/updates';
import { pickKeepImport } from '../lib/importKeep';
import { useContributions } from '../plugins/contributions';
import { COLORS } from '../lib/colors';
import { useDark } from '../lib/theme';
import * as M from '../core/model';
import { WORDMARK_SVG } from './wordmark';

const SORTS: [Settings['sort'], string][] = [
  ['custom', 'Custom order'],
  ['edited', 'Date modified'],
  ['created', 'Date created'],
  ['title', 'Title (A–Z)'],
];

export function Logo() {
  return <span className="logo" dangerouslySetInnerHTML={{ __html: WORDMARK_SVG }} />;
}

export function viewTitle(view: View, labelId: string | null, s: M.Snapshot) {
  switch (view) {
    case 'reminders': return 'Reminders';
    case 'archive': return 'Archive';
    case 'trash': return 'Trash';
    case 'search': return 'Search';
    case 'label': return s.labelById.get(labelId ?? '')?.name ?? 'Label';
    default: return 'Koop';
  }
}

export function Header() {
  const st = useSettings();
  const s = useSnapshot();
  const view = useUI((u) => u.view);
  const labelId = useUI((u) => u.labelId);
  const search = useUI((u) => u.search);
  const status = useSyncStatus();
  const searchRef = useRef<HTMLInputElement>(null);
  const gear = usePopover();
  const sortMenu = usePopover();
  const contrib = useContributions();

  const online = status.relays.some((r) => r.status === 'online');
  const peers = status.peers.length;
  const syncLabel = !status.enabled ? 'Sync off' : peers ? `Syncing with ${peers} device${peers === 1 ? '' : 's'}` : online ? 'Connected to relay — no other devices yet' : 'Not connected to other devices';

  const enterSearch = () => {
    if (ui.get().view !== 'search') ui.set({ view: 'search', selected: [] });
  };
  const exitSearch = () => {
    ui.set({ view: 'notes', search: { text: '', type: null, label: null, color: null } });
    searchRef.current?.blur();
  };

  useEffect(() => {
    const focus = () => searchRef.current?.focus();
    window.addEventListener('koop:focus-search', focus);
    return () => window.removeEventListener('koop:focus-search', focus);
  }, []);

  return (
    <header className={`app-header ${view === 'search' ? 'searching' : ''}`}>
      <div className="header-left">
        <IconButton icon={mdiMenu} label="Main menu" onClick={() => {
          if (window.innerWidth < 768) ui.set((u) => ({ drawerOpen: !u.drawerOpen }));
          else settings.set((x) => ({ sidebarPinned: !x.sidebarPinned }));
        }} />
        <button type="button" className="brand" onClick={() => ui.set({ view: 'notes', labelId: null })}>
          {view === 'notes' ? <Logo /> : <span className="brand-text">{viewTitle(view, labelId, s)}</span>}
        </button>
      </div>
      <div className="search-box" role="search">
        {view === 'search' ? (
          <IconButton icon={mdiArrowLeft} label="Close search" onClick={exitSearch} className="search-back" />
        ) : (
          <IconButton icon={mdiMagnify} label="Search" onClick={() => { enterSearch(); searchRef.current?.focus(); }} />
        )}
        <input
          ref={searchRef}
          type="search"
          placeholder="Search"
          aria-label="Search notes"
          value={search.text}
          onFocus={enterSearch}
          onChange={(e) => ui.set((u) => ({ search: { ...u.search, text: e.target.value } }))}
          onKeyDown={(e) => {
            if (e.key === 'Escape') exitSearch();
          }}
        />
        {view === 'search' && <IconButton icon={mdiClose} label="Clear search" onClick={exitSearch} />}
      </div>
      <div className="header-right">
        <IconButton className="mobile-search" icon={mdiMagnify} label="Search" onClick={() => { enterSearch(); setTimeout(() => searchRef.current?.focus(), 0); }} />
        <IconButton icon={mdiRefresh} label="Refresh / sync now" onClick={() => sync.syncNow()} />
        <IconButton
          className={`sync-indicator ${peers ? 'ok' : online ? 'relay' : 'off'}`}
          icon={status.enabled && (online || peers) ? mdiAccessPointNetwork : mdiAccessPointNetworkOff}
          label={syncLabel}
          onClick={() => openDialog({ kind: 'sync' })}
        />
        <IconButton ref={sortMenu.ref} className={st.sort !== 'custom' ? 'active-sort' : ''} icon={mdiSortVariant} label="Sort notes" onClick={sortMenu.toggle} />
        <Popover anchor={sortMenu.ref.current} open={sortMenu.open} onClose={sortMenu.close} placement="bottom-end" className="menu sort-menu">
          {SORTS.map(([id, name]) => (
            <MenuItem key={id} onClick={() => { sortMenu.close(); settings.set({ sort: id }); }}>
              <Icon path={mdiCheck} size={18} className={st.sort === id ? '' : 'invisible'} /> {name}
            </MenuItem>
          ))}
        </Popover>
        <IconButton icon={st.view === 'grid' ? mdiViewAgendaOutline : mdiViewGridOutline} label={st.view === 'grid' ? 'List view' : 'Grid view'} onClick={() => settings.set({ view: st.view === 'grid' ? 'list' : 'grid' })} />
        <IconButton ref={gear.ref} icon={mdiCogOutline} label="Settings" onClick={gear.toggle} />
        <Popover anchor={gear.ref.current} open={gear.open} onClose={gear.close} placement="bottom-end" className="menu">
          <MenuItem onClick={() => { gear.close(); openDialog({ kind: 'settings' }); }}>Settings</MenuItem>
          <MenuItem onClick={() => { gear.close(); openDialog({ kind: 'plugins' }); }}>Plugins</MenuItem>
          <MenuItem onClick={() => { gear.close(); openDialog({ kind: 'sync' }); }}>Devices &amp; sync</MenuItem>
          <MenuItem onClick={() => { gear.close(); settings.set({ theme: isDarkNow() ? 'light' : 'dark' }); }}>{isDarkNow() ? 'Disable dark theme' : 'Enable dark theme'}</MenuItem>
          <MenuItem onClick={() => { gear.close(); pickKeepImport(db, getSnapshot, toast); }}>Import from Google Keep</MenuItem>
          {contrib.importers().map((i) => <MenuItem key={i.key} onClick={() => { gear.close(); i.run(); }}>{i.title}</MenuItem>)}
          <MenuItem onClick={() => { gear.close(); openDialog({ kind: 'shortcuts' }); }}>Keyboard shortcuts</MenuItem>
          <MenuItem onClick={() => { gear.close(); openDialog({ kind: 'about' }); }}>About Koop</MenuItem>
        </Popover>
      </div>
    </header>
  );
}

const isDarkNow = () => document.documentElement.dataset.theme === 'dark';

export function Sidebar() {
  const s = useSnapshot();
  const view = useUI((u) => u.view);
  const labelId = useUI((u) => u.labelId);
  const drawer = useUI((u) => u.drawerOpen);
  const pinned = useSettings().sidebarPinned;

  const go = (v: View, lid: string | null = null) => {
    ui.set({ view: v, labelId: lid, drawerOpen: false, selected: [], search: { text: '', type: null, label: null, color: null } });
    window.scrollTo({ top: 0 });
  };
  const Item = ({ icon, text, active, onClick }: { icon: string; text: string; active: boolean; onClick: () => void }) => (
    <button type="button" className={`nav-item ${active ? 'active' : ''}`} onClick={onClick} title={text}>
      <Icon path={icon} />
      <span className="nav-text">{text}</span>
    </button>
  );
  return (
    <>
      {drawer && <div className="drawer-scrim" onClick={() => ui.set({ drawerOpen: false })} />}
      <nav className={`sidebar ${pinned ? 'expanded' : 'collapsed'} ${drawer ? 'drawer-open' : ''}`} aria-label="Main">
        <Item icon={mdiLightbulbOutline} text="Notes" active={view === 'notes'} onClick={() => go('notes')} />
        <Item icon={mdiBellOutline} text="Reminders" active={view === 'reminders'} onClick={() => go('reminders')} />
        {s.labels.map((l) => (
          <Item key={l.id} icon={mdiLabelOutline} text={l.name} active={view === 'label' && labelId === l.id} onClick={() => go('label', l.id)} />
        ))}
        <Item icon={mdiPencilOutline} text="Edit labels" active={false} onClick={() => { ui.set({ drawerOpen: false }); openDialog({ kind: 'labels' }); }} />
        <Item icon={mdiArchiveArrowDownOutline} text="Archive" active={view === 'archive'} onClick={() => go('archive')} />
        <Item icon={mdiTrashCanOutline} text="Trash" active={view === 'trash'} onClick={() => go('trash')} />
        <div className="sidebar-footer">Local-first • synced over your LAN</div>
      </nav>
    </>
  );
}

/** `visible` is every note in the current view, for "Select all". */
export function SelectionBar({ visible }: { visible: M.Note[] }) {
  const selected = useUI((u) => u.selected);
  const s = useSnapshot();
  const rem = usePopover();
  const col = usePopover();
  const more = usePopover();
  const lbl = usePopover();
  if (!selected.length) return null;
  const notes = selected.map((id) => s.noteById.get(id)).filter((n): n is M.Note => !!n);
  const ids = notes.map((n) => n.id);
  const clear = () => ui.set({ selected: [] });
  const inTrash = notes.some((n) => n.trashed);
  const allPinned = notes.every((n) => n.pinned);
  const allArchived = notes.every((n) => n.archived);
  const selectItems = (
    <>
      {visible.some((n) => !selected.includes(n.id)) && <MenuItem onClick={() => { more.close(); ui.set({ selected: visible.map((n) => n.id) }); }}>Select all</MenuItem>}
      <MenuItem onClick={() => { more.close(); clear(); }}>Deselect all</MenuItem>
    </>
  );
  return (
    <div className="selection-bar" role="toolbar" aria-label="Selected notes">
      <IconButton icon={mdiClose} label="Clear selection" onClick={clear} />
      <span className="sel-count">{ids.length} selected</span>
      <span className="grow" />
      {inTrash ? (
        <>
          <IconButton icon={mdiDeleteForeverOutline} label="Delete forever" onClick={() => A.deleteForever(ids)} />
          <IconButton icon={mdiDeleteRestore} label="Restore" onClick={() => { A.restore(ids); clear(); }} />
          <IconButton ref={more.ref} icon={mdiDotsVertical} label="More" onClick={more.toggle} />
          <Popover anchor={more.ref.current} open={more.open} onClose={more.close} placement="bottom-end" className="menu">
            {selectItems}
          </Popover>
        </>
      ) : (
        <>
          <IconButton icon={allPinned ? mdiPin : mdiPinOutline} label={allPinned ? 'Unpin' : 'Pin'} onClick={() => A.togglePin(ids)} />
          <IconButton ref={rem.ref} icon={mdiBellPlusOutline} label="Remind me" onClick={rem.toggle} />
          <IconButton ref={col.ref} icon={mdiPaletteOutline} label="Background options" onClick={col.toggle} />
          <IconButton icon={allArchived ? mdiArchiveArrowUpOutline : mdiArchiveArrowDownOutline} label={allArchived ? 'Unarchive' : 'Archive'} onClick={() => { A.archive(ids, !allArchived); clear(); }} />
          <IconButton ref={more.ref} icon={mdiDotsVertical} label="More" onClick={more.toggle} />
          <Popover anchor={rem.ref.current} open={rem.open} onClose={rem.close} placement="bottom-end">
            <ReminderPicker current={null} onSet={(r) => A.setReminder(ids, r)} onClose={rem.close} />
          </Popover>
          <Popover anchor={col.ref.current} open={col.open} onClose={col.close} placement="bottom-end">
            <ColorPicker color={notes[0]?.color ?? 'default'} bg={notes[0]?.bg ?? 'none'} onColor={(c) => A.setColor(ids, c)} onBg={(b) => A.setBackground(ids, b)} />
          </Popover>
          <Popover anchor={more.ref.current} open={more.open} onClose={more.close} placement="bottom-end" className="menu">
            {selectItems}
            <MenuItem onClick={() => { more.close(); A.trash(ids); clear(); }}>Delete notes</MenuItem>
            <MenuItem onClick={() => { more.close(); lbl.setOpen(true); }}>Change labels</MenuItem>
            <MenuItem onClick={() => { more.close(); A.copy(ids); clear(); }}>Make a copy</MenuItem>
          </Popover>
          <Popover anchor={more.ref.current} open={lbl.open} onClose={lbl.close} placement="bottom-end">
            <LabelPicker noteIds={ids} />
          </Popover>
        </>
      )}
    </div>
  );
}

const TYPES: { id: NonNullable<M.SearchFilter['type']>; label: string; icon: string }[] = [
  { id: 'reminders', label: 'Reminders', icon: mdiBellOutline },
  { id: 'lists', label: 'Lists', icon: mdiCheckboxMarkedOutline },
  { id: 'images', label: 'Images', icon: mdiImageOutline },
  { id: 'drawings', label: 'Drawings', icon: mdiBrushVariant },
  { id: 'urls', label: 'URLs', icon: mdiLinkVariant },
  { id: 'audio', label: 'Audio', icon: mdiMicrophoneOutline },
];

/** Filter tiles shown when search is focused but empty. */
export function SearchFilters() {
  const s = useSnapshot();
  const dark = useDark();
  const usedColors = new Set(s.notes.filter((n) => !n.trashed).map((n) => n.color));
  const set = (patch: Partial<M.SearchFilter>) => ui.set((u) => ({ search: { ...u.search, ...patch } }));
  const help = useContributions().searchHelp();
  const types = TYPES.filter((t) => s.notes.some((n) => M.matchesSearch(s, n, { text: '', type: t.id })));
  return (
    <div className="search-filters">
      {types.length > 0 && (
        <section>
          <h3>Types</h3>
          <div className="tiles">
            {types.map((t) => (
              <button key={t.id} type="button" className="tile type" onClick={() => set({ type: t.id })}>
                <Icon path={t.icon} size={32} />
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {s.labels.length > 0 && (
        <section>
          <h3>Labels</h3>
          <div className="tiles">
            {s.labels.map((l) => (
              <button key={l.id} type="button" className="tile label" onClick={() => set({ label: l.id })}>
                <Icon path={mdiLabelOutline} size={32} />
                <span>{l.name}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {usedColors.size > 0 && (
        <section>
          <h3>Colors</h3>
          <div className="color-tiles">
            {COLORS.filter((c) => usedColors.has(c.id)).map((c) => (
              <button
                key={c.id}
                type="button"
                className={`swatch big ${c.id === 'default' ? 'default' : ''}`}
                style={c.id === 'default' ? undefined : { background: dark ? c.dark : c.light }}
                title={c.name}
                aria-label={c.name}
                onClick={() => set({ color: c.id })}
              />
            ))}
          </div>
        </section>
      )}
      {help.length > 0 && (
        <section>
          <h3>Search tips</h3>
          <dl className="search-help">
            {help.map((h) => (
              <div key={h.example}>
                <dt><code>{h.example}</code></dt>
                <dd>{h.description}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}

export function ActiveFilters() {
  const search = useUI((u) => u.search);
  const s = useSnapshot();
  const set = (patch: Partial<M.SearchFilter>) => ui.set((u) => ({ search: { ...u.search, ...patch } }));
  const chips: { label: string; clear: () => void }[] = [];
  if (search.type) chips.push({ label: TYPES.find((t) => t.id === search.type)?.label ?? search.type, clear: () => set({ type: null }) });
  if (search.label) chips.push({ label: s.labelById.get(search.label)?.name ?? 'Label', clear: () => set({ label: null }) });
  if (search.color) chips.push({ label: COLORS.find((c) => c.id === search.color)?.name ?? search.color, clear: () => set({ color: null }) });
  if (!chips.length) return null;
  return (
    <div className="active-filters">
      {chips.map((c) => (
        <span key={c.label} className="chip">
          <span className="chip-main">{c.label}</span>
          <button type="button" className="chip-x" aria-label={`Remove filter ${c.label}`} onClick={c.clear}>
            <Icon path={mdiClose} size={14} />
          </button>
        </span>
      ))}
    </div>
  );
}

export function ToastView() {
  const t = useUI((u) => u.toast);
  if (!t) return null;
  return (
    <div className="toast" role="status">
      <span>{t.text}</span>
      {t.action && (
        <button type="button" className="text-btn toast-action" onClick={() => { t.action!.run(); ui.set({ toast: null }); }}>
          {t.action.label}
        </button>
      )}
      <IconButton small icon={mdiClose} label="Dismiss" onClick={() => ui.set({ toast: null })} />
    </div>
  );
}


/** Shown when a newer build exists: reload for the web app, download for installed apps. */
export function UpdateBanner() {
  const u = useUpdate();
  if (!u) return null;
  return (
    <div className="update-banner" role="status">
      <Icon path={mdiUpdate} size={20} />
      <span className="update-text">{u.kind === 'reload' ? 'A new version of Koop is ready.' : `Koop ${u.version} is available.`}</span>
      {u.kind === 'reload' ? (
        <button type="button" className="text-btn toast-action" onClick={() => location.reload()}>Reload</button>
      ) : (
        <a className="text-btn toast-action" href={u.url} target="_blank" rel="noreferrer" onClick={dismissUpdate}>Download</a>
      )}
      <button type="button" className="text-btn update-later" onClick={dismissUpdate}>Later</button>
    </div>
  );
}
