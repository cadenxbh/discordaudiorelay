import { log } from '../shared';
import { AdaptiveBitrate } from './adaptiveBitrate';
import { H264Encoder, type VideoFormat } from './h264';
import { VideoMixer, type FrameOverlay, type TransitionStyle } from './mixer';
import { shrink } from './shrink';
import type { PictureSize, SourceUser, VideoSources } from './sources';

/** What a picture is made from. */
export interface PictureChoice {
  /** '' for the visuals, else a camera by name. */
  source: string;
  transition: TransitionStyle;
  transitionMs: number;
  /** The overlays come and go with the visuals. */
  overlayVisualsOnly: boolean;
  /** The bitrate follows the connection. */
  adaptive: boolean;
}

/** What a maker tells the app. */
export interface MakerEvents {
  /** An encoded frame. */
  frame(au: Buffer, atMs: number): void;
  /** The size its pictures are made at (the encoder scales them to the format): overlays are drawn for it. */
  size(size: PictureSize): void;
  /** The encoder in use, and its bitrate now. */
  encoder(name: string | undefined, kbps: number | undefined): void;
  /** A small copy of a picture, for whoever looks on. */
  tap(pixels: SharedArrayBuffer, width: number, height: number): void;
  /** It cannot go on. */
  error(message: string): void;
  /** Something to tell the user while it goes on. */
  note(message: string): void;
  /** The source changes, over this long. */
  switched(ms: number): void;
}

/** A small copy of the pictures, for a preview in the app: one at a time. */
interface Tap {
  width: number;
  height: number;
  shared: SharedArrayBuffer;
  pixels: Buffer;
  free: boolean;
  at: number;
}
const TAP_MS = 30;

/**
 * Makes one picture going out (the screenshare's, or the camera's): its source, the transitions
 * between sources, the overlays, and the H.264 encoder. Runs on the studio thread; the app's side
 * of it is app/videoOutput.ts.
 */
export class PictureMaker implements SourceUser {
  private readonly mixer = new VideoMixer();
  private readonly encoder = new H264Encoder();
  private readonly bitrate: AdaptiveBitrate;
  private choice: PictureChoice = { source: '', transition: 'cut', transitionMs: 0, overlayVisualsOnly: false, adaptive: false };
  /** What is sent; undefined while off. */
  private format?: VideoFormat;
  /** The size pictures come at (the encoder scales them to the format). */
  private size?: PictureSize;
  private sending = false;
  /** Per source: when its next picture is due (they may come faster than this output sends). */
  private readonly due = new Map<string, number>();
  private tapped?: Tap;
  private latest?: Buffer;
  private toldEncoder = '';

  /** `tag` is the log's. `follows`: see SourceUser. `hasVisuals`: the visuals are there to fall back to. */
  constructor(
    private readonly tag: string, readonly follows: boolean, private readonly sources: VideoSources,
    private readonly hasVisuals: () => boolean, private readonly events: MakerEvents,
  ) {
    this.bitrate = new AdaptiveBitrate(this.encoder, tag);
    this.mixer.onRelease = (id) => sources.release(id, this);
    this.mixer.onOutput = (frame, at) => this.onOutput(frame, at);
    this.encoder.on('frame', (au: Buffer, _key: boolean, at: number) => {
      this.tellEncoder();
      events.frame(au, at);
    });
    this.encoder.on('encoder', (name: string) => {
      log(tag, `video encoder: ${name}`);
      this.tellEncoder();
    });
    this.encoder.on('error', (message: string) => events.error(message));
  }

  private onOutput(frame: Buffer, at: number): void {
    const { size, tapped } = this;
    if (!size) return;
    this.latest = frame;
    const now = performance.now();
    if (tapped?.free && now - tapped.at >= TAP_MS - 4) {
      tapped.at = now;
      tapped.free = false;
      shrink(frame, size.width, size.height, tapped.pixels, tapped.width, tapped.height);
      this.events.tap(tapped.shared, tapped.width, tapped.height);
    }
    if (this.sending) this.encoder.write(frame, at);
  }

  private tellEncoder(): void {
    const { encoder, kbps } = this.encoder;
    const key = `${encoder} ${kbps}`;
    if (key !== this.toldEncoder) this.events.encoder(encoder, kbps);
    this.toldEncoder = key;
  }

  get wants(): PictureSize | undefined {
    return this.format;
  }

  /**
   * Makes pictures at this format, of this choice. A new format restarts what has
   * to; a new source alone is a transition.
   */
  set(f: VideoFormat, choice: PictureChoice): void {
    this.choice = choice;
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
    this.latest = undefined;
    this.mixer.setOverlay(undefined);
    this.sources.update(this);
    this.mixer.reset(undefined);
  }

  /** Encodes from now on, beginning with a keyframe. */
  send(): void {
    this.sending = true;
    this.startEncoder();
  }

  /** Someone needs a keyframe to start from. */
  keyframe(): void {
    if (this.sending) this.encoder.keyframe();
  }

  /** What the server says of the connection: the bitrate follows (when set to). */
  feedback(estimate: number | undefined, loss: number | undefined): void {
    if (this.format && this.sending) this.bitrate.update(this.choice.adaptive, this.format.kbps, estimate, loss);
  }

  /** The overlays on every picture from now on, bottom first. */
  setLayers(layers: FrameOverlay[], visualsOnly: boolean): void {
    if (!this.format) return;
    this.mixer.setOverlay(layers.length ? (at) => {
      // With the visuals only: they come and go together with them.
      const seen = visualsOnly ? this.mixer.share('', at) : 1;
      if (seen <= 0) return [];
      return seen < 1 ? layers.map((o) => ({ ...o, alpha: (o.alpha ?? 1) * seen })) : layers;
    } : undefined);
  }

  /** Small copies of the pictures at this size from now on (undefined: none). */
  setTap(size: { width: number; height: number } | undefined): void {
    if (!size) return void (this.tapped = undefined);
    if (this.tapped?.width === size.width && this.tapped.height === size.height) return;
    const shared = new SharedArrayBuffer(size.width * size.height * 4);
    this.tapped = { ...size, shared, pixels: Buffer.from(shared), free: true, at: 0 };
  }

  /** The last small copy has been taken. */
  tapTaken(): void {
    if (this.tapped) this.tapped.free = true;
  }

  /** The newest picture (a copy), and which sources are in it now. */
  grab(): { frame: Uint8Array; size: PictureSize; sources: string[]; switching: boolean } | undefined {
    const { latest, size, mixer } = this;
    if (!latest || !size || latest.length !== size.width * size.height * 4) return undefined;
    const sources = [...new Set([mixer.current, mixer.target])].filter((s) => s !== undefined);
    return { frame: new Uint8Array(latest), size, sources, switching: mixer.current !== mixer.target };
  }

  // ---------- as a user of the sources ----------

  resized(size: PictureSize): void {
    if (!this.format) return;
    this.size = size;
    this.due.clear();
    const { source } = this.choice;
    this.mixer.reset(source);
    this.mixer.width = size.width;
    this.latest = undefined;
    this.events.size(size);
    if (!this.sources.show(source, this)) return this.events.error('The GPU renderer could not start');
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
      return this.events.note(text);
    }
    if (this.hasVisuals() && this.sources.show('', this)) {
      mixer.switchTo('', 'cut', 0);
      this.events.switched(0);
      this.events.note(`${text}. Showing the visuals instead`);
    } else {
      this.events.error(text);
    }
  }

  /** Switches to the source in the settings, with the chosen transition. */
  private switchSource(): void {
    const { source: to, transition, transitionMs } = this.choice;
    const { mixer } = this;
    if (!this.format || mixer.target === to) return;
    if (!this.sources.show(to, this)) return this.events.note('The visuals could not start (GPU renderer)');
    log(this.tag, `switching to ${to || 'the visuals'} (${transition}${transition === 'cut' ? '' : ` ${transitionMs} ms`})`);
    mixer.switchTo(to, transition, transitionMs);
    this.events.switched(transitionMs);
  }

  private startEncoder(): void {
    if (this.format) void this.encoder.start(this.format, this.size);
  }
}
