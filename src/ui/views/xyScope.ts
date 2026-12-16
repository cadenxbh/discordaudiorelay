import { QPainter } from '@nodegui/nodegui';
import { SMALL } from './canvas';
import { look } from './colors';
import { StereoScope } from './stereoScope';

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
    p.setPen(look.grid);
    p.drawRect(cx - r, cy - r, r * 2, r * 2);
    p.fillRect(cx - r, cy, r * 2, 1, look.grid);
    p.fillRect(cx, cy - r, 1, r * 2, look.grid);
    p.setFont(SMALL);
    p.setPen(look.label);
    p.drawText(cx + r - 26, cy - 3, 'L →');
    p.drawText(cx + 4, cy - r + 10, 'R ↑');
    p.drawText(cx - r + 3, cy - r + 10, `×${this.auto.gain.toFixed(1)}`);
  }
}
