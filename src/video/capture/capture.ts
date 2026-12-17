import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { trackChild } from '../../audio';
import { FFMPEG, FFMPEG_MISSING, log, sourceName } from '../../shared';

/** Frame buffers in rotation: one filling, one in the mixer, up to two queued at the encoder. */
const POOL = 5;

export interface CaptureFormat {
  width: number;
  height: number;
  fps: number;
}

/** A part of a picture, in pixels. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What ffmpeg is to open. */
export interface CaptureInput {
  args: string[];
  /** Filters before the picture is fitted to the size wanted. */
  filters?: string[];
  /** It gives pictures only when something changes: the last one is repeated in between. */
  still?: boolean;
  /** Options for what comes out. */
  out?: string[];
  /** For the log. */
  about: string;
}

/** Where a picture of this shape sits when fitted into the middle of a bigger one. */
export function fitted(width: number, height: number, into: { width: number; height: number }): Rect {
  const r = Math.min(into.width / width, into.height / height);
  // Even numbers (the encoder needs them), and inside the picture rather than on its edge.
  const even = (full: number, part: number) => {
    if (full - part < 8) return [0, full];
    const start = 2 * Math.ceil((full - part) / 4);
    return [start, full - 2 * start];
  };
  const [x, w] = even(into.width, Math.round(width * r));
  const [y, h] = even(into.height, Math.round(height * r));
  return { x, y, width: w, height: h };
}

/**
 * Captures one source through ffmpeg as BGRA frames at the size wanted: fitted, with black bars
 * around other shapes. Events: 'content' (Rect: where in the frames the picture is, before the
 * first one and when it changes), 'frame' (bgra: Buffer, atMs: number), 'error' (message).
 */
export abstract class PictureCapture extends EventEmitter {
  protected format?: CaptureFormat;
  private proc?: ChildProcess;
  private pool: Buffer[] = [];
  private next = 0;
  private fill = 0;
  /** Frames left out while it was not known where the picture is. */
  private held = 0;
  private generation = 0;
  private content?: Rect;
  private last?: Buffer;
  private lastAt = 0;
  private repeat?: NodeJS.Timeout;

  constructor(readonly id: string) {
    super();
  }

  /** How to open it. Throws an Error that says why not. */
  protected abstract input(f: CaptureFormat): Promise<CaptureInput>;

  /** A line ffmpeg said. */
  protected onLine(_line: string): void {}

  /** ffmpeg ended by itself: why, in words for the user. */
  protected ended(why: string): string {
    return why;
  }

  async start(f: CaptureFormat): Promise<void> {
    this.stop();
    this.format = f;
    await this.open();
  }

  /** Opens it anew (its size changed); the last picture stays on until the next one comes. */
  protected async reopen(): Promise<void> {
    const proc = this.proc;
    this.proc = undefined;
    proc?.kill();
    await this.open();
  }

  private async open(): Promise<void> {
    const f = this.format!;
    const generation = ++this.generation;
    let input: CaptureInput;
    try {
      input = await this.input(f);
    } catch (e) {
      if (generation === this.generation) this.fail((e as Error).message);
      return;
    }
    if (generation !== this.generation) return; // stopped or restarted meanwhile
    const filters = [
      ...input.filters ?? [],
      `scale=${f.width}:${f.height}:force_original_aspect_ratio=decrease:flags=bilinear`,
      `pad=${f.width}:${f.height}:-1:-1:color=black`,
    ];
    // ("level": which lines are errors is said in them, as more is asked for than errors.)
    const args = ['-hide_banner', '-loglevel', 'level+verbose', '-nostats', '-nostdin', ...input.args,
      '-vf', filters.join(','), ...input.out ?? [], '-pix_fmt', 'bgra', '-f', 'rawvideo', 'pipe:1'];
    log('video', `${sourceName(this.id)} ${input.about} -> ${f.width}x${f.height}`);
    const size = f.width * f.height * 4;
    if (this.pool[0]?.length !== size) {
      this.pool = Array.from({ length: POOL }, () => Buffer.allocUnsafeSlow(size));
      this.next = 0;
      this.last = undefined;
    }
    this.fill = 0;
    this.held = 0;
    this.content = undefined;
    clearInterval(this.repeat);
    if (input.still) this.repeat = setInterval(() => this.again(), 1000 / f.fps);

    const proc = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;
    trackChild(proc);
    let rest = '';
    let error = '';
    proc.stderr!.on('data', (c: Buffer) => {
      if (this.proc !== proc) return;
      const lines = (rest + c).split(/[\r\n]+/);
      rest = lines.pop()!.slice(-2000);
      for (const line of lines) {
        if (!this.content) {
          const m = /Stream #0:0.*Video:.*?[, ](\d{2,5})x(\d{2,5})/.exec(line);
          if (m) this.emit('content', (this.content = fitted(+m[1], +m[2], f)));
        }
        if (/\[(error|fatal|panic)\]/.test(line)) error = line.replace(/\[[^\]]* @ [^\]]*\] |\[(error|fatal|panic)\] /g, '');
        this.onLine(line);
      }
    });
    proc.stdout!.on('data', (c: Buffer) => this.proc === proc && this.push(c, size));
    proc.on('error', (e: NodeJS.ErrnoException) => {
      if (this.proc === proc) this.fail(e.code === 'ENOENT' ? FFMPEG_MISSING : e.message);
    });
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      const why = this.ended(error.trim() || `capture ended (${code})`);
      log('video', `${sourceName(this.id)} stopped: ${why}`);
      this.fail(why);
    });
  }

  private fail(message: string): void {
    this.stop();
    this.emit('error', message);
  }

  /** Copies the pipe's bytes into whole frames. */
  private push(c: Buffer, size: number): void {
    let at = 0;
    while (at < c.length) {
      const frame = this.pool[this.next];
      const n = Math.min(c.length - at, size - this.fill);
      c.copy(frame, this.fill, at, at + n);
      this.fill += n;
      at += n;
      if (this.fill < size) return;
      this.fill = 0;
      this.next = (this.next + 1) % this.pool.length;
      if (!this.content) {
        // Not said yet where the picture is (it is, right away). Never said: all of it, then.
        if (++this.held < 10) continue;
        this.emit('content', (this.content = { x: 0, y: 0, width: this.format!.width, height: this.format!.height }));
      }
      this.give(frame);
      if (!this.proc) return; // stopped by whoever got it
    }
  }

  private give(frame: Buffer): void {
    this.last = frame;
    this.lastAt = performance.now();
    this.emit('frame', frame, this.lastAt);
  }

  private again(): void {
    if (this.last && this.format && performance.now() - this.lastAt > 1250 / this.format.fps) this.give(this.last);
  }

  /** Stops capturing (releases the device). */
  stop(): void {
    this.generation++;
    clearInterval(this.repeat);
    const proc = this.proc;
    this.proc = undefined;
    this.last = undefined;
    proc?.kill();
  }
}
