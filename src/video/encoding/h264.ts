import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readdirSync } from 'node:fs';
import { trackChild } from '../../audio';
import { FFMPEG, FFMPEG_MISSING, IS_MAC, IS_WIN, log } from '../../shared';
import type { Rect } from '../capture/capture';


export interface VideoFormat {
  width: number;
  height: number;
  fps: number;
  /** Target bitrate, kbps. */
  kbps: number;
}

/** Hardware encoders first (they leave the CPU alone); libx264 always works. */
type EncoderName = 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'h264_vaapi' | 'h264_videotoolbox' | 'libx264';
const ENCODERS: EncoderName[] = IS_WIN ? ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264']
  : IS_MAC ? ['h264_videotoolbox', 'libx264']
    : ['h264_nvenc', 'h264_vaapi', 'libx264']; // VAAPI covers Intel and AMD

/** The first GPU's render node, for VAAPI. */
function renderNode(): string {
  try {
    const n = readdirSync('/dev/dri').filter((f) => f.startsWith('renderD')).sort()[0];
    if (n) return `/dev/dri/${n}`;
  } catch {
    // no GPU devices: VAAPI fails to start and the next encoder is tried
  }
  return '/dev/dri/renderD128';
}

let available: Promise<EncoderName[]> | undefined;

/** The H.264 encoders this ffmpeg build has, in order of preference (asked once). */
function encoders(): Promise<EncoderName[]> {
  available ??= new Promise((resolve) => {
    execFile(FFMPEG, ['-hide_banner', '-encoders'], { windowsHide: true }, (err, stdout) => {
      if (err) available = undefined; // ffmpeg is missing: ask again once it is installed
      const list = ENCODERS.filter((e) => e === 'libx264' || new RegExp(`\\s${e}\\s`).test(stdout ?? ''));
      resolve(list);
    });
  });
  return available;
}

/** Encoder settings (`scale`: filters the pictures go through first): constant bitrate, no B-frames, a keyframe every 2 s, an access unit delimiter per frame. */
function encoderArgs(name: EncoderName, f: VideoFormat, scale: string[]): string[] {
  const rate = [`-b:v`, `${f.kbps}k`, '-maxrate', `${f.kbps}k`, '-bufsize', `${Math.max(100, Math.round(f.kbps / 2))}k`];
  const gop = ['-g', String(f.fps * 2), '-bf', '0'];
  const vf = scale.length ? ['-vf', scale.join(',')] : [];
  switch (name) {
    case 'h264_nvenc': // takes BGRA directly: the color conversion happens on the GPU
      return [...vf, '-c:v', name, '-preset', 'p4', '-tune', 'll', '-rc', 'cbr', '-zerolatency', '1', '-delay', '0',
        '-profile:v', 'baseline', '-aud', '1', '-forced-idr', '1', ...rate, ...gop];
    case 'h264_qsv':
      return [...vf, '-pix_fmt', 'nv12', '-c:v', name, '-preset', 'veryfast', '-low_power', '0', '-profile:v', 'baseline',
        '-aud', '1', '-async_depth', '1', '-forced_idr', '1', ...rate, ...gop];
    case 'h264_amf':
      return [...vf, '-pix_fmt', 'nv12', '-c:v', name, '-usage', 'ultralowlatency', '-quality', 'speed', '-rc', 'cbr',
        '-profile:v', 'constrained_baseline', '-aud', '1', '-forced_idr', '1', ...rate, ...gop];
    case 'h264_vaapi':
      return ['-vaapi_device', renderNode(), '-vf', [...scale, 'format=nv12,hwupload'].join(','), '-c:v', name, '-rc_mode', 'CBR',
        '-profile:v', 'constrained_baseline', '-aud', '1', '-async_depth', '1', ...rate, ...gop];
    case 'h264_videotoolbox': // forced keyframes are always IDR here; it has no delimiter option (see bitstream filters)
      return [...vf, '-pix_fmt', 'nv12', '-c:v', name, '-realtime', '1', '-profile:v', 'baseline', ...rate, ...gop];
    default:
      return [...vf, '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'superfast', '-tune', 'zerolatency',
        '-profile:v', 'baseline', '-forced-idr', '1', '-x264-params', 'aud=1', ...rate, ...gop];
  }
}

/** The frames given, and the part of them that is encoded. */
interface Input {
  width: number;
  height: number;
  part: Rect;
}

/** One ffmpeg encoding process, with the capture times of the frames inside it, oldest first. */
interface Pipe {
  proc: ChildProcess;
  parser: AnnexB;
  /** Frames handed over but not yet written through (dropped beyond 2: never queue latency). */
  pending: number;
  times: number[];
  framesOut: number;
  started: number;
  format: VideoFormat;
  from: Input;
}

/** How long a standby encoder may take to produce its handover keyframe before it is dropped. */
const HANDOVER_MS = 4000;

/**
 * Raw BGRA frames in, H.264 out (Annex B, one access unit per frame), through an ffmpeg process.
 * Tries the hardware encoders this ffmpeg has, falling back to the next when one fails to start.
 *
 * keyframe() gets a keyframe out soon without disturbing the stream: a second process starts on
 * the same frames, makes its first frames keyframes, and takes over at the first of those newer
 * than what has gone out; the old process then ends.
 * Events: 'frame' (accessUnit: Buffer, keyframe: boolean, atMs: number), 'encoder' (name), 'error' (message).
 */
export class H264Encoder extends EventEmitter {
  private cur?: Pipe;
  private standby?: Pipe;
  private standbyTimer?: NodeJS.Timeout;
  private format?: VideoFormat;
  private from?: Input;
  private name?: EncoderName;
  private failed = new Set<EncoderName>();
  /** Capture time of the last frame out (frames only go forward across a handover). */
  private lastAt = -Infinity;

  get running(): boolean {
    return !!this.cur;
  }

  get encoder(): string | undefined {
    return this.name;
  }

  /** Starts (or restarts with a new format). `part` (else all) of the frames given, of the size `from`, is scaled to it. */
  async start(format: VideoFormat, from: { width: number; height: number } = format,
    part: Rect = { x: 0, y: 0, width: from.width, height: from.height }): Promise<void> {
    this.stop();
    this.format = format;
    this.from = { width: from.width, height: from.height, part };
    const list = (await encoders()).filter((e) => !this.failed.has(e));
    if (this.format !== format) return; // restarted or stopped meanwhile
    const name = list[0] ?? 'libx264';
    this.name = name;
    this.lastAt = -Infinity;
    log('video', `encoder ${name} ${part.width === format.width && part.height === format.height ? '' : `${part.width}x${part.height} -> `}${format.width}x${format.height} ${format.fps} fps ${format.kbps} kbps`);
    this.cur = this.spawn(name, format, this.from, false);
    this.emit('encoder', name);
  }

  /** The part of the frames it encodes, or is about to; undefined while off. */
  get part(): Rect | undefined {
    return this.format && (this.standby?.from ?? this.from)?.part;
  }

  /** The bitrate now (after any change), kbps. */
  get kbps(): number | undefined {
    return this.format?.kbps;
  }

  /** Asks for a keyframe soon (a new viewer can start at once). False if one is already coming. */
  keyframe(): boolean {
    return this.handover(this.format, 'keyframe asked for');
  }

  /**
   * Changes the bitrate without a gap: a standby encoder at the new rate takes over on a
   * keyframe. False if a handover is already under way (ask again later).
   */
  setBitrate(kbps: number): boolean {
    if (!this.format || kbps === this.format.kbps) return false;
    return this.handover({ ...this.format, kbps }, `bitrate to ${kbps} kbps`);
  }

  /** Encodes another part of the frames, at another size, in the same way. False if a handover is already under way. */
  reshape({ width, height }: VideoFormat, part: Rect): boolean {
    const { format, from } = this;
    if (!format || !from) return false;
    return this.handover({ ...format, width, height }, `picture now ${width}x${height}`, { ...from, part });
  }

  private handover(format: VideoFormat | undefined, why: string, from = this.from): boolean {
    if (!this.cur || this.standby || !format || !from || !this.name) return false;
    log('video', `${why}: starting a standby encoder`);
    this.standby = this.spawn(this.name, format, from, true);
    this.standbyTimer = setTimeout(() => {
      if (!this.standby) return;
      log('video', 'standby encoder gave no keyframe in time; dropped');
      this.end(this.standby);
      this.standby = undefined;
    }, HANDOVER_MS);
    return true;
  }

  private spawn(name: EncoderName, format: VideoFormat, from: Input, standby: boolean): Pipe {
    const { x, y, width, height } = from.part;
    const scale = [
      ...(width === from.width && height === from.height ? [] : [`crop=${width}:${height}:${x}:${y}`]),
      ...(width === format.width && height === format.height ? [] : [`scale=${format.width}:${format.height}:flags=bilinear`]),
    ];
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostats',
      '-f', 'rawvideo', '-pix_fmt', 'bgra', '-video_size', `${from.width}x${from.height}`, '-framerate', String(format.fps),
      '-i', 'pipe:0',
      ...encoderArgs(name, format, scale),
      // A standby encoder makes every few of its first 0.6 s of frames a keyframe: one of them
      // is the first newer than what has gone out (it starts behind by its start-up time) and
      // takes over. The rest are a brief cost in quality.
      ...(standby ? ['-force_key_frames', `expr:lt(n,${Math.round(format.fps * 0.6)})*not(mod(n,${Math.max(3, Math.round(format.fps / 8))}))`] : []),
      // SPS and PPS before every keyframe, so a viewer joining mid-stream can start decoding.
      // VideoToolbox can't write the delimiters the parser splits on, so a filter adds them.
      '-bsf:v', `${name === 'h264_videotoolbox' ? 'h264_metadata=aud=insert,' : ''}dump_extra=freq=keyframe`,
      '-flush_packets', '1', '-f', 'h264', 'pipe:1',
    ];
    const proc = spawn(FFMPEG, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    trackChild(proc);
    const pipe: Pipe = {
      proc,
      parser: new AnnexB((au, key) => this.unit(pipe, au, key)),
      pending: 0,
      times: [],
      framesOut: 0,
      started: performance.now(),
      format,
      from,
    };
    let stderr = '';
    proc.stderr!.on('data', (c: Buffer) => (stderr = (stderr + c).slice(-2000)));
    proc.stdout!.on('data', (c: Buffer) => pipe.parser.push(c));
    proc.stdin!.on('error', () => {}); // EPIPE when it exits; reported by 'exit'
    proc.on('error', (e: NodeJS.ErrnoException) => {
      if (this.cur !== pipe) return this.dropStandby(pipe);
      this.cur = undefined;
      this.emit('error', e.code === 'ENOENT' ? FFMPEG_MISSING : e.message);
    });
    proc.on('exit', (code) => {
      if (this.cur !== pipe) return this.dropStandby(pipe);
      this.cur = undefined;
      const why = stderr.trim().split('\n').pop() || `exited (${code})`;
      log('video', `encoder ${name} stopped: ${why}`);
      // A hardware encoder that dies before producing anything is not usable here: try the next.
      if (name !== 'libx264' && pipe.framesOut === 0 && performance.now() - pipe.started < 5000 && this.format) {
        this.failed.add(name);
        log('video', `${name} unavailable, trying the next encoder`);
        void this.start(this.format, from, from.part);
        return;
      }
      this.emit('error', `video encoder: ${why}`);
    });
    return pipe;
  }

  private dropStandby(pipe: Pipe): void {
    if (this.standby !== pipe) return;
    clearTimeout(this.standbyTimer);
    this.standby = undefined;
  }

  /** An access unit out of a process. */
  private unit(pipe: Pipe, au: Buffer, key: boolean): void {
    pipe.framesOut++;
    const at = pipe.times.shift() ?? performance.now();
    if (pipe === this.standby) {
      if (!key || at <= this.lastAt) return; // behind what has gone out: not usable yet
      const old = this.cur;
      clearTimeout(this.standbyTimer);
      this.cur = pipe;
      this.standby = undefined;
      this.format = pipe.format;
      this.from = pipe.from;
      if (old) this.end(old);
      log('video', `standby encoder took over on a keyframe after ${Math.round(performance.now() - pipe.started)} ms`);
    } else if (pipe !== this.cur) {
      return; // the process just replaced: its last frames are not needed
    }
    this.lastAt = at;
    this.emit('frame', au, key, at);
  }

  /**
   * Queues one BGRA frame (width x height x 4 bytes), captured at `atMs`. Returns false if the
   * encoder on air dropped it (busy).
   */
  write(frame: Buffer, atMs: number): boolean {
    if (this.standby) this.feed(this.standby, frame, atMs);
    return this.cur ? this.feed(this.cur, frame, atMs) : false;
  }

  private feed(pipe: Pipe, frame: Buffer, atMs: number): boolean {
    const stdin = pipe.proc.stdin;
    if (!stdin || !stdin.writable || pipe.pending >= 2) return false;
    pipe.pending++;
    pipe.times.push(atMs);
    stdin.write(frame, () => pipe.pending--);
    return true;
  }

  /** Ends a process: it finishes its input, then is killed if it lingers. */
  private end(pipe: Pipe): void {
    pipe.proc.stdin?.end();
    setTimeout(() => pipe.proc.exitCode === null && pipe.proc.kill(), 1000);
  }

  /** Stops the encoder. */
  stop(): void {
    const { cur, standby } = this;
    this.cur = undefined;
    this.standby = undefined;
    clearTimeout(this.standbyTimer);
    this.format = undefined;
    if (cur) this.end(cur);
    if (standby) this.end(standby);
  }
}

/**
 * Splits an Annex B byte stream into access units, using the access unit delimiters (NAL type 9)
 * the encoder writes before each frame. A unit is complete when the next delimiter arrives.
 */
class AnnexB {
  private buf: Buffer = Buffer.alloc(0);
  private nals: Buffer[] = [];

  constructor(private readonly onUnit: (au: Buffer, keyframe: boolean) => void) {}

  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let start = startCode(this.buf, 0);
    if (start < 0) return;
    for (;;) {
      const next = startCode(this.buf, start + 3);
      if (next < 0) break;
      this.nal(this.buf.subarray(start, next));
      start = next;
    }
    this.buf = Buffer.from(this.buf.subarray(start)); // the last NAL may still be incomplete
  }

  /** One NAL unit, with its start code. */
  private nal(nal: Buffer): void {
    const h = nal[2] === 1 ? 3 : 4;
    const type = nal[h] & 0x1f;
    if (type === 9) {
      this.flush();
      return; // the delimiter itself is not sent
    }
    // Normalise to 4-byte start codes.
    this.nals.push(h === 4 ? nal : Buffer.concat([Buffer.from([0]), nal]));
  }

  private flush(): void {
    if (!this.nals.length) return;
    const key = this.nals.some((n) => (n[4] & 0x1f) === 5);
    const au = Buffer.concat(this.nals);
    this.nals = [];
    this.onUnit(au, key);
  }
}

/** Index of the next 00 00 01 (or 00 00 00 01, returning its first zero) at or after `from`, or -1. */
function startCode(b: Buffer, from: number): number {
  for (let i = from; i + 2 < b.length; i++) {
    if (b[i + 2] > 1) {
      i += 2;
      continue;
    }
    if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) return i > 0 && b[i - 1] === 0 && i - 1 >= from ? i - 1 : i;
  }
  return -1;
}
