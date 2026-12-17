import { QPainter } from '@nodegui/nodegui';
import { C } from '../common/theme';
import type { MeterFrame } from '../common/types';
import { QUIET } from './autoGain';
import { Canvas, SMALL } from './canvas';
import { look, surface } from './colors';
import { mix, Pixels, rgb } from './raster';

const WAVE_RING = 48000 * 8; // 8 s of stereo frames: the longest window plus room for the trigger search

/** Per-column summaries for the scrolling view, kept between paints so only new columns are computed. */
interface WaveColumns {
  per: number; // samples per column
  cols: number;
  lanes: number;
  next: number; // next bin (absolute) to compute
  min: Float32Array[];
  max: Float32Array[];
  rms: Float32Array[];
}

/**
 * The audio being sent as a waveform. Windows over 100 ms scroll: each pixel column is a fixed block
 * of samples (so columns slide instead of shimmering), drawn as its peak range (light) around its
 * RMS (solid). Shorter windows are an oscilloscope locked to a rising zero crossing. Stereo shows
 * L over R; `mono` shows one lane of (L+R)/2, and `compact` drops labels and guides for small spots.
 */
export class Waveform extends Canvas {
  private ring = new Float32Array(WAVE_RING * 2);
  private total = 0; // frames written since start (absolute sample clock)
  private windowMs = 2000;
  private columns?: WaveColumns;
  /** Limiter ceiling (linear), drawn as lines while the limiter is on. */
  private ceiling?: number;
  private zoom = 1; // vertical zoom: follows the typical peak on screen, so quiet audio still fills the view
  private lp = 0; // low-passed mono, for a steadier oscilloscope trigger
  private lpRing = new Float32Array(WAVE_RING);
  private pix = new Pixels();

  constructor(private readonly mono = false, private readonly compact = false) {
    super(compact ? 22 : 56);
  }

  /** Time across the view, ms. */
  setWindow(ms: number): void {
    this.windowMs = ms;
    this.columns = undefined;
    this.widget.update();
  }

  push(f: MeterFrame): void {
    this.ceiling = f.limiter?.enabled ? 10 ** (f.limiter.ceilingDb / 20) : undefined;
    const w = f.wave;
    if (!w) return;
    const frames = w.length >> 1;
    for (let i = 0; i < frames; i++) {
      const j = (this.total + i) % WAVE_RING;
      const l = w[i * 2];
      const r = w[i * 2 + 1];
      this.ring[j * 2] = l;
      this.ring[j * 2 + 1] = r;
      this.lp += ((l + r) / 2 - this.lp) * 0.03; // about 230 Hz
      this.lpRing[j] = this.lp;
    }
    this.total += frames;
    this.widget.update();
  }

  private sample(abs: number, lane: number): number {
    const j = ((abs % WAVE_RING) + WAVE_RING) % WAVE_RING;
    return this.mono ? (this.ring[j * 2] + this.ring[j * 2 + 1]) / 2 : this.ring[j * 2 + lane];
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const px = this.pix;
    px.fit(w, h);
    px.fill(surface());
    const lanes = this.mono ? 1 : 2;
    const laneH = px.h / lanes;
    const grid = rgb(look.gridHex);
    const guide = rgb(look.guide);
    for (let lane = 0; lane < lanes; lane++) {
      const mid = Math.round(laneH * lane + laneH / 2);
      const amp = laneH / 2 - (this.compact ? 1 : 2);
      px.hline(mid, grid);
      if (!this.compact) {
        px.hline(mid - amp / 2, guide);
        px.hline(mid + amp / 2, guide);
      }
    }
    const base = rgb(look.scopeHex);
    const light = mix(surface(), base, 0.4);
    if (this.windowMs > 100) this.drawScrolling(laneH, lanes, base, light);
    else this.drawScope(laneH, lanes, base, light);
    px.blit(p, w, h, look.seeThrough);
    if (this.compact) return;
    p.setFont(SMALL);
    p.setPen(look.label);
    if (!this.mono) {
      p.drawText(4, 11, 'L');
      p.drawText(4, h / 2 + 11, 'R');
    }
    const label = this.windowMs >= 1000 ? `${this.windowMs / 1000} s` : `${this.windowMs} ms`;
    p.drawText(w - label.length * 5 - 6, 11, label);
    if (this.windowMs > 100) p.drawText(w - label.length * 5 - 52, 11, `×${this.zoom.toFixed(1)}`);
  }

  private drawScrolling(laneH: number, lanes: number, base: number, light: number): void {
    const px = this.pix;
    const cols = px.w;
    const n = Math.round((this.windowMs * 48000) / 1000);
    const per = Math.max(1, Math.round(n / cols));
    let c = this.columns;
    if (!c || c.per !== per || c.cols !== cols || c.lanes !== lanes) {
      const mk = () => Array.from({ length: lanes }, () => new Float32Array(cols));
      c = this.columns = { per, cols, lanes, next: 0, min: mk(), max: mk(), rms: mk() };
    }
    const last = Math.floor(this.total / per) - 1; // newest complete column
    const first = last - cols + 1;
    const oldestKept = Math.ceil((this.total - WAVE_RING) / per);
    for (let b = Math.max(c.next, first, oldestKept, 0); b <= last; b++) {
      const slot = b % cols;
      for (let lane = 0; lane < lanes; lane++) {
        let lo = 1;
        let hi = -1;
        let sq = 0;
        for (let i = b * per, end = i + per; i < end; i++) {
          const v = this.sample(i, lane);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          sq += v * v;
        }
        c.min[lane][slot] = lo;
        c.max[lane][slot] = hi;
        c.rms[lane][slot] = Math.sqrt(sq / per);
      }
    }
    c.next = last + 1;
    // Per-column peak (larger of |min| and |max|) and RMS, smoothed across neighbours (1-2-1) so the
    // outline reads as a shape instead of a row of hairs. Drawn mirrored around the centre line.
    const from = Math.max(0, oldestKept);
    const peaks: Float32Array[] = [];
    const rmss: Float32Array[] = [];
    const clipped: Uint8Array[] = [];
    const smooth = (a: Float32Array) => {
      const out = new Float32Array(cols);
      for (let x = 0; x < cols; x++) out[x] = (a[x > 0 ? x - 1 : 0] + 2 * a[x] + a[x < cols - 1 ? x + 1 : x]) / 4;
      return out;
    };
    for (let lane = 0; lane < lanes; lane++) {
      const pk = new Float32Array(cols);
      const rm = new Float32Array(cols);
      const cl = new Uint8Array(cols);
      for (let x = 0; x < cols; x++) {
        if (first + x < from) continue;
        const slot = (first + x) % cols;
        const hi = c.max[lane][slot];
        const lo = c.min[lane][slot];
        if (hi < lo) continue;
        pk[x] = Math.max(hi, -lo);
        rm[x] = c.rms[lane][slot];
        cl[x] = hi >= 0.999 || lo <= -0.999 ? 1 : 0;
      }
      peaks.push(smooth(pk));
      rmss.push(smooth(rm));
      clipped.push(cl);
    }
    // Zoom to the typical peak on screen (90th percentile), so one stray spike does not shrink the
    // rest; louder spikes are cut off at the lane edge. Near silence it stays at x1 (no blown-up hiss).
    const all = new Float32Array(cols * lanes);
    let k = 0;
    for (const pk of peaks) for (let x = 0; x < cols; x++) if (pk[x] > 0) all[k++] = pk[x];
    const used = all.subarray(0, k).sort();
    const typical = k ? used[Math.floor(k * 0.9)] : 0;
    const target = typical < QUIET ? 1 : Math.min(32, 0.85 / Math.max(typical, 0.85 / 32));
    this.zoom += (target - this.zoom) * (target < this.zoom ? 0.3 : 0.04);
    const clip = rgb(C.red);
    const yellow = mix(surface(), rgb(C.yellow), 0.7);
    for (let lane = 0; lane < lanes; lane++) {
      const mid = Math.round(laneH * lane + laneH / 2);
      const half = laneH / 2 - (this.compact ? 1 : 2);
      const amp = half * this.zoom;
      for (let x = 0; x < cols; x++) {
        const pk = Math.min(half, peaks[lane][x] * amp);
        if (pk < 0.5) continue;
        px.vspan(x, mid - pk, mid + pk, clipped[lane][x] ? clip : light);
        const r = Math.min(pk, rmss[lane][x] * amp);
        if (r >= 0.5) px.vspan(x, mid - r, mid + r, base);
      }
      // Limiter ceiling, when the limiter is on and the ceiling is inside the view.
      if (this.ceiling !== undefined && this.ceiling * amp <= half) {
        const y = this.ceiling * amp;
        px.hline(mid - y, yellow);
        px.hline(mid + y, yellow);
      }
    }
  }

  private drawScope(laneH: number, lanes: number, base: number, light: number): void {
    const px = this.pix;
    const w = px.w;
    const n = Math.max(2, Math.round((this.windowMs * 48000) / 1000));
    // Latest rising zero crossing of the low-passed signal, at least one window back from the newest.
    let start = this.total - n;
    for (let i = start; i > this.total - 3 * n && i > 1; i--) {
      const a = this.lpRing[(i - 1) % WAVE_RING];
      const b = this.lpRing[i % WAVE_RING];
      if (a < 0 && b >= 0) {
        start = i;
        break;
      }
    }
    const per = n / w;
    const thick = this.compact ? 0 : 1;
    for (let lane = 0; lane < lanes; lane++) {
      const mid = laneH * lane + laneH / 2;
      const amp = laneH / 2 - (this.compact ? 1 : 2);
      let prev = mid;
      for (let x = 0; x < w; x++) {
        // Average the samples under each pixel, so dense windows read as a clean line.
        const a = Math.floor(x * per);
        const e = Math.max(a + 1, Math.floor((x + 1) * per));
        let sum = 0;
        for (let i = a; i < e; i++) sum += this.sample(start + i, lane);
        const y = mid - (sum / (e - a)) * amp;
        px.vspan(x, mid, y, light);
        const y0 = x ? prev : y;
        px.vspan(x, Math.min(y0, y) - thick, Math.max(y0, y) + thick, base);
        prev = y;
      }
    }
  }
}
