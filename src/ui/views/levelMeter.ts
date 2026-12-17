import { QPainter } from '@nodegui/nodegui';
import { C } from '../common/theme';
import type { MeterFrame } from '../common/types';
import { Canvas, SMALL, formatDb } from './canvas';
import { color, look } from './colors';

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
      p.setPen(look.label);
      p.drawText(2, y + barH / 2 + 4, ch ? 'R' : 'L');
      p.fillRect(left, y, barW, barH, look.trough);
      for (const [lo, hi, c] of look.zones) {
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
      p.drawText(w - right + 4, y + barH / 2 + 4, `${formatDb(this.hold[ch])} dB`);
    }
    p.setPen(look.label);
    for (const t of LEVEL_TICKS) {
      const tx = x(t);
      p.fillRect(tx, h - 13, 1, 3, look.grid);
      p.drawText(tx - (t === 0 ? 3 : 7), h - 1, String(t));
    }
    if (this.mode === 'peak' && this.limiter?.enabled) {
      // With the limiter on nothing can clip; show its gain reduction instead.
      const gr = this.reduction;
      const busy = gr < -0.1;
      p.fillRect(w - 34, 2, 32, h - 16, busy ? color(C.yellow, Math.min(255, 90 + -gr * 25)) : look.trough);
      p.setPen(busy ? color('#111111') : look.label);
      p.drawText(w - 31, 11, 'GR');
      p.drawText(w - 31, h - 17, busy ? gr.toFixed(1) : '0.0');
    } else if (this.mode === 'peak') {
      const clipping = this.clipAge < 2;
      p.fillRect(w - 34, 2, 32, h - 16, clipping ? color(C.red) : look.clipOff);
      p.setPen(clipping ? color('#ffffff') : look.clipOffText);
      p.drawText(w - 30, (h - 16) / 2 + 5, 'CLIP');
    }
  }
}
