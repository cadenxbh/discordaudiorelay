import { QPainter } from '@nodegui/nodegui';
import { uiFont } from '../../visuals';
import { C } from '../common/theme';
import type { MeterFrame } from '../common/types';
import { Canvas, SMALL, formatDb } from './canvas';
import { color, look } from './colors';

const BIG = uiFont(12, 600);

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
      p.setPen(look.label);
      p.drawText(k * colW + 4, 10, name);
      p.setFont(BIG);
      p.setPen(color(C.header));
      p.drawText(k * colW + 4, 30, formatDb(v));
      p.setFont(SMALL);
      p.setPen(look.label);
      p.drawText(k * colW + 4 + 44, 30, 'LUFS');
    });

    // Momentary bar, -50..0 LUFS, with reference marks for broadcast (-23) and streaming (-14).
    const min = -50;
    const y = h - 24;
    const bx = (v: number) => 4 + ((Math.max(min, Math.min(0, v)) - min) / -min) * (w - 8);
    p.fillRect(4, y, w - 8, 8, look.trough);
    if (this.m > min) {
      const c = this.m > -9 ? C.red : this.m > -14 ? C.yellow : C.accent;
      p.fillRect(4, y, bx(this.m) - 4, 8, color(c));
    }
    p.setFont(SMALL);
    for (const [ref, txt] of [[-23, '-23 EBU'], [-14, '-14 stream']] as const) {
      p.fillRect(bx(ref), y - 2, 1, 12, color(C.header, 160));
      p.setPen(look.label);
      p.drawText(bx(ref) + 2, y + 20, txt);
    }
  }
}
