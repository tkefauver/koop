import type { Stroke } from '../core/model';

export const TOOL_STYLE: Record<Stroke['tool'], { alpha: number; scale: number; cap: CanvasLineCap }> = {
  pen: { alpha: 1, scale: 1, cap: 'round' },
  marker: { alpha: 1, scale: 2.2, cap: 'round' },
  highlighter: { alpha: 0.35, scale: 5, cap: 'square' },
};

export function parseStrokes(data: string): Stroke[] {
  try {
    const v = JSON.parse(data);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function drawStrokes(ctx: CanvasRenderingContext2D, strokes: Stroke[], scale = 1) {
  for (const s of strokes) {
    const st = TOOL_STYLE[s.tool] ?? TOOL_STYLE.pen;
    ctx.save();
    ctx.globalAlpha = st.alpha;
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = s.size * st.scale * scale;
    ctx.lineCap = st.cap;
    ctx.lineJoin = 'round';
    const p = s.points;
    if (p.length === 2) {
      ctx.beginPath();
      ctx.arc(p[0] * scale, p[1] * scale, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(p[0] * scale, p[1] * scale);
      for (let i = 2; i < p.length - 2; i += 2) {
        const mx = ((p[i] + p[i + 2]) / 2) * scale;
        const my = ((p[i + 1] + p[i + 3]) / 2) * scale;
        ctx.quadraticCurveTo(p[i] * scale, p[i + 1] * scale, mx, my);
      }
      ctx.lineTo(p[p.length - 2] * scale, p[p.length - 1] * scale);
      ctx.stroke();
    }
    ctx.restore();
  }
}

const cache = new Map<string, string>();

/** Render a drawing's strokes to a PNG data URL (cached). */
export function renderDrawing(data: string, w: number, h: number): string {
  const key = `${w}x${h}:${data}`;
  const hit = cache.get(key);
  if (hit) return hit;
  if (typeof document === 'undefined') return '';
  const width = w || 800;
  const height = h || 600;
  const scale = Math.min(1, 600 / width);
  const c = document.createElement('canvas');
  c.width = Math.round(width * scale);
  c.height = Math.round(height * scale);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  drawStrokes(ctx, parseStrokes(data), scale);
  const url = c.toDataURL('image/png');
  if (cache.size > 200) cache.clear();
  cache.set(key, url);
  return url;
}
