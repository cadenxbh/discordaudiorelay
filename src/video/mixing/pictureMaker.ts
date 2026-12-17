import { log, sourceKind, sourceName } from '../../shared';
import { AdaptiveBitrate } from '../encoding/adaptiveBitrate';
import type { Rect } from '../capture/capture';
import { H264Encoder, type VideoFormat } from '../encoding/h264';
import { VideoMixer, type FrameOverlay, type TransitionStyle } from './mixer';
import { shrink } from './shrink';
import type { PictureSize, SourceUser, VideoSources } from './sources';

/** What a picture is made from. */
export interface PictureChoice {
  /** See shared/source.ts. */
  source: string;
  /** The picture takes the shape of its source; otherwise it is always widescreen, with black bars. */
  fit: boolean;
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
  /** The size of what is sent of its pictures (the encoder scales that to the format): overlays are drawn for it. */
  size(size: PictureSize): void;
  /** How much of the format's width and height is sent (see shapedFormat). */
  shape(part: Part): void;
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

/** A share (0..1) of a widescreen picture's width and height: all of one of them. */
export interface Part {
  width: number;
  height: number;
}

/** A widescreen format cut down to the part of it that is sent. */
export function shapedFormat<F extends { width: number; height: number }>(f: F, part: Part): F {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { ...f, width: even(f.width * part.width), height: even(f.height * part.height) };
}

/** The least of a picture that is sent: encoders have a smallest size, and a sliver is no use to anyone. */
const LEAST = 0.2;
/** A source that failed is tried again by itself only after this long. */
const RETRY_MS = 15_000;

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
 * of it is app/video/videoOutput.ts.
 */
export class PictureMaker implements SourceUser {
  private readonly mixer = new VideoMixer();
  private readonly encoder = new H264Encoder();
  private readonly bitrate: AdaptiveBitrate;
  private choice: PictureChoice = { source: '', transition: 'cut', transitionMs: 0, overlayVisualsOnly: false, adaptive: false, fit: false };
  /** What is sent; undefined while off. */
  private format?: VideoFormat;
  /** The size pictures come at (the encoder scales them to the format). */
  private size?: PictureSize;
  private sending = false;
  /** The part of the pictures that is sent. */
  private crop?: Rect;
  private failed?: { id: string; at: number };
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
    this.fitTo(at);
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
    if (choice.source !== this.choice.source) this.failed = undefined;
    this.choice = choice;
    const old = this.format;
    if (old && f.width === old.width && f.fps === old.fps && f.kbps === old.kbps) {
      this.switchSource();
      return this.fitTo(performance.now());
    }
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
    this.crop = undefined;
    this.failed = undefined;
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
      const { x, y } = this.crop ?? { x: 0, y: 0 };
      const placed = x || y ? layers.map((o) => ({ ...o, x: o.x + x, y: o.y + y })) : layers;
      // With the visuals only: they come and go together with them.
      const seen = visualsOnly ? this.mixer.share('', at) : 1;
      if (seen <= 0) return [];
      return seen < 1 ? placed.map((o) => ({ ...o, alpha: (o.alpha ?? 1) * seen })) : placed;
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
    return { ...this.cut(latest, size), sources, switching: mixer.current !== mixer.target };
  }

  /** A copy of what is sent of a picture. */
  private cut(frame: Buffer, size: PictureSize): { frame: Uint8Array; size: PictureSize } {
    const c = this.crop;
    if (!c || (c.width === size.width && c.height === size.height)) return { frame: new Uint8Array(frame), size };
    const out = new Uint8Array(c.width * c.height * 4);
    for (let y = 0; y < c.height; y++) {
      const at = ((c.y + y) * size.width + c.x) * 4;
      out.set(frame.subarray(at, at + c.width * 4), y * c.width * 4);
    }
    return { frame: out, size: { ...size, width: c.width, height: c.height } };
  }

  // ---------- its shape ----------

  /** The part of the pictures to send now: where there is something in them, of both sources while one changes to the other. */
  private wanted(at: number): Rect {
    const { mixer, sources } = this;
    const { width, height } = this.size!;
    const full = { x: 0, y: 0, width, height };
    if (!this.choice.fit) return full;
    const shown = [mixer.current, mixer.pending].filter((id) => id !== undefined && mixer.share(id, at) > 0)
      .map((id) => sources.contentOf(id!)).filter((r) => r !== undefined);
    if (!shown.length) return this.crop ?? full;
    // They are all in the middle, so the widest and the tallest cover the others.
    const even = (n: number) => 2 * Math.round(n / 2);
    const w = Math.max(even(width * LEAST), ...shown.map((r) => r.width));
    const h = Math.max(even(height * LEAST), ...shown.map((r) => r.height));
    return { x: 2 * Math.floor((width - w) / 4), y: 2 * Math.floor((height - h) / 4), width: w, height: h };
  }

  /** Sends the part with the picture from now on, if that has changed. */
  private fitTo(at: number): void {
    const { size, crop: old } = this;
    if (!size || !this.format) return;
    const to = this.wanted(at);
    const same = (r: Rect | undefined) => !!r && r.width === to.width && r.height === to.height;
    const changed = !same(old);
    const { part } = this.encoder;
    // Without a gap: a second encoder takes over. While one is already on its way, again at the next picture.
    if (this.sending && (part ? !same(part) : changed) && !this.encoder.reshape(this.shaped(to), to)) return;
    if (changed) this.setCrop(to);
  }

  private setCrop(to: Rect): void {
    const size = this.size!;
    this.crop = to;
    this.events.shape({ width: to.width / size.width, height: to.height / size.height });
    this.events.size({ ...size, width: to.width, height: to.height });
  }

  private shaped(to: Rect): VideoFormat {
    const { width, height } = this.size!;
    return shapedFormat(this.format!, { width: to.width / width, height: to.height / height });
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
    this.setCrop({ x: 0, y: 0, width: size.width, height: size.height }); // until the source says its shape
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

  /** Drops a switch to a source that failed, or falls back to the visuals. */
  sourceFailed(id: string, message: string): void {
    const { mixer } = this;
    if (!this.format) return;
    const text = sourceKind(id) === 'camera' ? `Camera "${id}": ${message}` : message;
    log(this.tag, `${sourceName(id)} failed: ${message}`);
    this.failed = { id, at: performance.now() };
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
    if (this.failed?.id === to && performance.now() - this.failed.at < RETRY_MS) return;
    if (!this.sources.show(to, this)) return this.events.note('The visuals could not start (GPU renderer)');
    log(this.tag, `switching to ${sourceName(to)} (${transition}${transition === 'cut' ? '' : ` ${transitionMs} ms`})`);
    mixer.switchTo(to, transition, transitionMs);
    this.events.switched(transitionMs);
  }

  private startEncoder(): void {
    if (this.format && this.size && this.crop) void this.encoder.start(this.shaped(this.crop), this.size, this.crop);
  }
}
