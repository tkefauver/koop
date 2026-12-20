// Same-device transport: other tabs/windows of Koop on this origin.
import { Link } from './link';

interface TabMsg {
  from: string;
  to?: string;
  t: 'hi' | 'hi-back' | 'bye' | 'm';
  m?: unknown;
}

export class TabTransport {
  private ch: BroadcastChannel | null = null;
  private links = new Map<string, Link>();
  private readonly tabId = Math.random().toString(36).slice(2, 10);

  constructor(private readonly space: string, private readonly onLink: (l: Link) => void) {}

  start() {
    if (typeof BroadcastChannel === 'undefined') return;
    this.ch = new BroadcastChannel(`koop-sync-${this.space}`);
    this.ch.onmessage = (ev) => this.onMsg(ev.data as TabMsg);
    this.post({ t: 'hi' });
    addEventListener('pagehide', this.bye);
  }

  private bye = () => this.post({ t: 'bye' });

  private post(m: Omit<TabMsg, 'from'>) {
    this.ch?.postMessage({ ...m, from: this.tabId });
  }

  private onMsg(m: TabMsg) {
    if (!m || m.from === this.tabId || (m.to && m.to !== this.tabId)) return;
    if (m.t === 'hi') {
      this.ensure(m.from);
      this.post({ t: 'hi-back', to: m.from });
    } else if (m.t === 'hi-back') {
      this.ensure(m.from);
    } else if (m.t === 'bye') {
      const l = this.links.get(m.from);
      if (l) l.close();
    } else if (m.t === 'm') {
      this.ensure(m.from).onmessage?.(m.m);
    }
  }

  private ensure(other: string): Link {
    let l = this.links.get(other);
    if (l) return l;
    const link: Link = {
      id: `tab:${other}`,
      kind: 'tab',
      send: (msg) => this.post({ t: 'm', to: other, m: msg }),
      close: () => {
        if (this.links.get(other) !== link) return;
        this.links.delete(other);
        link.onclose?.();
      },
    };
    this.links.set(other, link);
    l = link;
    this.onLink(link);
    return l;
  }

  stop() {
    this.bye();
    removeEventListener('pagehide', this.bye);
    for (const l of [...this.links.values()]) l.close();
    this.ch?.close();
    this.ch = null;
  }
}
