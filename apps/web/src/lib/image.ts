// Downscale images before storing them in localStorage.
export async function fileToImage(file: Blob, maxDim = 1400, quality = 0.82): Promise<{ data: string; w: number; h: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Could not read image'));
      i.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, w, h);
    const png = file.type === 'image/png' || file.type === 'image/gif' ? canvas.toDataURL('image/png') : '';
    // JPEG has no alpha: paint white behind transparent pixels instead of letting them turn black.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    const jpg = canvas.toDataURL('image/jpeg', quality);
    return { data: png && png.length < jpg.length * 1.3 ? png : jpg, w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

export function download(filename: string, content: string, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Saves a file for the user. Browsers and the desktop app download it; the
 * Android and iOS apps can't, so they write it to the app's cache and open the
 * share sheet, where it can be saved to files or the gallery, or sent elsewhere.
 */
export async function saveFile(filename: string, blob: Blob) {
  const { Capacitor, registerPlugin } = await import('@capacitor/core');
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Filesystem') && Capacitor.isPluginAvailable('Share')) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fs = registerPlugin<any>('Filesystem');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const share = registerPlugin<any>('Share');
    const data = (await blobToDataUrl(blob)).split(',')[1];
    const { uri } = await fs.writeFile({ path: filename, data, directory: 'CACHE' });
    try {
      await share.share({ title: filename, files: [uri] });
    } catch {
      /* the user closed the share sheet */
    }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
