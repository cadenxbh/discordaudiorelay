import { api } from '../../discord';
import type { ShareHost } from '../../relay';
import { log } from '../../shared';
import { jpegFromFrame } from '../../video';
import { disposeFlashWarning, flashWarning } from '../../visuals';
import type { Accounts } from '../call/accounts';
import { errorText, type AppContext } from '../context';
import type { VideoOutput } from './videoOutput';

const FIRST_MS = 4000;
const EVERY_MS = 5 * 60 * 1000;
/** Changes to it are sent sooner, but not more often than this. */
const MIN_MS = 15_000;
const WIDTH = 640;

/** Discord's preview of the stream (the image shown before watching): soon after going live, then every 5 min. */
export class StreamPreview {
  private timer?: NodeJS.Timeout;
  private sentAt = 0;

  constructor(
    private readonly ctx: AppContext,
    private readonly accounts: Accounts,
    private readonly share: ShareHost,
    private readonly output: VideoOutput,
  ) {}

  start(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.upload(), FIRST_MS);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Sends a new preview soon: what it should show has changed. */
  refresh(afterMs = 1000): void {
    if (this.share.state !== 'live') return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.upload(), Math.max(afterMs, this.sentAt + MIN_MS - Date.now()));
  }

  dispose(): void {
    disposeFlashWarning();
  }

  /** Uploads a frame of the stream, then schedules the next. */
  private async upload(): Promise<void> {
    const { share } = this;
    const { token } = this.accounts;
    clearTimeout(this.timer);
    const key = share.key;
    if (share.state !== 'live' || !key || !token) return;
    this.timer = setTimeout(() => void this.upload(), EVERY_MS);
    this.sentAt = Date.now();
    const still = await this.output.grab();
    if (!still || share.state !== 'live') return;
    const { frame, size } = still;
    if (still.switching) this.refresh(); // mid-switch: again once that is over
    // Also while switching to or from the visuals, which may be in the picture then.
    const warn = this.ctx.cfg.goLive.flashWarning && still.sources.includes('');
    let banner: string | undefined;
    try {
      if (warn) banner = flashWarning(WIDTH);
    } catch (e) {
      return log('golive', `stream preview not sent: ${errorText(e)}`); // better none than one without the warning
    }
    jpegFromFrame(Buffer.from(frame.buffer), size.width, size.height, WIDTH, banner)
      .then((jpeg) => api('POST', `/streams/${key}/preview`, { thumbnail: `data:image/jpeg;base64,${jpeg.toString('base64')}` }, { Authorization: token }))
      .then(() => log('golive', `stream preview updated${banner ? ' (with the flashing lights warning)' : ''}`))
      .catch((e) => log('golive', `stream preview failed: ${errorText(e)}`));
  }
}
