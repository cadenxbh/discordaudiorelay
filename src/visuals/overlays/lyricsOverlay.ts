import { unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QColor } from '@nodegui/nodegui';
import { LyricScroll, placeLines, SCROLL_MS, splitBacking, type LyricLine, type LyricsSettings } from '../../lyrics';
import type { FrameOverlay } from '../../video';
import { layoutLine, litWidths, paintLine, lyricFont, type LyricLayout } from './lyricsLayout';
import { renderAlpha } from '../drawing/alphaImage';
import type { CardLook } from './songOverlay';

/** The song's timed lines and where it is now. */
export interface StreamLyrics {
  key: string;
  lines: LyricLine[];
  index: number;
  ms: number;
}

/** Where the lyrics go on the frame, and their look. */
export interface LyricsPlacement {
  frameW: number;
  frameH: number;
  /** The song card's look: size, background opacity, corner and margins count for the lyrics too. */
  look: CardLook;
  /** Where the song card is, when it is shown (the lyrics keep clear of it). */
  card?: { x: number; y: number; width: number; height: number };
}

interface Sprite {
  layout: LyricLayout;
  /** Premultiplied pixels once drawn. */
  data?: Buffer;
  w: number;
  h: number;
}

/** Overlays made so far (the screenshare and the camera each have one): each has a file of its own. */
let made = 0;

/**
 * Synced lyrics on the screenshare, animated like the app's panel: each line is drawn once (off
 * the UI thread's critical path, several in one go) and every frame only places those images,
 * faded and cropped for the highlight sweep, so the motion is smooth at the stream's frame rate.
 */
export class LyricsOverlay {
  private s?: LyricsSettings;
  private scroll = new LyricScroll();
  private sprites = new Map<number, Sprite>();
  private panel?: { key: string; data?: Buffer; w: number; h: number };
  private key = '';
  private busy = false;
  private readonly file = join(tmpdir(), `relay-lyrics-${process.pid}-${made++}.bmp`);

  setSettings(s: LyricsSettings): void {
    this.s = { ...s };
    this.key = '';
  }

  /** The layers for one frame (empty when there is nothing to show). */
  layers(src: StreamLyrics | undefined, at: LyricsPlacement): FrameOverlay[] {
    const s = this.s;
    if (!s || !src || !src.lines.length) return [];
    const { look, card } = at;
    const px720 = at.frameH / 720;
    const unit = px720 * look.scale;
    const k = unit * s.streamSize;
    const px = Math.round(22 * k);
    const marginX = Math.round(look.marginX * px720);
    const marginY = Math.round(look.marginY * px720);
    const pad = Math.round(12 * k);
    const gap = Math.round(px * 0.45);
    const w = Math.min(at.frameW - 2 * marginX, Math.round(at.frameW * s.streamWidth));
    const maxW = Math.max(40, w - 2 * pad);
    const slot = Math.round(lyricFont(px, true)[1].height() * 1.12 + gap);
    const h = 2 * pad + (s.streamBefore + s.streamAfter + 1) * slot + Math.round(slot * 0.4);
    const place = s.streamPlace === 'card' ? look.corner : s.streamPlace === 'center' ? 'bottom' : s.streamPlace;
    const x = place.endsWith('left') ? marginX : place.endsWith('right') ? at.frameW - marginX - w : Math.round((at.frameW - w) / 2);
    const top = place.startsWith('top');
    let y = top ? marginY : at.frameH - marginY - h;
    // At the same edge as the card and over or under it: they stack.
    if (card && top === look.corner.startsWith('top') && x < card.x + card.width && card.x < x + w) {
      const gapY = Math.round(8 * unit);
      y = top ? card.y + card.height + gapY : card.y - gapY - h;
    }
    const shadow = look.opacity < 0.5 ? Math.max(1, Math.round(k)) : 0;

    const key = [src.key, px, maxW, shadow, JSON.stringify(s)].join('|');
    if (key !== this.key) {
      this.key = key;
      this.sprites.clear();
    }
    const sprite = (i: number): Sprite => {
      let sp = this.sprites.get(i);
      if (!sp) {
        const layout = layoutLine(splitBacking(src.lines[i].text, s.backing), px, maxW, s.streamAlign, s.wrap);
        sp = { layout, w: maxW + 4 + shadow, h: layout.height + 4 + shadow };
        this.sprites.set(i, sp);
      }
      return sp;
    };

    const out: FrameOverlay[] = [];
    const panelKey = `${w}x${h}|${look.opacity}|${unit}`;
    if (look.opacity > 0) {
      if (this.panel?.key !== panelKey) this.panel = { key: panelKey, w, h };
      if (this.panel.data) out.push({ x, y, width: w, height: h, data: this.panel.data });
    }

    const pos = this.scroll.at(src.key, src.index, performance.now(), SCROLL_MS[s.animation]);
    const placed = placeLines(src.lines, src.index, pos, src.ms, (i) => sprite(i).layout.height, gap,
      s.streamBefore, s.streamAfter, s);
    const anchor = y + pad + s.streamBefore * slot;
    const clipTop = y + Math.round(pad / 2);
    const clipBottom = y + h - Math.round(pad / 2);
    const missing: number[] = [];
    for (const pl of placed) {
      const sp = sprite(pl.i);
      if (!sp.data) {
        missing.push(pl.i);
        continue;
      }
      const lit = litWidths(sp.layout, pl.progress);
      const top = anchor + pl.top;
      sp.layout.rows.forEach((r, ri) => {
        // Rows scrolling past the block's edge fade out and are cut at it.
        const y0 = top + r.y;
        const over = Math.max(0, clipTop - y0, y0 + r.h - clipBottom);
        const edge = Math.max(0, 1 - (2 * over) / r.h);
        if (edge <= 0) return;
        const rowTop = Math.max(r.y, r.y + clipTop - y0);
        const rowBottom = Math.min(r.y + r.h + 2 + shadow, r.y + clipBottom - y0);
        if (rowBottom <= rowTop) return;
        const base = { x: x + pad, y: Math.round(top), width: sp.w, height: sp.h, data: sp.data!, top: rowTop, bottom: rowBottom };
        const lw = Math.round(lit[ri] ?? 0);
        if (lw > 0) out.push({ ...base, alpha: pl.lit * edge, from: r.x, to: r.x + lw });
        out.push({ ...base, alpha: pl.unlit * edge, from: r.x + lw, to: Math.min(sp.w, r.x + r.width + 3 + shadow) });
      });
    }
    // Lines about to scroll in are drawn ahead of time.
    for (let i = src.index + s.streamAfter + 1; i <= src.index + s.streamAfter + 2 && i < src.lines.length; i++) {
      if (!sprite(i).data) missing.push(i);
    }
    this.draw(missing, px, shadow, unit);
    return out;
  }

  /** Draws the missing line images (and the panel) in one image, read back off the UI thread. */
  private draw(missing: number[], px: number, shadow: number, unit: number): void {
    const panel = this.panel && !this.panel.data ? this.panel : undefined;
    if (this.busy || (!missing.length && !panel)) return;
    const key = this.key;
    const items = [...new Set(missing)].slice(0, 6).map((i) => ({ i, sp: this.sprites.get(i)! }));
    const w = Math.max(panel?.w ?? 1, ...items.map((t) => t.sp.w));
    let y = panel?.h ?? 0;
    const at = items.map((t) => {
      const top = y;
      y += t.sp.h;
      return top;
    });
    const h = Math.max(1, y);
    const job = renderAlpha(this.file, w, h, (p, top) => {
      if (panel) {
        p.setPen(new QColor(0, 0, 0, 0));
        p.setBrush(new QColor(12, 12, 16, Math.round(Number(panel.key.split('|')[1]) * 255)));
        p.drawRoundedRect(0, top, panel.w, panel.h, Math.round(8 * unit), Math.round(8 * unit));
      }
      items.forEach((t, n) => paintLine(p, t.sp.layout, 0, top + at[n], px, new QColor(255, 255, 255), shadow));
    });
    if (!job) return;
    this.busy = true;
    job.then((data) => {
      this.busy = false;
      if (this.key !== key) return;
      const cut = (top: number, cw: number, ch: number) => {
        const b = Buffer.allocUnsafe(cw * ch * 4);
        for (let r = 0; r < ch; r++) data.copy(b, r * cw * 4, ((top + r) * w) * 4, ((top + r) * w + cw) * 4);
        return b;
      };
      if (panel && this.panel === panel) panel.data = cut(0, panel.w, panel.h);
      items.forEach((t, n) => {
        if (this.sprites.get(t.i) === t.sp) t.sp.data = cut(at[n], t.sp.w, t.sp.h);
      });
    }, () => {
      this.busy = false;
    });
  }

  dispose(): void {
    try {
      unlinkSync(this.file);
    } catch {}
  }
}
