import { appName, MediaWatcher, type MediaSession } from '../../media';
import { log } from '../../shared';
import type { OverlaySong } from '../../visuals';
import type { AppContext } from '../context';
import type { Presence } from './presence';

/**
 * What the system says is playing: the panel under the voice panel, and the song for the stream's
 * overlay, the lyrics and the Discord status. All of them only see the apps the whitelist allows.
 */
export class NowPlaying {
  private readonly media = new MediaWatcher();
  /** Recent covers by key, so switching sessions shows one at once. */
  private readonly covers = new Map<string, Buffer>();
  private sessions: MediaSession[] = [];
  private shownApp?: string;
  /** What uses the current song besides the panel. */
  private readonly neededBy = new Set<string>();

  /** The current song, or its cover, may have changed. */
  onSong: () => void = () => {};

  constructor(private readonly ctx: AppContext, private readonly presence: Presence) {
    const { ui } = ctx;
    this.media.on('sessions', (list: MediaSession[]) => this.onSessions(list));
    this.media.on('cover', (key: string, data: Buffer) => {
      this.covers.set(key, data);
      if (this.covers.size > 20) this.covers.delete(this.covers.keys().next().value!);
      ui.browser.media.setCover(key, data);
      this.onSong();
    });
    ui.browser.media.onAction = (action, app, arg) => this.media.command(action, app, arg);
    ui.onPresenceChanged = (on) => {
      ctx.save({ nowPlayingPresence: on });
      this.show();
    };
    ui.onNowPlayingChanged = (s) => {
      ctx.save({ nowPlaying: { ...ctx.cfg.nowPlaying, ...s } });
      this.apply();
    };
  }

  /** The song for the overlay and lyrics: the one playing (the panel's app first), and where it is now. */
  current(): { s: MediaSession; positionMs: number } | undefined {
    const allowed = this.allowed();
    const s = allowed.find((x) => x.app === this.shownApp && x.status === 'playing')
      ?? allowed.find((x) => x.status === 'playing')
      ?? allowed.find((x) => x.app === this.shownApp && x.status === 'paused');
    if (!s || !s.title) return undefined;
    return { s, positionMs: s.positionMs + (s.status === 'playing' ? Date.now() - s.updatedAt : 0) };
  }

  /** The current song, as the stream's song card wants it. */
  overlaySong(): OverlaySong | undefined {
    const c = this.current();
    if (!c) return undefined;
    const { title, artist, durationMs, coverKey } = c.s;
    return { title, artist, positionMs: c.positionMs, durationMs, coverKey, cover: this.covers.get(coverKey) };
  }

  /** Something (the stream's overlays, the Light Show) needs to know what is playing, also with the panel off. */
  setNeeded(by: string, on: boolean): void {
    if (this.neededBy.has(by) === on) return;
    if (on) this.neededBy.add(by);
    else this.neededBy.delete(by);
    this.apply();
  }

  /** Watches for music while anything shows it. */
  apply(): void {
    const { cfg } = this.ctx;
    if (cfg.nowPlaying.enabled || this.neededBy.size || cfg.lyrics.app) this.media.start();
    else this.media.stop();
    this.show();
  }

  showSaved(): void {
    const { cfg, ui } = this.ctx;
    ui.showNowPlaying(cfg.nowPlaying, cfg.nowPlaying.seen);
  }

  stop(): void {
    this.media.stop();
  }

  /** The media sessions the app may use: with the whitelist on, only the ticked apps. */
  private allowed(): MediaSession[] {
    const np = this.ctx.cfg.nowPlaying;
    return this.sessions.filter((s) => !np.whitelist || np.apps.includes(s.app));
  }

  private onSessions(list: MediaSession[]): void {
    const { cfg } = this.ctx;
    this.sessions = list;
    const fresh = list.filter((s) => !(s.app in cfg.nowPlaying.seen));
    if (fresh.length) {
      for (const s of fresh) {
        cfg.nowPlaying.seen[s.app] = appName(s.app);
        log('media', `new app seen playing: ${s.app}`);
      }
      this.ctx.save();
      this.showSaved();
    }
    this.show();
  }

  private show(): void {
    const { cfg, ui } = this.ctx;
    const allowed = cfg.nowPlaying.enabled ? this.allowed() : [];
    const playing = allowed.filter((s) => s.status === 'playing');
    // Stay on the current app while it plays (or nothing else does); else the first one playing.
    const current = allowed.find((s) => s.app === this.shownApp);
    const pick = current && (current.status === 'playing' || !playing.length) ? current : (playing[0] ?? allowed[0]);
    this.shownApp = pick?.app;
    ui.browser.media.setMedia(pick && { ...pick, appName: appName(pick.app) });
    this.presence.setTrack(pick);
    const cover = pick && this.covers.get(pick.coverKey);
    if (pick && cover) ui.browser.media.setCover(pick.coverKey, cover);
    this.onSong();
  }
}
