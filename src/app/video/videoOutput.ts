import type { Config } from '../../settings';
import { shapedFormat, type Part, type PictureChoice, type PictureSize, type VideoFormat } from '../../video';
import type { OutputEvent, OutputLink, Still } from '../../visuals';
import type { AppContext } from '../context';
import type { NowPlaying } from '../songs/nowPlaying';
import type { SongLyrics } from '../songs/songLyrics';
import { VideoOverlays } from './videoOverlays';

/** What an output shows and how, from its settings. */
export type PictureSettings = Config['goLive'] | Config['camera'];

/** Each takes a moment of a second encoder, and some of the bitrate. */
const KEYFRAME_GAP_MS = 1000;

/** Two outputs with the same key show the same picture, size and timing aside. */
export function pictureKey(s: PictureSettings, lyricsOn: boolean, lyrics: Config['lyrics']): string {
  const { source, fit, overlay, overlayScale, overlayOpacity, overlayCorner, overlayMarginX, overlayMarginY, overlayVisualsOnly } = s;
  const look = Object.entries(lyrics).filter(([k]) => k !== 'stream' && !k.startsWith('app')); // not what is only for the window
  return JSON.stringify([source, fit, overlay, lyricsOn, overlayScale, overlayOpacity, overlayCorner, overlayMarginX, overlayMarginY, overlayVisualsOnly, look]);
}

/** Somebody looking on: gets small copies of the pictures, at this size. */
export interface Tap {
  size: { width: number; height: number };
  onPicture(frame: Buffer, width: number, height: number): void;
}

/**
 * One picture going out (the screenshare's, or the camera's), as its settings say: the source, the
 * transitions between sources, and the overlays. The pictures are made and encoded on the studio
 * thread (see PictureMaker); this says what is wanted there, and draws the overlays for it.
 */
export class VideoOutput {
  private readonly link: OutputLink;
  private readonly overlays: VideoOverlays;
  private readonly lyricsLook: () => Config['lyrics'];
  /** What is sent; undefined while off. */
  private format?: VideoFormat;
  /** The size pictures are made at (the encoder scales them to the format). */
  private size?: PictureSize;
  /** How much of the format's width and height is sent. */
  private part: Part = { width: 1, height: 1 };
  private tap?: Tap;

  encoderName?: string;
  /** The encoder's bitrate now, kbps. */
  kbps?: number;

  /** An encoded frame. */
  onFrame: (au: Buffer, atMs: number) => void = () => {};
  /** It is sent at this size from now on (after every `set`, and when its source has another shape). */
  onShape: (f: VideoFormat) => void = () => {};
  /** It went on or off, or shows something else. */
  onChange: () => void = () => {};
  /** It cannot go on. */
  onError: (message: string) => void = () => {};
  /** Something to tell the user while it goes on. */
  onNote: (message: string) => void = () => {};
  /** The source changes, over this long. */
  onSwitch: (ms: number) => void = () => {};

  /**
   * `tag` is the log's; `lyricsOn` says whether the lyrics are over this picture. `follows`: it only
   * looks on, so it never changes what the others are sent.
   */
  constructor(
    ctx: AppContext, tag: string, songs: NowPlaying, lyrics: SongLyrics,
    private readonly settings: () => PictureSettings, private readonly lyricsOn: () => boolean,
    { follows = false, lyricsLook = () => ctx.cfg.lyrics }: { follows?: boolean; lyricsLook?: () => Config['lyrics'] } = {},
  ) {
    this.lyricsLook = lyricsLook;
    this.link = ctx.studio.output(tag, follows, (e) => this.onStudio(e));
    this.overlays = new VideoOverlays(tag, songs, lyrics, settings, lyricsOn, lyricsLook,
      (layers) => this.link.call({ do: 'layers', layers, visualsOnly: this.settings().overlayVisualsOnly }));
  }

  /** What is sent, in the shape of what it shows. */
  get current(): VideoFormat | undefined {
    return this.format && shapedFormat(this.format, this.part);
  }

  /** The key of the picture it makes (see pictureKey); undefined while off. */
  get showing(): string | undefined {
    return this.format && pictureKey(this.settings(), this.lyricsOn(), this.lyricsLook());
  }

  /**
   * Makes pictures at this format, of the source in the settings. A new format restarts what has
   * to; a new source alone is a transition.
   */
  set(format: VideoFormat): void {
    this.format = format;
    const { source, fit, transition, transitionMs, overlayVisualsOnly, adaptive } = this.settings();
    const choice: PictureChoice = { source, fit, transition, transitionMs, overlayVisualsOnly, adaptive };
    this.link.call({ do: 'set', format, choice });
    this.onShape(this.current!);
    this.onChange();
  }

  /** Stops the sources and the encoder. */
  stop(): void {
    if (!this.format) return;
    this.link.stop();
    this.format = undefined;
    this.size = undefined;
    this.part = { width: 1, height: 1 };
    this.updateOverlays();
  }

  /** Encodes from now on, beginning with a keyframe. */
  send(): void {
    if (this.format) this.link.call({ do: 'send' });
  }

  /** Someone needs a keyframe to start from. */
  keyframe(): void {
    if (this.format) this.link.call({ do: 'keyframe' });
  }

  /** Somebody's picture stands still until the next keyframe: one now, unless one was just made for that. */
  keyframeAsked(): void {
    const now = performance.now();
    if (now - this.askedAt < KEYFRAME_GAP_MS) return;
    this.askedAt = now;
    this.keyframe();
  }
  private askedAt = -Infinity;

  /** What the server says of the connection: the bitrate follows (when set to). */
  feedback(estimate: number | undefined, loss: number | undefined): void {
    if (this.format) this.link.call({ do: 'feedback', estimate, loss });
  }

  /** Who looks on from now on (undefined: nobody). */
  setTap(tap: Tap | undefined): void {
    const old = this.tap?.size;
    this.tap = tap;
    if (old?.width !== tap?.size.width || old?.height !== tap?.size.height) this.link.call({ do: 'tap', size: tap?.size });
  }

  /** The newest picture. */
  grab(): Promise<Still | undefined> {
    return this.link.grab();
  }

  /** The overlay settings changed, or the lyrics'. */
  updateOverlays(): void {
    this.onChange();
    this.overlays.update(this.format && this.size);
  }

  applyLyricsSettings(): void {
    this.overlays.applyLyricsSettings();
  }

  /** Process exit. */
  dispose(): void {
    this.overlays.dispose();
  }

  private onStudio(e: OutputEvent): void {
    switch (e.e) {
      case 'frame':
        return this.onFrame(Buffer.from(e.au.buffer), e.at - performance.timeOrigin);
      case 'size':
        this.size = e.size;
        return this.overlays.update(this.format && e.size);
      case 'shape':
        this.part = e.part;
        if (this.current) this.onShape(this.current);
        return;
      case 'encoder':
        this.encoderName = e.name;
        this.kbps = e.kbps;
        return;
      case 'tap':
        if (this.tap?.size.width === e.width) this.tap.onPicture(Buffer.from(e.pixels), e.width, e.height);
        return this.link.call({ do: 'tapTaken' });
      case 'error':
        return this.onError(e.message);
      case 'note':
        return this.onNote(e.message);
      case 'switched':
        return this.onSwitch(e.ms);
    }
  }
}
