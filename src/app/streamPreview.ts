import { api, type GoLive } from '../discord';
import { log } from '../shared';
import { jpegFromFrame, type VideoMixer } from '../video';
import { disposeFlashWarning, flashWarning } from '../visuals';
import type { Accounts } from './accounts';
import { errorText, type AppContext } from './context';
import type { PictureSize } from './videoSources';

const FIRST_MS = 4000;
const EVERY_MS = 5 * 60 * 1000;
/** Changes to it are sent sooner, but not more often than this. */
const MIN_MS = 15_000;
const WIDTH = 640;

/** Discord's preview of the stream (the image shown before watching): soon after going live, then every 5 min. */
export class StreamPreview {
  /** The last frame sent to the encoder, and its size. */
  private frame?: Buffer;
  private size?: PictureSize;
  private timer?: NodeJS.Timeout;
  private sentAt = 0;

  constructor(
    private readonly ctx: AppContext,
    private readonly accounts: Accounts,
    private readonly share: GoLive,
    private readonly mixer: VideoMixer,
  ) {}

  setFrame(frame: Buffer, size: PictureSize): void {
    this.frame = frame;
    this.size = size;
  }

  start(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.upload(), FIRST_MS);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.frame = undefined;
    this.size = undefined;
  }

  /** Sends a new preview soon: what it should show has changed. */
  refresh(afterMs = 1000): void {
    if (this.share.state !== 'live') return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.upload(), Math.max(afterMs, this.sentAt + MIN_MS - Date.now()));
  }

  dispose(): void {
    disposeFlashWarning();
  }

  /** Uploads a frame of the stream, then schedules the next. */
  private upload(): void {
    const { share, mixer, frame, size } = this;
    const { token } = this.accounts;
    clearTimeout(this.timer);
    const key = share.key;
    if (share.state !== 'live' || !key || !size || !frame || !token) return;
    this.timer = setTimeout(() => this.upload(), EVERY_MS);
    this.sentAt = Date.now();
    if (mixer.current !== mixer.target) this.refresh(); // mid-switch: again once that is over
    // Also while switching to or from the visuals, which may be in the picture then.
    const warn = this.ctx.cfg.goLive.flashWarning && (mixer.current === '' || mixer.target === '');
    let banner: string | undefined;
    try {
      if (warn) banner = flashWarning(WIDTH);
    } catch (e) {
      return log('golive', `stream preview not sent: ${errorText(e)}`); // better none than one without the warning
    }
    jpegFromFrame(Buffer.from(frame), size.width, size.height, WIDTH, banner)
      .then((jpeg) => api('POST', `/streams/${key}/preview`, { thumbnail: `data:image/jpeg;base64,${jpeg.toString('base64')}` }, { Authorization: token }))
      .then(() => log('golive', `stream preview updated${banner ? ' (with the flashing lights warning)' : ''}`))
      .catch((e) => log('golive', `stream preview failed: ${errorText(e)}`));
  }
}
