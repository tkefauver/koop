// Platform abstraction: web, Electron (desktop) and Capacitor (iOS/Android).
import { Capacitor, registerPlugin } from '@capacitor/core';

export interface DiscoveredRelay {
  id: string;
  name: string;
  urls: string[];
}

export interface NativeBridge {
  platform: 'electron' | 'ios' | 'android';
  localRelay?: () => Promise<{ port: number; urls: string[] } | null>;
  onRelays?: (cb: (relays: DiscoveredRelay[]) => void) => void;
  notify?: (title: string, body: string, noteId: string) => void;
  scheduleNotification?: (id: string, title: string, body: string, at: number) => void;
  cancelNotification?: (id: string) => void;
  onOpenNote?: (cb: (noteId: string) => void) => void;
  /** Links the OS hands the app (koop://pair…), including the one it was launched with. */
  onOpenUrl?: (cb: (url: string) => void) => void;
  onNew?: (cb: (kind: 'note' | 'list') => void) => void;
  /** Android's system back. The handler returns false when there was nothing to close, and the app is then sent to the background. */
  onBack?: (cb: () => boolean) => void;
}

declare global {
  interface Window {
    koopNative?: NativeBridge;
  }
}

let capBridge: NativeBridge | null | undefined;
const openNoteListeners = new Set<(id: string) => void>();

function capacitorBridge(): NativeBridge | null {
  if (capBridge !== undefined) return capBridge;
  if (!Capacitor.isNativePlatform()) return (capBridge = null);
  const platform = Capacitor.getPlatform() === 'ios' ? 'ios' : 'android';
  const bridge: NativeBridge = { platform };

  // LAN discovery through the ZeroConf (mDNS/NSD) plugin (capacitor-zeroconf).
  if (Capacitor.isPluginAvailable('ZeroConf')) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const zc = registerPlugin<any>('ZeroConf');
    bridge.onRelays = (cb) => {
      const found = new Map<string, DiscoveredRelay>();
      const handler = (res: { action: string; service: { name: string; port: number; ipv4Addresses?: string[]; txtRecord?: Record<string, string> } }) => {
        const s = res.service;
        const id = s.txtRecord?.id || s.name;
        if (res.action === 'removed') found.delete(id);
        else if (s.ipv4Addresses?.length) found.set(id, { id, name: s.txtRecord?.name || s.name, urls: s.ipv4Addresses.map((a) => `ws://${a}:${s.port}/koop`) });
        cb([...found.values()]);
      };
      try {
        const r = zc.watch({ type: '_koop._tcp.', domain: 'local.' }, handler);
        if (r && typeof r.then === 'function') r.catch(() => {});
        zc.addListener?.('discover', handler);
      } catch {
        /* plugin unavailable */
      }
    };
  }

  // koop:// links through @capacitor/app (registered in the native projects by apps/mobile/scripts/configure-native.mjs).
  if (Capacitor.isPluginAvailable('App')) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app = registerPlugin<any>('App');
    bridge.onOpenUrl = (cb) => {
      app.addListener?.('appUrlOpen', (e: { url?: string }) => e.url && cb(e.url));
      Promise.resolve(app.getLaunchUrl?.()).then((r: { url?: string } | undefined) => r?.url && cb(r.url)).catch(() => {});
    };
    bridge.onBack = (cb) => {
      app.addListener?.('backButton', () => {
        if (!cb()) app.minimizeApp?.();
      });
    };
  }

  // Native reminders through @capacitor/local-notifications.
  if (Capacitor.isPluginAvailable('LocalNotifications')) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ln = registerPlugin<any>('LocalNotifications');
    ln.addListener?.('localNotificationActionPerformed', (e: { notification?: { extra?: { noteId?: string } } }) => {
      const id = e.notification?.extra?.noteId;
      if (id) openNoteListeners.forEach((fn) => fn(id));
    });
    bridge.onOpenNote = (cb) => openNoteListeners.add(cb);
    const numId = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7) & 0x7fffffff;
    bridge.scheduleNotification = (id, title, body, at) => {
      Promise.resolve(ln.requestPermissions?.())
        .then(() => ln.schedule({ notifications: [{ id: numId(id), title, body, schedule: { at: new Date(at), allowWhileIdle: true }, extra: { noteId: id } }] }))
        .catch(() => {});
    };
    bridge.cancelNotification = (id) => void ln.cancel?.({ notifications: [{ id: numId(id) }] });
  }
  return (capBridge = bridge);
}

export function native(): NativeBridge | null {
  if (typeof window === 'undefined') return null;
  return window.koopNative ?? capacitorBridge();
}

export function platformName(): string {
  return native()?.platform ?? 'web';
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
