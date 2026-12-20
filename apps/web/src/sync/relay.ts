// LAN transport: connects to a Koop relay over WebSocket. For every other
// device in the same sync space it creates one Link. Messages first travel via
// the relay; meanwhile the two devices negotiate a direct WebRTC data channel
// (signaling through the relay, host candidates only — no internet needed).
// Once the channel opens, the Link transparently switches to it, falling back
// to the relay if the channel ever drops.

import { Framer, Link, LinkKind } from './link';

export type RelayStatus = 'connecting' | 'online' | 'offline';

export interface RelayOptions {
  url: string; // ws://host:port/koop
  space: string;
  node: string;
  name: string;
  onLink: (l: Link) => void;
  onStatus?: () => void;
  webrtc?: boolean;
}

type Signal = { k: 'm'; m: string } | { k: 'sdp'; sdp: RTCSessionDescriptionInit } | { k: 'ice'; c: RTCIceCandidateInit };

export class RelayClient {
  status: RelayStatus = 'connecting';
  relayName = '';
  lastError = '';
  private ws: WebSocket | null = null;
  private peers = new Map<string, RelayPeer>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(readonly opts: RelayOptions) {}

  get peerCount() {
    return this.peers.size;
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  private setStatus(s: RelayStatus) {
    this.status = s;
    this.opts.onStatus?.();
  }

  private connect() {
    if (this.stopped) return;
    this.setStatus('connecting');
    const u = new URL(this.opts.url);
    u.searchParams.set('room', this.opts.space);
    u.searchParams.set('peer', this.opts.node);
    u.searchParams.set('name', this.opts.name);
    let ws: WebSocket;
    try {
      ws = new WebSocket(u.toString());
    } catch (e) {
      this.lastError = String(e);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.lastError = '';
      this.setStatus('online');
      this.ping = setInterval(() => this.raw({ t: 'ping' }), 25000);
    };
    ws.onmessage = (ev) => this.onMessage(String(ev.data));
    ws.onerror = () => {
      this.lastError = 'Could not reach relay';
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.ping) clearInterval(this.ping);
      for (const p of [...this.peers.values()]) p.close();
      this.peers.clear();
      this.setStatus('offline');
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    const delay = Math.min(30000, 1000 * 2 ** this.retry++) + Math.random() * 500;
    this.timer = setTimeout(() => this.connect(), delay);
  }

  /** Reconnect immediately (e.g. user pressed refresh). */
  kick() {
    if (this.status === 'online' || this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.retry = 0;
    if (!this.ws) this.connect();
  }

  raw(obj: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  sendTo(peer: string, d: Signal) {
    this.raw({ to: peer, d });
  }

  private onMessage(data: string) {
    let m: { t?: string; from?: string; d?: Signal; peers?: { id: string; name: string }[]; id?: string; relay?: { name: string } };
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (m.t === 'peers') {
      this.relayName = m.relay?.name ?? '';
      for (const p of m.peers ?? []) this.addPeer(p.id);
      this.opts.onStatus?.();
    } else if (m.t === 'join' && m.id) {
      this.addPeer(m.id);
    } else if (m.t === 'leave' && m.id) {
      this.peers.get(m.id)?.close();
    } else if (m.from && m.d) {
      (this.peers.get(m.from) ?? this.addPeer(m.from)).onSignal(m.d);
    }
  }

  private addPeer(id: string): RelayPeer {
    const existing = this.peers.get(id);
    if (existing) return existing;
    const p = new RelayPeer(this, id, () => {
      if (this.peers.get(id) === p) this.peers.delete(id);
      this.opts.onStatus?.();
    });
    this.peers.set(id, p);
    this.opts.onLink(p);
    p.startRtc();
    this.opts.onStatus?.();
    return p;
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.ping) clearInterval(this.ping);
    for (const p of [...this.peers.values()]) p.close();
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.setStatus('offline');
  }
}

class RelayPeer implements Link {
  readonly id: string;
  onmessage?: (msg: unknown) => void;
  onclose?: () => void;
  private framer: Framer;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private dcQueue: string[] = [];
  private closed = false;
  private rtcTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];

  constructor(private readonly client: RelayClient, readonly remote: string, private readonly onGone: () => void) {
    this.id = `relay:${client.opts.url}:${remote}`;
    this.framer = new Framer(client.opts.node.slice(0, 4));
  }

  get kind(): LinkKind {
    return this.dc?.readyState === 'open' ? 'rtc' : 'relay';
  }

  send(msg: unknown) {
    if (this.closed) return;
    for (const frame of this.framer.encode(msg)) {
      if (this.dc?.readyState === 'open') this.sendDc(frame);
      else this.client.sendTo(this.remote, { k: 'm', m: frame });
    }
  }

  private sendDc(frame: string) {
    const dc = this.dc!;
    if (dc.bufferedAmount > 1_000_000 || this.dcQueue.length) {
      this.dcQueue.push(frame);
      return;
    }
    try {
      dc.send(frame);
    } catch {
      this.client.sendTo(this.remote, { k: 'm', m: frame });
    }
  }

  private drainDc = () => {
    const dc = this.dc;
    if (!dc) return;
    while (this.dcQueue.length && dc.readyState === 'open' && dc.bufferedAmount < 1_000_000) dc.send(this.dcQueue.shift()!);
  };

  private deliver(frame: string) {
    const msg = this.framer.decode(frame);
    if (msg !== undefined) this.onmessage?.(msg);
  }

  onSignal(d: Signal) {
    if (d.k === 'm') this.deliver(d.m);
    else if (d.k === 'sdp') void this.onSdp(d.sdp);
    else if (d.k === 'ice') void this.onIce(d.c);
  }

  // ---- WebRTC upgrade

  private get rtcAvailable() {
    return this.client.opts.webrtc !== false && typeof RTCPeerConnection !== 'undefined';
  }

  private get isOfferer() {
    return this.client.opts.node < this.remote;
  }

  startRtc() {
    // Only the device with the smaller id makes the offer; the other answers.
    if (!this.rtcAvailable || this.closed || !this.isOfferer) return;
    this.createPc();
    const dc = this.pc!.createDataChannel('koop', { ordered: true });
    this.bindDc(dc);
    void (async () => {
      try {
        const offer = await this.pc!.createOffer();
        await this.pc!.setLocalDescription(offer);
        this.client.sendTo(this.remote, { k: 'sdp', sdp: this.pc!.localDescription!.toJSON() });
      } catch {
        this.teardownRtc();
      }
    })();
    // If the channel doesn't open in time, keep using the relay.
    this.rtcTimer = setTimeout(() => {
      if (this.dc?.readyState !== 'open') this.teardownRtc();
    }, 15000);
  }

  private createPc() {
    this.teardownRtc();
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.onicecandidate = (ev) => {
      if (ev.candidate) this.client.sendTo(this.remote, { k: 'ice', c: ev.candidate.toJSON() });
    };
    pc.ondatachannel = (ev) => this.bindDc(ev.channel);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (this.pc === pc) this.teardownRtc();
      }
    };
  }

  private bindDc(dc: RTCDataChannel) {
    this.dc = dc;
    dc.bufferedAmountLowThreshold = 256_000;
    dc.onbufferedamountlow = this.drainDc;
    dc.onopen = () => {
      if (this.rtcTimer) clearTimeout(this.rtcTimer);
      this.client.opts.onStatus?.();
    };
    dc.onmessage = (ev) => this.deliver(String(ev.data));
    dc.onclose = () => {
      if (this.dc === dc) {
        this.dc = null;
        // flush anything queued for the channel through the relay instead
        for (const f of this.dcQueue.splice(0)) this.client.sendTo(this.remote, { k: 'm', m: f });
        this.client.opts.onStatus?.();
      }
    };
  }

  private async onSdp(sdp: RTCSessionDescriptionInit) {
    if (!this.rtcAvailable) return;
    try {
      if (sdp.type === 'offer') {
        this.createPc();
        await this.pc!.setRemoteDescription(sdp);
        const answer = await this.pc!.createAnswer();
        await this.pc!.setLocalDescription(answer);
        this.client.sendTo(this.remote, { k: 'sdp', sdp: this.pc!.localDescription!.toJSON() });
      } else if (this.pc) {
        await this.pc.setRemoteDescription(sdp);
      }
      for (const c of this.pendingIce.splice(0)) await this.pc?.addIceCandidate(c);
    } catch {
      this.teardownRtc();
    }
  }

  private async onIce(c: RTCIceCandidateInit) {
    if (!this.pc || !this.pc.remoteDescription) {
      this.pendingIce.push(c);
      return;
    }
    try {
      await this.pc.addIceCandidate(c);
    } catch {
      /* ignore bad candidates */
    }
  }

  private teardownRtc() {
    if (this.rtcTimer) clearTimeout(this.rtcTimer);
    this.rtcTimer = null;
    const dc = this.dc;
    this.dc = null;
    dc?.close();
    for (const f of this.dcQueue.splice(0)) this.client.sendTo(this.remote, { k: 'm', m: f });
    this.pc?.close();
    this.pc = null;
    this.pendingIce = [];
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.teardownRtc();
    this.onclose?.();
    this.onGone();
  }
}
