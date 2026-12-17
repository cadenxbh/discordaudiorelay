import { QFont, QFontMetrics, QPainter, QColor, TextElideMode } from '@nodegui/nodegui';
import type { LyricParts } from '../../lyrics';
import { FONT_FAMILY } from '../drawing/fonts';

/** One row of a laid-out line: lead vocal rows first, then the smaller background vocal rows. */
export interface LyricRow {
  text: string;
  sub: boolean;
  /** Left edge (alignment applied) and width of the text, px. */
  x: number;
  width: number;
  /** Top of the row within the line, and its height. */
  y: number;
  h: number;
  /** Baseline within the line. */
  baseline: number;
}

export interface LyricLayout {
  rows: LyricRow[];
  /** Width the rows were laid out in, and the line's height. */
  width: number;
  height: number;
}

const fonts = new Map<string, [QFont, QFontMetrics]>();
/** The lyric font at a pixel size (bold for the lead vocal), made once per size. */
export function lyricFont(px: number, bold: boolean): [QFont, QFontMetrics] {
  const size = Math.max(6, Math.round(px));
  const key = `${size}${bold ? 'b' : ''}`;
  let f = fonts.get(key);
  if (!f) {
    const q = new QFont(FONT_FAMILY);
    q.setPixelSize(size);
    q.setBold(bold);
    f = [q, new QFontMetrics(q)];
    fonts.set(key, f);
  }
  return f;
}

/** Background vocals are this much smaller than the lead. */
export const SUB_SCALE = 0.7;

/** Splits text into rows no wider than `maxW` (one row, cut short with "...", when not wrapping). */
function wrapText(text: string, m: QFontMetrics, maxW: number, wrap: boolean): string[] {
  if (!text) return [];
  if (!wrap || m.horizontalAdvance(text) <= maxW) return [m.elidedText(text, TextElideMode.ElideRight, maxW)];
  const rows: string[] = [];
  let row = '';
  for (const word of text.split(' ')) {
    const next = row ? `${row} ${word}` : word;
    if (!row || m.horizontalAdvance(next) <= maxW) {
      row = next;
      continue;
    }
    rows.push(row);
    row = word;
  }
  if (row) rows.push(row);
  // A single word wider than the space is cut short rather than overflowing.
  return rows.map((r) => (m.horizontalAdvance(r) > maxW ? m.elidedText(r, TextElideMode.ElideRight, maxW) : r));
}

/** Lays out a line's lead and background vocals in `maxW`, at lead size `px`. */
export function layoutLine(parts: LyricParts, px: number, maxW: number, align: 'left' | 'center' | 'right', wrap: boolean): LyricLayout {
  const rows: LyricRow[] = [];
  let y = 0;
  const add = (text: string, sub: boolean) => {
    const [, m] = lyricFont(sub ? px * SUB_SCALE : px, !sub);
    const h = Math.round(m.height() * (sub ? 1.05 : 1.12));
    for (const t of wrapText(text, m, maxW, wrap)) {
      const width = m.horizontalAdvance(t);
      rows.push({ text: t, sub, x: align === 'center' ? Math.round((maxW - width) / 2) : align === 'right' ? maxW - width : 0, width, y, h, baseline: y + Math.round((h + m.ascent() - m.descent()) / 2) });
      y += h;
    }
  };
  add(parts.main, false);
  if (parts.sub) {
    if (rows.length) y += Math.round(px * 0.08);
    add(parts.sub, true);
  }
  return { rows, width: maxW, height: Math.max(y, 1) };
}

/**
 * How much of each row is lit at `progress` (0-1), px. The lead rows light one after another;
 * the background rows light alongside them.
 */
export function litWidths(layout: LyricLayout, progress: number): number[] {
  const out: number[] = [];
  for (const sub of [false, true]) {
    const rows = layout.rows.filter((r) => r.sub === sub);
    const total = rows.reduce((n, r) => n + r.width, 0);
    let left = total * progress;
    for (const r of rows) {
      out[layout.rows.indexOf(r)] = Math.max(0, Math.min(r.width, left));
      left -= r.width;
    }
  }
  return out;
}

/** Draws a line's rows at (x, y) in one colour (with a soft drop shadow when `shadow` > 0). */
export function paintLine(p: QPainter, layout: LyricLayout, x: number, y: number, px: number, color: QColor, shadow = 0): void {
  for (const r of layout.rows) {
    p.setFont(lyricFont(r.sub ? px * SUB_SCALE : px, !r.sub)[0]);
    if (shadow) {
      p.setPen(new QColor(0, 0, 0, 170));
      p.drawText(x + r.x + shadow, y + r.baseline + shadow, r.text);
    }
    p.setPen(color);
    p.drawText(x + r.x, y + r.baseline, r.text);
  }
}
