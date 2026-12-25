// End-to-end encryption for sync. The sync space code is the shared secret and
// never leaves the device: from it we derive
//   * a room name: a one-way hash, the only thing relays ever see, and
//   * an AES-GCM key: every message between devices is encrypted with it.
// A device without the code can't join the room or read anything sent in it.

import type { Link, LinkKind } from './link';
// Pure-JS crypto (audited noble libraries): the browser's built-in WebCrypto is
// only available on https/localhost pages, but Koop is also opened over plain
// http on the LAN and from the desktop app's own scheme.
import { gcm } from '@noble/ciphers/aes.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';

export interface SpaceKeys {
  space: string;
  room: string;
  key: Uint8Array;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export async function deriveSpaceKeys(space: string): Promise<SpaceKeys> {
  const hash = sha256(enc.encode(`koop/room/v2:${space}`));
  const room = [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const key = hkdf(sha256, enc.encode(space), enc.encode('koop/key/v2'), enc.encode('sync messages'), 32);
  return { space, room, key };
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function seal(keys: SpaceKeys, msg: unknown): Promise<{ t: 'enc'; iv: string; c: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12)); // available on every page
  const c = gcm(keys.key, iv, enc.encode(keys.room)).encrypt(enc.encode(JSON.stringify(msg)));
  return { t: 'enc', iv: toB64(iv), c: toB64(c) };
}

/** The decrypted message, or undefined if it isn't one of ours (wrong key, tampered, or plain text). */
export async function open(keys: SpaceKeys, raw: unknown): Promise<unknown> {
  const m = raw as { t?: string; iv?: unknown; c?: unknown };
  if (!m || m.t !== 'enc' || typeof m.iv !== 'string' || typeof m.c !== 'string') return undefined;
  try {
    const plain = gcm(keys.key, fromB64(m.iv), enc.encode(keys.room)).decrypt(fromB64(m.c));
    return JSON.parse(dec.decode(plain));
  } catch {
    return undefined;
  }
}

/** Wraps a transport link so everything sent over it is encrypted. Order is preserved. */
export class SecureLink implements Link {
  onmessage?: (msg: unknown) => void;
  onclose?: () => void;
  private sending: Promise<void> = Promise.resolve();
  private receiving: Promise<void> = Promise.resolve();
  private failures = 0;

  constructor(private readonly inner: Link, private readonly keys: SpaceKeys) {
    inner.onmessage = (raw) => {
      this.receiving = this.receiving.then(async () => {
        const msg = await open(this.keys, raw);
        if (msg === undefined) {
          // Not encrypted with our key: an old version, a different space, or tampering.
          if (++this.failures >= 3) this.close();
          return;
        }
        this.failures = 0;
        this.onmessage?.(msg);
      });
    };
    inner.onclose = () => this.onclose?.();
  }

  get id() {
    return this.inner.id;
  }
  get kind(): LinkKind {
    return this.inner.kind;
  }
  get remote() {
    return this.inner.remote;
  }

  send(msg: unknown) {
    this.sending = this.sending.then(async () => {
      try {
        this.inner.send(await seal(this.keys, msg));
      } catch {
        /* link closed */
      }
    });
  }

  close() {
    this.inner.close();
  }
}
