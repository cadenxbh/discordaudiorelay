import { QPainter, QColor, RenderHint } from '@nodegui/nodegui';
import { uiFont } from '../../visuals';
import { Canvas, SMALL } from './canvas';
import { color, look } from './colors';
import { C } from '../common/theme';
import type { MeterFrame } from '../common/types';

/** The box stays small, also when the view fills the window: a big flashing area is hard on the eyes. */
const MAX_BOX = 96;

/** The tempo as a number, and a small box that lights up on every beat and fades. */
export class BpmMeter extends Canvas {
  private bpm = 0;
  private beats = 0;
  private light = 0;
  private fadeMs = 150;

  constructor() {
    super(44);
  }

  /** How long the box takes to go dark after a beat. */
  setFade(ms: number): void {
    this.fadeMs = ms;
  }

  push(f: MeterFrame, dt: number): void {
    const t = f.tempo;
    const before = [this.bpm, this.light];
    this.bpm = t?.bpm ?? 0;
    this.light = Math.max(0, this.light - (dt * 1000) / this.fadeMs);
    if (t && this.bpm && t.beats !== this.beats) this.light = 1;
    if (t) this.beats = t.beats;
    if (before[0] !== this.bpm || before[1] !== this.light) this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const size = Math.max(12, Math.min(MAX_BOX, h - 12, w * 0.3));
    const px = Math.max(9, Math.min(64, size * 0.5));
    const number = uiFont(px * 0.75, 600);
    const text = this.bpm ? this.bpm.toFixed(1) : '–';
    const textW = px * 0.62 * 5 + 8;
    const x = Math.max(6, (w - size - 14 - textW) / 2);
    const y = (h - size) / 2;
    p.setRenderHint(RenderHint.Antialiasing, true);
    p.setPen(look.grid);
    p.setBrush(look.trough);
    p.drawRoundedRect(x, y, size, size, 4, 4);
    if (this.light > 0) {
      const c = new QColor(look.scope.red(), look.scope.green(), look.scope.blue(), Math.round(255 * this.light * this.light));
      p.setPen(new QColor(0, 0, 0, 0));
      p.setBrush(c);
      p.drawRoundedRect(x, y, size, size, 4, 4);
    }
    p.setRenderHint(RenderHint.Antialiasing, false);
    p.setPen(look.seeThrough ? look.label : color(C.header));
    p.setFont(number);
    const tx = x + size + 14;
    p.drawText(tx, h / 2 + px * 0.2, text);
    p.setPen(look.label);
    p.setFont(SMALL);
    p.drawText(tx + 1, Math.min(h - 3, h / 2 + px * 0.2 + 12), this.bpm ? 'BPM' : 'BPM: no clear beat');
  }
}
