// Turns an attachment into a URL an <img>/<audio> can use. Media kept in the
// blob store is read only when shown, and becomes an object URL that is cached
// per blob. Missing blobs (still on another device) are requested from peers;
// the URL appears once they arrive.

import { useEffect, useState } from 'react';
import type { Att } from '../core/model';
import { db, sync } from '../state/app';

const urls = new Map<string, string>();
const loading = new Map<string, Promise<string | null>>();

function load(hash: string): Promise<string | null> {
  const cached = urls.get(hash);
  if (cached) return Promise.resolve(cached);
  let p = loading.get(hash);
  if (!p) {
    p = db.blobs.get(hash).then((b) => {
      loading.delete(hash);
      if (!b) return null;
      const url = URL.createObjectURL(b);
      urls.set(hash, url);
      return url;
    });
    loading.set(hash, p);
  }
  return p;
}

/** Source URL for an image or audio attachment ('' while loading or still being fetched). */
export function useMediaSrc(att: Pick<Att, 'data' | 'blob'>): string {
  const hash = att.blob?.$blob;
  const [url, setUrl] = useState(() => (hash ? urls.get(hash) ?? '' : att.data));
  useEffect(() => {
    if (!hash) {
      setUrl(att.data);
      return;
    }
    let live = true;
    const show = () => void load(hash).then((u) => live && u && setUrl(u));
    void load(hash).then((u) => {
      if (!live) return;
      if (u) setUrl(u);
      else sync.engine.requestBlob(hash);
    });
    const unsub = db.subscribeBlobs((h) => h === hash && show());
    return () => {
      live = false;
      unsub();
    };
  }, [hash, att.data]);
  return url;
}

