import { QPainter } from '@nodegui/nodegui';
import type { CircleSettings, MeterFrame } from '../common/types';
import { AutoGain, KEEP, peakOf } from './autoGain';
import { Canvas, SMALL } from './canvas';
import { look, surface } from './colors';
import { Phosphor, rgb } from './raster';

const RING = 48000; // 1 s of mono
/** Part of the circle over which its end runs into its beginning, so it closes. */
const SEAM = 0.12;

/** The newest sound as a wave around a circle, with the same afterglow as the oscilloscope. */
export class CircleScope extends Canvas {
  private readonly ring = new Float32Array(RING);
  private total = 0;
  private settings: CircleSettings = { windowMs: 40, trails: 1 };
  private readonly auto = new AutoGain(40, 0.85);
  private readonly screen = new Phosphor();
  private frames = 0;

  constructor() {
    super(76);
  }

  configure(s: CircleSettings): void {
    this.settings = s;
    this.reset();
  }

  /** Clears the afterglow (also after a theme change, so it fades on the new background). */
  reset(): void {
    this.screen.decay(0);
    this.frames = 1;
    this.widget.update();
  }

  push(f: MeterFrame, dt: number): void {
    const w = f.wave;
    if (!w) return;
    this.auto.update(peakOf(w), dt);
    for (let i = 0; i < w.length; i += 2) this.ring[this.total++ % RING] = (w[i] + w[i + 1]) / 2;
    this.frames++;
    this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const sc = this.screen;
    if (sc.fit(w, h)) this.frames = 1;
    if (this.frames) {
      sc.decay(KEEP[this.settings.trails] ** this.frames);
      this.frames = 0;
      this.trace(sc);
    }
    sc.render(surface(), rgb(look.scopeHex));
    sc.blit(p, w, h, look.seeThrough);
    p.setFont(SMALL);
    p.setPen(look.label);
    p.drawText(4, 11, `×${this.auto.gain.toFixed(1)}`);
    const label = `${this.settings.windowMs} ms`;
    p.drawText(w - label.length * 5 - 6, 11, label);
  }

  private trace(sc: Phosphor): void {
    const half = Math.min(sc.w, sc.h) / 2;
    const r = half * 0.62;
    const swing = half * 0.34;
    const n = Math.min(RING / 2, Math.round((this.settings.windowMs * 48000) / 1000));
    const seam = Math.round(n * SEAM);
    const start = this.total - n - seam;
    const points = Math.max(180, Math.min(1440, Math.round(r * 5)));
    const per = n / points;
    const read = (i: number) => this.ring[(((start + i) % RING) + RING) % RING];
    const radius = (k: number) => {
      let sum = 0;
      const from = Math.floor(k * per);
      const to = Math.max(from + 1, Math.floor((k + 1) * per));
      for (let i = from; i < to; i++) {
        // Toward the end, over into the sound just before the beginning: there the two meet.
        const t = Math.max(0, (i - (n - seam)) / seam);
        sum += read(i + seam) * (1 - t) + (t > 0 ? read(i + seam - n) * t : 0);
      }
      return r + Math.max(-1, Math.min(1, (sum / (to - from)) * this.auto.gain)) * swing;
    };
    const [cx, cy] = [sc.w / 2, sc.h / 2];
    const thick = Math.max(1, Math.round(2 / sc.scale));
    let last: [number, number] | undefined;
    for (let k = 0; k <= points; k++) {
      const a = (k / points) * 2 * Math.PI - Math.PI / 2;
      const d = radius(k % points);
      const at: [number, number] = [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
      if (last) for (let o = 0; o < thick; o++) sc.line(last[0] + o, last[1], at[0] + o, at[1], 0.8);
      last = at;
    }
  }
}
