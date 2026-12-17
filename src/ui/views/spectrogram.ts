import { QImage, QImageFormat, QPainter } from '@nodegui/nodegui';
import { freeImage } from '../../visuals';
import type { MeterFrame, SpectrogramSettings } from '../common/types';
import { Canvas, SMALL } from './canvas';
import { color, look } from './colors';
import { FREQ_TICKS, freqX } from './frequency';

const SG_COLS = 300; // ~10 s of history at 30 frames/s
const SG_MIN = -100;

/**
 * Scrolling time x frequency heat map (newest on the right, low frequencies at the bottom).
 *
 * The picture is a ring buffer of pixels: each new column is written at a moving position and
 * nothing is shifted. Painting draws it as two slices (older columns, then newer), so it scrolls.
 */
export class Spectrogram extends Canvas {
  private buf?: Buffer;
  private px?: Uint32Array;
  private rows = 0;
  private cols = SG_COLS;
  private floor = SG_MIN;
  private writeCol = 0;

  /** source: which column stream of the frame to draw ('card' or 'expanded'). */
  constructor(private readonly source = 'card') {
    super(76);
  }

  /** Width in columns (history x rate) and the level shown as black. Clears the picture. */
  configure(s: SpectrogramSettings): void {
    this.cols = Math.max(30, Math.round(s.history * s.rate));
    this.floor = s.floor;
    this.px = undefined;
    this.widget.update();
  }

  push(f: MeterFrame): void {
    // Its own columns when the analyzer makes them, else the shared spectrum (one per frame).
    for (const column of f.spectrograms?.[this.source] ?? [f.spectrum]) this.addColumn(column);
    this.widget.update();
  }

  private addColumn(spectrum: Float32Array): void {
    const rows = spectrum.length;
    const cols = this.cols;
    if (!this.px || this.rows !== rows) {
      this.rows = rows;
      this.writeCol = 0;
      this.buf = Buffer.alloc(cols * rows * 4);
      this.px = new Uint32Array(this.buf.buffer, this.buf.byteOffset, cols * rows);
      this.px.fill(look.heat[0]);
    }
    const px = this.px;
    const scale = 255 / -this.floor;
    const floor = this.floor;
    for (let r = 0, i = this.writeCol; r < rows; r++, i += cols) {
      const level = ((spectrum[rows - 1 - r] - floor) * scale) | 0;
      px[i] = look.heat[level < 0 ? 0 : level > 255 ? 255 : level];
    }
    this.writeCol = (this.writeCol + 1) % cols;
  }

  protected draw(p: QPainter, w: number, h: number): void {
    if (!this.px || !this.buf) return;
    const cols = this.cols;
    const oldest = this.writeCol;
    const img = QImage.fromBuffer(this.buf, cols, this.rows, QImageFormat.RGB32);
    p.save();
    p.scale(w / cols, h / this.rows);
    p.drawImage(0, 0, img, oldest, 0, cols - oldest, this.rows);
    if (oldest > 0) p.drawImage(cols - oldest, 0, img, 0, 0, oldest, this.rows);
    p.restore();
    freeImage(img);
    p.setFont(SMALL);
    p.setPen(color('#ffffff', 170));
    for (const [hz, txt] of FREQ_TICKS) p.drawText(4, h - freqX(hz) * h + 4, txt);
  }
}
