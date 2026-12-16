import { join } from 'node:path';
import { QApplication } from '@nodegui/nodegui';
import type { AppWindow } from '../ui';
import { setTaskbarIdentity } from '../system';
import { IS_WIN, log, PACKAGED } from '../shared';
import { listCameras } from '../video';
import { Accounts } from './accounts';
import { AudioSettings } from './audioSettings';
import { Autostart } from './autostart';
import { Call } from './call';
import { Camera } from './camera';
import { VideoPreviews } from './videoPreviews';
import { Channels } from './channels';
import { AppContext, ASSETS } from './context';
import { CoverArt } from './coverArt';
import { Dependencies } from './dependencies';
import { Follow } from './follow';
import { Health } from './health';
import { Help } from './help';
import { NowPlaying } from './nowPlaying';
import { Presence } from './presence';
import { Presets } from './presets';
import { Screenshare } from './screenshare';
import { SettingsFile } from './settingsFile';
import { SongLyrics } from './songLyrics';
import { StreamerMode } from './streamerMode';
import { Theme } from './theme';
import { Updates } from './updates';
import { VideoSources } from './videoSources';
import { ViewSettings } from './viewSettings';

/** The whole app: creates its parts, starts them, and shuts them down in the right order. */
export class App {
  private readonly ctx: AppContext;
  private readonly streamer: StreamerMode;
  private readonly accounts: Accounts;
  private readonly call: Call;
  private readonly follow: Follow;
  private readonly health: Health;
  private readonly presence: Presence;
  private readonly songs: NowPlaying;
  private readonly sources: VideoSources;
  private readonly screenshare: Screenshare;
  private readonly camera: Camera;
  private readonly previews: VideoPreviews;
  private readonly audio: AudioSettings;
  private readonly views: ViewSettings;
  private readonly theme: Theme;
  private readonly presets: Presets;
  private readonly autostart: Autostart;
  private readonly updates: Updates;
  private readonly dependencies: Dependencies;
  private shuttingDown = false;

  constructor() {
    QApplication.instance().setQuitOnLastWindowClosed(false); // we quit ourselves after leaving voice and closing the gateway
    const ctx = this.ctx = new AppContext(() => this.accounts.token);

    const streamer = this.streamer = new StreamerMode(ctx);

    // Parts that listen to the same event hear it in the order they are created here.
    this.accounts = new Accounts(ctx, streamer);
    const channels = new Channels(ctx, streamer);
    this.call = new Call(ctx, this.accounts, channels, streamer);
    this.follow = new Follow(ctx, this.accounts, channels, streamer);
    this.health = new Health(ctx);
    this.presence = new Presence(ctx);
    this.songs = new NowPlaying(ctx, this.presence);
    const lyrics = new SongLyrics(ctx, this.songs);
    this.sources = new VideoSources(ctx);
    this.screenshare = new Screenshare(ctx, this.accounts, this.sources, this.songs, lyrics, streamer);
    this.camera = new Camera(ctx, this.sources, this.songs, lyrics);
    this.previews = new VideoPreviews(ctx, this.sources, this.songs, lyrics, { goLive: this.screenshare.output, camera: this.camera.output });
    lyrics.onSettingsChanged = () => {
      this.screenshare.applyLyricsSettings();
      this.camera.applyLyricsSettings();
    };
    this.screenshare.onSettingsChanged = () => this.camera.screenshareChanged();
    ctx.ui.onRefreshCameras = () => this.findCameras();
    this.audio = new AudioSettings(ctx);
    this.views = new ViewSettings(ctx, new CoverArt(ctx, this.songs));
    this.theme = new Theme(ctx);
    this.presets = new Presets(ctx);
    const file = new SettingsFile(ctx);
    this.autostart = new Autostart(ctx);
    this.updates = new Updates(ctx);
    this.dependencies = new Dependencies(ctx);
    new Help(ctx, channels, this.health, this.screenshare, this.camera);

    this.accounts.onSwitched = () => {
      channels.clearSelection();
      this.follow.reset();
    };
    this.presets.onLoaded = () => this.settingsReplaced();
    file.onImported = () => {
      ctx.ui.stream.collapse();
      this.settingsReplaced();
      this.showRest();
    };
    this.dependencies.onInstalled = () => {
      this.audio.ffmpegInstalled();
      this.findCameras();
    };
    ctx.ui.onClose = () => void this.shutdown();
    ctx.ui.onQuit = () => void this.shutdown();
    process.on('SIGINT', () => void this.shutdown());
    // Logging out, or the terminal closing (Windows ends the app its own way).
    if (!IS_WIN) for (const s of ['SIGTERM', 'SIGHUP'] as const) process.on(s, () => void this.shutdown());
    process.on('exit', () => this.dispose());
  }

  get ui(): AppWindow {
    return this.ctx.ui;
  }

  /** Shows the saved settings and the window, then signs in. */
  start(): void {
    const { ui } = this.ctx;
    this.findCameras();
    this.health.start();
    this.autostart.start();
    this.updates.start();

    this.applySettings();
    this.views.start();
    this.showRest();
    this.presence.showSaved();
    this.accounts.refreshMenu();

    // Signed in before: open straight on the main view while the saved login is read (no sign-in flash).
    if (this.accounts.hasSavedLogin()) {
      ui.browser.setChannels('Connecting…', []);
      ui.showMain();
    } else {
      ui.showLogin(false);
    }
    ui.show();
    this.dependencies.start();
    // Own taskbar button and icon instead of qode's (the window must exist first).
    setTaskbarIdentity(ui.window.winId(), 'DiscordAudioRelay', join(ASSETS, 'app.ico'), 'Discord Audio Relay',
      PACKAGED ? `"${process.execPath}"` : `"${process.execPath}" "${process.argv[1]}"`);
    void this.audio.loadDevices(30_000); // launched at sign-in, the app can be up before the sound devices are
    void this.accounts.start();
  }

  /** Shows and applies every setting a preset can change (at start, and when a preset is loaded). */
  private applySettings(): void {
    this.audio.apply();
    this.views.apply();
    this.screenshare.applySettings();
    this.camera.applySettings();
  }

  /** Looks for cameras (virtual ones included). */
  private findCameras(): void {
    void listCameras().then((names) => {
      log('video', `cameras: ${names.length ? names.join(', ') : 'none'}`);
      for (const menu of [this.ctx.ui.goLive, this.ctx.ui.camera]) menu.setCameras(names);
    });
  }

  /** A preset or a settings file has replaced the settings. */
  private settingsReplaced(): void {
    this.applySettings();
    this.screenshare.refreshPreview();
    void this.audio.loadDevices(); // switches the input (and bitrate) if the new ones differ
  }

  /** Shows and applies the settings that no preset changes (at start, and from a settings file). */
  private showRest(): void {
    const { cfg, ui } = this.ctx;
    this.presets.show();
    ui.showRejoin(cfg.rejoinAfterRestart);
    ui.showAutoUpdateCheck(cfg.checkUpdates);
    ui.showPresence(cfg.nowPlayingPresence);
    this.audio.start();
    this.theme.start();
    this.songs.showSaved();
    this.songs.apply();
    this.follow.show();
    this.streamer.apply();
  }

  private async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    const { ui, relay, gateway, sounds } = this.ctx;
    log('app', 'shutting down');
    this.call.rejoin.quit();
    this.screenshare.stop(); // tells Discord the stream ended
    this.camera.stop();
    this.health.stop();
    sounds.stop();
    this.songs.stop();
    ui.closeWindows();
    ui.background.destroy();
    ui.window.hide();
    await relay.shutdown(); // leaves voice (sends the "left channel" update) and stops ffmpeg
    await gateway.destroy(); // then closes the gateway with a normal close
    log('app', 'gateway closed, quitting');
    QApplication.instance().quit();
    process.exit(0);
  }

  /** At process exit, however it came: stop every program the app started. */
  private dispose(): void {
    this.accounts.dispose();
    this.screenshare.dispose();
    this.camera.dispose();
    this.previews.dispose();
    this.sources.stopCameras();
    this.health.stop();
    this.ctx.relay.killNow(); // never leave ffmpeg running (the audio thread can't clean up at exit)
    this.ctx.sounds.stop();
    this.songs.stop();
  }
}
