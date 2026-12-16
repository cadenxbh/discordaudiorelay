import type { Config } from '../settings';
import { log } from '../shared';
import { H264Encoder, VideoMixer, type VideoFormat } from '../video';
import { AdaptiveBitrate } from './adaptiveBitrate';
import type { AppContext } from './context';
import type { NowPlaying } from './nowPlaying';
import type { SongLyrics } from './songLyrics';
import { VideoOverlays } from './videoOverlays';
import type { PictureSize, SourceUser, VideoSources } from './videoSources';

/** What an output shows and how, from its settings. */
export type PictureSettings = Config['goLive'] | Config['camera'];

/** Two outputs with the same key show the same picture, size and timing aside. */
export function pictureKey(s: PictureSettings, lyricsOn: boolean, lyrics: Config['lyrics']): string {
  const { source, overlay, overlayScale, overlayOpacity, overlayCorner, overlayMarginX, overlayMarginY, overlayVisualsOnly } = s;
  const look = Object.entries(lyrics).filter(([k]) => k !== 'stream' && !k.startsWith('app')); // not what is only for the window
  return JSON.stringify([source, overlay, lyricsOn, overlayScale, overlayOpacity, overlayCorner, overlayMarginX, overlayMarginY, overlayVisualsOnly, look]);
}

/**
 * One picture going out (the screenshare's, or the camera's): the source in its settings, the
 * transitions between sources, the overlays, and the H.264 encoder.
 */
export class VideoOutput implements SourceUser {
  readonly mixer = new VideoMixer();
  private readonly encoder = new H264Encoder();
  private readonly bitrate: AdaptiveBitrate;
  private readonly overlays: VideoOverlays;
  private readonly lyricsLook: () => Config['lyrics'];
  /** See SourceUser. */
  readonly follows: boolean;
  /** What is sent; undefined while off. */
  private format?: VideoFormat;
  /** The size pictures come at (the encoder scales them to the format). */
  private size?: PictureSize;
  private sending = false;
  /** Per source: when its next picture is due (they may come faster than this output sends). */
  private readonly due = new Map<string, number>();

  /** An encoded frame. */
  onFrame: (au: Buffer, atMs: number) => void = () => {};
  /** A finished picture, as it goes to the encoder. */
  onPicture: (frame: Buffer, size: PictureSize) => void = () => {};
  /** Gets every finished picture too, while someone looks on. */
  onTap?: (frame: Buffer, size: PictureSize) => void;
  /** It went on or off, or shows something else. */
  onChange: () => void = () => {};
  /** It cannot go on. */
  onError: (message: string) => void = () => {};
  /** Something to tell the user while it goes on. */
  onNote: (message: string) => void = () => {};
  /** The source changes, over this long. */
  onSwitch: (ms: number) => void = () => {};

  /** `tag` is the log's; `lyricsOn` says whether the lyrics are over this picture. */
  constructor(
    private readonly ctx: AppContext, private readonly tag: string, private readonly sources: VideoSources,
    songs: NowPlaying, lyrics: SongLyrics,
    private readonly settings: () => PictureSettings, private readonly lyricsOn: () => boolean,
    { follows = false, lyricsLook = () => ctx.cfg.lyrics }: { follows?: boolean; lyricsLook?: () => Config['lyrics'] } = {},
  ) {
    this.follows = follows;
    this.lyricsLook = lyricsLook;
    this.bitrate = new AdaptiveBitrate(this.encoder, tag);
    this.overlays = new VideoOverlays(tag, this.mixer, songs, lyrics, settings, lyricsOn, lyricsLook);
    this.mixer.onRelease = (id) => sources.release(id, this);
    this.mixer.onOutput = (frame, at) => {
      if (!this.size) return;
      this.onTap?.(frame, this.size);
      if (!this.sending) return;
      this.onPicture(frame, this.size);
      this.encoder.write(frame, at);
    };
    this.encoder.on('frame', (au: Buffer, _key: boolean, at: number) => this.onFrame(au, at));
    this.encoder.on('encoder', (name: string) => log(tag, `video encoder: ${name}`));
    this.encoder.on('error', (message: string) => this.onError(message));
  }

  get wants(): PictureSize | undefined {
    return this.format;
  }

  get current(): VideoFormat | undefined {
    return this.format;
  }

  /** The key of the picture it makes (see pictureKey); undefined while off. */
  get showing(): string | undefined {
    return this.format && pictureKey(this.settings(), this.lyricsOn(), this.lyricsLook());
  }

  get encoderName(): string | undefined {
    return this.encoder.encoder;
  }

  /** The encoder's bitrate now, kbps. */
  get kbps(): number | undefined {
    return this.encoder.kbps;
  }

  /**
   * Makes pictures at this format, of the source in the settings. A new format restarts what has
   * to; a new source alone is a transition.
   */
  set(f: VideoFormat): void {
    this.onChange();
    const old = this.format;
    if (old && f.width === old.width && f.fps === old.fps && f.kbps === old.kbps) return this.switchSource();
    this.format = f;
    const resized = this.sources.update(this);
    if (resized || !this.format) return; // resized() has started everything (or could not)
    if (old) {
      this.switchSource();
      if (this.sending) this.startEncoder();
    } else if (this.sources.size) {
      this.resized(this.sources.size);
    }
  }

  /** Stops the sources and the encoder. */
  stop(): void {
    this.encoder.stop();
    this.sending = false;
    this.format = undefined;
    this.size = undefined;
    this.updateOverlays();
    this.sources.update(this);
    this.mixer.reset(undefined);
  }

  /** Encodes from now on, beginning with a keyframe. */
  send(): void {
    this.sending = true;
    this.startEncoder();
  }

  /** Someone needs a keyframe to start from. False if one is already coming. */
  keyframe(): boolean {
    return this.sending && this.encoder.keyframe();
  }

  /** What the server says of the connection: the bitrate follows (when set to). */
  feedback(estimate: number | undefined, loss: number | undefined): void {
    if (this.format && this.sending) this.bitrate.update(this.settings().adaptive, this.format.kbps, estimate, loss);
  }

  /** The overlay settings changed, or the lyrics'. */
  updateOverlays(): void {
    this.onChange();
    this.overlays.update(this.format && this.size);
  }

  applyLyricsSettings(): void {
    this.overlays.applyLyricsSettings();
  }

  /** Process exit: never leave ffmpeg running. */
  dispose(): void {
    this.encoder.stop();
    this.overlays.dispose();
  }

  // ---------- as a user of the sources ----------

  resized(size: PictureSize): void {
    if (!this.format) return;
    this.size = size;
    this.due.clear();
    const { source } = this.settings();
    this.mixer.reset(source);
    this.mixer.width = size.width;
    this.updateOverlays();
    if (!this.sources.show(source, this)) return this.onError('The GPU renderer could not start');
    if (this.sending) this.startEncoder();
  }

  push(id: string, frame: Buffer, atMs: number): void {
    const f = this.format;
    if (!f || !this.size) return;
    if (this.size.fps > f.fps) {
      const every = 1000 / f.fps;
      const due = this.due.get(id) ?? atMs;
      if (atMs < due - every / 4) return;
      this.due.set(id, Math.max(due + every, atMs));
    }
    this.mixer.push(id, frame, atMs);
  }

  /** Drops a switch to a camera that failed, or falls back to the visuals. */
  cameraFailed(id: string, message: string): void {
    const { mixer } = this;
    if (!this.format) return;
    const text = `Camera "${id}": ${message}`;
    log(this.tag, text);
    if (mixer.target !== id) return; // already switched away
    if (mixer.pending === id && mixer.current !== undefined) {
      // Still switching to it: stay on what's on air.
      mixer.switchTo(mixer.current, 'cut', 0);
      return this.onNote(text);
    }
    if (this.ctx.ui.background.available && this.sources.show('', this)) {
      mixer.switchTo('', 'cut', 0);
      this.onSwitch(0);
      this.onNote(`${text}. Showing the visuals instead`);
    } else {
      this.onError(text);
    }
  }

  /** Switches to the source in the settings, with the chosen transition. */
  private switchSource(): void {
    const { source: to, transition, transitionMs } = this.settings();
    const { mixer } = this;
    if (!this.format || mixer.target === to) return;
    if (!this.sources.show(to, this)) return this.onNote('The visuals could not start (GPU renderer)');
    log(this.tag, `switching to ${to || 'the visuals'} (${transition}${transition === 'cut' ? '' : ` ${transitionMs} ms`})`);
    mixer.switchTo(to, transition, transitionMs);
    this.onSwitch(transitionMs);
  }

  private startEncoder(): void {
    if (this.format) void this.encoder.start(this.format, this.size);
  }
}
