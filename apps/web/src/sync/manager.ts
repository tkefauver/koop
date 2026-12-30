// Wires the sync engine to every available transport and platform service.

import { DB, randomId } from '../core/db';
import { SyncEngine, PeerInfo, bestLink, blockId } from './engine';
import { RelayClient, RelayStatus } from './relay';
import { TabTransport } from './tabs';
import { deriveSpaceKeys, SecureLink, SpaceKeys } from './crypto';
import { native, platformName } from '../lib/platform';

export interface SyncConfig {
  enabled: boolean;
  space: string;
  name: string;
  relays: string[];
  webrtc: boolean;
  useDiscovered: boolean;
}

/**
 * The address of a discovered relay most likely to be on the real network. A
 * computer also announces its Docker/VM addresses, in no particular order; those
 * are usually in 172.16-31.x. Same ranking as lanAddresses() in the relay.
 */
export function bestRelayUrl(urls: string[]): string | undefined {
  const rank = (u: string) => (/\/\/192\.168\./.test(u) ? 0 : /\/\/10\./.test(u) ? 1 : /\/\/172\.(1[6-9]|2\d|3[01])\./.test(u) ? 3 : 2);
  return [...urls].sort((a, b) => rank(a) - rank(b))[0];
}

export type RelaySource = 'manual' | 'origin' | 'discovered' | 'local';

export interface RelayView {
  url: string;
  source: RelaySource;
  status: RelayStatus;
  name: string;
  peers: number;
  error: string;
}

export interface SyncStatus {
  enabled: boolean;
  relays: RelayView[];
  peers: Pick<PeerInfo, 'node' | 'name' | 'platform' | 'via' | 'lastSync'>[];
  lastActivity: number;
}

const CFG_KEY = 'koop:sync';

export function normalizeRelayUrl(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^[a-z]+:\/\//i.test(s)) s = `ws://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:') u.protocol = 'ws:';
    if (u.protocol === 'https:') u.protocol = 'wss:';
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return null;
    if (!u.port && u.protocol === 'ws:') u.port = '47474';
    if (u.pathname === '/' || !u.pathname) u.pathname = '/koop';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

export function parsePairing(input: string): { space: string; relays: string[] } | null {
  const s = input.trim();
  const m = s.match(/[#?&]pair=([a-z0-9]+)/i) || s.match(/[?&]s=([a-z0-9]+)/i);
  if (m) {
    const r = s.match(/[&?]r=([^&#\s]+)/);
    const relays = r ? decodeURIComponent(r[1]).split(',').map(normalizeRelayUrl).filter((x): x is string => !!x) : [];
    return { space: m[1].toLowerCase(), relays };
  }
  if (/^[a-z0-9]{12,64}$/i.test(s)) return { space: s.toLowerCase(), relays: [] };
  return null;
}

export class SyncManager {
  config: SyncConfig;
  engine: SyncEngine;
  private tabs: TabTransport | null = null;
  private relays = new Map<string, { client: RelayClient; source: RelaySource }>();
  private originRelay: string | null = null;
  private originLan: string[] = [];
  private discovered: string[] = [];
  private localRelays: string[] = [];
  private listeners = new Set<() => void>();
  private cached: SyncStatus | null = null;
  private started = false;
  /** Room name and encryption key derived from the current sync space. */
  private keys: SpaceKeys | null = null;

  constructor(private readonly db: DB) {
    this.config = this.loadConfig();
    this.engine = new SyncEngine(db, { space: this.config.space, name: this.config.name, platform: platformName() });
    this.engine.onChange(() => this.changed());
    // Another device in the space unpaired or blocked this one: leave the space
    // (notes on this device are kept) and start a new one of our own.
    this.engine.onLeaveRequest = (from, reason) => {
      this.newSpace();
      this.onRemoved?.(from.name, reason);
    };
  }

  /** Set by the app to tell the user this device was removed from a sync space. */
  onRemoved: ((byName: string, reason: string) => void) | null = null;

  /** Remove a device from this sync space. It keeps its notes and can be paired again. */
  unpair(node: string) {
    this.engine.removePeer(node, 'unpair');
  }

  /** Remove a device and refuse it from now on, on all of your devices, until unblocked. */
  block(node: string, name: string, platform: string) {
    // Ask it to leave first: saving the block disconnects it right away.
    this.engine.removePeer(node, 'block');
    setTimeout(() => this.db.set(blockId(node), 'block', { name, platform, at: Date.now(), deleted: false }), 350);
  }

  unblock(node: string) {
    this.db.set(blockId(node), 'block', { deleted: true });
  }

  blockedDevices(): { node: string; name: string; platform: string; at: number }[] {
    const out = [];
    for (const e of this.db.ents.values()) {
      if (e.k !== 'block' || e.f.deleted?.v === true) continue;
      out.push({ node: e.id.slice(4), name: String(e.f.name?.v ?? 'Unknown device'), platform: String(e.f.platform?.v ?? ''), at: Number(e.f.at?.v ?? 0) });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  private loadConfig(): SyncConfig {
    let c: Partial<SyncConfig> = {};
    try {
      c = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    } catch {
      /* ignore */
    }
    const cfg: SyncConfig = {
      enabled: c.enabled ?? true,
      space: c.space || randomId(20),
      name: c.name || defaultDeviceName(),
      relays: Array.isArray(c.relays) ? c.relays : [],
      webrtc: c.webrtc ?? true,
      useDiscovered: c.useDiscovered ?? true,
    };
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    return cfg;
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed() {
    this.cached = null;
    for (const fn of this.listeners) fn();
  }

  status(): SyncStatus {
    if (this.cached) return this.cached;
    this.cached = {
      enabled: this.config.enabled,
      relays: [...this.relays].map(([url, r]) => ({
        url,
        source: r.source,
        status: r.client.status,
        name: r.client.relayName,
        peers: r.client.peerCount,
        error: r.client.lastError,
      })),
      peers: [...this.engine.peers.values()].map((p) => ({ node: p.node, name: p.name, platform: p.platform, via: p.links.length ? bestLink(p.links).kind : p.via, lastSync: p.lastSync })),
      lastActivity: this.engine.lastActivity,
    };
    return this.cached;
  }

  async start() {
    if (this.started) return;
    this.started = true;
    this.startTransports();
    void this.detectOriginRelay();
    const n = native();
    if (n?.onRelays) {
      n.onRelays((list) => {
        this.discovered = list.flatMap((r) => bestRelayUrl(r.urls) ?? []);
        this.reconcileRelays();
      });
    }
    if (n?.localRelay) {
      try {
        const lr = await n.localRelay();
        if (lr) {
          this.localRelays = [`ws://127.0.0.1:${lr.port}/koop`];
          this.reconcileRelays();
        }
      } catch {
        /* ignore */
      }
    }
  }

  private startTransports() {
    if (!this.config.enabled) return;
    // Other tabs of this browser share its storage, so they talk in plain text.
    this.tabs = new TabTransport(this.config.space, (l) => this.engine.attach(l));
    this.tabs.start();
    const space = this.config.space;
    if (this.keys?.space === space) {
      this.reconcileRelays();
      return;
    }
    this.keys = null;
    void deriveSpaceKeys(space).then((k) => {
      if (this.config.space !== space) return; // the space changed meanwhile
      this.keys = k;
      this.reconcileRelays();
    });
  }

  private stopTransports() {
    this.engine.disconnectAll();
    this.tabs?.stop();
    this.tabs = null;
    for (const r of this.relays.values()) r.client.stop();
    this.relays.clear();
  }

  private async detectOriginRelay() {
    if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return;
    try {
      const res = await fetch(new URL('/koop/info', location.href), { cache: 'no-store' });
      const info = await res.json();
      if (info?.koop) {
        this.originRelay = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/koop`;
        if (Array.isArray(info.addresses) && info.port) this.originLan = info.addresses.map((a: string) => `ws://${a}:${info.port}/koop`);
        this.reconcileRelays();
      }
    } catch {
      /* not served by a relay */
    }
  }

  private wantedRelays(): Map<string, RelaySource> {
    const want = new Map<string, RelaySource>();
    if (!this.config.enabled) return want;
    for (const u of this.localRelays) want.set(u, 'local');
    if (this.originRelay) want.set(this.originRelay, 'origin');
    if (this.config.useDiscovered) for (const u of this.discovered) if (!want.has(u)) want.set(u, 'discovered');
    for (const u of this.config.relays) want.set(u, 'manual');
    return want;
  }

  private reconcileRelays() {
    const want = this.wantedRelays();
    for (const [url, r] of this.relays) {
      if (!want.has(url)) {
        r.client.stop();
        this.relays.delete(url);
      }
    }
    const keys = this.keys;
    // Relays are only used once the space's key is ready: everything sent
    // through them is encrypted, and they only learn the hashed room name.
    if (!keys || keys.space !== this.config.space) {
      this.changed();
      return;
    }
    for (const [url, source] of want) {
      const existing = this.relays.get(url);
      if (existing) {
        existing.source = source;
        continue;
      }
      const client = new RelayClient({
        url,
        space: keys.room,
        node: this.db.node,
        name: this.config.name,
        webrtc: this.config.webrtc,
        onLink: (l) => this.engine.attach(new SecureLink(l, keys)),
        onStatus: () => this.changed(),
      });
      this.relays.set(url, { client, source });
      client.start();
    }
    this.changed();
  }

  update(patch: Partial<SyncConfig>) {
    const prev = this.config;
    this.config = { ...prev, ...patch };
    localStorage.setItem(CFG_KEY, JSON.stringify(this.config));
    this.engine.opts = { space: this.config.space, name: this.config.name, platform: platformName() };
    const restart = prev.space !== this.config.space || prev.name !== this.config.name || prev.webrtc !== this.config.webrtc || prev.enabled !== this.config.enabled;
    if (restart) {
      this.stopTransports();
      this.startTransports();
    } else {
      this.reconcileRelays();
    }
    this.changed();
  }

  addRelay(input: string): boolean {
    const url = normalizeRelayUrl(input);
    if (!url) return false;
    if (!this.config.relays.includes(url)) this.update({ relays: [...this.config.relays, url] });
    return true;
  }

  removeRelay(url: string) {
    this.update({ relays: this.config.relays.filter((r) => r !== url) });
  }

  /** Join another device's sync space. Local notes are kept and merged into it. */
  join(space: string, relays: string[] = []) {
    const merged = [...new Set([...this.config.relays, ...relays])];
    this.update({ space, relays: merged });
  }

  newSpace() {
    this.update({ space: randomId(20) });
  }

  syncNow() {
    for (const r of this.relays.values()) r.client.kick();
    this.engine.resync();
  }

  /** Relay URLs another device could use to reach us. */
  async shareableRelays(): Promise<string[]> {
    const out = new Set<string>();
    const n = native();
    if (n?.localRelay) {
      const lr = await n.localRelay().catch(() => null);
      for (const u of lr?.urls ?? []) out.add(u);
    }
    if (this.originRelay && !/localhost|127\.0\.0\.1/.test(this.originRelay)) out.add(this.originRelay);
    for (const u of this.originLan) out.add(u);
    for (const u of this.config.relays) if (!/localhost|127\.0\.0\.1/.test(u)) out.add(u);
    return [...out];
  }

  /** A koop:// link for the Koop apps: opens the app directly and carries every relay address. */
  async appPairingLink(): Promise<string> {
    const relays = await this.shareableRelays();
    return `koop://pair#pair=${this.config.space}${relays.length ? `&r=${encodeURIComponent(relays.join(','))}` : ''}`;
  }

  /** A link that opens Koop (when served by a relay) and joins this space. */
  async pairingLink(): Promise<string> {
    const relays = await this.shareableRelays();
    const r = relays.length ? `&r=${encodeURIComponent(relays.join(','))}` : '';
    let base = 'koop://pair';
    const first = relays[0];
    if (first) base = first.replace(/^ws/, 'http').replace(/\/koop$/, '/');
    else if (/^https?:$/.test(location.protocol) && !/localhost|127\.0\.0\.1/.test(location.host)) base = location.origin + location.pathname;
    return `${base}#pair=${this.config.space}${r}`;
  }
}

function defaultDeviceName(): string {
  const p = platformName();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'device';
  if (p === 'electron') return `Koop desktop (${os})`;
  if (p === 'ios' || p === 'android') return `Koop on ${os}`;
  return `${browser} on ${os}`;
}
