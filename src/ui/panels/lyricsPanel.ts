import {
  QWidget, QBoxLayout, Direction, QPainter, QImage, QImageFormat, QColor, GlobalColor, RenderHint, WidgetEventTypes,
} from '@nodegui/nodegui';
import { C } from '../common/theme';
import { LYRICS_DEFAULTS, LyricScroll, placeLines, SCROLL_MS, splitBacking, type LyricLine, type LyricsSettings } from '../../lyrics';
import { freeImage, layoutLine, litWidths, lyricFont, paintLine, type LyricLayout } from '../../visuals';

/** What the panel shows: the song's timed lines and where it is, or a short message. */
export type LyricsSource =
  | { key: string; lines: LyricLine[]; index: number; ms: number }
  | { message: string };

export type LyricsSize = LyricsSettings['appSize'];
const SIZES: Record<LyricsSize, number> = { small: 12, medium: 15, large: 19, huge: 24 };
const PAD_X = 12;
const PAD_Y = 6;
const FRAME_MS = 33;

/**
 * Synced lyrics above the now-playing panel, in the style of the big music apps: the sung line
 * bright and lighting up as it is sung, the lines around it dimmed by distance, background
 * vocals smaller under the lead, and an eased scroll from line to line. A fixed height (from
 * the line counts and size), so the layout below never jumps.
 *
 * Each line is drawn once into an image; a frame only places those images (cropped for the
 * highlight), so animating costs little. It redraws only while something moves.
 */
export class LyricsPanel {
  readonly widget = new QWidget();
  private canvas = new QWidget();
  private s: LyricsSettings = { ...LYRICS_DEFAULTS };
  private source: () => LyricsSource | undefined = () => undefined;
  private timer?: NodeJS.Timeout;
  private scroll = new LyricScroll();
  private sprites = new Map<number, { layout: LyricLayout; img: QImage }>();
  private spriteKey = '';
  private shown = '';
  private now?: LyricsSource;

  constructor() {
    this.widget.setObjectName('mediaPanel');
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.addWidget(this.canvas);
    this.widget.setLayout(l);
    this.canvas.addEventListener(WidgetEventTypes.Paint, () => this.paint());
    this.widget.setVisible(false);
    this.fitHeight();
  }

  /** Where the lines come from (asked each frame while shown). */
  setSource(fn: () => LyricsSource | undefined): void {
    this.source = fn;
  }

  setSettings(s: LyricsSettings): void {
    const was = this.s;
    this.s = { ...s };
    if (was.appSize !== s.appSize || was.appBefore !== s.appBefore || was.appAfter !== s.appAfter) this.fitHeight();
    this.dropSprites();
    this.spriteKey = '';
    this.shown = '';
    this.setOn(s.app);
  }

  /** Re-colours after a theme change. */
  refreshTheme(): void {
    this.dropSprites();
    this.spriteKey = '';
    this.shown = '';
    this.canvas.update();
  }

  private setOn(on: boolean): void {
    this.widget.setVisible(on);
    if (on && !this.timer) {
      this.timer = setInterval(() => this.tick(), FRAME_MS);
      this.tick();
    } else if (!on && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.now = undefined;
    }
  }

  private get px(): number {
    return SIZES[this.s.appSize] ?? SIZES.medium;
  }

  /** One lead row plus the gap between lines. */
  private get slot(): number {
    return Math.round(lyricFont(this.px, true)[1].height() * 1.12 + this.px * 0.45);
  }

  private fitHeight(): void {
    const lines = this.s.appBefore + this.s.appAfter + 1;
    this.widget.setFixedHeight(PAD_Y * 2 + lines * this.slot + Math.round(this.slot * 0.4));
  }

  /** Asks for the lines and repaints when anything visible changed. */
  private tick(): void {
    if (!this.widget.isVisible()) return;
    const src = this.source();
    this.now = src;
    const t = performance.now();
    let sig: string;
    if (!src) sig = 'none';
    else if ('message' in src) sig = `m${src.message}`;
    else {
      const pos = this.scroll.at(src.key, src.index, t, SCROLL_MS[this.s.animation]);
      const sung = placeLines(src.lines, src.index, pos, src.ms, () => 1, 0, 0, 0, this.s)[0];
      sig = `${src.key}|${src.index}|${pos.toFixed(3)}|${Math.round((sung?.progress ?? 0) * 400)}`;
    }
    sig += `|${this.canvas.width()}`;
    if (sig === this.shown) return;
    this.shown = sig;
    this.canvas.update();
  }

  private dropSprites(): void {
    for (const { img } of this.sprites.values()) freeImage(img);
    this.sprites.clear();
  }

  /** A line's layout and image (made once per song, width and settings). */
  private sprite(lines: LyricLine[], i: number, key: string, maxW: number): { layout: LyricLayout; img: QImage } {
    const k = `${key}|${maxW}`;
    if (k !== this.spriteKey) {
      this.dropSprites();
      this.spriteKey = k;
    }
    let sp = this.sprites.get(i);
    if (!sp) {
      const layout = layoutLine(splitBacking(lines[i].text, this.s.backing), this.px, maxW, this.s.appAlign, this.s.wrap);
      const img = new QImage(Math.max(1, maxW + 4), layout.height + 4, QImageFormat.ARGB32_Premultiplied);
      img.fill(GlobalColor.transparent);
      const p = new QPainter(img);
      p.setRenderHint(RenderHint.TextAntialiasing, true);
      paintLine(p, layout, 0, 0, this.px, new QColor(C.text));
      p.end();
      sp = { layout, img };
      this.sprites.set(i, sp);
    }
    return sp;
  }

  private paint(): void {
    const w = this.canvas.width();
    const h = this.canvas.height();
    const src = this.now;
    const p = new QPainter(this.canvas);
    try {
      p.setRenderHint(RenderHint.SmoothPixmapTransform, true);
      if (!src || 'message' in src) {
        const [f, m] = lyricFont(Math.max(11, this.px - 3), false);
        const text = src ? src.message : 'Nothing playing';
        p.setFont(f);
        p.setPen(new QColor(C.muted));
        p.drawText(Math.round((w - m.horizontalAdvance(text)) / 2), Math.round((h + m.ascent() - m.descent()) / 2), text);
        return;
      }
      const maxW = Math.max(40, w - 2 * PAD_X);
      const pos = this.scroll.at(src.key, src.index, performance.now(), SCROLL_MS[this.s.animation]);
      const gap = Math.round(this.px * 0.45);
      const anchor = PAD_Y + this.s.appBefore * this.slot;
      const placed = placeLines(src.lines, src.index, pos, src.ms,
        (i) => this.sprite(src.lines, i, src.key, maxW).layout.height, gap, this.s.appBefore, this.s.appAfter, this.s);
      for (const pl of placed) {
        const { layout, img } = this.sprite(src.lines, pl.i, src.key, maxW);
        const lit = litWidths(layout, pl.progress);
        const top = anchor + pl.top;
        layout.rows.forEach((r, ri) => {
          // Rows scrolling past the panel's edge fade out and are cut at it.
          const y0 = top + r.y;
          const over = Math.max(0, -y0, y0 + r.h - h);
          const edge = Math.max(0, 1 - (2 * over) / r.h);
          if (edge <= 0) return;
          const cutTop = Math.max(0, -y0);
          const rh = Math.min(r.h - cutTop, h - Math.max(0, y0));
          if (rh <= 0) return;
          const sy = r.y + cutTop;
          const dy = y0 + cutTop;
          const lw = Math.round(lit[ri] ?? 0);
          if (lw > 0) {
            p.setOpacity(pl.lit * edge);
            p.drawImageF(PAD_X + r.x, dy, img, r.x, sy, lw, rh);
          }
          p.setOpacity(pl.unlit * edge);
          p.drawImageF(PAD_X + r.x + lw, dy, img, r.x + lw, sy, r.width - lw + 4, rh);
        });
      }
    } finally {
      p.end();
    }
  }
}
