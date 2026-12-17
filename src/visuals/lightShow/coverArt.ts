import { unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AspectRatioMode, QImage, TransformationMode } from '@nodegui/nodegui';
import { renderAlpha } from '../drawing/alphaImage';

/** Width and height covers are given to the GPU at. */
export const COVER_SIZE = 512;

/** The Light Show and the preview each have a reader: every one needs a file of its own. */
let made = 0;

/** Turns cover files (JPEG, PNG) into square BGRA pixels for the GPU, one at a time. */
export class CoverReader {
  private readonly file = join(tmpdir(), `relay-cover-${process.pid}-${made++}.bmp`);
  private last: Promise<unknown> = Promise.resolve();

  /** Undefined when it is not an image Qt can read. */
  read(file: Buffer): Promise<Buffer | undefined> {
    const job = this.last.then(() => this.convert(file)).catch(() => undefined);
    this.last = job;
    return job;
  }

  private async convert(file: Buffer): Promise<Buffer | undefined> {
    const img = new QImage();
    if (!img.loadFromData(file)) return undefined;
    const n = COVER_SIZE;
    const c = img.scaled(n, n, AspectRatioMode.KeepAspectRatioByExpanding, TransformationMode.SmoothTransformation);
    return renderAlpha(this.file, n, n, (p, top) =>
      p.drawImage(0, top, c, Math.round((c.width() - n) / 2), Math.round((c.height() - n) / 2), n, n));
  }

  dispose(): void {
    try {
      unlinkSync(this.file);
    } catch {}
  }
}
