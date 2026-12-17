import { log } from '../../shared';
import type { H264Encoder } from './h264';

const FLOOR = 500;

/**
 * Follows Discord's bandwidth estimate and packet loss for our video, down quickly when the
 * connection struggles and back up slowly, never above the bitrate picked. Each change hands over
 * to a new encoder on a keyframe (no gap).
 */
export class AdaptiveBitrate {
  private changedAt = 0;

  /** `tag` is the log's. */
  constructor(private readonly video: H264Encoder, private readonly tag: string) {}

  /** `ceiling`: the bitrate picked, which is also what is used with `on` false. */
  update(on: boolean, ceiling: number, estimate: number | undefined, loss: number | undefined): void {
    const { video } = this;
    if (!video.running) return;
    const cur = video.kbps ?? ceiling;
    if (!on) {
      if (cur !== ceiling) video.setBitrate(ceiling);
      return;
    }
    const now = Date.now();
    let want = cur;
    let why = '';
    if (loss !== undefined && loss > 0.08) {
      want = cur * 0.75;
      why = `${Math.round(loss * 100)}% loss`;
    } else if (estimate !== undefined && estimate * 0.9 < cur) {
      want = estimate * 0.85;
      why = `estimate ${estimate} kbps`;
    } else if (cur < ceiling && (loss ?? 0) < 0.02 && now - this.changedAt > 8000) {
      want = Math.min(cur * 1.25, estimate !== undefined ? estimate * 0.85 : Infinity);
      why = 'connection recovered';
    }
    want = Math.max(FLOOR, Math.min(ceiling, Math.round(want / 100) * 100));
    if (Math.abs(want - cur) < Math.max(100, cur * 0.1)) return;
    if (now - this.changedAt < (want < cur ? 1500 : 8000)) return;
    if (video.setBitrate(want)) {
      this.changedAt = now;
      log(this.tag, `bitrate ${cur} -> ${want} kbps (${why})`);
    }
  }
}
