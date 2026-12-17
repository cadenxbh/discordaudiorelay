import { existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QColor, QFont, QFontMetrics, QImage, QImageFormat, QPainter, RenderHint } from '@nodegui/nodegui';
import { FONT_FAMILY } from '../drawing/fonts';

const file = join(tmpdir(), `relay-flash-warning-${process.pid}.png`);
const LINES: [string, number][] = [['WARNING', 0.6], ['FLASHING LIGHTS', 0.94]]; // text, share of the width

/**
 * The flashing lights warning laid over the stream's preview: a solid yellow band as wide as the
 * preview, with text that fills it (Discord shows previews small). Drawn once; returns its file.
 */
export function flashWarning(width: number): string {
  if (existsSync(file)) return file;
  const lines = LINES.map(([text, share]) => {
    const font = new QFont(FONT_FAMILY);
    font.setBold(true);
    font.setPixelSize(100);
    const px = Math.floor((100 * share * width) / new QFontMetrics(font).horizontalAdvance(text));
    font.setPixelSize(px);
    return { text, font, capital: Math.round(px * 0.72), width: new QFontMetrics(font).horizontalAdvance(text) };
  });
  const gap = Math.round(width * 0.045);
  const edge = Math.round(width * 0.012);
  const height = lines.reduce((h, l) => h + l.capital + gap, gap) + 2 * edge;
  const img = new QImage(width, height, QImageFormat.RGB32);
  img.fill(new QColor(0, 0, 0)); // shows as a black edge above and below
  const p = new QPainter(img);
  p.setRenderHint(RenderHint.TextAntialiasing, true);
  p.fillRect(0, edge, width, height - 2 * edge, new QColor(255, 214, 0));
  p.setPen(new QColor(0, 0, 0));
  let y = edge + gap;
  for (const l of lines) {
    p.setFont(l.font);
    y += l.capital;
    p.drawText(Math.round((width - l.width) / 2), y, l.text);
    y += gap;
  }
  p.end();
  if (!img.save(file, 'PNG')) throw new Error('the flashing lights warning could not be drawn');
  return file;
}

/** Removes the scratch file. */
export function disposeFlashWarning(): void {
  try {
    unlinkSync(file);
  } catch {
    // never drawn
  }
}
