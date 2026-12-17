import { appName, type MediaSession } from '../../media';
import { log } from '../../shared';
import type { AppContext } from '../context';

/** Discord limits presence updates. */
const EVERY_MS = 5000;

/**
 * What the account's profile shows: its status, and "Listening to <track>". The track is sent only
 * when it or its play state changes, and at most every EVERY_MS.
 */
export class Presence {
  private key = '';
  private start = 0;
  private timer?: NodeJS.Timeout;
  private sentAt = 0;

  constructor(private readonly ctx: AppContext) {
    const { ui, gateway } = ctx;
    ui.browser.account.onStatusChanged = (status, text) => {
      ctx.save({ presenceStatus: status, customStatus: text });
      gateway.setStatus(status, text);
      log('app', `status ${status}${text ? ' with custom text' : ''}`);
    };
  }

  showSaved(): void {
    const { cfg, ui, gateway } = this.ctx;
    ui.showPresence(cfg.nowPlayingPresence);
    ui.browser.account.showStatus(cfg.presenceStatus, cfg.customStatus);
    gateway.setStatus(cfg.presenceStatus, cfg.customStatus);
  }

  /** The track the Now Playing panel shows (so its whitelist applies here too). */
  setTrack(s: MediaSession | undefined): void {
    const { cfg, gateway } = this.ctx;
    const playing = cfg.nowPlayingPresence && s?.status === 'playing' && s.title ? s : undefined;
    const key = playing ? `${playing.app}|${playing.title}|${playing.artist}` : '';
    // When the track started, by the player's clock: moves when you seek.
    const start = playing ? Date.now() - (playing.positionMs + (Date.now() - playing.updatedAt)) : 0;
    if (key === this.key && Math.abs(start - this.start) < 3000) return;
    this.key = key;
    this.start = start;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.sentAt = Date.now();
      if (!playing) return gateway.setActivities([]);
      gateway.setActivities([{
        type: 2, // Listening
        name: playing.title.slice(0, 128),
        details: playing.title.slice(0, 128),
        state: (playing.artist || appName(playing.app)).slice(0, 128),
        ...(playing.durationMs > 0 ? { timestamps: { start, end: start + playing.durationMs } } : {}),
      }]);
    }, Math.max(0, this.sentAt + EVERY_MS - Date.now()));
  }
}
