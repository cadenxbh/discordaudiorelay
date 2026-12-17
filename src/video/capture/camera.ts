import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAvfoundation } from '../../audio';
import { FFMPEG, IS_LINUX, IS_MAC, run } from '../../shared';
import { fitted, PictureCapture, type CaptureFormat, type CaptureInput } from './capture';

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
 * The mode that delivers the most of what the stream can use: pixels once fitted into its picture (so
 * a widescreen mode wins over a 4:3 one, which would have bars at its sides) and frame rate, up to the
 * stream's. Then the smallest such, preferring MJPEG (cheap to decode, full rate at high
 * resolutions on most webcams) over raw and H.264.
 */
export function pickMode(list: Mode[], f: CaptureFormat): Mode | undefined {
  const rank = (m: Mode) => (m.value === 'mjpeg' ? 2 : m.kind === 'pixel_format' ? 1 : 0);
  const area = (m: Mode) => m.width * m.height;
  let best: Mode | undefined;
  let bestScore = -1;
  for (const m of list) {
    const part = fitted(m.width, m.height, f);
    const score = Math.min(area(m), part.width * part.height) * Math.min(m.fps, f.fps);
    if (score > bestScore || (score === bestScore && best && (area(m) < area(best) || (area(m) === area(best) && rank(m) > rank(best))))) {
      best = m;
      bestScore = score;
    }
  }
  return best;
}

/** Captures one camera. */
export class CameraCapture extends PictureCapture {
  protected async input(f: CaptureFormat): Promise<CaptureInput> {
    const name = this.id;
    const dev = IS_LINUX ? v4l2Cameras().find((c) => c.name === name)?.dev ?? '' : '';
    if (IS_LINUX && !dev) throw new Error('camera not found');
    const mode = pickMode(await modes(name, dev, f.fps), f);
    const args = ['-f', IS_LINUX ? 'v4l2' : IS_MAC ? 'avfoundation' : 'dshow', ...(IS_LINUX || IS_MAC ? [] : ['-rtbufsize', '64M']),
      '-fflags', 'nobuffer', '-flags', 'low_delay'];
    if (mode) {
      if (IS_LINUX) args.push('-input_format', mode.value);
      else if (!IS_MAC) args.push(mode.kind === 'vcodec' ? '-vcodec' : '-pixel_format', mode.value);
      args.push('-video_size', `${mode.width}x${mode.height}`, '-framerate', mode.fpsText);
    }
    args.push('-i', IS_LINUX ? dev : IS_MAC ? `${name}:none` : `video=${name}`);
    return {
      args,
      // (Linux doesn't say which rate the camera settled on, so it is always evened out there.)
      filters: !mode || IS_LINUX || mode.fps > f.fps + 0.5 ? [`fps=${f.fps}`] : [],
      about: mode ? `${mode.value || 'raw'} ${mode.width}x${mode.height} ${mode.fpsText} fps` : '(default mode)',
    };
  }
}
