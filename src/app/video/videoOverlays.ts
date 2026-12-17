import type { Config } from '../../settings';
import type { FrameOverlay, PictureSize } from '../../video';
import { LyricsOverlay, shareLayers, SongOverlay, type CardLook, type OverlayImage } from '../../visuals';
import type { NowPlaying } from '../songs/nowPlaying';
import type { SongLyrics } from '../songs/songLyrics';
import type { PictureSettings } from './videoOutput';

type LyricsSettings = Config['lyrics'];

/** How often the card is looked at for changes. */
const CARD_MS = 250;

/**
 * The song card and the lyrics over an output's picture. They are drawn here (Qt writes the text),
 * and where they go is sent along as they move.
 */
export class VideoOverlays {
  private readonly song = new SongOverlay();
  private readonly lyrics = new LyricsOverlay();
  /** The song card (newest finished image), when it is on. */
  private card?: OverlayImage;
  /** Runs while either overlay is on the picture. */
  private timer?: NodeJS.Timeout;
  private size?: PictureSize;
  /** The timer's interval, the card's last turn, and what was sent last. */
  private every = 0;
  private cardAt = 0;
  private sent = '';
  private readonly ids = new WeakMap<Uint8Array, number>();
  private nextId = 1;

  constructor(
    private readonly tag: string,
    private readonly songs: NowPlaying,
    private readonly songLyrics: SongLyrics,
    private readonly settings: () => PictureSettings,
    private readonly lyricsOn: () => boolean,
    private readonly lyricsLook: () => LyricsSettings,
    /** New layers for the pictures, bottom first. */
    private readonly send: (layers: FrameOverlay[]) => void,
  ) {
    this.song.onReady = (image) => {
      if (this.timer && settings().overlay) this.card = image;
    };
  }

  applyLyricsSettings(): void {
    this.lyrics.setSettings(this.lyricsLook());
  }

  /**
   * Keeps the overlays on pictures of this size (none: the output is off) while either is on: the
   * card is redrawn (at most 4 times a second) only when what it shows changes; the lyrics move
   * every frame.
   */
  update(size: PictureSize | undefined): void {
    this.size = size;
    if (!size || !(this.settings().overlay || this.lyricsOn())) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.card = undefined;
      this.sent = '';
      if (size) this.send([]);
      this.songs.setNeeded(this.tag, false);
      return;
    }
    if (!this.timer) this.songs.setNeeded(this.tag, true);
    const every = this.lyricsOn() ? 1000 / Math.min(60, size.fps) : CARD_MS; // lyrics move with every picture
    if (!this.timer || every !== this.every) {
      clearInterval(this.timer);
      this.every = every;
      this.timer = setInterval(() => this.tick(), every);
    }
    this.cardAt = -Infinity;
    this.sent = ''; // the picture may have been started anew
    this.tick();
  }

  private tick(): void {
    const now = performance.now();
    if (now - this.cardAt >= CARD_MS - 5) {
      this.cardAt = now;
      this.drawCard();
    }
    const layers = this.layers();
    const key = JSON.stringify(layers.map(({ data, ...place }) => [this.idOf(data), place]));
    if (key === this.sent) return;
    this.sent = key;
    this.send(shareLayers(layers));
  }

  private idOf(data: Uint8Array): number {
    const id = this.ids.get(data) ?? this.nextId++;
    this.ids.set(data, id);
    return id;
  }

  dispose(): void {
    this.song.dispose();
    this.lyrics.dispose();
  }

  private drawCard(): void {
    const f = this.size;
    this.card = f && this.settings().overlay
      ? this.song.render(this.songs.overlaySong(), f.width, f.height, this.look())
      : undefined;
  }

  private look(): CardLook {
    const s = this.settings();
    return { scale: s.overlayScale, opacity: s.overlayOpacity, corner: s.overlayCorner, marginX: s.overlayMarginX, marginY: s.overlayMarginY };
  }

  /** The layers drawn over each picture: the song card, then the lyrics. */
  private layers(): FrameOverlay[] {
    const f = this.size;
    if (!f) return [];
    const card = this.settings().overlay ? this.card : undefined;
    const out: FrameOverlay[] = card ? [card] : [];
    if (this.lyricsOn()) {
      out.push(...this.lyrics.layers(this.songLyrics.state(), {
        frameW: f.width, frameH: f.height, look: this.look(), card,
      }));
    }
    return out;
  }
}
