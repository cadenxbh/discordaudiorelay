import type { Config } from '../settings';
import type { VideoPreviewRequest } from '../ui';
import type { AppContext } from './context';
import type { NowPlaying } from './nowPlaying';
import type { SongLyrics } from './songLyrics';
import { pictureKey, VideoOutput } from './videoOutput';
import type { VideoSources } from './videoSources';

type Which = 'goLive' | 'camera';
const BOTH: Which[] = ['goLive', 'camera'];

/**
 * What people see of the screenshare and the camera, for the Preferences window, with the edits made
 * there. A picture that goes out anyway is shown as it is; only one that does not is made here,
 * without encoding it, and only while the window shows it.
 */
export class VideoPreviews {
  private readonly own: Record<Which, VideoOutput>;
  /** What is previewed now, and what each picture was last made from. */
  private want?: VideoPreviewRequest;
  private readonly last: Record<Which, { settings: Config['goLive'] | Config['camera']; lyricsOn: boolean }>;
  private lyrics: Config['lyrics'];
  private readonly notes: Partial<Record<Which, string>> = {};
  private stale = false;

  constructor(
    private readonly ctx: AppContext, private readonly sources: VideoSources, songs: NowPlaying, lyrics: SongLyrics,
    private readonly live: Record<Which, VideoOutput>,
  ) {
    const { cfg, ui } = ctx;
    this.last = { goLive: { settings: cfg.goLive, lyricsOn: false }, camera: { settings: cfg.camera, lyricsOn: false } };
    this.lyrics = cfg.lyrics;
    const make = (which: Which) => {
      const out = new VideoOutput(ctx, `preview-${which}`, sources, songs, lyrics, () => this.last[which].settings, () => this.last[which].lyricsOn,
        { follows: true, lyricsLook: () => this.lyrics });
      out.onNote = (message) => this.note(which, message);
      out.onError = (message) => {
        out.stop();
        this.note(which, message);
      };
      return out;
    };
    this.own = { goLive: make('goLive'), camera: make('camera') };
    for (const which of BOTH) live[which].onChange = () => this.refresh();
    ui.onVideoPreview = (want) => {
      this.want = want;
      for (const which of BOTH) delete this.notes[which];
      this.refresh();
    };
  }

  /** Process exit. */
  dispose(): void {
    for (const which of BOTH) this.own[which].dispose();
  }

  /** Once for however many changes. */
  private refresh(): void {
    if (this.stale) return;
    this.stale = true;
    setImmediate(() => {
      this.stale = false;
      this.apply();
    });
  }

  private apply(): void {
    const { want, live, own } = this;
    const { ui } = this.ctx;
    /** Who gets the pictures of each output. */
    const taps = new Map<VideoOutput, Which[]>();
    const tap = (out: VideoOutput, which: Which) => void taps.set(out, [...(taps.get(out) ?? []), which]);
    const made = new Map<string, VideoOutput>();
    if (want) this.lyrics = want.lyrics;
    for (const which of BOTH) {
      const w = want?.[which];
      if (!w) continue;
      this.last[which] = w;
      const key = pictureKey(w.settings, w.lyricsOn, this.lyrics);
      const out = BOTH.map((x) => live[x]).find((o) => o.showing === key) ?? made.get(key) ?? own[which];
      if (out === own[which]) made.set(key, out);
      tap(out, which);
    }
    for (const out of [...BOTH.map((x) => live[x]), ...BOTH.map((x) => own[x])]) {
      const to = taps.get(out);
      out.onTap = to && ((frame, size) => to.forEach((which) => ui.videoPreview.frame(which, frame, size.width, size.height)));
    }
    // The ones to show first: a camera both use then stays open.
    for (const which of BOTH) if (taps.has(own[which])) this.run(own[which]);
    for (const which of BOTH) if (!taps.has(own[which]) && own[which].current) own[which].stop();
    this.showTexts();
  }

  private run(out: VideoOutput): void {
    const { background } = this.ctx.ui;
    // Where the Light Show is on screen it is drawn once for both, so not at less than it needs there.
    out.set(background.onScreen
      ? { width: 1280, height: 720, fps: Math.max(30, this.ctx.cfg.background.fps), kbps: 0 }
      : { width: 640, height: 360, fps: 30, kbps: 0 });
    out.applyLyricsSettings();
    out.updateOverlays();
  }

  private note(which: Which, message: string): void {
    this.notes[which] = message;
    this.showTexts();
  }

  private showTexts(): void {
    for (const which of BOTH) {
      const w = this.want?.[which];
      if (!w) continue;
      const out = this.live[which];
      const text = !out.current ? 'Off now. This is how it will look.'
        : out.showing === pictureKey(w.settings, w.lyricsOn, this.lyrics) ? 'On now: this is what people see.'
          : 'Your changes. People see them once you press Apply.';
      this.ctx.ui.videoPreview.setText(which, this.notes[which] ?? text);
    }
  }
}
