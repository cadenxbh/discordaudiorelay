import type { Config } from '../settings';
import type { FrameOverlay, VideoMixer } from '../video';
import { LyricsOverlay, SongOverlay, type CardLook, type OverlayImage } from '../visuals';
import type { NowPlaying } from './nowPlaying';
import type { SongLyrics } from './songLyrics';
import type { PictureSettings } from './videoOutput';
import type { PictureSize } from './videoSources';

type LyricsSettings = Config['lyrics'];

/** The song card and the lyrics drawn over an output's picture. */
export class VideoOverlays {
  private readonly song = new SongOverlay();
  private readonly lyrics = new LyricsOverlay();
  /** The song card (newest finished image), when it is on. */
  private card?: OverlayImage;
  /** Runs while either overlay is on the picture. */
  private timer?: NodeJS.Timeout;
  private size?: PictureSize;

  constructor(
    private readonly tag: string,
    private readonly mixer: VideoMixer,
    private readonly songs: NowPlaying,
    private readonly songLyrics: SongLyrics,
    private readonly settings: () => PictureSettings,
    private readonly lyricsOn: () => boolean,
    private readonly lyricsLook: () => LyricsSettings,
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
      this.mixer.setOverlay(undefined);
      this.card = undefined;
      this.songs.setNeeded(this.tag, false);
      return;
    }
    if (!this.timer) {
      this.timer = setInterval(() => this.drawCard(), 250);
      this.mixer.setOverlay((at) => this.layers(at));
      this.songs.setNeeded(this.tag, true);
    }
    this.drawCard();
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
  private layers(atMs: number): FrameOverlay[] {
    const f = this.size;
    // With the visuals only: they come and go together with them.
    const seen = this.settings().overlayVisualsOnly ? this.mixer.share('', atMs) : 1;
    if (!f || seen <= 0) return [];
    const card = this.settings().overlay ? this.card : undefined;
    const out: FrameOverlay[] = card ? [card] : [];
    if (this.lyricsOn()) {
      out.push(...this.lyrics.layers(this.songLyrics.state(), {
        frameW: f.width, frameH: f.height, look: this.look(), card,
      }));
    }
    return seen < 1 ? out.map((o) => ({ ...o, alpha: (o.alpha ?? 1) * seen })) : out;
  }
}
