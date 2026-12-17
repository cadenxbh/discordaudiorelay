import { GlobalColor, QColor, QImage, QImageFormat, QPainter, QPen, RenderHint } from '@nodegui/nodegui';
import { freeImage, uiFont } from '../../visuals';
import { Canvas, SMALL } from './canvas';
import { look } from './colors';
import { C } from '../common/theme';
import type { MeterFrame, VuSettings } from '../common/types';

/** Marks on the scale, in VU; the ones with a label. */
const MARKS = [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3];
const LABELS = new Set([-20, -10, -5, -3, 0, 3]);
/** Half the needle's swing, and the deflection (1 = 0 VU) at its right end. */
const SWING = (47 * Math.PI) / 180;
const FULL = 1.5;
/** A needle that takes 300 ms to 99% of a steady tone and overshoots it by about 1%, as the standard has it. */
const OMEGA = 13.5;
const DAMPING = 0.81;
/** Samples per step of the needle (8 ms). */
const STEP = 400;
const SAMPLE_RATE = 48000;

const NAME = uiFont(8, 600);

const angle = (deflection: number) => -SWING + (2 * SWING * Math.max(0, Math.min(FULL, deflection))) / FULL;

/** Classic VU meter: needles that show the average level, with 0 VU at the level set. */
export class VuMeter extends Canvas {
  private settings: VuSettings = { referenceDb: -18, needles: 'stereo', face: 'theme' };
  /** Left, right, and both together: position (1 = 0 VU) and speed. */
  private needles = [0, 1, 2].map(() => ({ at: 0, v: 0 }));
  private face?: { key: string; image: QImage };

  constructor() {
    super(80);
  }

  configure(s: VuSettings): void {
    this.settings = { ...s };
    this.widget.update();
  }

  push(f: MeterFrame): void {
    const w = f.wave;
    if (!w) return;
    // The average of the rectified signal, scaled so that a sine reads its RMS level.
    const scale = (Math.PI / 2 / Math.SQRT2) / Math.pow(10, this.settings.referenceDb / 20);
    const dt = STEP / SAMPLE_RATE;
    for (let i = 0; i + STEP * 2 <= w.length; i += STEP * 2) {
      let l = 0;
      let r = 0;
      for (let j = i; j < i + STEP * 2; j += 2) {
        l += Math.abs(w[j]);
        r += Math.abs(w[j + 1]);
      }
      l *= scale / STEP;
      r *= scale / STEP;
      [l, r, (l + r) / 2].forEach((level, n) => {
        const nd = this.needles[n];
        nd.v += (OMEGA * OMEGA * (level - nd.at) - 2 * DAMPING * OMEGA * nd.v) * dt;
        nd.at += nd.v * dt;
        // The stops at either end.
        if (nd.at < 0 || nd.at > FULL) {
          nd.at = Math.max(0, Math.min(FULL, nd.at));
          nd.v = 0;
        }
      });
    }
    this.widget.update();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const stereo = this.settings.needles === 'stereo';
    const key = `${w}x${h} ${look.stamp} ${JSON.stringify(this.settings)}`;
    if (this.face?.key !== key) {
      freeImage(this.face?.image);
      this.face = { key, image: this.drawFace(w, h) };
    }
    p.drawImage(0, 0, this.face.image);
    p.setRenderHint(RenderHint.Antialiasing, true);
    const boxes = this.boxes(w, h);
    boxes.forEach((b, i) => {
      const { at } = this.needles[stereo ? i : 2];
      const a = angle(at);
      const g = geometry(b);
      // From the top of the swing down to the hub, or to the bottom of the box if that is higher.
      const from = Math.max(g.r * 0.12, (g.py - (b.y + b.h - 3)) / Math.cos(a));
      p.setPen(pen(this.ink().needle, 2));
      p.drawLineF(g.px + Math.sin(a) * from, g.py - Math.cos(a) * from, g.px + Math.sin(a) * (g.r + 3), g.py - Math.cos(a) * (g.r + 3));
    });
    p.setRenderHint(RenderHint.Antialiasing, false);
  }

  private boxes(w: number, h: number) {
    if (this.settings.needles === 'mono') return [{ x: 0, y: 0, w, h }];
    const half = Math.floor((w - 4) / 2);
    return [{ x: 0, y: 0, w: half, h }, { x: w - half, y: 0, w: half, h }];
  }

  private ink() {
    if (this.settings.face === 'classic') {
      return { paper: new QColor('#f1e4c3'), line: new QColor('#2a2620'), red: new QColor('#c0281c'), needle: new QColor('#1a1612') };
    }
    return { paper: undefined, line: look.label, red: new QColor(C.red), needle: look.scope };
  }

  /** Everything but the needles: drawn once per size and look. */
  private drawFace(w: number, h: number): QImage {
    const image = new QImage(Math.max(1, w), Math.max(1, h), QImageFormat.ARGB32_Premultiplied);
    image.fill(GlobalColor.transparent);
    const ink = this.ink();
    const p = new QPainter(image);
    try {
      p.setRenderHint(RenderHint.Antialiasing, true);
      p.setRenderHint(RenderHint.TextAntialiasing, true);
      this.boxes(w, h).forEach((b, i) => {
        if (ink.paper) {
          p.setPen(new QColor(0, 0, 0, 0));
          p.setBrush(ink.paper);
          p.drawRoundedRect(b.x, b.y, b.w, b.h, 4, 4);
        }
        const { px, py, r } = geometry(b);
        const arc = (from: number, to: number, color: QColor, width: number) => {
          p.setPen(pen(color, width));
          const steps = 24;
          for (let k = 0; k < steps; k++) {
            const a = angle(from + ((to - from) * k) / steps);
            const c = angle(from + ((to - from) * (k + 1)) / steps);
            p.drawLineF(px + Math.sin(a) * r, py - Math.cos(a) * r, px + Math.sin(c) * r, py - Math.cos(c) * r);
          }
        };
        arc(0, 1, ink.line, 1);
        arc(1, FULL, ink.red, 3);
        p.setFont(SMALL);
        let labelEnd = -Infinity;
        for (const vu of MARKS) {
          const a = angle(Math.pow(10, vu / 20));
          const color = vu >= 0 ? ink.red : ink.line;
          const long = LABELS.has(vu) ? 7 : 4;
          p.setPen(pen(color, 1));
          p.drawLineF(px + Math.sin(a) * r, py - Math.cos(a) * r, px + Math.sin(a) * (r + long), py - Math.cos(a) * (r + long));
          if (!LABELS.has(vu)) continue;
          const text = vu > 0 ? `+${vu}` : String(Math.abs(vu));
          const width = text.length * 6;
          const x = px + Math.sin(a) * (r + 13) - width / 2;
          if (x < labelEnd + 2) continue; // no room on a small meter
          labelEnd = x + width;
          p.drawText(x, py - Math.cos(a) * (r + 13) + 3, text);
        }
        p.setPen(ink.line);
        p.setFont(NAME);
        const name = this.settings.needles === 'mono' ? 'VU' : i ? 'VU  R' : 'VU  L';
        p.drawText(px - name.length * 3, Math.min(b.y + b.h - 6, py - r * 0.45), name);
      });
    } finally {
      p.end();
    }
    return image;
  }
}

function pen(color: QColor, width: number): QPen {
  const q = new QPen();
  q.setColor(color);
  q.setWidth(width);
  return q;
}

/** The needle's hub and the scale's radius, filling the box (the hub may be below it). */
function geometry(b: { x: number; y: number; w: number; h: number }) {
  const top = 21;
  const r = Math.max(12, Math.min((b.w - 34) / (2 * Math.sin(SWING)), (b.h - top - 12) / (1 - Math.cos(SWING) * 0.8)));
  const height = Math.min(b.h, top + r + 4);
  return { px: b.x + b.w / 2, py: b.y + (b.h - height) / 2 + top + r, r };
}
