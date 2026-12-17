import { FFMPEG, IS_LINUX, IS_MAC, run, sourceKind, windowParts } from '../../shared';
import { fitted, PictureCapture, type CaptureFormat, type CaptureInput } from './capture';
import { findScreen, knownScreen, listScreens, type Shown } from './screens';

/** A window is being dragged to another size: wait until it keeps one for this long. */
const SETTLE_MS = 400;

let filters: Promise<string> | undefined;

/** Whether this ffmpeg has Windows' own capture (others take GDI's, which some programs are black in). */
async function hasGraphicsCapture(): Promise<boolean> {
  filters ??= run(FFMPEG, ['-hide_banner', '-filters'], { timeoutMs: 15000 }).then((r) => {
    if (r.code !== 0) filters = undefined; // ffmpeg is missing: ask again once it is installed
    return r.out;
  });
  return /\sgfxcapture\s/.test(await filters);
}

/** Captures a screen, or another program's window (what is inside its frame, also when others cover it). */
export class ScreenCapture extends PictureCapture {
  private found?: Shown;
  private settle?: NodeJS.Timeout;

  protected async input(f: CaptureFormat): Promise<CaptureInput> {
    const it = this.found ??= await this.find();
    const window = sourceKind(this.id) === 'window';
    const about = it.width ? `${it.width}x${it.height}` : '';
    if (IS_MAC) return { args: ['-f', 'avfoundation', '-capture_cursor', '1', '-framerate', String(f.fps), '-i', `${this.id.slice('screen:'.length)}:none`], about, still: true };
    if (IS_LINUX) {
      const display = process.env.DISPLAY!;
      return { about, args: ['-f', 'x11grab', '-framerate', String(f.fps), ...(window
        ? ['-window_id', windowParts(it.id).handle, '-i', display]
        : ['-video_size', `${it.width}x${it.height}`, '-i', `${display}+${it.x},${it.y}`])] };
    }
    if (await hasGraphicsCapture()) {
      const to = fitted(it.width, it.height, f); // scaled on the graphics card, so a big screen is not copied out whole
      const of = window ? `hwnd=${windowParts(it.id).handle}` : `hmonitor=${it.handle}`;
      return {
        about, still: true, out: ['-fps_mode', 'passthrough'],
        // Asked for exactly the wanted rate it gives less; so every picture up to 60, and those too many are left out.
        args: ['-f', 'lavfi', '-i', `gfxcapture=${of}:max_framerate=60:width=${to.width}:height=${to.height}:resize_mode=scale_aspect,`
          + `select=isnan(prev_selected_t)+gte(t-prev_selected_t\\,${(0.9 / f.fps).toFixed(4)}),hwdownload,format=bgra`],
      };
    }
    const gdi = ['-f', 'gdigrab', '-framerate', String(f.fps)];
    return { about: `${about} (GDI)`, args: window ? [...gdi, '-i', `title=${it.name}`]
      : [...gdi, '-offset_x', String(it.x), '-offset_y', String(it.y), '-video_size', `${it.width}x${it.height}`, '-i', 'desktop'] };
  }

  /** Where it is now. */
  private async find(): Promise<Shown> {
    const known = knownScreen(this.id);
    if (known && !known.minimized) return known; // (if it is gone by now, ffmpeg says so)
    const list = await listScreens();
    const it = findScreen(this.id, list);
    const window = sourceKind(this.id) === 'window';
    if (!it) throw new Error(list.problem ?? (window ? 'The window is not open' : 'The screen is not connected'));
    if (it.minimized) throw new Error('The window is minimized');
    return it;
  }

  protected onLine(line: string): void {
    // It was opened at the size it had when it was found, or that has changed since.
    const m = /Capture (?:setup with res|size changed to) (\d+)x(\d+)/.exec(line);
    if (!m || !this.found || +m[1] < 16 || +m[2] < 16) return; // minimized: the last picture stays
    const first = line.includes('setup');
    if (first && Math.abs(+m[1] - this.found.width) < 4 && Math.abs(+m[2] - this.found.height) < 4) return;
    const found = { ...this.found, width: +m[1], height: +m[2] };
    clearTimeout(this.settle);
    this.settle = setTimeout(() => {
      this.found = found;
      void this.reopen();
    }, first ? 0 : SETTLE_MS);
  }

  protected ended(why: string): string {
    return sourceKind(this.id) === 'window' && /capture ended|BadWindow|BadDrawable|find window|opening input/.test(why) ? 'The window was closed' : why;
  }

  async start(f: CaptureFormat): Promise<void> {
    this.found = undefined;
    await super.start(f);
  }

  stop(): void {
    clearTimeout(this.settle);
    super.stop();
  }
}
