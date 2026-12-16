import { readFile } from 'node:fs/promises';
import { QImage, QImageFormat, QPainter, QColor, RenderHint } from '@nodegui/nodegui';
import { freeImage } from './freeImage';

/**
 * Draws something with alpha into premultiplied BGRA pixels. Qt can't hand back an image's
 * pixels here and writes BMPs without alpha, so it is drawn twice in one image, over black on
 * top and over white below: the difference gives the alpha exactly (anti-aliased edges
 * included), and the one over black is already the premultiplied colour. The file is read back
 * off the UI thread. A format with alpha (filled opaque) gives grayscale text smoothing: no
 * colour fringes.
 */
export function renderAlpha(file: string, w: number, h: number, draw: (p: QPainter, top: number) => void): Promise<Buffer> | undefined {
  const img = new QImage(w, h * 2, QImageFormat.ARGB32_Premultiplied);
  img.fill(new QColor(0, 0, 0));
  const p = new QPainter(img);
  p.fillRect(0, h, w, h, new QColor(255, 255, 255));
  p.setRenderHint(RenderHint.Antialiasing, true);
  p.setRenderHint(RenderHint.TextAntialiasing, true);
  p.setRenderHint(RenderHint.SmoothPixmapTransform, true);
  for (const top of [0, h]) draw(p, top);
  p.end();
  const saved = img.save(file, 'BMP');
  freeImage(img);
  if (!saved) return undefined;
  return readFile(file).then((b) => {
    const both = parseBmp(b, w, h * 2);
    if (!both) throw new Error('unreadable overlay image');
    const n = w * h * 3;
    const data = Buffer.allocUnsafe(w * h * 4);
    for (let i = 0, j = 0; i < n; i += 3, j += 4) {
      // White minus black is how much of the background shows through.
      const through = (both[n + i] - both[i] + both[n + i + 1] - both[i + 1] + both[n + i + 2] - both[i + 2]) / 3;
      const a = Math.max(0, Math.min(255, Math.round(255 - through)));
      data[j] = Math.min(a, both[i]);
      data[j + 1] = Math.min(a, both[i + 1]);
      data[j + 2] = Math.min(a, both[i + 2]);
      data[j + 3] = a;
    }
    return data;
  });
}

/** A 24-bit BMP's pixels as top-down BGR rows (no padding), or undefined. */
function parseBmp(b: Buffer, w: number, h: number): Buffer | undefined {
  if (b.length < 54 || b.readUInt16LE(28) !== 24 || b.readInt32LE(18) !== w || Math.abs(b.readInt32LE(22)) !== h) return undefined;
  const off = b.readUInt32LE(10);
  const stride = (w * 3 + 3) & ~3;
  const topDown = b.readInt32LE(22) < 0;
  if (b.length < off + stride * h) return undefined;
  const out = Buffer.allocUnsafe(w * h * 3);
  for (let y = 0; y < h; y++) {
    const src = off + (topDown ? y : h - 1 - y) * stride;
    b.copy(out, y * w * 3, src, src + w * 3);
  }
  return out;
}
