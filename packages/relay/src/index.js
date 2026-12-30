// Koop LAN relay.
//
// Responsibilities:
//  * Rooms: clients join a room (their sync space id) over WebSocket at /koop.
//  * Signaling + fallback relay: messages addressed {to, d} are forwarded to the
//    named peer (or every peer for to === '*'). Clients use this to negotiate
//    WebRTC data channels and fall back to relaying when a direct channel fails.
//  * Discovery: advertises itself on the LAN via mDNS (_koop._tcp) and browses
//    for other relays so native shells can connect to all of them.
//  * Static hosting: optionally serves the built web app so phones/tablets on
//    the LAN can simply open http://<host>:<port>.
//
// The relay never interprets note data — it only forwards opaque payloads.

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';

export const DEFAULT_PORT = 47474;
export const MDNS_TYPE = 'koop';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// Interfaces that are rarely the network other devices are on: containers, VMs, VPNs.
const VIRTUAL_IF = /^(docker|br-|veth|virbr|vmnet|vboxnet|vethernet|wsl|utun|tun|tap|tailscale|zt|wg|ham|llw|awdl|anpi|bridge|lxc|lxd|podman|cni|flannel|kube)/i;

/** IPv4 LAN addresses, most likely to be reachable from other devices first. */
export function lanAddresses() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      const [x, y] = a.address.split('.').map(Number);
      const privateRank = x === 192 && y === 168 ? 0 : x === 10 ? 1 : x === 172 && y >= 16 && y <= 31 ? 2 : 3;
      found.push({ address: a.address, rank: (VIRTUAL_IF.test(name) ? 10 : 0) + privateRank });
    }
  }
  return found.sort((a, b) => a.rank - b.rank).map((a) => a.address);
}

/**
 * Start a relay.
 * @param {object} opts
 * @param {number} [opts.port]
 * @param {string} [opts.host]
 * @param {string} [opts.staticDir] directory of the built web app to serve
 * @param {string} [opts.name] human readable name advertised over mDNS
 * @param {boolean} [opts.mdns] advertise + browse via mDNS (default true)
 * @param {(relays: Array<{name:string,host:string,port:number,urls:string[]}>) => void} [opts.onDiscover]
 * @param {(msg: string) => void} [opts.log]
 */
export async function createRelay(opts = {}) {
  const log = opts.log || (() => {});
  const name = opts.name || os.hostname();
  const id = Math.random().toString(36).slice(2, 10);
  const staticDir = opts.staticDir ? path.resolve(opts.staticDir) : null;
  /** @type {Map<string, Map<string, {ws: import('ws').WebSocket, name: string}>>} */
  const rooms = new Map();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (url.pathname === '/koop/info') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        koop: true, id, name, version: 1,
        port: server.address()?.port,
        addresses: lanAddresses(),
        rooms: rooms.size,
      }));
      return;
    }
    if (!staticDir) {
      res.statusCode = 404;
      res.end('Koop relay — no web app bundled. Start with --static <dir>.');
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    let file = path.join(staticDir, rel);
    if (!file.startsWith(staticDir)) { res.statusCode = 403; res.end(); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) file = path.join(staticDir, 'index.html'); // SPA fallback
      fs.readFile(file, (err2, buf) => {
        if (err2) { res.statusCode = 404; res.end('Not found'); return; }
        res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
        if (file.endsWith('sw.js') || file.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
        res.end(buf);
      });
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://x');
    if (url.pathname !== '/koop') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, url));
  });

  wss.on('connection', (ws, _req, url) => {
    const room = (url.searchParams.get('room') || '').slice(0, 128);
    const peer = (url.searchParams.get('peer') || '').slice(0, 64);
    const peerName = (url.searchParams.get('name') || 'Device').slice(0, 64);
    if (!room || !peer) { ws.close(4000, 'room and peer required'); return; }

    let members = rooms.get(room);
    if (!members) { members = new Map(); rooms.set(room, members); }
    const prev = members.get(peer);
    if (prev) { try { prev.ws.close(4001, 'replaced'); } catch { /* ignore */ } }
    const self = { ws, name: peerName };
    members.set(peer, self);
    log(`join room=${room.slice(0, 6)}… peer=${peer} (${peerName}) members=${members.size}`);

    const send = (target, obj) => {
      if (target.ws.readyState === 1) target.ws.send(JSON.stringify(obj));
    };
    send(self, {
      t: 'peers',
      relay: { id, name },
      peers: [...members].filter(([pid]) => pid !== peer).map(([pid, m]) => ({ id: pid, name: m.name })),
    });
    for (const [pid, m] of members) if (pid !== peer) send(m, { t: 'join', id: peer, name: peerName });

    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'ping') { send(self, { t: 'pong' }); return; }
      const out = JSON.stringify({ from: peer, d: msg.d });
      if (msg.to === '*') {
        for (const [pid, m] of members) if (pid !== peer && m.ws.readyState === 1) m.ws.send(out);
      } else if (typeof msg.to === 'string') {
        const target = members.get(msg.to);
        if (target && target.ws.readyState === 1) target.ws.send(out);
      }
    });

    ws.on('close', () => {
      if (members.get(peer) !== self) return; // replaced by a newer connection
      members.delete(peer);
      for (const m of members.values()) send(m, { t: 'leave', id: peer });
      if (members.size === 0) rooms.delete(room);
      log(`leave peer=${peer} members=${members.size}`);
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, 20000);

  const port = await new Promise((resolve, reject) => {
    const tryListen = (p, attemptsLeft) => {
      server.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && attemptsLeft > 0 && opts.port === undefined) tryListen(p + 1, attemptsLeft - 1);
        else reject(err);
      });
      server.listen(p, opts.host || '0.0.0.0', () => resolve(server.address().port));
    };
    tryListen(opts.port ?? DEFAULT_PORT, 10);
  });

  // ---- mDNS advertise + browse ----
  let bonjour = null;
  const discovered = new Map();
  if (opts.mdns !== false) {
    try {
      const { Bonjour } = await import('bonjour-service');
      bonjour = new Bonjour();
      bonjour.publish({ name: `Koop ${name} ${id}`, type: MDNS_TYPE, port, txt: { id, name, path: '/koop', addrs: lanAddresses().slice(0, 8).join(',') } });
      const browser = bonjour.find({ type: MDNS_TYPE });
      const emit = () => opts.onDiscover?.([...discovered.values()]);
      browser.on('up', (svc) => {
        const rid = svc.txt?.id || svc.name;
        if (rid === id) return;
        // `addrs` is the relay's own list, best address first; older relays don't send it.
        const addrs = svc.txt?.addrs?.split(',').filter(Boolean) ?? (svc.addresses || []).filter((a) => a.includes('.'));
        if (!addrs.length && svc.host) addrs.push(svc.host);
        discovered.set(rid, {
          id: rid, name: svc.txt?.name || svc.name, host: addrs[0], port: svc.port,
          urls: addrs.map((a) => `ws://${a}:${svc.port}/koop`),
        });
        log(`discovered relay ${svc.name} at ${addrs.join(',')}:${svc.port}`);
        emit();
      });
      browser.on('down', (svc) => {
        const rid = svc.txt?.id || svc.name;
        if (discovered.delete(rid)) emit();
      });
    } catch (e) {
      log(`mDNS unavailable: ${e.message}`);
    }
  }

  log(`Koop relay "${name}" listening on port ${port} — ${lanAddresses().map((a) => `http://${a}:${port}`).join(', ') || 'localhost'}`);

  return {
    id, name, port,
    urls: () => lanAddresses().map((a) => `ws://${a}:${port}/koop`),
    discovered: () => [...discovered.values()],
    rooms,
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      if (bonjour) await new Promise((r) => bonjour.unpublishAll(() => { bonjour.destroy(); r(); }));
      await new Promise((r) => server.close(() => r()));
    },
  };
}
