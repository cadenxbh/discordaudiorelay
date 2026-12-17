import { QColor, QPainter } from '@nodegui/nodegui';
import { uiFont } from '../../visuals';
import { C } from '../common/theme';
import type { ChromaSettings, MeterFrame } from '../common/types';
import { Canvas, SMALL } from './canvas';
import { color, look } from './colors';

const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const BLACK = [1, 3, 6, 8, 10];

/** How strong each of the twelve notes is, whatever its octave, and the key they suggest. */
export class Chromagram extends Canvas {
  private bars = new Float32Array(12);
  private key?: { note: number; minor: boolean };
  private flats = false;

  constructor() {
    super(60);
  }

  configure(s: ChromaSettings): void {
    this.flats = s.flats;
    this.widget.update();
  }

  push(f: MeterFrame, dt: number): void {
    const c = f.chroma;
    // Ten readings a second: the bars glide from one to the next.
    const k = Math.min(1, dt * 12);
    for (let i = 0; i < 12; i++) this.bars[i] += ((c?.notes[i] ?? 0) - this.bars[i]) * k;
    this.key = c?.key;
    this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const names = this.flats ? FLATS : SHARPS;
    const top = 18;
    const bottom = h - 15;
    const step = (w - 8) / 12;
    const gap = Math.max(2, Math.min(8, step * 0.14));
    const tall = Math.max(1, bottom - top);
    const tonic = this.key?.note;
    const s = look.scope;
    p.setFont(SMALL);
    for (let i = 0; i < 12; i++) {
      const x = 4 + i * step + gap / 2;
      const bw = step - gap;
      const v = this.bars[i];
      p.fillRect(x, top, bw, tall, BLACK.includes(i) ? look.trough : color(look.gridHex, look.seeThrough ? 90 : 110));
      const bar = Math.round(v * tall);
      if (bar > 0) p.fillRect(x, bottom - bar, bw, bar, new QColor(s.red(), s.green(), s.blue(), Math.round(90 + 165 * v)));
      p.setPen(i === tonic ? s : look.label);
      p.drawText(x + bw / 2 - names[i].length * 3, h - 4, names[i]);
    }
    p.setPen(look.label);
    p.drawText(4, 11, 'Key');
    p.setFont(uiFont(9, 600));
    p.setPen(look.seeThrough ? look.label : color(C.header));
    p.drawText(28, 12, this.key ? `${names[this.key.note]} ${this.key.minor ? 'minor' : 'major'}` : 'not clear');
  }
}
