import { QPainter, QColor, QMouseEvent, WidgetEventTypes } from '@nodegui/nodegui';
import { Canvas } from '../views';
import { C } from '../common/theme';
import { uiFont } from '../../visuals';
import type { HealthInfo, MeterFrame } from '../common/types';

/** Seconds of history across the graph. */
const SPAN = 300;

interface Sample {
  /** Sample number since the graph started (one a second). */
  n: number;
  /** Wall clock time, for the hover readout. */
  at: number;
  kbps: number;
  ping?: number;
  jitter: number;
  /** A gap, a dropped frame or a reconnect happened this second. */
  event: boolean;
  /** Sending was paused on purpose (mute, silence gate, alone). */
  paused: boolean;
}

const color = (hex: string, alpha = 255) => {
  const c = new QColor(hex);
  c.setAlpha(alpha);
  return c;
};
const SMALL = uiFont(7);
const KBPS = '#4a8fd9';
const PING = C.yellow;
const JITTER = '#cc6b80';

/**
 * The last five minutes of the connection: send rate on top, ping and jitter below. Red marks are
 * seconds with an input gap, a dropped frame or a reconnect; grey shading is time spent paused.
 */
export class NetGraph extends Canvas {
  private samples: Sample[] = [];
  private last?: HealthInfo;
  private count = 0;
  /**
   * The second under the mouse, by sample number. It is picked only when the mouse moves, so the
   * readout holds still while the graph scrolls (the marker travels with its second).
   */
  private hover?: number;

  constructor() {
    super(90);
    this.cached = true;
    // No tooltip: it would cover the hover readout.
    this.widget.setMouseTracking(true);
    this.widget.addEventListener(WidgetEventTypes.MouseMove, (native) => {
      const e = new QMouseEvent(native as any);
      this.hover = this.sampleAt(e.x());
      this.invalidate();
    });
    this.widget.addEventListener(WidgetEventTypes.Leave, () => {
      this.hover = undefined;
      this.invalidate();
    });
  }

  /** Sample number under x (px), or undefined where there is no data. */
  private sampleAt(x: number): number | undefined {
    const s = this.samples;
    if (!s.length) return undefined;
    const step = this.widget.width() / SPAN;
    const i = Math.floor((x - (this.widget.width() - s.length * step)) / step);
    return i >= 0 && i < s.length ? s[i].n : undefined;
  }

  push(_f: MeterFrame): void {}

  /** One sample a second from the health readout; undefined clears the graph (left the call). */
  add(h?: HealthInfo): void {
    if (!h) {
      this.samples = [];
      this.last = undefined;
      this.hover = undefined;
      this.invalidate();
      return;
    }
    const prev = this.last;
    const event = !!prev && (h.gaps > prev.gaps || h.dropped > prev.dropped || h.reconnects > prev.reconnects);
    this.last = h;
    this.samples.push({ n: this.count++, at: Date.now(), kbps: h.sendKbps, ping: h.udpPing ?? h.wsPing, jitter: h.jitterMs, event, paused: h.sending !== 'live' });
    if (this.samples.length > SPAN) this.samples.shift();
    this.invalidate();
  }

  protected draw(p: QPainter, w: number, h: number): void {
    const gap = 4;
    const topH = Math.floor((h - gap) / 2);
    const botY = topH + gap;
    const botH = h - botY;
    const step = w / SPAN;
    const x0 = w - this.samples.length * step; // newest at the right edge
    const s = this.samples;

    const maxKbps = Math.max(64, ...s.map((v) => v.kbps)) * 1.1;
    const maxMs = Math.max(50, ...s.map((v) => Math.max(v.ping ?? 0, v.jitter))) * 1.1;

    p.fillRect(0, topH, w, 1, color(C.border));
    p.fillRect(0, h - 1, w, 1, color(C.border));
    s.forEach((v, i) => {
      const x = x0 + i * step;
      const bw = Math.max(1, step);
      if (v.paused) {
        p.fillRect(x, 0, bw, topH, color(C.text, 22));
        p.fillRect(x, botY, bw, botH, color(C.text, 22));
      }
      if (v.event) {
        p.fillRect(x, 0, bw, topH, color(C.red, 110));
        p.fillRect(x, botY, bw, botH, color(C.red, 110));
      }
      const kh = (v.kbps / maxKbps) * topH;
      if (kh > 0) p.fillRect(x, topH - kh, bw, kh, color(KBPS, 170));
    });
    // Ping and jitter as lines.
    const line = (get: (v: Sample) => number | undefined, c: QColor) => {
      p.setPen(c);
      let prev: [number, number] | undefined;
      s.forEach((v, i) => {
        const val = get(v);
        if (val === undefined) return void (prev = undefined);
        const pt: [number, number] = [x0 + (i + 0.5) * step, h - 1 - (val / maxMs) * (botH - 1)];
        if (prev) p.drawLine(prev[0], prev[1], pt[0], pt[1]);
        prev = pt;
      });
    };
    line((v) => v.jitter, color(JITTER, 230));
    line((v) => v.ping, color(PING, 230));

    const now = s[s.length - 1];
    p.setFont(SMALL);
    p.setPen(color(KBPS));
    p.drawText(3, 10, now ? `${now.kbps} kbps` : 'Send rate');
    p.setPen(color(C.muted));
    p.drawText(w - 30, 10, `${Math.round(maxKbps)}`);
    p.drawText(w - 30, botY + 10, `${Math.round(maxMs)} ms`);
    p.setPen(color(PING));
    p.drawText(3, botY + 10, now?.ping !== undefined ? `ping ${Math.round(now.ping)}` : 'ping');
    p.setPen(color(JITTER));
    p.drawText(46, botY + 10, now ? `jitter ${now.jitter}` : 'jitter');
    this.drawHover(p, w, h, x0, step);
  }

  /** Marker on the hovered second, and a box with its numbers (fixed until the mouse moves). */
  private drawHover(p: QPainter, w: number, h: number, x0: number, step: number): void {
    if (this.hover === undefined) return;
    const i = this.samples.findIndex((v) => v.n === this.hover);
    if (i < 0) return void (this.hover = undefined); // scrolled off the left edge
    const v = this.samples[i];
    const x = Math.round(x0 + (i + 0.5) * step);
    p.fillRect(x, 0, 1, h, color(C.text, 140));
    const time = new Date(v.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const lines: [string, string][] = [
      [C.text, time],
      [KBPS, `${v.kbps} kbps`],
      [PING, v.ping !== undefined ? `ping ${Math.round(v.ping)} ms` : 'ping -'],
      [JITTER, `jitter ${v.jitter} ms`],
    ];
    if (v.paused) lines.push([C.muted, 'paused']);
    if (v.event) lines.push([C.red, 'gap / drop / reconnect']);
    const bw = 112;
    const bh = lines.length * 11 + 5;
    const bx = x + 6 + bw < w ? x + 6 : x - 6 - bw;
    const by = Math.max(0, Math.min(h - bh, 14));
    p.fillRect(bx, by, bw, bh, color(C.panel, 235));
    p.fillRect(bx, by, bw, 1, color(C.border));
    p.fillRect(bx, by + bh - 1, bw, 1, color(C.border));
    p.setFont(SMALL);
    lines.forEach(([c, t], k) => {
      p.setPen(color(c));
      p.drawText(bx + 5, by + 12 + k * 11, t);
    });
  }
}
