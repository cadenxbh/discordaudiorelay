import { QImage, QImageFormat, QPainter, RenderHint } from '@nodegui/nodegui';
import { freeImage } from '../../visuals';

/**
 * Software drawing for the busy meters. Drawing thousands of lines or dots through QPainter costs
 * one native call each, which is what made big (expanded or maximised) views lag. These meters
 * draw into plain JS arrays instead and hand Qt one image per repaint.
 *
 * Large views are drawn at a reduced resolution (at most MAX_PIXELS) and scaled up when shown.
 */
const MAX_PIXELS = 520_000;

export function rgb(hex: string): number {
  return (0xff000000 | parseInt(hex.slice(1, 7), 16)) >>> 0;
}

/**
 * Mixes two 0xAARRGGBB colors (alpha included): t = 0 gives a, 1 gives b. With premultiplied
 * colors (0 = clear) this is also right for see-through pixels.
 */
export function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >>> s) & 0xff) * (1 - t) + ((b >>> s) & 0xff) * t);
  return ((ch(24) << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)) >>> 0;
}

/** Plain pixel buffer (opaque colors), shown with blit(). */
export class Pixels {
  w = 0;
  h = 0;
  /** Logical size the buffer stands for (w / scale). */
  scale = 1;
  px = new Uint32Array(0);
  private buf = Buffer.alloc(0);

  /** Sizes the buffer for a widget of vw x vh; returns true when it was reallocated. */
  fit(vw: number, vh: number): boolean {
    const scale = Math.max(1, Math.sqrt((vw * vh) / MAX_PIXELS));
    const w = Math.max(1, Math.round(vw / scale));
    const h = Math.max(1, Math.round(vh / scale));
    if (w === this.w && h === this.h) return false;
    this.w = w;
    this.h = h;
    this.scale = scale;
    this.buf = Buffer.alloc(w * h * 4);
    this.px = new Uint32Array(this.buf.buffer, this.buf.byteOffset, w * h);
    return true;
  }

  fill(c: number): void {
    this.px.fill(c);
  }

  /** Column x from y0 to y1 (inclusive, any order), clipped. */
  vspan(x: number, y0: number, y1: number, c: number): void {
    x |= 0;
    if (x < 0 || x >= this.w) return;
    let a = Math.round(Math.min(y0, y1));
    let b = Math.round(Math.max(y0, y1));
    if (a < 0) a = 0;
    if (b >= this.h) b = this.h - 1;
    for (let y = a, i = a * this.w + x; y <= b; y++, i += this.w) this.px[i] = c;
  }

  hline(y: number, c: number): void {
    y = Math.round(y);
    if (y < 0 || y >= this.h) return;
    this.px.fill(c, y * this.w, (y + 1) * this.w);
  }

  /**
   * Draws the buffer over the whole widget (scaled up smoothly if it was drawn smaller). With
   * seeThrough the pixels are premultiplied ARGB, so clear ones show what is behind the widget.
   */
  blit(p: QPainter, vw: number, vh: number, seeThrough = false): void {
    if (!this.w) return;
    const img = QImage.fromBuffer(this.buf, this.w, this.h, seeThrough ? QImageFormat.ARGB32_Premultiplied : QImageFormat.RGB32);
    if (this.w === vw && this.h === vh) {
      p.drawImage(0, 0, img, 0, 0, this.w, this.h);
      freeImage(img);
      return;
    }
    p.save();
    p.setRenderHint(RenderHint.SmoothPixmapTransform, true);
    p.scale(vw / this.w, vh / this.h);
    p.drawImage(0, 0, img, 0, 0, this.w, this.h);
    p.restore();
    freeImage(img);
  }
}

/**
 * A phosphor screen: light intensity per pixel that fades over time, colored through a lookup
 * table from the background to the trace color (and a little toward white where it is brightest).
 */
export class Phosphor {
  readonly out = new Pixels();
  private level = new Float32Array(0);
  private lut = new Uint32Array(256);
  private lutKey = '';

  fit(vw: number, vh: number): boolean {
    if (!this.out.fit(vw, vh)) return false;
    this.level = new Float32Array(this.out.w * this.out.h);
    return true;
  }

  get w(): number {
    return this.out.w;
  }
  get h(): number {
    return this.out.h;
  }
  get scale(): number {
    return this.out.scale;
  }

  /** Multiplies every pixel's light by keep (0 clears). */
  decay(keep: number): void {
    const l = this.level;
    if (keep <= 0) return void l.fill(0);
    for (let i = 0; i < l.length; i++) {
      const v = l[i];
      if (v !== 0) l[i] = v < 0.004 ? 0 : v * keep;
    }
  }

  /** Adds light at one pixel. */
  add(x: number, y: number, v: number): void {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.out.w || y >= this.out.h) return;
    this.level[y * this.out.w + x] += v;
  }

  /** A 2x2 dot. */
  dot(x: number, y: number, v: number): void {
    x = Math.round(x);
    y = Math.round(y);
    const w = this.out.w;
    if (x < 0 || y < 0 || x >= w - 1 || y >= this.out.h - 1) return;
    const i = y * w + x;
    this.level[i] += v;
    this.level[i + 1] += v;
    this.level[i + w] += v;
    this.level[i + w + 1] += v;
  }

  /** Adds light down column x from y0 to y1, with a soft halo `glow` pixels wide around it. */
  span(x: number, y0: number, y1: number, v: number, glow: number): void {
    const w = this.out.w;
    const h = this.out.h;
    const lo = Math.min(y0, y1);
    const hi = Math.max(y0, y1);
    for (let dx = -glow; dx <= glow; dx++) {
      const cx = Math.round(x) + dx;
      if (cx < 0 || cx >= w) continue;
      const fall = glow ? 1 - Math.abs(dx) / (glow + 1) : 1;
      const pad = glow - Math.abs(dx);
      const a = Math.max(0, Math.round(lo) - pad);
      const b = Math.min(h - 1, Math.round(hi) + pad);
      const core = dx === 0 ? v : v * 0.35 * fall;
      for (let y = a, i = a * w + cx; y <= b; y++, i += w) {
        const edge = y < lo ? lo - y : y > hi ? y - hi : 0;
        this.level[i] += edge ? core * (1 - edge / (pad + 1)) * 0.5 : core;
      }
    }
  }

  /** A line from one point to another, spread so its total light does not depend on its length. */
  line(x0: number, y0: number, x1: number, y1: number, v: number): void {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    const each = v / Math.sqrt(n);
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      this.add(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, each);
    }
  }

  /** Colors the light into the output: background at 0, trace color at 1, toward white above. */
  render(bg: number, trace: number): void {
    const key = `${bg}|${trace}`;
    if (key !== this.lutKey) {
      this.lutKey = key;
      const white = 0xffffffff;
      for (let i = 0; i < 256; i++) {
        const t = i / 255;
        this.lut[i] = t < 0.75 ? mix(bg, trace, t / 0.75) : mix(trace, white, ((t - 0.75) / 0.25) * 0.45);
      }
    }
    const l = this.level;
    const px = this.out.px;
    const lut = this.lut;
    for (let i = 0; i < l.length; i++) {
      const v = l[i];
      px[i] = v <= 0 ? lut[0] : lut[v >= 1 ? 255 : (v * 255) | 0];
    }
  }

  blit(p: QPainter, vw: number, vh: number, seeThrough = false): void {
    this.out.blit(p, vw, vh, seeThrough);
  }
}
