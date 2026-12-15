import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAvfoundation } from '../audio/devices';
import { log } from '../log';
import { FFMPEG, FFMPEG_MISSING, IS_LINUX, IS_MAC, run } from '../platform';

/** Frame buffers in rotation: one filling, one in the mixer, up to two queued at the encoder. */
const POOL = 5;

/**
 * The cameras (webcams, capture cards, virtual cameras), by name: DirectShow on Windows,
 * AVFoundation on macOS, V4L2 on Linux.
 */
export async function listCameras(): Promise<string[]> {
  if (IS_LINUX) return v4l2Cameras().map((c) => c.name);
  const { err } = await run(FFMPEG, ['-hide_banner', ...(IS_MAC
    ? ['-f', 'avfoundation', '-list_devices', 'true', '-i', '']
    : ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'])], { timeoutMs: 15000 });
  // macOS lists the screens here too; those are not cameras.
  if (IS_MAC) return [...new Set(parseAvfoundation(err).video.filter((n) => !/^Capture screen \d+$/.test(n)))];
  const names: string[] = [];
  let section = '';
  for (const line of err.split(/\r?\n/)) {
    if (/DirectShow video devices/i.test(line)) section = 'video';
    else if (/DirectShow audio devices/i.test(line)) section = 'audio';
    if (/Alternative name/i.test(line)) continue;
    const m = /"(.+)"(?:\s+\((video|audio|none)\))?\s*$/.exec(line);
    if (!m) continue;
    const kind = m[2] ?? section;
    if (kind === 'video' && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

/** Linux cameras and their device files. A webcam has several; index 0 is the one with pictures. */
function v4l2Cameras(): { name: string; dev: string }[] {
  const root = '/sys/class/video4linux';
  const read = (f: string) => {
    try {
      return readFileSync(f, 'utf8').trim();
    } catch {
      return '';
    }
  };
  let nodes: string[] = [];
  try {
    nodes = readdirSync(root).filter((n) => /^video\d+$/.test(n)).sort((x, y) => Number(x.slice(5)) - Number(y.slice(5)));
  } catch {
    return []; // no cameras
  }
  const out: { name: string; dev: string }[] = [];
  for (const n of nodes) {
    if ((read(join(root, n, 'index')) || '0') !== '0') continue;
    const name = read(join(root, n, 'name')) || n;
    out.push({ name: out.some((c) => c.name === name) ? `${name} (${n})` : name, dev: `/dev/${n}` });
  }
  return out;
}

interface Mode {
  /** 'vcodec' (compressed: mjpeg, h264) or 'pixel_format' (raw). */
  kind: string;
  value: string;
  width: number;
  height: number;
  fps: number;
  /** The rate exactly as the driver lists it (it is wanted back the same). */
  fpsText: string;
}

/** The capture modes a camera offers. `fps` is the stream's rate, for systems that don't list rates. */
async function modes(name: string, dev: string, fps: number): Promise<Mode[]> {
  const ask = async (...args: string[]) => (await run(FFMPEG, ['-hide_banner', ...args], { timeoutMs: 15000 })).err;
  if (IS_LINUX) return parseV4l2Modes(await ask('-f', 'v4l2', '-list_formats', 'all', '-i', dev), fps);
  // AVFoundation lists its modes when asked for a size it doesn't have.
  if (IS_MAC) return parseAvfoundationModes(await ask('-f', 'avfoundation', '-video_size', '1x1', '-i', `${name}:none`));
  const out: Mode[] = [];
  for (const line of (await ask('-list_options', 'true', '-f', 'dshow', '-i', `video=${name}`)).split(/\r?\n/)) {
    const m = /(vcodec|pixel_format)=(\S+)\s+min s=\d+x\d+ fps=[\d.]+ max s=(\d+)x(\d+) fps=([\d.]+)/.exec(line);
    if (m) out.push({ kind: m[1], value: m[2], width: +m[3], height: +m[4], fps: +m[5], fpsText: m[5] });
  }
  return out;
}

/** "[video4linux2,v4l2 @ 0x…] Compressed:  mjpeg :  Motion-JPEG : 1920x1080 1280x720": no rates, so the one wanted. */
export function parseV4l2Modes(text: string, fps: number): Mode[] {
  const out: Mode[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /\]\s*(Raw|Compressed)\s*:\s*(\S+)\s*:.*?:((?:\s+\d+x\d+)+)\s*$/.exec(line);
    if (!m || m[2] === 'Unsupported') continue;
    for (const s of m[3].trim().split(/\s+/)) {
      const [w, h] = s.split('x').map(Number);
      out.push({ kind: m[1] === 'Raw' ? 'pixel_format' : 'vcodec', value: m[2], width: w, height: h, fps, fpsText: String(fps) });
    }
  }
  return out;
}

/** "[avfoundation @ 0x…]   1280x720@[15.000000 30.000000]fps" */
export function parseAvfoundationModes(text: string): Mode[] {
  return [...text.matchAll(/(\d+)x(\d+)@\[([\d.]+) ([\d.]+)\]fps/g)]
    .map((m) => ({ kind: 'pixel_format', value: '', width: +m[1], height: +m[2], fps: +m[4], fpsText: m[4] }));
}

/**
 * The mode that delivers the most of what the stream can use (height and frame rate up to the
 * stream's), then the smallest such, preferring MJPEG (cheap to decode, full rate at high
 * resolutions on most webcams) over raw and H.264.
 */
function pickMode(list: Mode[], height: number, fps: number): Mode | undefined {
  const rank = (m: Mode) => (m.value === 'mjpeg' ? 2 : m.kind === 'pixel_format' ? 1 : 0);
  let best: Mode | undefined;
  let bestScore = -1;
  for (const m of list) {
    const score = Math.min(m.height, height) * Math.min(m.fps, fps);
    const better = score > bestScore || (score === bestScore && best && (
      m.height * m.width < best.height * best.width || (m.height === best.height && rank(m) > rank(best))));
    if (better) {
      best = m;
      bestScore = score;
    }
  }
  return best;
}

export interface CameraFormat {
  width: number;
  height: number;
  fps: number;
}

/**
 * Captures one camera through ffmpeg as BGRA frames at the stream's size (fitted, with black
 * bars for other shapes). Events: 'frame' (bgra: Buffer, atMs: number), 'error' (message).
 */
export class CameraCapture extends EventEmitter {
  private proc?: ChildProcess;
  private pool: Buffer[] = [];
  private next = 0;
  private fill = 0;
  private size = 0;
  private generation = 0;

  constructor(readonly name: string) {
    super();
  }

  async start(f: CameraFormat): Promise<void> {
    this.stop();
    const generation = ++this.generation;
    const dev = IS_LINUX ? v4l2Cameras().find((c) => c.name === this.name)?.dev ?? '' : '';
    if (IS_LINUX && !dev) {
      this.emit('error', 'camera not found');
      return;
    }
    const mode = pickMode(await modes(this.name, dev, f.fps), f.height, f.fps);
    if (generation !== this.generation) return; // stopped or restarted meanwhile
    const input = ['-f', IS_LINUX ? 'v4l2' : IS_MAC ? 'avfoundation' : 'dshow', ...(IS_LINUX || IS_MAC ? [] : ['-rtbufsize', '64M']),
      '-fflags', 'nobuffer', '-flags', 'low_delay'];
    if (mode) {
      if (IS_LINUX) input.push('-input_format', mode.value);
      else if (!IS_MAC) input.push(mode.kind === 'vcodec' ? '-vcodec' : '-pixel_format', mode.value);
      input.push('-video_size', `${mode.width}x${mode.height}`, '-framerate', mode.fpsText);
    }
    input.push('-i', IS_LINUX ? dev : IS_MAC ? `${this.name}:none` : `video=${this.name}`);
    const filters = [
      `scale=${f.width}:${f.height}:force_original_aspect_ratio=decrease:flags=bilinear`,
      `pad=${f.width}:${f.height}:-1:-1:color=black`,
    ];
    // (Linux doesn't say which rate the camera settled on, so it is always evened out there.)
    if (!mode || IS_LINUX || mode.fps > f.fps + 0.5) filters.push(`fps=${f.fps}`);
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', ...input,
      '-vf', filters.join(','), '-pix_fmt', 'bgra', '-f', 'rawvideo', 'pipe:1',
    ];
    log('video', `camera "${this.name}" ${mode ? `${mode.value || 'raw'} ${mode.width}x${mode.height} ${mode.fpsText} fps` : '(default mode)'} -> ${f.width}x${f.height}`);
    this.size = f.width * f.height * 4;
    this.pool = Array.from({ length: POOL }, () => Buffer.allocUnsafeSlow(this.size));
    this.next = 0;
    this.fill = 0;
    const proc = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;
    let stderr = '';
    proc.stderr!.on('data', (c: Buffer) => (stderr = (stderr + c).slice(-2000)));
    proc.stdout!.on('data', (c: Buffer) => this.push(c));
    proc.on('error', (e: NodeJS.ErrnoException) => {
      if (this.proc !== proc) return;
      this.proc = undefined;
      this.emit('error', e.code === 'ENOENT' ? FFMPEG_MISSING : e.message);
    });
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = undefined;
      const why = stderr.trim().split('\n').pop()?.trim() || `capture ended (${code})`;
      log('video', `camera "${this.name}" stopped: ${why}`);
      this.emit('error', why);
    });
  }

  /** Copies the pipe's bytes into whole frames. */
  private push(c: Buffer): void {
    let at = 0;
    while (at < c.length) {
      const frame = this.pool[this.next];
      const n = Math.min(c.length - at, this.size - this.fill);
      c.copy(frame, this.fill, at, at + n);
      this.fill += n;
      at += n;
      if (this.fill === this.size) {
        this.fill = 0;
        this.next = (this.next + 1) % this.pool.length;
        this.emit('frame', frame, performance.now());
      }
    }
  }

  /** Stops capturing (releases the camera). */
  stop(): void {
    this.generation++;
    const proc = this.proc;
    this.proc = undefined;
    proc?.kill();
  }
}
