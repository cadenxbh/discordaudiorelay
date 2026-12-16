import { Direction, QBoxLayout, QColor, QImage, QImageFormat, QLabel, QPainter, QWidget, WidgetAttribute, WidgetEventTypes } from '@nodegui/nodegui';
import { freeImage } from '../visuals';

type Which = 'goLive' | 'camera';

/** Pictures come as often as the stream sends them; this many ms apart is smooth enough here. */
const EVERY_MS = 30;
const BLACK = new QColor(0, 0, 0);

/** One picture with its name above it and a line of words below. */
class Screen {
  readonly widget = new QWidget();
  private readonly picture = new QWidget();
  private readonly text = new QLabel();
  private w = 0;
  private h = 0;
  private image?: QImage;
  private small = Buffer.alloc(0);
  private at = 0;

  constructor(title: string) {
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(5);
    const name = new QLabel();
    name.setObjectName('strong');
    name.setText(title);
    l.addWidget(name);
    this.picture.setAttribute(WidgetAttribute.WA_OpaquePaintEvent, true);
    this.picture.addEventListener(WidgetEventTypes.Paint, () => this.paint());
    l.addWidget(this.picture);
    this.text.setObjectName('muted');
    this.text.setWordWrap(true);
    l.addWidget(this.text);
    this.widget.setLayout(l);
  }

  resize(w: number, h: number): void {
    if (w === this.w && h === this.h) return;
    this.w = w;
    this.h = h;
    this.small = Buffer.alloc(w * h * 4);
    this.picture.setFixedSize(w, h);
    this.widget.setFixedWidth(w);
    this.clear();
  }

  setText(text: string): void {
    this.text.setText(text);
  }

  /** A picture (BGRA). Copied here, so the sender may reuse it. */
  show(frame: Buffer, w: number, h: number): void {
    const now = performance.now();
    if (now - this.at < EVERY_MS - 4 || !this.w) return;
    this.at = now;
    shrink(frame, w, h, this.small, this.w, this.h);
    freeImage(this.image);
    this.image = QImage.fromBuffer(this.small, this.w, this.h, QImageFormat.RGB32);
    this.picture.update();
  }

  clear(): void {
    freeImage(this.image);
    this.image = undefined;
    this.at = 0;
    this.picture.update();
  }

  private paint(): void {
    const p = new QPainter(this.picture);
    try {
      if (this.image) p.drawImage(0, 0, this.image);
      else p.fillRect(0, 0, this.w, this.h, BLACK);
    } finally {
      p.end();
    }
  }
}

/** What people see of the screenshare and the camera, above their pages in the Preferences window. */
export class VideoPreview {
  readonly widget = new QWidget();
  private readonly screens: Record<Which, Screen> = { goLive: new Screen('Screenshare preview'), camera: new Screen('Camera preview') };

  constructor() {
    this.widget.setObjectName('topCard');
    const l = new QBoxLayout(Direction.LeftToRight);
    l.setContentsMargins(14, 12, 14, 4);
    l.setSpacing(12);
    for (const s of Object.values(this.screens)) l.addWidget(s.widget);
    l.addStretch(1);
    this.widget.setLayout(l);
    this.widget.setVisible(false);
  }

  /** Shows the places for these pictures; a single one is bigger. */
  open(which: Which[]): void {
    const [w, h] = which.length > 1 ? [304, 171] : [368, 207];
    for (const [k, s] of Object.entries(this.screens) as [Which, Screen][]) {
      const on = which.includes(k);
      if (on) s.resize(w, h);
      else s.clear();
      s.widget.setVisible(on);
    }
    this.widget.setVisible(true);
  }

  close(): void {
    this.widget.setVisible(false);
    for (const s of Object.values(this.screens)) s.clear();
  }

  frame(which: Which, frame: Buffer, w: number, h: number): void {
    this.screens[which].show(frame, w, h);
  }

  setText(which: Which, text: string): void {
    this.screens[which].setText(text);
  }
}

/** Scales a picture down: each pixel is the average of four from its part of the big one. */
function shrink(from: Buffer, fw: number, fh: number, to: Buffer, tw: number, th: number): void {
  const A = new Uint32Array(from.buffer, from.byteOffset, fw * fh);
  const B = new Uint32Array(to.buffer, to.byteOffset, tw * th);
  const sx = fw / tw;
  const sy = fh / th;
  const x0 = new Int32Array(tw);
  const x1 = new Int32Array(tw);
  for (let x = 0; x < tw; x++) {
    x0[x] = Math.floor((x + 0.25) * sx);
    x1[x] = Math.floor((x + 0.75) * sx);
  }
  for (let y = 0, i = 0; y < th; y++) {
    const a = Math.floor((y + 0.25) * sy) * fw;
    const b = Math.floor((y + 0.75) * sy) * fw;
    for (let x = 0; x < tw; x++, i++) {
      const p = A[a + x0[x]], q = A[a + x1[x]], r = A[b + x0[x]], s = A[b + x1[x]];
      // Two colors per sum, kept apart by the masks.
      const rb = ((p & 0xff00ff) + (q & 0xff00ff) + (r & 0xff00ff) + (s & 0xff00ff)) >>> 2;
      const g = ((p & 0xff00) + (q & 0xff00) + (r & 0xff00) + (s & 0xff00)) >>> 2;
      B[i] = 0xff000000 | (rb & 0xff00ff) | (g & 0xff00);
    }
  }
}
