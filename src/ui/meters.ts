import {
  QWidget,
  QPainter,
  QColor,
  QImage,
  QImageFormat,
  QPen,
  RenderHint,
  WidgetEventTypes,
  WidgetAttribute,
  GlobalColor,
} from '@nodegui/nodegui';
import { Pixels, Phosphor, rgb, mix } from './raster';
import { C, themeName } from './theme';
import { uiFont } from './fonts';
import type { MeterFrame, SpectrogramSettings } from './types';

const BAND_MIN_HZ = 20;
const BAND_MAX_HZ = 20000;

const color = (hex: string, alpha = 255) => {
  const c = new QColor(hex);
  c.setAlpha(alpha);
  return c;
};
// ---------- Colors: theme plus the meter, scope and spectrogram presets (setMeterColors) ----------

export type MeterPreset = 'classic' | 'ocean' | 'mono' | 'amber';
export type ScopePreset = 'green' | 'amber' | 'cyan' | 'white' | 'accent';
export type SpectrogramPreset = 'inferno' | 'ice' | 'viridis' | 'phosphor' | 'gray';

export const METER_PRESETS: Record<MeterPreset, string> = { classic: 'Classic', ocean: 'Ocean', mono: 'Mono', amber: 'Amber' };
export const SCOPE_PRESETS: Record<ScopePreset, string> = { green: 'Green', amber: 'Amber', cyan: 'Cyan', white: 'White', accent: 'Accent blue' };
export const SPECTROGRAM_PRESETS: Record<SpectrogramPreset, string> = {
  inferno: 'Inferno', ice: 'Ice', viridis: 'Viridis', phosphor: 'Phosphor', gray: 'Grayscale',
};

/** Level zones, low to high: below -18, -18 to -6, above -6 dBFS (theme color names or hex). */
const METER_ZONES: Record<MeterPreset, [string, string, string]> = {
  classic: ['green', 'yellow', 'red'],
  ocean: ['#2fa8a0', '#3b7fd9', 'red'],
  mono: ['accent', 'accent', 'red'],
  amber: ['#c98a2b', '#e6b24a', 'red'],
};
const SCOPE_HEX: Record<ScopePreset, string> = {
  green: '#57f287', amber: '#ffb347', cyan: '#4fd1e8', white: '#e8e8e8', accent: '#4a9be0',
};
const SG_PRESETS: Record<SpectrogramPreset, [number, number, number][]> = {
  inferno: [[0, 0, 4], [40, 15, 110], [140, 40, 140], [230, 90, 60], [252, 200, 40], [255, 255, 230]],
  ice: [[0, 0, 8], [10, 30, 90], [30, 90, 180], [90, 170, 230], [200, 235, 255], [255, 255, 255]],
  viridis: [[20, 0, 40], [68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]],
  phosphor: [[0, 0, 0], [0, 50, 15], [0, 140, 50], [90, 230, 120], [220, 255, 225]],
  gray: [[0, 0, 0], [255, 255, 255]],
};

let BG_HEX = '#1e1f22';
let BG = color(BG_HEX);
let GRID_HEX = '#3f4147';
let GRID = color(GRID_HEX);
let LABEL = color(C.muted);
let TROUGH = color('#111214');
let GUIDE_HEX = '#2b2d31';
let GUIDE = color(GUIDE_HEX);
let CLIP_OFF = color('#3a1d1e');
let CLIP_OFF_TEXT = color('#7a3b3d');
let SCOPE = '#57f287';
let ZONES: [number, number, QColor][] = [];
let SG_LUT: Uint32Array = new Uint32Array(256);
let meterPreset: MeterPreset = 'classic';
let scopePreset: ScopePreset = 'green';
let sgPreset: SpectrogramPreset = 'inferno';

/** Darkens a color (f 0..1) so bright scope colors still read on a light background. */
function darken(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.round(v * (1 - f)).toString(16).padStart(2, '0');
  return `#${ch(n >> 16)}${ch((n >> 8) & 0xff)}${ch(n & 0xff)}`;
}

function lut(stops: [number, number, number][]): Uint32Array {
  return Uint32Array.from({ length: 256 }, (_, i) => {
    const t = (i / 255) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(t));
    const u = t - k;
    const [r, g, b] = [0, 1, 2].map((j) => Math.round(stops[k][j] * (1 - u) + stops[k + 1][j] * u));
    return (0xff << 24) | (r << 16) | (g << 8) | b;
  });
}

/**
 * Sets the colors every meter draws with, from the active theme (C, see theme.ts) and the presets.
 * Meters pick them up on their next repaint; call again after a theme change.
 */
export function setMeterColors(presets: { meter?: MeterPreset; scope?: ScopePreset; spectrogram?: SpectrogramPreset } = {}): void {
  meterPreset = presets.meter ?? meterPreset;
  scopePreset = presets.scope ?? scopePreset;
  sgPreset = presets.spectrogram ?? sgPreset;
  const light = themeName === 'light';
  BG_HEX = light ? '#fcfcfc' : '#1e1f22';
  BG = color(BG_HEX);
  GRID_HEX = light ? '#d9d9d9' : '#3f4147';
  GRID = color(GRID_HEX);
  LABEL = labelColor();
  TROUGH = color(light ? '#e3e3e3' : '#111214');
  GUIDE_HEX = light ? '#ececec' : '#2b2d31';
  GUIDE = color(GUIDE_HEX);
  CLIP_OFF = color(light ? '#f4dada' : '#3a1d1e');
  CLIP_OFF_TEXT = color(light ? '#c48a8a' : '#7a3b3d');
  SCOPE = light ? darken(SCOPE_HEX[scopePreset], scopePreset === 'white' ? 0.75 : 0.3) : SCOPE_HEX[scopePreset];
  const zone = (z: string) => color((C as Record<string, string>)[z] ?? z);
  const [lo, mid, hi] = METER_ZONES[meterPreset];
  ZONES = [[-60, -18, zone(lo)], [-18, -6, zone(mid)], [-6, 0, zone(hi)]];
  SG_LUT = lut(SG_PRESETS[sgPreset]);
  look++;
}

const SMALL = uiFont(7);
const BIG = uiFont(12, 600);

const fmt = (db: number, digits = 1) => (Number.isFinite(db) ? db.toFixed(digits) : '-∞');

/** Meters leave their background clear (over the animated background), instead of filling it. */
let SEE_THROUGH = false;
const canvases = new Set<Canvas>();
/** Bumped when colors or the surface change, so cached drawings are redrawn. */
let look = 0;

/** Scale and caption text: full white over the animated background (black in the light theme). */
const labelColor = () => color(SEE_THROUGH ? (themeName === 'light' ? '#000000' : '#ffffff') : C.muted);

/** The meter background: clear when see-through, else the theme's (as 0xAARRGGBB). */
const surface = () => (SEE_THROUGH ? 0 : rgb(BG_HEX));

/** Switches every meter between a solid and a clear background. */
export function setMeterSurface(seeThrough: boolean): void {
  SEE_THROUGH = seeThrough;
  LABEL = labelColor();
  look++;
  for (const c of canvases) {
    c.widget.setAttribute(WidgetAttribute.WA_OpaquePaintEvent, !seeThrough);
    c.widget.update();
  }
}

/** A widget that redraws itself through draw() whenever update() is called. */
export abstract class Canvas {
  readonly widget = new QWidget();
  /**
   * Opt in for views that change rarely but are slow to draw: the drawing is kept in an image and
   * redrawn only after invalidate(), a resize or a color change. Otherwise every repaint (one per
   * animated background frame) would draw it again.
   */
  protected cached = false;
  private image?: QImage;
  private stale = true;
  private imageLook = -1;

  /** Redraws a cached view on its next paint. */
  invalidate(): void {
    this.stale = true;
    this.widget.update();
  }

  constructor(minHeight: number) {
    canvases.add(this);
    this.widget.setMinimumHeight(minHeight);
    // A solid meter paints its whole area, so Qt need not paint the card behind it first.
    this.widget.setAttribute(WidgetAttribute.WA_OpaquePaintEvent, !SEE_THROUGH);
    this.widget.addEventListener(WidgetEventTypes.Paint, () => {
      const p = new QPainter(this.widget);
      try {
        const w = this.widget.width();
        const h = this.widget.height();
        if (!SEE_THROUGH) p.fillRect(0, 0, w, h, BG);
        if (this.cached) p.drawImage(0, 0, this.drawing(w, h));
        else this.draw(p, w, h);
      } finally {
        p.end();
      }
    });
  }
  abstract push(f: MeterFrame, dtSec: number): void;
  protected abstract draw(p: QPainter, w: number, h: number): void;

  private drawing(w: number, h: number): QImage {
    const old = this.image;
    if (old && !this.stale && this.imageLook === look && old.width() === w && old.height() === h) return old;
    const img = new QImage(w, h, QImageFormat.ARGB32_Premultiplied);
    img.fill(GlobalColor.transparent);
    const p = new QPainter(img);
    try {
      this.draw(p, w, h);
    } finally {
      p.end();
    }
    this.image = img;
    this.stale = false;
    this.imageLook = look;
    return img;
  }
}

// ---------- Level bars (peak / RMS) ----------

const LEVEL_MIN = -60;
const LEVEL_TICKS = [-48, -36, -24, -18, -12, -6, -3, 0];


/**
 * Two horizontal bars (L/R) on a -60..0 dBFS scale, green / yellow / red zones,
 * with a peak-hold line. In 'peak' mode a CLIP light latches for 2 s when a sample reaches 0 dBFS.
 */
export class LevelMeter extends Canvas {
  private level: [number, number] = [-Infinity, -Infinity];
  private hold: [number, number] = [-Infinity, -Infinity];
  private holdAge = [0, 0];
  private clipAge = Infinity;
  private limiter?: MeterFrame['limiter'];
  private reduction = 0; // shown gain reduction, dB: jumps down, recovers at 20 dB/s

  constructor(private readonly mode: 'peak' | 'rms') {
    super(38);
  }

  push(f: MeterFrame, dt: number): void {
    const input = this.mode === 'peak' ? f.peak : f.rms;
    for (let ch = 0; ch < 2; ch++) {
      // Instant attack, 20 dB/s release, like most hardware meters.
      this.level[ch] = Math.max(input[ch], this.level[ch] - 20 * dt);
      if (input[ch] >= this.hold[ch]) {
        this.hold[ch] = input[ch];
        this.holdAge[ch] = 0;
      } else if ((this.holdAge[ch] += dt) > 1.5) {
        this.hold[ch] -= 15 * dt;
      }
    }
    this.clipAge = this.mode === 'peak' && Math.max(...f.peak) >= -0.1 ? 0 : this.clipAge + dt;
    this.limiter = f.limiter;
    const gr = f.limiter?.enabled ? f.limiter.reductionDb : 0;
    this.reduction = Math.min(gr, Math.min(0, this.reduction + 20 * dt));
    this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const left = 12;
    const right = this.mode === 'peak' ? 92 : 56;
    const barW = w - left - right;
    const x = (db: number) => left + (Math.max(LEVEL_MIN, Math.min(0, db)) - LEVEL_MIN) / -LEVEL_MIN * barW;
    const barH = (h - 16) / 2;

    p.setFont(SMALL);
    for (let ch = 0; ch < 2; ch++) {
      const y = 2 + ch * (barH + 2);
      p.setPen(LABEL);
      p.drawText(2, y + barH / 2 + 4, ch ? 'R' : 'L');
      p.fillRect(left, y, barW, barH, TROUGH);
      for (const [lo, hi, c] of ZONES) {
        const end = Math.min(this.level[ch], hi);
        if (end > lo) p.fillRect(x(lo), y, x(end) - x(lo), barH, c);
      }
      if (Number.isFinite(this.hold[ch]) && this.hold[ch] > LEVEL_MIN) {
        p.fillRect(x(this.hold[ch]) - 1, y, 2, barH, color(C.header));
      }
      const lim = this.mode === 'peak' && this.limiter?.enabled ? this.limiter : undefined;
      if (lim) {
        // How far the limiter is pulling down: a band from (ceiling + reduction) up to the ceiling.
        if (this.reduction < -0.1) {
          const a = x(lim.ceilingDb + this.reduction);
          p.fillRect(a, y, x(lim.ceilingDb) - a, barH, color(C.yellow, 110));
        }
        p.fillRect(x(lim.ceilingDb) - 1, y - 1, 2, barH + 2, color(C.yellow));
      }
      p.setPen(color(C.text));
      p.drawText(w - right + 4, y + barH / 2 + 4, `${fmt(this.hold[ch])} dB`);
    }
    p.setPen(LABEL);
    for (const t of LEVEL_TICKS) {
      const tx = x(t);
      p.fillRect(tx, h - 13, 1, 3, GRID);
      p.drawText(tx - (t === 0 ? 3 : 7), h - 1, String(t));
    }
    if (this.mode === 'peak' && this.limiter?.enabled) {
      // With the limiter on nothing can clip; show its gain reduction instead.
      const gr = this.reduction;
      const busy = gr < -0.1;
      p.fillRect(w - 34, 2, 32, h - 16, busy ? color(C.yellow, Math.min(255, 90 + -gr * 25)) : TROUGH);
      p.setPen(busy ? color('#111111') : LABEL);
      p.drawText(w - 31, 11, 'GR');
      p.drawText(w - 31, h - 17, busy ? gr.toFixed(1) : '0.0');
    } else if (this.mode === 'peak') {
      const clipping = this.clipAge < 2;
      p.fillRect(w - 34, 2, 32, h - 16, clipping ? color(C.red) : CLIP_OFF);
      p.setPen(clipping ? color('#ffffff') : CLIP_OFF_TEXT);
      p.drawText(w - 30, (h - 16) / 2 + 5, 'CLIP');
    }
  }
}

// ---------- Loudness ----------

/** BS.1770 / EBU R128 loudness: momentary bar plus M / S / I readouts. */
export class LoudnessMeter extends Canvas {
  private m = -Infinity;
  private s = -Infinity;
  private i = -Infinity;

  constructor() {
    super(56);
  }

  push(f: MeterFrame): void {
    this.m = f.momentary;
    this.s = f.shortTerm;
    this.i = f.integrated;
    this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const cols: [string, number][] = [['MOMENTARY', this.m], ['SHORT-TERM', this.s], ['INTEGRATED', this.i]];
    const colW = w / 3;
    cols.forEach(([name, v], k) => {
      p.setFont(SMALL);
      p.setPen(LABEL);
      p.drawText(k * colW + 4, 10, name);
      p.setFont(BIG);
      p.setPen(color(C.header));
      p.drawText(k * colW + 4, 30, fmt(v));
      p.setFont(SMALL);
      p.setPen(LABEL);
      p.drawText(k * colW + 4 + 44, 30, 'LUFS');
    });

    // Momentary bar, -50..0 LUFS, with reference marks for broadcast (-23) and streaming (-14).
    const min = -50;
    const y = h - 24;
    const bx = (v: number) => 4 + ((Math.max(min, Math.min(0, v)) - min) / -min) * (w - 8);
    p.fillRect(4, y, w - 8, 8, TROUGH);
    if (this.m > min) {
      const c = this.m > -9 ? C.red : this.m > -14 ? C.yellow : C.accent;
      p.fillRect(4, y, bx(this.m) - 4, 8, color(c));
    }
    p.setFont(SMALL);
    for (const [ref, txt] of [[-23, '-23 EBU'], [-14, '-14 stream']] as const) {
      p.fillRect(bx(ref), y - 2, 1, 12, color(C.header, 160));
      p.setPen(LABEL);
      p.drawText(bx(ref) + 2, y + 20, txt);
    }
  }
}

// ---------- Spectrum ----------

const SPEC_MIN = -90;
const FREQ_TICKS: [number, string][] = [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']];
const freqX = (hz: number) => Math.log(hz / BAND_MIN_HZ) / Math.log(BAND_MAX_HZ / BAND_MIN_HZ);

/** Log-frequency bar spectrum with smoothed falloff and peak caps. */
/** Frequency bands for the band view: upper edge (Hz) and name. */
const SPECTRUM_BANDS: [number, string][] = [
  [60, 'Sub'],
  [250, 'Bass'],
  [500, 'Low mid'],
  [2000, 'Mid'],
  [4000, 'High mid'],
  [6000, 'Presence'],
  [20001, 'Air'],
];
/**
 * One muted color per band, ordered so neighbours contrast instead of running through the
 * hue wheel (no rainbow): blue, amber, teal, rose, violet, sage, slate.
 */
const BAND_SHADES = ['#4a8fd9', '#d1a24a', '#3fae9c', '#cc6b80', '#8c7fd4', '#93ad5e', '#7d93ad'];

export class SpectrumAnalyzer extends Canvas {
  private bars?: Float32Array;
  private caps?: Float32Array;
  private colored = false;
  private barColors: QColor[] = [];

  /** Shades the bars band by band (sub, bass, ... air), with each band's name. */
  setColored(on: boolean): void {
    this.colored = on;
    this.barColors = [];
    this.widget.update();
  }

  constructor() {
    super(76);
  }

  push(f: MeterFrame, dt: number): void {
    const n = f.spectrum.length;
    this.bars ??= new Float32Array(n).fill(SPEC_MIN);
    this.caps ??= new Float32Array(n).fill(SPEC_MIN);
    for (let i = 0; i < n; i++) {
      this.bars[i] = Math.max(f.spectrum[i], this.bars[i] - 40 * dt);
      this.caps[i] = Math.max(this.bars[i], this.caps[i] - 12 * dt);
    }
    this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const plotH = h - 11;
    const y = (db: number) => ((Math.min(0, db) - SPEC_MIN) / -SPEC_MIN) * plotH;
    p.setFont(SMALL);
    for (const db of [-12, -24, -36, -48, -60, -72]) {
      const gy = plotH - y(db);
      p.fillRect(0, gy, w, 1, GRID);
      p.setPen(LABEL);
      p.drawText(2, gy - 2, String(db));
    }
    for (const [hz, txt] of FREQ_TICKS) {
      const fx = freqX(hz) * w;
      p.fillRect(fx, 0, 1, plotH, GRID);
      p.setPen(LABEL);
      p.drawText(fx - 6, h - 1, txt);
    }
    if (!this.bars || !this.caps) return;
    const n = this.bars.length;
    const bw = w / n;
    const barColor = color(C.accent, 220);
    const capColor = color(C.header, 200);
    if (this.colored && this.barColors.length !== n) {
      // Each bar's band from its centre frequency (bars are log-spaced, 20 Hz to 20 kHz).
      this.barColors = Array.from({ length: n }, (_, i) => {
        const hz = BAND_MIN_HZ * Math.pow(BAND_MAX_HZ / BAND_MIN_HZ, (i + 0.5) / n);
        const band = SPECTRUM_BANDS.findIndex(([top]) => hz < top);
        return color(BAND_SHADES[band], 220);
      });
    }
    for (let i = 0; i < n; i++) {
      const bh = y(this.bars[i]);
      if (bh > 0) p.fillRect(i * bw, plotH - bh, Math.max(1, bw - 1), bh, this.colored ? this.barColors[i] : barColor);
      const ch = y(this.caps[i]);
      if (ch > 1) p.fillRect(i * bw, plotH - ch, Math.max(1, bw - 1), 1, capColor);
    }
    if (this.colored) {
      // Each band's name centred above its part of the plot.
      p.setFont(SMALL);
      let lo = BAND_MIN_HZ;
      for (const [band, [top, name]] of SPECTRUM_BANDS.entries()) {
        const x0 = freqX(lo) * w;
        const x1 = freqX(Math.min(top, BAND_MAX_HZ)) * w;
        const tw = name.length * 4.6;
        p.setPen(color(BAND_SHADES[band], 255));
        if (x1 - x0 > tw + 4) p.drawText((x0 + x1 - tw) / 2, 10, name);
        lo = top;
      }
    }
  }
}

// ---------- Auto-gain ----------

/** Below this peak (about -50 dBFS) a view is not scaled up, so an idle input's hiss stays invisible. */
const QUIET = 0.003;

/**
 * Scales quiet audio up so a view always has some life: follows the peak quickly up and slowly down.
 * Near silence it eases back to x1 instead of magnifying noise.
 */
class AutoGain {
  private env = 0.1;
  gain = 1;
  constructor(private readonly max: number, private readonly fill: number, private readonly release = 0.8) {}

  update(peak: number, dt: number): void {
    // When the sound stops, let go quickly, so the gain is not still high when only hiss is left.
    const release = peak < QUIET ? 6 : this.release;
    this.env = peak > this.env ? peak : this.env + (peak - this.env) * Math.min(1, dt * release);
    // Full auto-gain from 4x the quiet level up; less of it just above, none below.
    const ramp = Math.max(0, Math.min(1, (this.env - QUIET) / (3 * QUIET)));
    const target = Math.max(1, Math.min(this.max, 1 + (this.fill / Math.max(this.env, 1e-6) - 1) * ramp));
    this.gain += (target - this.gain) * Math.min(1, dt * (target < this.gain ? 14 : 4));
  }
}

const peakOf = (a: Float32Array) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const v = a[i] < 0 ? -a[i] : a[i];
    if (v > m) m = v;
  }
  return m;
};

/** Trail persistence per frame for trails 0 (off), 1 (short), 2 (long). */
const KEEP = [0, 0.55, 0.84];

// ---------- Spectrogram ----------

const SG_COLS = 300; // ~10 s of history at 30 frames/s
const SG_MIN = -100;

/**
 * Scrolling time x frequency heat map (newest on the right, low frequencies at the bottom).
 *
 * The picture is a ring buffer of pixels: each new column is written at a moving position and
 * nothing is shifted. Painting draws it as two slices (older columns, then newer), so it scrolls.
 */
export class Spectrogram extends Canvas {
  private buf?: Buffer;
  private px?: Uint32Array;
  private rows = 0;
  private cols = SG_COLS;
  private floor = SG_MIN;
  private writeCol = 0;

  /** source: which column stream of the frame to draw ('card' or 'expanded'). */
  constructor(private readonly source = 'card') {
    super(76);
  }

  /** Width in columns (history x rate) and the level shown as black. Clears the picture. */
  configure(s: SpectrogramSettings): void {
    this.cols = Math.max(30, Math.round(s.history * s.rate));
    this.floor = s.floor;
    this.px = undefined;
    this.widget.update();
  }

  push(f: MeterFrame): void {
    // Its own columns when the analyzer makes them, else the shared spectrum (one per frame).
    for (const column of f.spectrograms?.[this.source] ?? [f.spectrum]) this.addColumn(column);
    this.widget.update();
  }

  private addColumn(spectrum: Float32Array): void {
    const rows = spectrum.length;
    const cols = this.cols;
    if (!this.px || this.rows !== rows) {
      this.rows = rows;
      this.writeCol = 0;
      this.buf = Buffer.alloc(cols * rows * 4);
      this.px = new Uint32Array(this.buf.buffer, this.buf.byteOffset, cols * rows);
      this.px.fill(SG_LUT[0]);
    }
    const px = this.px;
    const scale = 255 / -this.floor;
    const floor = this.floor;
    for (let r = 0, i = this.writeCol; r < rows; r++, i += cols) {
      const level = ((spectrum[rows - 1 - r] - floor) * scale) | 0;
      px[i] = SG_LUT[level < 0 ? 0 : level > 255 ? 255 : level];
    }
    this.writeCol = (this.writeCol + 1) % cols;
  }

  protected draw(p: QPainter, w: number, h: number): void {
    if (!this.px || !this.buf) return;
    const cols = this.cols;
    const oldest = this.writeCol;
    const img = QImage.fromBuffer(this.buf, cols, this.rows, QImageFormat.RGB32);
    p.save();
    p.scale(w / cols, h / this.rows);
    p.drawImage(0, 0, img, oldest, 0, cols - oldest, this.rows);
    if (oldest > 0) p.drawImage(cols - oldest, 0, img, 0, 0, oldest, this.rows);
    p.restore();
    p.setFont(SMALL);
    p.setPen(color('#ffffff', 170));
    for (const [hz, txt] of FREQ_TICKS) p.drawText(4, h - freqX(hz) * h + 4, txt);
  }
}

// ---------- Stereo scopes (goniometer, X-Y) ----------

/**
 * Shared base of the two stereo views: every sample since the last repaint is plotted on a
 * phosphor screen that fades a little each frame (trails), with auto-gain for quiet material.
 */
abstract class StereoScope extends Canvas {
  protected readonly screen = new Phosphor();
  protected readonly auto = new AutoGain(50, 0.9, 0.7);
  /** Sample blocks (interleaved L,R) waiting to be drawn, and frames since the last repaint. */
  private pending: Float32Array[] = [];
  private frames = 0;
  protected trails = 1;

  setTrails(level: number): void {
    this.trails = level;
    this.screen.decay(0);
    this.widget.update();
  }

  push(f: MeterFrame, dt: number): void {
    const s = f.wave ?? f.scope;
    this.auto.update(peakOf(s), dt);
    this.pending.push(s);
    if (this.pending.length > 4) this.pending.shift();
    this.frames++;
    this.after(f, dt);
    this.widget.update();
  }

  protected after(_f: MeterFrame, _dt: number): void {}

  /** Square plot area (logical px): centre and half-size. */
  protected abstract area(w: number, h: number): { cx: number; cy: number; r: number };
  /** Plots one block of samples onto the screen (buffer px, k = scale). */
  protected abstract plot(s: Float32Array, cx: number, cy: number, r: number): void;
  /** Grid, labels and readouts over the picture (logical px). */
  protected abstract overlay(p: QPainter, w: number, h: number): void;

  protected draw(p: QPainter, w: number, h: number): void {
    const sc = this.screen;
    if (sc.fit(w, h)) this.frames = 1;
    sc.decay(this.frames ? KEEP[this.trails] ** this.frames : 1);
    this.frames = 0;
    const { cx, cy, r } = this.area(w, h);
    for (const s of this.pending) this.plot(s, cx / sc.scale, cy / sc.scale, r / sc.scale);
    this.pending = [];
    sc.render(surface(), rgb(SCOPE));
    sc.blit(p, w, h, SEE_THROUGH);
    this.overlay(p, w, h);
  }
}

/** Stereo vector scope (mono = vertical line, wide = spread, out of phase = horizontal) plus correlation. */
export class Goniometer extends StereoScope {
  private correlation = 0;

  constructor() {
    super(76);
  }

  protected after(f: MeterFrame, dt: number): void {
    // Smooth the correlation reading so it is readable.
    this.correlation += (f.correlation - this.correlation) * Math.min(1, dt * 6);
  }

  protected area(w: number, h: number) {
    const size = Math.min(w, h - 20) - 4;
    return { cx: w / 2, cy: (h - 20) / 2, r: size / 2 };
  }

  protected plot(s: Float32Array, cx: number, cy: number, r: number): void {
    const k = 0.707 * r * this.auto.gain;
    const sc = this.screen;
    const v = this.trails ? 0.32 : 0.55;
    for (let i = 0; i < s.length; i += 2) {
      const l = s[i];
      const rr = s[i + 1];
      sc.dot(cx + (rr - l) * k, cy - (l + rr) * k, v);
    }
  }

  protected overlay(p: QPainter, w: number, h: number): void {
    const { cx, cy, r } = this.area(w, h);
    const size = r * 2;
    p.setRenderHint(RenderHint.Antialiasing, true);
    p.setPen(GRID);
    p.drawEllipse(cx - r, cy - r, size, size);
    p.drawLine(cx, cy - r, cx, cy + r); // M
    p.drawLine(cx - r, cy, cx + r, cy); // S
    p.drawLine(cx - r * 0.707, cy - r * 0.707, cx + r * 0.707, cy + r * 0.707);
    p.drawLine(cx + r * 0.707, cy - r * 0.707, cx - r * 0.707, cy + r * 0.707);
    p.setRenderHint(RenderHint.Antialiasing, false);
    p.setFont(SMALL);
    p.setPen(LABEL);
    p.drawText(cx - r * 0.707 - 10, cy - r * 0.707 - 2, 'L');
    p.drawText(cx + r * 0.707 + 4, cy - r * 0.707 - 2, 'R');
    p.drawText(cx + 3, cy - r + 10, 'M');
    p.drawText(2, 10, `×${this.auto.gain.toFixed(1)}`);

    // Correlation bar: -1 .. +1
    const y = h - 17;
    p.fillRect(4, y, w - 8, 6, TROUGH);
    const mid = w / 2;
    const cxv = mid + this.correlation * (w / 2 - 4);
    const c = this.correlation < 0 ? C.red : this.correlation < 0.3 ? C.yellow : C.green;
    p.fillRect(Math.min(mid, cxv), y, Math.abs(cxv - mid), 6, color(c));
    p.fillRect(mid, y - 1, 1, 8, color(C.header));
    p.setPen(LABEL);
    p.drawText(4, h - 1, '-1');
    p.drawText(mid - 14, h - 1, this.correlation.toFixed(2));
    p.drawText(w - 16, h - 1, '+1');
  }
}

/**
 * Classic X-Y oscilloscope: left channel across, right channel up, drawn as a beam joining each
 * sample to the next (Lissajous figures). Mono shows a diagonal line from bottom left to top right.
 */
export class XYScope extends StereoScope {
  constructor() {
    super(76);
  }

  protected area(w: number, h: number) {
    const size = Math.min(w, h) - 6;
    return { cx: w / 2, cy: h / 2, r: size / 2 };
  }

  protected plot(s: Float32Array, cx: number, cy: number, r: number): void {
    const k = r * 0.95 * this.auto.gain;
    const sc = this.screen;
    const v = this.trails ? 0.45 : 0.8;
    let px = cx + s[0] * k;
    let py = cy - s[1] * k;
    for (let i = 2; i < s.length; i += 2) {
      const x = cx + s[i] * k;
      const y = cy - s[i + 1] * k;
      sc.line(px, py, x, y, v);
      px = x;
      py = y;
    }
  }

  protected overlay(p: QPainter, w: number, h: number): void {
    const { cx, cy, r } = this.area(w, h);
    p.setPen(GRID);
    p.drawRect(cx - r, cy - r, r * 2, r * 2);
    p.fillRect(cx - r, cy, r * 2, 1, GRID);
    p.fillRect(cx, cy - r, 1, r * 2, GRID);
    p.setFont(SMALL);
    p.setPen(LABEL);
    p.drawText(cx + r - 26, cy - 3, 'L →');
    p.drawText(cx + 4, cy - r + 10, 'R ↑');
    p.drawText(cx - r + 3, cy - r + 10, `×${this.auto.gain.toFixed(1)}`);
  }
}

// ---------- Waveform ----------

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
    const grid = rgb(GRID_HEX);
    const guide = rgb(GUIDE_HEX);
    for (let lane = 0; lane < lanes; lane++) {
      const mid = Math.round(laneH * lane + laneH / 2);
      const amp = laneH / 2 - (this.compact ? 1 : 2);
      px.hline(mid, grid);
      if (!this.compact) {
        px.hline(mid - amp / 2, guide);
        px.hline(mid + amp / 2, guide);
      }
    }
    const base = rgb(SCOPE);
    const light = mix(surface(), base, 0.4);
    if (this.windowMs > 100) this.drawScrolling(laneH, lanes, base, light);
    else this.drawScope(laneH, lanes, base, light);
    px.blit(p, w, h, SEE_THROUGH);
    if (this.compact) return;
    p.setFont(SMALL);
    p.setPen(LABEL);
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

// ---------- Oscilloscope ----------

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
    sc.render(surface(), rgb(SCOPE));
    sc.blit(p, w, h, SEE_THROUGH);
    if (this.compact) return;
    p.fillRect(0, Math.round(h / 2), w, 1, color(GRID_HEX, 120));
    p.setFont(SMALL);
    p.setPen(LABEL);
    p.drawText(4, 11, `×${this.auto.gain.toFixed(1)}`);
    const label = `${this.windowMs} ms`;
    p.drawText(w - label.length * 5 - 6, 11, label);
  }
}

setMeterColors();
