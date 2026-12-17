import { Direction, QBoxLayout, QColor, QImage, QImageFormat, QLabel, QPainter, QWidget, WidgetAttribute, WidgetEventTypes } from '@nodegui/nodegui';
import { freeImage } from '../../visuals';

type Which = 'goLive' | 'camera';

const BLACK = new QColor(0, 0, 0);

/** One picture with its name above it and a line of words below. */
class Screen {
  readonly widget = new QWidget();
  private readonly picture = new QWidget();
  private readonly text = new QLabel();
  private w = 0;
  private h = 0;
  private image?: QImage;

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
    this.picture.setFixedSize(w, h);
    this.widget.setFixedWidth(w);
    this.clear();
  }

  setText(text: string): void {
    this.text.setText(text);
  }

  /** A picture of this widget's size (BGRA). Copied here, so the sender may reuse it. */
  show(frame: Buffer, w: number, h: number): void {
    if (w !== this.w || h !== this.h) return; // from before it was resized
    freeImage(this.image);
    this.image = QImage.fromBuffer(frame, w, h, QImageFormat.RGB32);
    this.picture.update();
  }

  clear(): void {
    freeImage(this.image);
    this.image = undefined;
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

  /** The size pictures are wanted at. */
  size = { width: 368, height: 207 };

  /** Shows the places for these pictures; a single one is bigger. */
  open(which: Which[]): void {
    const [w, h] = which.length > 1 ? [304, 171] : [368, 207];
    this.size = { width: w, height: h };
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
