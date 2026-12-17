import type { LyricsSource } from '../../ui';
import { lineAt, LyricsFinder, type Lyrics } from '../../lyrics';
import { log } from '../../shared';
import type { AppContext } from '../context';
import type { NowPlaying } from './nowPlaying';

/** The current song's synced lyrics, looked up when the song changes: for the app's panel and the stream. */
export class SongLyrics {
  private readonly finder = new LyricsFinder();
  /** The song the lyrics are for, and its lyrics once found. */
  private song = '';
  private found?: Lyrics;
  private looking = false;

  /** The lyrics settings changed (already saved). */
  onSettingsChanged: () => void = () => {};

  constructor(private readonly ctx: AppContext, private readonly songs: NowPlaying) {
    const { ui } = ctx;
    ui.browser.lyrics.setSource(() => this.panelSource());
    ui.onLyricsChanged = (l) => {
      ctx.save({ lyrics: l });
      log('lyrics', `app ${l.app ? `on, ${l.appBefore}+1+${l.appAfter} lines, ${l.appSize}` : 'off'}; `
        + `screenshare ${l.stream ? `on, ${l.streamBefore}+1+${l.streamAfter} lines` : 'off'}; ${l.animation} scroll, ${l.fill} highlight, `
        + `background vocals ${l.backing}, wrap ${l.wrap ? 'on' : 'off'}; timing ${l.offsetMs} ms`);
      songs.apply();
      this.onSettingsChanged();
    };
  }

  /**
   * The current song's timed lines, the one being sung (-1 before the first) and the timing-adjusted
   * position. Only songs from the apps Now Playing allows (its whitelist) get lyrics.
   */
  state(): { key: string; lines: Lyrics['lines']; index: number; ms: number } | undefined {
    const c = this.songs.current();
    if (!c) return undefined;
    const { app, title, artist, album, durationMs } = c.s;
    const key = [app, title, artist, Math.round(durationMs / 1000)].join('\u0001');
    if (key !== this.song) {
      this.song = key;
      this.found = undefined;
      this.looking = true;
      log('lyrics', 'looking up lyrics for the current song');
      void this.finder.find({ title, artist, album, durationMs }).then((l) => {
        if (this.song !== key) return;
        this.found = l;
        this.looking = false;
      });
    }
    const lines = this.found?.lines;
    if (!lines?.length) return undefined;
    const ms = c.positionMs - this.ctx.cfg.lyrics.offsetMs;
    return { key, lines, index: lineAt(lines, ms), ms };
  }

  /** What the app's lyrics panel shows (asked each frame while it is on). */
  private panelSource(): LyricsSource {
    if (!this.songs.current()) return { message: 'Nothing playing' };
    const st = this.state();
    if (st) return st;
    return { message: this.looking ? 'Looking up lyrics…' : this.found?.instrumental ? 'Instrumental' : 'No synced lyrics for this song' };
  }
}
