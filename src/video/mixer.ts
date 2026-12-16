export type TransitionStyle = 'cut' | 'fade' | 'dip';

/**
 * A premultiplied BGRA image drawn over a frame with its top left at (x, y): optionally only
 * part of it (source columns [from, to), rows [top, bottom)) and faded by `alpha` (0-1).
 */
export interface FrameOverlay {
  x: number;
  y: number;
  width: number;
  height: number;
  data: Uint8Array;
  alpha?: number;
  from?: number;
  to?: number;
  top?: number;
  bottom?: number;
}

/** The overlay layers for the frame going out at `atMs`, bottom first. */
export type OverlayProvider = (atMs: number) => FrameOverlay[];

/** Output frames in rotation: one being made, up to two queued at the encoder, one spare. */
const POOL = 4;

/**
 * Picks the stream's frames from its sources (by id), and blends from one source to the next
 * when switching: a crossfade, a fade through black, or a cut. Every source pushes BGRA frames of
 * the same size. Only the source on air (and, while switching, the next one) needs to run.
 *
 * A switch waits for the next source's first frame (a camera takes a moment to open), keeps the
 * current one on air until then, and runs the blend on the next source's clock.
 */
export class VideoMixer {
  /** A frame for the stream. */
  onOutput: (frame: Buffer, atMs: number) => void = () => {};
  /** A source no longer needed (switched away from, or its switch was called off). */
  onRelease: (id: string) => void = () => {};

  private onAir?: string;
  private nextId?: string;
  private style: TransitionStyle = 'cut';
  private ms = 0;
  /** When the blend began (the next source's first frame), or 0 while waiting for it. */
  private began = 0;
  private latest = new Map<string, Buffer>();
  private pool: Buffer[] = [];
  private poolIndex = 0;
  private lastAt = 0;
  private overlay?: OverlayProvider;
  /** The output buffers, so a blended frame (already ours) is drawn on without a copy. */
  private owned = new Set<Buffer>();

  /** The source on air now. */
  get current(): string | undefined {
    return this.onAir;
  }

  /** The source being switched to, if a switch is under way. */
  get pending(): string | undefined {
    return this.nextId;
  }

  /** The source on air once any switch finishes. */
  get target(): string | undefined {
    return this.nextId ?? this.onAir;
  }

  /** How much of a source is in the picture at `atMs`, 0..1 (between the two while switching). */
  share(id: string, atMs: number): number {
    const t = this.began && this.ms > 0 ? Math.max(0, Math.min(1, (atMs - this.began) / this.ms)) : 0;
    const e = ease(t);
    const [now, next] = this.style === 'dip' ? [Math.max(0, 1 - 2 * e), Math.max(0, 2 * e - 1)] : [1 - e, e];
    return (id === this.onAir ? now : 0) + (id === this.nextId ? next : 0);
  }

  /** Puts a source on air at once, dropping any switch (e.g. at the start, or a new frame size). */
  reset(id: string | undefined): void {
    this.onAir = id;
    this.nextId = undefined;
    this.began = 0;
    this.latest.clear();
    this.pool = [];
  }

  /** Starts switching to `id` (already started by the caller). */
  switchTo(id: string, style: TransitionStyle, ms: number): void {
    if (id === this.target) return;
    const pending = this.nextId;
    if (id === this.onAir) {
      // Back to what's on air before the switch took over: call the switch off.
      this.nextId = undefined;
      this.began = 0;
      if (pending !== undefined) this.release(pending);
      return;
    }
    this.nextId = id;
    this.style = style;
    this.ms = ms;
    this.began = 0;
    if (pending !== undefined) this.release(pending);
  }

  /** Asks for layers to draw over every frame from now on (undefined: none). */
  setOverlay(o: OverlayProvider | undefined): void {
    this.overlay = o;
  }

  /** A source's frame. */
  push(id: string, frame: Buffer, atMs: number): void {
    this.latest.set(id, frame);
    if (id === this.onAir) {
      // On air alone, or still waiting for the next source.
      if (this.nextId === undefined || !this.began) this.out(frame, atMs);
      return;
    }
    if (id !== this.nextId) return;
    if (!this.began) this.began = atMs;
    const t = this.ms > 0 ? (atMs - this.began) / this.ms : 1;
    const from = this.onAir === undefined ? undefined : this.latest.get(this.onAir);
    if (this.style === 'cut' || t >= 1 || !from || from.length !== frame.length) {
      const old = this.onAir;
      this.onAir = id;
      this.nextId = undefined;
      this.began = 0;
      if (old !== undefined) this.release(old);
      this.out(frame, atMs);
      return;
    }
    this.out(this.blend(from, frame, t), atMs);
  }

  private release(id: string): void {
    this.latest.delete(id);
    this.onRelease(id);
  }

  private out(frame: Buffer, atMs: number): void {
    // Timestamps must only move forward, whichever source's clock they come from.
    const at = Math.max(atMs, this.lastAt + 1);
    this.lastAt = at;
    const layers = this.overlay?.(at);
    if (layers?.length && this.width) {
      // Sources' frames are theirs (the visuals' window may show the same one): draw on a copy.
      if (!this.owned.has(frame)) {
        const copy = this.nextBuffer(frame.length);
        frame.copy(copy);
        frame = copy;
      }
      for (const o of layers) overlay(frame, this.width, o);
    }
    this.onOutput(frame, at);
  }

  /** Width of the frames, in pixels (for the overlay: a frame alone doesn't say). */
  width = 0;

  /** The next output buffer of this size from the pool. */
  private nextBuffer(size: number): Buffer {
    if (this.pool.length !== POOL || this.pool[0].length !== size) {
      this.pool = Array.from({ length: POOL }, () => Buffer.allocUnsafeSlow(size));
      this.owned = new Set(this.pool);
    }
    const out = this.pool[this.poolIndex];
    this.poolIndex = (this.poolIndex + 1) % POOL;
    return out;
  }

  /** Blends `a` toward `b` at t in [0, 1), eased. Two channels per multiply (0x00ff00ff masks). */
  private blend(a: Buffer, b: Buffer, t: number): Buffer {
    const out = this.nextBuffer(a.length);
    const A = words(a);
    const B = words(b);
    const O = words(out);
    const e = ease(t);
    const n = O.length;
    if (this.style === 'dip') {
      // Down to black on the first half, up from black on the second.
      const src = e < 0.5 ? A : B;
      const k = Math.round(Math.abs(1 - 2 * e) * 256);
      for (let i = 0; i < n; i++) {
        const x = src[i];
        O[i] = ((Math.imul(x & 0xff00ff, k) >>> 8) & 0xff00ff) | (Math.imul((x >>> 8) & 0xff00ff, k) & 0xff00ff00);
      }
    } else {
      const k = Math.round(e * 256);
      const j = 256 - k;
      for (let i = 0; i < n; i++) {
        const x = A[i];
        const y = B[i];
        // Integer multiplies only; the sums wrap mod 2^32, and the masks keep just the right bits.
        O[i] = (((Math.imul(x & 0xff00ff, j) + Math.imul(y & 0xff00ff, k)) >>> 8) & 0xff00ff)
          | ((Math.imul((x >>> 8) & 0xff00ff, j) + Math.imul((y >>> 8) & 0xff00ff, k)) & 0xff00ff00);
      }
    }
    return out;
  }
}

/**
 * Premultiplied "over": dst = src + dst * (1 - a), two channels per multiply, with the layer
 * faded by its alpha. Parts outside the frame or the layer's crop are skipped.
 */
function overlay(frame: Buffer, frameW: number, o: FrameOverlay): void {
  const F = words(frame);
  const S = words(o.data);
  const frameH = F.length / frameW;
  const m = Math.round(Math.max(0, Math.min(1, o.alpha ?? 1)) * 256);
  if (m === 0) return;
  const x0 = Math.max(o.from ?? 0, -o.x, 0);
  const x1 = Math.min(o.to ?? o.width, o.width, frameW - o.x);
  const y0 = Math.max(o.top ?? 0, -o.y, 0);
  const y1 = Math.min(o.bottom ?? o.height, o.height, frameH - o.y);
  for (let y = y0; y < y1; y++) {
    const row = (o.y + y) * frameW + o.x;
    const srow = y * o.width;
    for (let x = x0; x < x1; x++) {
      let s = S[srow + x];
      if (s === 0) continue;
      if (m < 256) s = ((Math.imul(s & 0xff00ff, m) >>> 8) & 0xff00ff) | (Math.imul((s >>> 8) & 0xff00ff, m) & 0xff00ff00);
      const a = s >>> 24;
      if (a === 0) continue;
      if (a === 255) {
        F[row + x] = s;
        continue;
      }
      const d = F[row + x];
      const k = 256 - a;
      F[row + x] = (s + ((Math.imul(d & 0xff00ff, k) >>> 8) & 0xff00ff) + (Math.imul((d >>> 8) & 0xff00ff, k) & 0xff00ff00)) | 0;
    }
  }
}

/** A 32-bit view of a frame (copied when the buffer is not 4-byte aligned). */
function words(b: Uint8Array): Uint32Array {
  if (b.byteOffset % 4 === 0) return new Uint32Array(b.buffer, b.byteOffset, b.length >> 2);
  return new Uint32Array(Uint8Array.from(b).buffer);
}

const ease = (t: number) => t * t * (3 - 2 * t);
