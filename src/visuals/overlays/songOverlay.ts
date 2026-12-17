import { unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QImage, QColor, QFont, QFontMetrics, TextElideMode, AspectRatioMode, TransformationMode } from '@nodegui/nodegui';
import { renderAlpha } from '../drawing/alphaImage';
import { freeImage } from '../drawing/freeImage';
import { FONT_FAMILY } from '../drawing/fonts';

/** The song shown on the stream. */
export interface OverlaySong {
  title: string;
  artist: string;
  /** Where the song is now, and its length (0 when unknown), ms. */
  positionMs: number;
  durationMs: number;
  coverKey: string;
  cover?: Buffer;
}

export type Corner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';

/** How the song card looks and where it sits. */
export interface CardLook {
  scale: number;
  /** Background opacity, 0..1. */
  opacity: number;
  corner: Corner;
  /** Distance from the frame's edges, in px of a 720p frame. */
  marginX: number;
  marginY: number;
}

/** A premultiplied BGRA image and where it goes on the frame. */
export interface OverlayImage {
  x: number;
  y: number;
  width: number;
  height: number;
  data: Buffer;
}

const time = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

const fonts = new Map<string, [QFont, QFontMetrics]>();
/** A font and its metrics, made once per size. */
const font = (px: number, bold: boolean): [QFont, QFontMetrics] => {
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
};

/** Overlays made so far (the screenshare and the camera each have one): each has a file of its own. */
let made = 0;

/**
 * Draws the now-playing card for a corner of the stream: cover, title, artist, a
 * progress bar and the times. Sized from the stream height (720p is the 100% size) and a scale.
 * (Synced lyrics are a separate overlay, see lyricsOverlay.ts.)
 */
export class SongOverlay {
  private key = '';
  private last?: OverlayImage;
  /** A redraw being read back (the file read runs off the UI thread). */
  private busy = false;
  private coverKey = '';
  private coverSize = 0;
  private coverImage?: QImage;
  private readonly file = join(tmpdir(), `relay-overlay-${process.pid}-${made++}.bmp`);
  /** Called when a redraw is ready. */
  onReady: (image: OverlayImage | undefined) => void = () => {};

  /**
   * The card for this song on a frame of this size. Returns the newest finished image at once;
   * when what it shows changed, a redraw starts and onReady gets it.
   */
  render(song: OverlaySong | undefined, frameW: number, frameH: number, look: CardLook): OverlayImage | undefined {
    if (!song || !song.title) {
      this.key = '';
      return (this.last = undefined);
    }
    const { opacity, corner } = look;
    const s = (frameH / 720) * look.scale;
    const marginX = Math.round((look.marginX * frameH) / 720);
    const marginY = Math.round((look.marginY * frameH) / 720);
    const pad = Math.round(10 * s);
    const cover = Math.round(64 * s);
    const w = Math.min(frameW - 2 * marginX, Math.round(400 * s));
    const h = cover + 2 * pad;
    const textX = pad + (song.cover ? cover + Math.round(12 * s) : 0);
    const textW = w - textX - pad;
    const known = song.durationMs > 0;
    const pos = known ? Math.min(song.positionMs, song.durationMs) : song.positionMs;
    const barW = Math.round(known ? (textW * pos) / song.durationMs : 0);
    const key = [song.title, song.artist, song.coverKey, !!song.cover, time(pos), known ? time(song.durationMs) : '', barW,
      w, h, frameW, frameH, opacity, corner, marginX, marginY].join('\u0001');
    if (key === this.key || this.busy) return this.last;
    this.key = key;

    const [title, titleM] = font(15 * s, true);
    const [small, smallM] = font(12 * s, false);
    const [tiny, tinyM] = font(11 * s, false);
    const titleText = titleM.elidedText(song.title, TextElideMode.ElideRight, textW);
    const artistText = song.artist ? smallM.elidedText(song.artist, TextElideMode.ElideRight, textW) : '';
    const c = song.cover ? this.scaledCover(song, cover) : undefined;
    // With little or no background behind it, text gets a soft shadow so it reads over bright visuals.
    const shadow = opacity < 0.5 ? Math.max(1, Math.round(s)) : 0;
    const job = renderAlpha(this.file, w, h, (p, cy) => {
      const text = (x: number, y: number, str: string, color: QColor) => {
        if (shadow) {
          p.setPen(new QColor(0, 0, 0, 170));
          p.drawText(x + shadow, y + shadow, str);
        }
        p.setPen(color);
        p.drawText(x, y, str);
      };
      if (opacity > 0) {
        p.setPen(new QColor(0, 0, 0, 0));
        p.setBrush(new QColor(12, 12, 16, Math.round(opacity * 255)));
        p.drawRoundedRect(0, cy, w, h, Math.round(8 * s), Math.round(8 * s));
      }
      if (c) p.drawImage(pad, cy + pad, c, Math.round((c.width() - cover) / 2), Math.round((c.height() - cover) / 2), cover, cover);
      p.setFont(title);
      text(textX, cy + pad + Math.round(16 * s), titleText, new QColor(255, 255, 255));
      if (artistText) {
        p.setFont(small);
        text(textX, cy + pad + Math.round(34 * s), artistText, new QColor(255, 255, 255, 190));
      }
      const barY = cy + pad + Math.round(44 * s);
      const barH = Math.max(2, Math.round(4 * s));
      if (known) {
        p.setPen(new QColor(0, 0, 0, 0));
        p.setBrush(new QColor(255, 255, 255, 60));
        p.drawRoundedRect(textX, barY, textW, barH, barH / 2, barH / 2);
        if (barW > 0) {
          p.setBrush(new QColor(255, 255, 255, 235));
          p.drawRoundedRect(textX, barY, Math.max(barW, barH), barH, barH / 2, barH / 2);
        }
      }
      p.setFont(tiny);
      const timesY = cy + pad + cover - Math.round(2 * s);
      text(textX, timesY, time(pos), new QColor(255, 255, 255, 170));
      if (known) {
        const total = time(song.durationMs);
        text(textX + textW - tinyM.horizontalAdvance(total), timesY, total, new QColor(255, 255, 255, 170));
      }
    });
    if (!job) return this.last;
    this.busy = true;
    job.then((data) => {
      this.busy = false;
      if (this.key !== key) return; // superseded (song cleared or changed) meanwhile
      this.last = {
        x: corner.endsWith('left') ? marginX : frameW - marginX - w,
        y: corner.startsWith('top') ? marginY : frameH - marginY - h,
        width: w, height: h, data,
      };
      this.onReady(this.last);
    }, () => {
      this.busy = false;
    });
    return this.last;
  }

  /** The cover scaled to fill the square (kept until the song or size changes). */
  private scaledCover(song: OverlaySong, size: number): QImage | undefined {
    if (song.coverKey !== this.coverKey || size !== this.coverSize) {
      this.coverKey = song.coverKey;
      this.coverSize = size;
      const img = new QImage();
      freeImage(this.coverImage);
      this.coverImage = song.cover && img.loadFromData(song.cover)
        ? img.scaled(size, size, AspectRatioMode.KeepAspectRatioByExpanding, TransformationMode.SmoothTransformation)
        : undefined;
      freeImage(img);
    }
    return this.coverImage;
  }

  /** Removes the scratch files. */
  dispose(): void {
    try {
      unlinkSync(this.file);
    } catch {}
  }
}
