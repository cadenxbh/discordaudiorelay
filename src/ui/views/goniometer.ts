import { QPainter, RenderHint } from '@nodegui/nodegui';
import { C } from '../common/theme';
import type { MeterFrame } from '../common/types';
import { SMALL } from './canvas';
import { color, look } from './colors';
import { StereoScope } from './stereoScope';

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
    p.setPen(look.grid);
    p.drawEllipse(cx - r, cy - r, size, size);
    p.drawLine(cx, cy - r, cx, cy + r); // M
    p.drawLine(cx - r, cy, cx + r, cy); // S
    p.drawLine(cx - r * 0.707, cy - r * 0.707, cx + r * 0.707, cy + r * 0.707);
    p.drawLine(cx + r * 0.707, cy - r * 0.707, cx - r * 0.707, cy + r * 0.707);
    p.setRenderHint(RenderHint.Antialiasing, false);
    p.setFont(SMALL);
    p.setPen(look.label);
    p.drawText(cx - r * 0.707 - 10, cy - r * 0.707 - 2, 'L');
    p.drawText(cx + r * 0.707 + 4, cy - r * 0.707 - 2, 'R');
    p.drawText(cx + 3, cy - r + 10, 'M');
    p.drawText(2, 10, `×${this.auto.gain.toFixed(1)}`);

    // Correlation bar: -1 .. +1
    const y = h - 17;
    p.fillRect(4, y, w - 8, 6, look.trough);
    const mid = w / 2;
    const cxv = mid + this.correlation * (w / 2 - 4);
    const c = this.correlation < 0 ? C.red : this.correlation < 0.3 ? C.yellow : C.green;
    p.fillRect(Math.min(mid, cxv), y, Math.abs(cxv - mid), 6, color(c));
    p.fillRect(mid, y - 1, 1, 8, color(C.header));
    p.setPen(look.label);
    p.drawText(4, h - 1, '-1');
    p.drawText(mid - 14, h - 1, this.correlation.toFixed(2));
    p.drawText(w - 16, h - 1, '+1');
  }
}
