import { GlobalColor, QImage, QImageFormat, QPainter, QWidget, WidgetAttribute, WidgetEventTypes } from '@nodegui/nodegui';
import { freeImage, uiFont } from '../../visuals';
import type { MeterFrame } from '../common/types';
import { look, setSeeThrough } from './colors';

/** Scales and captions in the views. */
export const SMALL = uiFont(7);

export const formatDb = (db: number, digits = 1) => (Number.isFinite(db) ? db.toFixed(digits) : '-∞');

const canvases = new Set<Canvas>();

/** Switches every meter between a solid and a clear background. */
export function setMeterSurface(seeThrough: boolean): void {
  setSeeThrough(seeThrough);
  for (const c of canvases) {
    c.widget.setAttribute(WidgetAttribute.WA_OpaquePaintEvent, !seeThrough);
    c.widget.update();
  }
}

/** A widget that redraws itself through draw() whenever update() is called. */
export abstract class Canvas {
  readonly widget = new QWidget();
  /**
   * Opt in for views that change rarely but are slow to draw: the drawing is kept in an image and
   * redrawn only after invalidate(), a resize or a color change. Otherwise every repaint (one per
   * animated background frame) would draw it again.
   */
  protected cached = false;
  private image?: QImage;
  private stale = true;
  private imageLook = -1;

  /** Redraws a cached view on its next paint. */
  invalidate(): void {
    this.stale = true;
    this.widget.update();
  }

  constructor(minHeight: number) {
    canvases.add(this);
    this.widget.setMinimumHeight(minHeight);
    // A solid meter paints its whole area, so Qt need not paint the card behind it first.
    this.widget.setAttribute(WidgetAttribute.WA_OpaquePaintEvent, !look.seeThrough);
    this.widget.addEventListener(WidgetEventTypes.Paint, () => {
      const p = new QPainter(this.widget);
      try {
        const w = this.widget.width();
        const h = this.widget.height();
        if (!look.seeThrough) p.fillRect(0, 0, w, h, look.background);
        if (this.cached) p.drawImage(0, 0, this.drawing(w, h));
        else this.draw(p, w, h);
      } finally {
        p.end();
      }
    });
  }
  abstract push(f: MeterFrame, dtSec: number): void;
  protected abstract draw(p: QPainter, w: number, h: number): void;

  private drawing(w: number, h: number): QImage {
    const old = this.image;
    if (old && !this.stale && this.imageLook === look.stamp && old.width() === w && old.height() === h) return old;
    const img = new QImage(w, h, QImageFormat.ARGB32_Premultiplied);
    img.fill(GlobalColor.transparent);
    const p = new QPainter(img);
    try {
      this.draw(p, w, h);
    } finally {
      p.end();
    }
    freeImage(old);
    this.image = img;
    this.stale = false;
    this.imageLook = look.stamp;
    return img;
  }
}
