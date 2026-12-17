import { QColor, QPainter } from '@nodegui/nodegui';
import { C } from '../common/theme';
import type { MeterFrame } from '../common/types';
import { Canvas, SMALL } from './canvas';
import { color, look } from './colors';
import { BAND_MAX_HZ, BAND_MIN_HZ, FREQ_TICKS, freqX } from './frequency';

const SPEC_MIN = -90;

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

/** Log-frequency bar spectrum with smoothed falloff and peak caps. */
export class SpectrumAnalyzer extends Canvas {
  private bars?: Float32Array;
  private caps?: Float32Array;
  private colored = false;
  private decay = 40;
  private barColors: QColor[] = [];

  /** Shades the bars band by band (sub, bass, ... air), with each band's name. */
  setColored(on: boolean): void {
    this.colored = on;
    this.barColors = [];
    this.widget.update();
  }

  /** How fast the bars fall, dB per second. (The peak caps fall at their own speed.) */
  setDecay(dbPerSec: number): void {
    this.decay = dbPerSec;
  }

  constructor() {
    super(76);
  }

  push(f: MeterFrame, dt: number): void {
    const n = f.spectrum.length;
    this.bars ??= new Float32Array(n).fill(SPEC_MIN);
    this.caps ??= new Float32Array(n).fill(SPEC_MIN);
    for (let i = 0; i < n; i++) {
      this.bars[i] = Math.max(f.spectrum[i], this.bars[i] - this.decay * dt);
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
      p.fillRect(0, gy, w, 1, look.grid);
      p.setPen(look.label);
      p.drawText(2, gy - 2, String(db));
    }
    for (const [hz, txt] of FREQ_TICKS) {
      const fx = freqX(hz) * w;
      p.fillRect(fx, 0, 1, plotH, look.grid);
      p.setPen(look.label);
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
