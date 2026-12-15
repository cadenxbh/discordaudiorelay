import { spawn } from 'node:child_process';
import { FFMPEG } from '../platform';


/** One BGRA frame as a JPEG, scaled to `outWidth` wide (aspect kept), through ffmpeg. */
export function jpegFromFrame(frame: Buffer, width: number, height: number, outWidth: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'rawvideo', '-pix_fmt', 'bgra', '-video_size', `${width}x${height}`, '-i', 'pipe:0',
      '-vf', `scale=${outWidth}:-2`, '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', 'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    proc.stdout!.on('data', (c: Buffer) => out.push(c));
    proc.stderr!.on('data', (c: Buffer) => (err += c));
    proc.stdin!.on('error', () => {});
    proc.on('error', reject);
    proc.on('exit', (code) => (code === 0 && out.length ? resolve(Buffer.concat(out)) : reject(new Error(err.trim() || `ffmpeg exited (${code})`))));
    proc.stdin!.end(frame);
  });
}
