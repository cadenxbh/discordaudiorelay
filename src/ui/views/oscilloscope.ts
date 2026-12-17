import { QPainter } from '@nodegui/nodegui';
import type { MeterFrame } from '../common/types';
import { AutoGain, KEEP } from './autoGain';
import { Canvas, SMALL } from './canvas';
import { color, look, surface } from './colors';
import { Phosphor, rgb } from './raster';

const SCOPE_RING = 48000; // 1 s of mono

/**
 * A live oscilloscope: the newest few tens of milliseconds as a glowing line that wobbles with the
 * sound (not locked to anything, like a hardware scope or FL Studio's toolbar scope). Older lines
 * fade out like phosphor. Quiet audio is scaled up (shown as x2.0 etc.); near silence it is not.
 */
export class Oscilloscope extends Canvas {
  private ring = new Float32Array(SCOPE_RING);
  private total = 0;
  private windowMs = 40;
  private readonly auto = new AutoGain(40, 0.85);
  private readonly screen = new Phosphor();
  private frames = 0;
  /** Afterglow: 0 off (only the newest line), 1 short, 2 long. */
  private trails = 1;

  constructor(private readonly compact = false) {
    super(compact ? 26 : 56);
  }

  /** Time across the view, ms. */
  setWindow(ms: number): void {
    this.windowMs = ms;
  }

  setTrails(level: number): void {
    this.trails = level;
    this.reset();
  }

  /** Clears the afterglow (after a theme change, so it fades on the new background). */
  reset(): void {
    this.screen.decay(0);
    this.widget.update();
  }

  push(f: MeterFrame, dt: number): void {
    const w = f.wave;
    if (!w) return;
    let peak = 0;
    for (let i = 0; i < w.length; i += 2) {
      const v = (w[i] + w[i + 1]) / 2;
      this.ring[(this.total + (i >> 1)) % SCOPE_RING] = v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    this.total += w.length >> 1;
    this.auto.update(peak, dt);
    this.frames++;
    this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const sc = this.screen;
    if (sc.fit(w, h)) this.frames = 1;
    if (this.frames) {
      sc.decay(KEEP[this.trails] ** this.frames);
      this.frames = 0;
      const bw = sc.w;
      const bh = sc.h;
      const n = Math.min(SCOPE_RING, Math.round((this.windowMs * 48000) / 1000));
      const start = this.total - n;
      const per = n / bw;
      const mid = bh / 2;
      const amp = (bh / 2 - 2) * this.auto.gain;
      const glow = this.compact ? 1 : Math.max(1, Math.round(3 / sc.scale));
      let prev = mid;
      for (let x = 0; x < bw; x++) {
        const a = Math.floor(x * per);
        const e = Math.max(a + 1, Math.floor((x + 1) * per));
        let sum = 0;
        for (let i = a; i < e; i++) sum += this.ring[(((start + i) % SCOPE_RING) + SCOPE_RING) % SCOPE_RING];
        const y = Math.max(1, Math.min(bh - 2, mid - (sum / (e - a)) * amp));
        sc.span(x, x ? prev : y, y, 1, glow);
        prev = y;
      }
    }
    sc.render(surface(), rgb(look.scopeHex));
    sc.blit(p, w, h, look.seeThrough);
    if (this.compact) return;
    p.fillRect(0, Math.round(h / 2), w, 1, color(look.gridHex, 120));
    p.setFont(SMALL);
    p.setPen(look.label);
    p.drawText(4, 11, `×${this.auto.gain.toFixed(1)}`);
    const label = `${this.windowMs} ms`;
    p.drawText(w - label.length * 5 - 6, 11, label);
  }
}
