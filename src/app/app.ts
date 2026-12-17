import { QApplication } from '@nodegui/nodegui';
import type { AppWindow } from '../ui';
import { IS_WIN, log } from '../shared';
import { Accounts } from './call/accounts';
import { AudioSettings } from './audio/audioSettings';
import { Autostart } from './settings/autostart';
import { Call } from './call/call';
import { Camera } from './video/camera';
import { VideoPreviews } from './video/videoPreviews';
import { Channels } from './call/channels';
import { AppContext } from './context';
import { CoverArt } from './songs/coverArt';
import { Dependencies } from './support/dependencies';
import { Follow } from './call/follow';
import { Health } from './support/health';
import { Help } from './support/help';
import { Mixer } from './audio/mixer';
import { NowPlaying } from './songs/nowPlaying';
import { Presence } from './songs/presence';
import { Presets } from './settings/presets';
import { Screenshare } from './video/screenshare';
import { SettingsFile } from './settings/settingsFile';
import { ownTaskbarButton, type Setup } from './support/setup';
import { SongLyrics } from './songs/songLyrics';
import { Sources } from './audio/sources';
import { StreamerMode } from './settings/streamerMode';
import { Theme } from './settings/theme';
import { Updates } from './support/updates';
import { ViewSettings } from './settings/viewSettings';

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
  private readonly screenshare: Screenshare;
  private readonly camera: Camera;
  private readonly sources: Sources;
  private readonly previews: VideoPreviews;
  private readonly audio: AudioSettings;
  private readonly mixer: Mixer;
  private readonly views: ViewSettings;
  private readonly theme: Theme;
  private readonly presets: Presets;
  private readonly autostart: Autostart;
  private readonly updates: Updates;
  private readonly dependencies: Dependencies;
  private shuttingDown = false;

  constructor(setup: Setup) {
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
    this.screenshare = new Screenshare(ctx, this.accounts, this.songs, lyrics, streamer);
    this.camera = new Camera(ctx, this.songs, lyrics);
    this.follow.onMove = (to, keepVideo) => {
      this.screenshare.moveTo(to.id, keepVideo);
      this.camera.moveTo(to.id, keepVideo);
    };
    this.previews = new VideoPreviews(ctx, this.songs, lyrics, { goLive: this.screenshare.output, camera: this.camera.output });
    lyrics.onSettingsChanged = () => {
      this.screenshare.applyLyricsSettings();
      this.camera.applyLyricsSettings();
    };
    this.screenshare.onSettingsChanged = () => this.camera.screenshareChanged();
    this.sources = new Sources(ctx);
    this.audio = new AudioSettings(ctx);
    this.mixer = new Mixer(ctx, this.audio);
    this.views = new ViewSettings(ctx, new CoverArt(ctx, this.songs));
    this.theme = new Theme(ctx);
    this.presets = new Presets(ctx);
    const file = new SettingsFile(ctx);
    this.autostart = new Autostart(ctx);
    this.updates = new Updates(ctx);
    this.dependencies = new Dependencies(ctx, setup);
    new Help(ctx, channels, this.health, this.screenshare, this.camera);

    this.accounts.onSwitched = () => {
      channels.clearSelection();
      this.follow.reset();
    };
    ctx.ui.onBannersChanged = (banners) => ctx.save({ banners });
    this.presets.onLoaded = (kind) => {
      if (kind === 'mixer') this.mixer.load();
      else if (kind === 'layout') this.views.apply();
      else this.settingsReplaced();
    };
    file.onImported = () => {
      ctx.ui.stream.collapse();
      this.settingsReplaced();
      this.showRest();
    };
    this.dependencies.onInstalled = () => {
      this.audio.ffmpegInstalled();
      this.sources.find();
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
    this.sources.find();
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
    ownTaskbarButton(ui.window); // the window must exist first
    void this.audio.loadDevices(30_000); // launched at sign-in, the app can be up before the sound devices are
    void this.accounts.start();
  }

  /** Shows and applies every setting a preset can change (at start, and when a preset is loaded). */
  private applySettings(): void {
    this.audio.apply();
    this.mixer.apply();
    this.views.apply();
    this.screenshare.applySettings();
    this.camera.applySettings();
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
    ui.showBanners(cfg.banners);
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
    this.health.stop();
    this.ctx.studio.killNow();
    this.ctx.relay.killNow(); // never leave ffmpeg running (the audio thread can't clean up at exit)
    this.ctx.sounds.stop();
    this.songs.stop();
  }
}
