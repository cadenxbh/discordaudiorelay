import type { GoLiveLimits } from '../../ui';
import type { GoLiveState } from '../../discord';
import type { SentVideo, ShareHost } from '../../relay';
import { log, sourceName } from '../../shared';
import type { VideoFormat } from '../../video';
import type { Accounts } from '../call/accounts';
import type { AppContext } from '../context';
import type { NowPlaying } from '../songs/nowPlaying';
import type { SongLyrics } from '../songs/songLyrics';
import { StreamPreview } from './streamPreview';
import type { StreamerMode } from '../settings/streamerMode';
import { VideoOutput } from './videoOutput';

/** The visuals, a camera, a screen or a window as a screenshare in the call: starting, stopping, its format, and who watches. */
export class Screenshare {
  private readonly share: ShareHost;
  readonly output: VideoOutput;
  private readonly preview: StreamPreview;
  /** Going live was asked for (until stopped or it fails for good). */
  private wanted = false;
  private wasLive = false;
  /** Who is watching (user ids), and everyone who has, this stream (a new one gets a keyframe). */
  private viewerIds: string[] = [];
  private seenViewers = new Set<string>();
  /** The call that went live by itself on join (once per join). */
  private autoLiveFor?: string;
  /** Follow is moving to this call: whether to go on there. */
  private moving?: { to: string; on: boolean };

  /** Its settings were changed (and saved). */
  onSettingsChanged: () => void = () => {};

  constructor(
    private readonly ctx: AppContext, accounts: Accounts, songs: NowPlaying, lyrics: SongLyrics,
    private readonly streamer: StreamerMode,
  ) {
    const { cfg, ui, relay, directory } = ctx;
    this.share = relay.share;
    const output = this.output = new VideoOutput(ctx, 'golive', songs, lyrics, () => cfg.goLive, () => cfg.lyrics.stream);
    this.preview = new StreamPreview(ctx, accounts, this.share, output);

    // (Its encoded frames go from the studio thread straight to the relay's: see AppContext.)
    output.onShape = (f) => {
      if (this.wanted) this.share.setVideo(f); // tells Discord its size
    };
    output.onError = (message) => this.fail(message);
    output.onNote = (message) => ui.goLive.setState(this.share.state, message);
    output.onSwitch = (ms) => this.preview.refresh(ms + 2000); // the warning depends on the source

    this.share.on('state', (state: GoLiveState, message: string) => this.onState(state, message));
    this.share.on('viewers', (ids: string[]) => this.onViewers(ids));
    this.share.on('feedback', (estimate?: number, loss?: number) => output.feedback(estimate, loss));
    this.share.on('keyframe', () => output.keyframeAsked());
    this.share.on('second', (sent: SentVideo) => this.showStats(sent));

    streamer.onChange(() => this.showViewers());
    relay.on('phase', (phase, _message, moving) => this.onCallPhase(phase, moving));
    directory.on('changed', () => {
      ui.goLive.setLimits(this.limits());
      if (this.viewerIds.length) this.showViewers();
      if (this.wanted) this.applyFormat(); // e.g. the server's boost level changed
    });

    ui.goLive.onToggle = (on) => {
      if (this.moving) this.moving.on = on; // changed by hand on the way
      if (on) this.start();
      else this.stop();
    };
    ui.goLive.onChanged = (s) => {
      if (s.flashWarning !== cfg.goLive.flashWarning) this.preview.refresh();
      this.turnLyrics(cfg.goLive.overlayCorner, s.overlayCorner);
      ctx.save({ goLive: s });
      log('golive', `settings ${s.height}p ${s.fps} fps ${s.kbps ? `${s.kbps} kbps` : 'auto bitrate'}, `
        + `source ${sourceName(s.source)}, ${s.transition} ${s.transitionMs} ms${s.onJoin ? ', live on join' : ''}`);
      if (this.wanted) this.applyFormat();
      this.output.updateOverlays();
      this.onSettingsChanged();
    };
  }

  /** For the problem report. */
  get summary(): string {
    const { state } = this.share;
    return `screenshare ${state}${state === 'live' ? ` (${this.output.current?.height}p ${this.output.current?.fps} fps, ${this.output.encoderName})` : ''}`;
  }

  /** Shows and applies the settings (at start, and when a preset is loaded). */
  applySettings(): void {
    this.applyLyricsSettings();
    this.ctx.ui.goLive.show(this.ctx.cfg.goLive);
    if (this.wanted) this.applyFormat();
  }

  /** A preset was loaded, which may change the preview's warning. */
  refreshPreview(): void {
    this.preview.refresh();
  }

  /** The relay is about to move to another call. `keep`: the screenshare is on there if it is on now, and off if not. */
  moveTo(to: string, keep: boolean): void {
    // (Moving again before it got there: what counts is how it was before.)
    this.moving = keep ? { to, on: this.wanted || !!this.moving?.on } : undefined;
  }

  stop(): void {
    this.wanted = false;
    this.share.stop();
    this.endMedia();
  }

  /** Process exit: never leave ffmpeg running. */
  dispose(): void {
    this.output.dispose();
    this.preview.dispose();
  }

  // ---------- going live ----------

  private start(): void {
    const { ui, relay, directory } = this.ctx;
    const target = relay.active;
    if (!target) return ui.goLive.setState('error', 'Join a call first');
    if (!directory.streamAccess(target).allowed) return this.fail('No permission to stream in this channel (needs Video)');
    this.wanted = true;
    this.applyFormat();
    if (!this.wanted) return;
    this.share.start(target, this.output.current!);
  }

  private fail(message: string): void {
    const { ui } = this.ctx;
    log('golive', message);
    this.wanted = false;
    this.share.stop(false);
    this.endMedia();
    ui.goLive.setState('error', message);
    ui.status.setLive('error', []);
  }

  /** Stops encoding and the stream's sources (the window's background carries on if shown). */
  private endMedia(): void {
    this.output.stop();
    this.preview.stop();
    this.ctx.ui.stream.setStreamStats(undefined);
    if (this.wasLive) this.ctx.sounds.play('streamEnd');
    this.wasLive = false;
  }

  private onCallPhase(phase: string, moving?: boolean): void {
    const { cfg, ui, relay } = this.ctx;
    const call = relay.active;
    ui.goLive.setInCall(phase === 'streaming' || this.share.state !== 'off');
    ui.goLive.setLimits(this.limits());
    if (phase === 'idle' && this.wanted) this.stop();
    if (phase === 'idle') {
      this.autoLiveFor = undefined;
      if (!moving) this.moving = undefined;
    }
    if (phase === 'streaming' && call && this.moving) {
      const { to, on } = this.moving;
      this.moving = undefined;
      if (to === call.id) {
        this.autoLiveFor = to; // as it was, whatever it does when joining
        if (on && !this.wanted) {
          log('golive', 'going on after the move');
          this.start();
        }
      }
    }
    // Go live by itself once per joined call (a manual stop holds until the next join).
    if (phase === 'streaming' && call && cfg.goLive.onJoin && this.autoLiveFor !== call.id) {
      this.autoLiveFor = call.id;
      if (!this.wanted && this.share.state !== 'live' && this.share.state !== 'starting') {
        log('golive', 'going live on join');
        this.start();
      }
    }
  }

  private onState(state: GoLiveState, message: string): void {
    const { ui, relay, directory, sounds } = this.ctx;
    ui.goLive.setState(state, message);
    ui.goLive.setInCall(!!relay.active);
    directory.setSelfStreaming(state === 'live');
    if (state === 'live') {
      this.output.send(); // starts on a keyframe
      this.preview.start();
      if (!this.wasLive) sounds.play('streamStart');
      this.wasLive = true;
    } else if (state === 'off' || state === 'error') {
      this.wanted = false;
      this.endMedia();
      this.viewerIds = [];
      this.seenViewers = new Set();
    }
    this.showViewers();
  }

  // ---------- format and source ----------

  /**
   * What Discord lets this account stream at in the current call. Nitro (and Classic) raise it to
   * 1440p 60; a server at boost level 2 or 3 gives everyone 1080p 60; otherwise 720p 30.
   */
  private limits(): GoLiveLimits {
    const { gateway, relay, directory } = this.ctx;
    const nitro = gateway.premiumType; // 0 none, 1 Classic, 2 Nitro, 3 Basic
    const boost = relay.active ? directory.streamAccess(relay.active).boostTier : 0;
    if (nitro === 1 || nitro === 2) return { maxHeight: 1440, maxFps: 60, note: 'Nitro: up to 1440p at 60 fps' };
    if (boost >= 2) return { maxHeight: 1080, maxFps: 60, note: `Server boost level ${boost}: up to 1080p at 60 fps` };
    return { maxHeight: 720, maxFps: 30, note: `${nitro === 3 ? 'Nitro Basic' : 'No Nitro'}: up to 720p at 30 fps` };
  }

  /** The stream format from the settings, within the limits. Auto bitrate scales with pixels per second. */
  private pickFormat(): VideoFormat {
    const { goLive } = this.ctx.cfg;
    const l = this.limits();
    const height = Math.min(goLive.height, l.maxHeight);
    const fps = Math.min(goLive.fps, l.maxFps);
    const width = Math.round((height * 16) / 9 / 2) * 2;
    const auto = Math.round(Math.min(8000, Math.max(1500, (width * height * fps) / 12000)) / 100) * 100;
    return { width, height, fps, kbps: goLive.kbps || auto };
  }

  /** Brings the picture in line with the settings. */
  private applyFormat(): void {
    this.output.set(this.pickFormat());
  }

  // ---------- overlays ----------

  /** Lyrics that sit with the card and line up with its side keep doing so when it changes sides. */
  private turnLyrics(from: string, to: string): void {
    const { cfg, ui } = this.ctx;
    const side = (corner: string) => (corner.endsWith('left') ? 'left' : 'right');
    if (side(from) === side(to) || cfg.lyrics.streamPlace !== 'card' || cfg.lyrics.streamAlign !== side(from)) return;
    const lyrics = { ...cfg.lyrics, streamAlign: side(to) } as const;
    ui.showLyrics(lyrics);
    ui.onLyricsChanged(lyrics);
  }

  /** The lyrics' look, and whether they are on the screenshare. */
  applyLyricsSettings(): void {
    this.output.applyLyricsSettings();
    this.output.updateOverlays();
  }

  // ---------- viewers and numbers ----------

  private onViewers(ids: string[]): void {
    // Someone new: a keyframe now, so their picture starts at once instead of at the next one.
    const fresh = ids.filter((id) => !this.seenViewers.has(id));
    for (const id of fresh) this.seenViewers.add(id);
    if (fresh.length && this.share.state === 'live') {
      this.output.keyframe();
      log('golive', 'new viewer: keyframe sent early');
    }
    this.viewerIds = ids;
    this.showViewers();
  }

  /** Viewer names for the status bar badge (names may arrive after the ids). */
  private showViewers(): void {
    const { ui, relay, directory } = this.ctx;
    const guildId = relay.active?.guildId;
    ui.status.setLive(this.share.state, this.viewerIds.map((id, i) => this.streamer.person(directory.displayName(id, guildId), i)));
  }

  /** The screenshare section of the health panel, once a second while streaming. */
  private showStats(s: SentVideo): void {
    const { cfg, ui } = this.ctx;
    const f = this.output.current;
    if (this.share.state !== 'live' || !f) return;
    ui.stream.setStreamStats({
      viewers: this.viewerIds.length, width: f.width, height: f.height, fps: f.fps, sentFps: s.fps,
      encoder: this.output.encoderName ?? '–', sentKbps: s.kbps, targetKbps: this.output.kbps ?? f.kbps, pickedKbps: f.kbps,
      adaptive: cfg.goLive.adaptive, estimateKbps: s.estimateKbps, loss: s.loss, dropped: s.dropped,
    });
  }
}
