import { QPainter } from '@nodegui/nodegui';
import { themeName } from '../common/theme';
import type { MeterFrame, WaterfallSettings } from '../common/types';
import { Canvas, SMALL } from './canvas';
import { look, surface } from './colors';
import { FREQ_TICKS, freqX } from './frequency';
import { mix, Pixels, rgb } from './raster';

/** How far below the loudest part a line lies flat, dB. */
const RANGE_DB = 48;
/** The loudest part never counts as quieter than this, so hiss stays flat. */
const QUIET_DB = -60;
/** The farthest line is this much narrower, and the ridges on it lower. */
const FAR = 0.62;

/**
 * The spectrum as ridges going back in time: the newest in front, older ones farther away and
 * dimmer. Drawn from front to back, each line only where nothing nearer covers it.
 */
export class Waterfall extends Canvas {
  private settings: WaterfallSettings = { lines: 40, seconds: 4, color: 'scope' };
  /** Past spectra as heights 0..1, newest first. */
  private past: Float32Array[] = [];
  private now?: Float32Array;
  /** The loudest band lately, dB: the top of the scale. */
  private top = QUIET_DB;
  private sinceLine = 0;
  private readonly out = new Pixels();

  constructor() {
    super(76);
  }

  configure(s: WaterfallSettings): void {
    this.settings = s;
    this.past.length = Math.min(this.past.length, s.lines);
    this.widget.update();
  }

  push(f: MeterFrame, dt: number): void {
    const n = f.spectrum.length;
    let loudest = -Infinity;
    // High notes carry less energy: raised a little toward the right, so they show too.
    const level = (i: number) => f.spectrum[i] + (i / n) * 18;
    for (let i = 0; i < n; i++) loudest = Math.max(loudest, level(i));
    const aim = Math.max(QUIET_DB, loudest);
    this.top += (aim - this.top) * Math.min(1, dt * (aim > this.top ? 10 : 0.5));
    const before = this.now?.length === n ? this.now : new Float32Array(n);
    const next = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(1.1, (level(i) - this.top + RANGE_DB) / RANGE_DB));
      const edge = Math.min(1, i / 6, (n - 1 - i) / 6); // down to the baseline at both ends
      // Up at once, down softly. Squared: peaks stand out from the flat.
      next[i] = Math.max(v * v * edge, before[i] * 0.8);
    }
    this.now = next;
    this.sinceLine += dt;
    const every = this.settings.seconds / this.settings.lines;
    if (this.sinceLine >= every) {
      this.sinceLine = Math.min(every, this.sinceLine - every);
      this.past.unshift(next);
      if (this.past.length > this.settings.lines) this.past.pop();
    }
    this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const out = this.out;
    out.fit(w, h);
    const bg = surface();
    out.fill(bg);
    const { lines, seconds, color } = this.settings;
    const pad = 12 / out.scale; // the scale's height
    const floor = out.h - 1 - pad;
    const ridge = out.h * 0.3;
    const back = ridge * 0.75;
    const trace = rgb(look.scopeHex);
    const paper = rgb(look.bg);
    // The map ends in pale yellow, which can't be seen on white.
    const hottest = themeName === 'light' && !look.seeThrough ? 115 : 185;
    /** Per column: the highest point drawn so far. */
    const horizon = new Int32Array(out.w).fill(out.h);
    const moved = Math.min(1, this.sinceLine / (seconds / lines));
    const line = (row: Float32Array, depth: number) => {
      if (depth >= 1) return;
      const k = 1 - (1 - FAR) * depth;
      const left = (out.w * (1 - k)) / 2;
      const width = out.w * k;
      const base = floor - (floor - back) * (1 - (1 - depth) ** 1.35);
      const high = ridge * k;
      const dim = (1 - depth) ** 0.8;
      const flat = look.seeThrough ? fade(trace, dim) : mix(paper, trace, dim);
      let before = -1;
      for (let x = Math.ceil(left); x < left + width && x < out.w; x++) {
        const v = at(row, ((x - left) / width) * (row.length - 1));
        const y = Math.round(base - v * high);
        // Joined to the last column, up or down, but not over what is nearer.
        const from = before < 0 ? y : Math.min(y, before + 1);
        const to = Math.min(horizon[x] - 1, before < 0 ? y : Math.max(y, before - 1));
        if (from <= to) {
          let c = flat;
          if (color === 'heat') {
            const hot = look.heat[Math.min(255, 70 + Math.round(v * hottest))];
            c = look.seeThrough ? fade(hot, dim) : mix(paper, hot, dim);
          }
          out.vspan(x, from, to, c);
          horizon[x] = from;
        }
        before = y;
      }
    };
    if (this.now) line(this.now, 0);
    this.past.forEach((row, i) => line(row, (i + moved) / lines));
    out.blit(p, w, h, look.seeThrough);
    p.setFont(SMALL);
    p.setPen(look.label);
    for (const [hz, txt] of FREQ_TICKS) p.drawText(freqX(hz) * w - txt.length * 2.5, h - 2, txt);
  }
}

/** A row's height between two of its points, along a smooth curve. */
function at(row: Float32Array, x: number): number {
  const i = Math.floor(x);
  const t = x - i;
  const a = row[i];
  const b = row[Math.min(row.length - 1, i + 1)];
  return a + (b - a) * t * t * (3 - 2 * t);
}

/** A color made partly clear (premultiplied), for drawing over the Light Show. */
function fade(c: number, k: number): number {
  const ch = (s: number) => Math.round(((c >>> s) & 0xff) * k) << s;
  return (ch(24) | ch(16) | ch(8) | ch(0)) >>> 0;
}
