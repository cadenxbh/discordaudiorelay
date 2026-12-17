import { cameraPicture, type Config } from '../../settings';
import type { GoLiveLimits, GoLiveState } from '../../ui';
import { log, sourceName } from '../../shared';
import type { AppContext } from '../context';
import type { NowPlaying } from '../songs/nowPlaying';
import type { SongLyrics } from '../songs/songLyrics';
import { VideoOutput } from './videoOutput';

/** What Discord's clients film at, for every account. */
const LIMITS: GoLiveLimits = { maxHeight: 720, maxFps: 30, note: 'Discord shows cameras at up to 720p at 30 fps' };
/** Discord says nothing when it does not let the camera on (e.g. a channel's limit of people with video). */
const ANSWER_MS = 8000;

/**
 * The account's camera in the call. It shows what the screenshare can: the visuals, a camera, a screen or a window,
 * with the song and lyrics over it. The video goes out with the call's audio, on the relay's thread.
 */
export class Camera {
  readonly output: VideoOutput;
  private state: GoLiveState = 'off';
  private answerTimer?: NodeJS.Timeout;
  /** The call it went on in by itself (once per join). */
  private autoFor?: string;
  /** Follow is moving to this call: whether it stays as it is. */
  private moving?: { to: string; keep: boolean };

  constructor(private readonly ctx: AppContext, songs: NowPlaying, lyrics: SongLyrics) {
    const { ui, relay, gateway, directory } = ctx;
    const output = this.output = new VideoOutput(ctx, 'camera', songs, lyrics, () => this.settings, () => this.settings.lyrics);
    // (Its encoded frames go from the studio thread straight to the relay's: see AppContext.)
    output.onShape = (f) => {
      if (this.on) relay.setCamera(f);
    };
    output.onError = (message) => this.fail(message);
    output.onNote = (message) => ui.camera.setState(this.state, message);

    ui.camera.setLimits(LIMITS);
    ui.camera.onToggle = (on) => (on ? this.start() : this.stop());
    ui.camera.onChanged = (s) => {
      ctx.save({ camera: s });
      log('camera', s.same ? 'settings: the same as the screenshare' : `settings ${s.height}p ${s.fps} fps ${s.kbps ? `${s.kbps} kbps` : 'auto bitrate'}, source ${sourceName(s.source)}${s.onJoin ? ', on when joining' : ''}`);
      if (this.on) this.applyFormat();
      output.updateOverlays();
    };

    gateway.on('dispatch', (t: string, d: any) => {
      if (t === 'VOICE_STATE_UPDATE' && d?.user_id === gateway.userId && d.channel_id) this.onVoiceState(!!d.self_video);
    });
    relay.on('phase', (phase, _message, moving) => this.onCallPhase(phase, moving));
    relay.on('cameraFeedback', (estimate?: number, loss?: number) => output.feedback(estimate, loss));
    relay.on('cameraKeyframe', () => output.keyframeAsked());
    relay.on('health', (h) => this.showStats(h.camera));
    directory.on('changed', () => {
      // Lost the permission to film here.
      if (this.on && relay.active && !directory.streamAccess(relay.active).allowed) this.fail('No permission to use a camera in this channel (needs Video)');
    });
  }

  /** The settings in effect: its own, or the screenshare's. */
  private get settings(): Config['camera'] {
    return cameraPicture(this.ctx.cfg);
  }

  /** The screenshare's settings changed: the camera may go by them too. */
  screenshareChanged(): void {
    if (!this.ctx.cfg.camera.same) return;
    if (this.on) this.applyFormat();
    this.output.updateOverlays();
  }

  private get on(): boolean {
    return this.state === 'live' || this.state === 'starting';
  }

  /** For the problem report. */
  get summary(): string {
    const f = this.output.current;
    return `camera ${this.state === 'live' ? `on (${f?.height}p ${f?.fps} fps, ${this.output.encoderName})` : this.state}`;
  }

  /** Shows and applies the settings (at start, and when a preset is loaded). */
  applySettings(): void {
    this.ctx.ui.camera.show(this.ctx.cfg.camera);
    this.applyLyricsSettings();
    if (this.on) this.applyFormat();
  }

  /** The lyrics' look, and whether they are over the camera's picture. */
  applyLyricsSettings(): void {
    this.output.applyLyricsSettings();
    this.output.updateOverlays();
  }

  /** The relay is about to move to another call. `keep`: the camera is on there if it is on now, and off if not. */
  moveTo(to: string, keep: boolean): void {
    this.moving = { to, keep };
  }

  stop(): void {
    if (!this.on) return;
    this.end();
    this.setState('off', 'Camera off');
  }

  dispose(): void {
    this.output.dispose();
  }

  private start(): void {
    const { ui, relay, directory } = this.ctx;
    const call = relay.active;
    if (!call) return ui.camera.setState('error', 'Join a call first');
    if (!directory.streamAccess(call).allowed) return this.fail('No permission to use a camera in this channel (needs Video)');
    this.setState('starting', 'Turning the camera on…');
    this.applyFormat();
    if (this.on) this.waitForAnswer();
  }

  /** Discord's word on this account: the camera is on, or not. */
  private onVoiceState(video: boolean): void {
    if (video && this.state === 'starting') {
      clearTimeout(this.answerTimer);
      this.setState('live', 'Camera on');
      this.output.send(); // starts on a keyframe
    } else if (!video && this.state === 'live') {
      // Turned off from Discord's side (after a move, say): ask for it once more.
      log('camera', 'Discord turned the camera off: turning it on again');
      this.setState('starting', 'Turning the camera on again…');
      this.ctx.relay.setCamera(undefined);
      this.ctx.relay.setCamera(this.output.current);
      this.waitForAnswer();
    }
  }

  private waitForAnswer(): void {
    clearTimeout(this.answerTimer);
    this.answerTimer = setTimeout(() => {
      if (this.state === 'starting') this.fail('Discord did not turn the camera on (the channel may have its limit of people with video)');
    }, ANSWER_MS);
  }

  private onCallPhase(phase: string, moving?: boolean): void {
    const { cfg, ui, relay, directory } = this.ctx;
    const call = relay.active;
    ui.camera.setInCall(phase === 'streaming' || this.on);
    if (phase === 'idle') {
      this.autoFor = undefined;
      // Moving to another channel, it comes along, unless Follow is set to end it.
      if (!moving || this.moving?.keep === false) this.stop();
      if (!moving) this.moving = undefined;
    }
    if (phase === 'streaming' && call) {
      if (this.moving?.keep && this.moving.to === call.id) this.autoFor = call.id; // off before: it stays off
      this.moving = undefined;
    }
    if (phase === 'streaming' && call && this.on) {
      if (!directory.streamAccess(call).allowed) return this.fail('No permission to use a camera in this channel (needs Video)');
      this.output.keyframe(); // for the people here
    }
    // On by itself once per joined call (turned off by hand, it stays off until the next join).
    if (phase === 'streaming' && call && cfg.camera.onJoin && this.autoFor !== call.id) {
      this.autoFor = call.id;
      if (!this.on) {
        log('camera', 'on when joining');
        this.start();
      }
    }
  }

  private applyFormat(): void {
    const { height, fps, kbps } = this.settings;
    const h = Math.min(height, LIMITS.maxHeight);
    const f = Math.min(fps, LIMITS.maxFps);
    const width = Math.round((h * 16) / 9 / 2) * 2;
    const auto = Math.round(Math.min(2500, Math.max(500, (width * h * f) / 12000)) / 100) * 100;
    this.output.set({ width, height: h, fps: f, kbps: Math.min(2500, kbps || auto) });
  }

  private fail(message: string): void {
    log('camera', message);
    this.end();
    this.setState('error', message);
  }

  private end(): void {
    clearTimeout(this.answerTimer);
    this.output.stop();
    this.ctx.relay.setCamera(undefined);
  }

  private setState(state: GoLiveState, message: string): void {
    const { ui, relay } = this.ctx;
    this.state = state;
    ui.camera.setState(state, message);
    ui.camera.setInCall(!!relay.active);
    ui.status.setCamera(state);
    if (state !== 'live') ui.stream.setCameraStats(undefined);
  }

  /** The camera section of the health panel, once a second while it is on. */
  private showStats(s: { fps: number; kbps: number; dropped: number; estimateKbps?: number; loss?: number } | undefined): void {
    const f = this.output.current;
    if (this.state !== 'live' || !f || !s) return;
    this.ctx.ui.stream.setCameraStats({
      width: f.width, height: f.height, fps: f.fps, sentFps: s.fps, encoder: this.output.encoderName ?? '–',
      sentKbps: s.kbps, targetKbps: this.output.kbps ?? f.kbps, pickedKbps: f.kbps, adaptive: this.settings.adaptive,
      estimateKbps: s.estimateKbps, loss: s.loss, dropped: s.dropped,
    });
  }
}
