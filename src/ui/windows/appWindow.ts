import { homedir } from 'node:os';
import { join } from 'node:path';
import { AcceptMode, Direction, FileMode, QBoxLayout, QFileDialog, QKeySequence, QMainWindow, QShortcut, QWidget, WidgetEventTypes } from '@nodegui/nodegui';
import { VisualBackground, type BackgroundSettings, type Studio } from '../../visuals';
import { ChannelBrowser } from '../channels/channelBrowser';
import { FollowMenu } from '../channels/followMenu';
import { RAIL_DEFAULT } from '../channels/serverRail';
import { confirm } from '../common/dialogs';
import { appIcon, clearIconCache } from '../common/icons';
import { applyTheme, style, themeName, type ThemeName } from '../common/theme';
import type {
  AudioToSettings, BannerSettings, BpmSettings, CameraSettings, ChromaSettings, CircleSettings, GoLiveSettings, LyricsSettings, MixerViewSettings,
  SpectrogramSettings, StreamerModeSettings, VideoPreviewRequest, VisualizerId, VuSettings, WaterfallSettings,
} from '../common/types';
import type { GuideWindow } from '../guide/guideWindow';
import { LoginView } from '../login/loginView';
import { MainMenu } from '../menus/mainMenu';
import { PresetsMenu } from '../menus/presetsMenu';
import { settingsMenu } from '../menus/settingsMenu';
import type { VideoItems } from '../menus/videoMenu';
import { VideoPreview } from '../menus/videoPreview';
import { dragHandle, setPaneSize, type PaneSizes } from '../panels/handle';
import { StreamPanel } from '../panels/streamPanel';
import { Draft } from '../preferences/draft';
import { effectChoice, preferencePages, type SettingsDraft } from '../preferences/pages';
import { PreferencesWindow } from '../preferences/preferencesWindow';
import type { VideoPreviewSource } from '../preferences/preferenceTypes';
import { settingsChange } from '../preferences/settingsChange';
import {
  shownSettings, type ColorSettings, type GateSettings, type LevellerSettings, type LimiterSettings, type NowPlayingSettings, type ThemeMode,
} from '../preferences/shownSettings';
import { setMeterColors, setMeterSurface } from '../views';
import { Banners } from './banners';
import { LightShowWindow, type LightShowWindowSettings } from './lightShowWindow';
import { MixerWindow } from './mixerWindow';
import { NotesWindow } from './notesWindow';
import { StatusBar } from './statusBar';

/** Main window: menu bar, then either the sign-in card or the channel browser + stream panel. */
export class AppWindow {
  readonly window = new QMainWindow();
  readonly login = new LoginView();
  readonly browser = new ChannelBrowser();
  readonly stream = new StreamPanel();
  readonly banners = new Banners();
  onBannersChanged: (s: BannerSettings) => void = () => {};

  onClose: () => void = () => {};
  /** Pane sizes changed by dragging (all of them, to save). */
  onSizesChanged: (sizes: PaneSizes) => void = () => {};
  onQuit: () => void = () => {};
  /** A file was picked to write the settings to, or to read them from. */
  onExportSettings: (file: string) => void = () => {};
  onImportSettings: (file: string) => void = () => {};
  /** Show what changed, in the version there is to update to or the last ones. */
  onShowNotes: () => void = () => {};
  onCheckUpdates: () => void = () => {};
  onCopyReport: () => void = () => {};
  onOpenIssue: (kind: 'problem' | 'feature') => void = () => {};
  /** The window with the guide and the dependencies (it is there before this one). */
  guide?: GuideWindow;
  /** What is new, after an update. */
  notes?: NotesWindow;
  onAutoUpdateCheckChanged: (on: boolean) => void = () => {};
  onAutostartChanged: (on: boolean) => void = () => {};
  /** The Preferences window is opening: the startup setting may have been changed outside the app. */
  onPreferences: () => void = () => {};
  onSwitchAccount: (id: string) => void = () => {};
  onAddAccount: () => void = () => {};
  onLogOut: () => void = () => {};
  onVisualizersChanged: (ids: VisualizerId[]) => void = () => {};
  onResetLoudness: () => void = () => {};
  onHealthPanelChanged: (on: boolean) => void = () => {};
  onMuteToggled: (muted: boolean) => void = () => {};
  onMonoChanged: (mono: boolean) => void = () => {};
  onAudioToChanged: (to: AudioToSettings) => void = () => {};
  onFadeChanged: (enabled: boolean, ms: number) => void = () => {};
  onBuffersChanged: (captureMs: number, encoderBlockMs: number) => void = () => {};
  onSoundsChanged: (enabled: boolean, volume: number) => void = () => {};
  onSpectrogramsChanged: (card: SpectrogramSettings, expanded: SpectrogramSettings) => void = () => {};
  onSpectrumColorsChanged: (on: boolean) => void = () => {};
  onSpectrumDecayChanged: (dbPerSec: number) => void = () => {};
  onGateChanged: (g: GateSettings) => void = () => {};
  onLimiterChanged: (l: LimiterSettings) => void = () => {};
  onLevellerChanged: (l: LevellerSettings) => void = () => {};
  onLyricsChanged: (l: LyricsSettings) => void = () => {};
  onPauseAloneChanged: (on: boolean) => void = () => {};
  onRejoinChanged: (on: boolean) => void = () => {};
  onTrailsChanged: (level: number) => void = () => {};
  onWaveformWindowChanged: (ms: number) => void = () => {};
  onNowPlayingChanged: (s: NowPlayingSettings) => void = () => {};
  onMiniWaveformChanged: (on: boolean) => void = () => {};
  onScopeWindowChanged: (ms: number) => void = () => {};
  onForceBitrateChanged: (on: boolean) => void = () => {};
  onScopeTrailsChanged: (level: number) => void = () => {};
  onPresenceChanged: (on: boolean) => void = () => {};
  onThemeModeChanged: (mode: ThemeMode) => void = () => {};
  onColorsChanged: (c: ColorSettings) => void = () => {};
  onVuChanged: (s: VuSettings) => void = () => {};
  onWaterfallChanged: (s: WaterfallSettings) => void = () => {};
  onCircleChanged: (s: CircleSettings) => void = () => {};
  onChromaChanged: (s: ChromaSettings) => void = () => {};
  onMixerViewChanged: (s: MixerViewSettings) => void = () => {};
  onBpmChanged: (s: BpmSettings) => void = () => {};
  onStreamerModeChanged: (s: StreamerModeSettings) => void = () => {};
  onLockChanged: (locked: boolean) => void = () => {};
  onBackgroundChanged: (s: BackgroundSettings) => void = () => {};
  onLightShowWindowChanged: (s: LightShowWindowSettings) => void = () => {};
  /** The GPU background behind the whole window (see src/visuals). */
  readonly background: VisualBackground;
  readonly menu: MainMenu;
  /** What people see of the screenshare and the camera, while the Preferences window shows it. */
  readonly videoPreview = new VideoPreview();
  /** The pictures it wants (called again as settings are edited); none: it is closed. */
  onVideoPreview: (want?: VideoPreviewRequest) => void = () => {};
  /** The Video menu's parts (created with the background, which renders the visuals for both). */
  readonly goLive: VideoItems<GoLiveSettings>;
  readonly camera: VideoItems<CameraSettings>;
  /** What the screenshare and the camera can show was asked to be looked at again. */
  onRefreshSources: () => void = () => {};
  /** The windows to pick from are about to be shown. */
  onLookForWindows: () => void = () => {};
  readonly follow = new FollowMenu();
  readonly mixer = new MixerWindow(appIcon());
  /** The mixer was asked for. */
  onMixer: () => void = () => {};
  onXYTrailsChanged: (level: number) => void = () => {};
  readonly presets = new PresetsMenu();

  /**
   * The settings as last shown. The menus tick them and the Preferences window shows them (with its
   * own edits on top until they are applied), so the two always agree.
   */
  readonly now = shownSettings();

  /** What the user changes, in a menu or with Apply in the Preferences window: shown in both, then passed on. */
  readonly change = settingsChange(this);

  private main = new QWidget();
  /** The look last applied by applyLook, so unrelated background changes skip the restyle. */
  private lookKey = '';
  /** The Light Show's own window, made when first opened. */
  private popout?: LightShowWindow;
  private sizes: PaneSizes = {};
  private escape: QShortcut;
  private preferences?: PreferencesWindow;
  private draft?: SettingsDraft;
  readonly status = new StatusBar();

  constructor(studio: Studio) {
    this.window.setWindowTitle('Discord Audio Relay');
    const ai = appIcon();
    if (ai) this.window.setWindowIcon(ai);
    this.window.resize(820, 560);
    this.window.setMinimumSize(600, 420);
    this.window.setStyleSheet(style());
    this.background = new VisualBackground(this.window, studio);
    this.background.onFailed = () => this.lightShowFailed();

    this.menu = new MainMenu(this);
    this.goLive = this.menu.goLive;
    this.camera = this.menu.camera;
    this.banners.onShowDependencies = () => this.guide?.open('dependencies');
    this.stream.onMixer = () => this.onMixer();
    this.stream.onSettings = this.browser.onSettings = (page) => this.openPreferences(page);
    this.window.setMenuBar(this.menu.bar);
    this.window.setStatusBar(this.status.widget);

    // Main view: rail | channels | stream panel. The bars after the rail and the channel column
    // set their widths; the stream panel takes the rest (it keeps at least MAIN_MIN).
    const MAIN_MIN = 320;
    const spare = () => this.stream.widget.width() - MAIN_MIN;
    const railHandle = dragHandle({
      axis: 'x', target: this.browser.servers.widget, side: 1, min: RAIL_DEFAULT, room: () => Math.min(spare(), 260 - this.browser.servers.widget.width()),
      onResize: (px, done) => this.sized('rail', px, done),
    });
    const sideHandle = dragHandle({
      axis: 'x', target: this.browser.side, side: 1, min: 120, room: spare,
      onResize: (px, done) => this.sized('side', px, done),
    });
    const ml = new QBoxLayout(Direction.LeftToRight);
    ml.setContentsMargins(0, 0, 0, 0);
    ml.setSpacing(0);
    ml.addWidget(this.browser.servers.widget);
    ml.addWidget(railHandle);
    ml.addWidget(this.browser.side);
    ml.addWidget(sideHandle);
    ml.addWidget(this.stream.widget, 1);
    this.main.setLayout(ml);
    this.stream.onSizesChanged = (sizes) => {
      Object.assign(this.sizes, sizes);
      this.onSizesChanged({ ...this.sizes });
    };

    // A visualizer can fill the window; Esc (or Back, or a double-click) returns.
    this.stream.onFocusChanged = (on) => {
      this.main.setVisible(!on);
      this.stream.focusView.setVisible(on);
      this.escape.setEnabled(on);
    };
    this.escape = new QShortcut(this.window);
    this.escape.setKey(new QKeySequence('Esc'));
    this.escape.setEnabled(false);
    this.escape.addEventListener('activated', () => this.stream.collapse());

    const central = new QWidget();
    central.setObjectName('main');
    const cl = this.views;
    cl.setContentsMargins(0, 0, 0, 0);
    cl.setSpacing(0);
    cl.addWidget(this.banners.widget);
    this.banners.onHidden = (message) => this.status.setText(message);
    cl.addWidget(this.login.widget, 1);
    cl.addWidget(this.main, 1);
    cl.addWidget(this.stream.focusView, 1);
    central.setLayout(cl);
    this.window.setCentralWidget(central);

    this.window.addEventListener(WidgetEventTypes.Close, () => this.onClose());
    // Neither view yet: the app picks one before showing the window (no sign-in page flash when signed in).
    this.main.setVisible(false);
    this.login.widget.setVisible(false);
  }

  /** The banners, then the view that is up (or the banners below it). */
  private readonly views = new QBoxLayout(Direction.TopToBottom);
  private bannersAt: BannerSettings['place'] = 'top';

  show(): void {
    this.window.show();
  }

  /** Applies saved pane sizes; anything missing keeps its default. */
  setSizes(sizes: PaneSizes): void {
    this.sizes = { ...sizes };
    setPaneSize(this.browser.servers.widget, 'x', sizes.rail ?? RAIL_DEFAULT);
    setPaneSize(this.browser.side, 'x', sizes.side ?? 190);
    this.stream.setSizes(sizes);
  }

  private sized(key: string, px: number, done: boolean): void {
    this.sizes[key] = px;
    if (done) this.onSizesChanged({ ...this.sizes });
  }

  showLogin(cancelable = false): void {
    this.stream.collapse();
    this.login.reset();
    this.login.setCancelable(cancelable);
    this.main.setVisible(false);
    this.login.widget.setVisible(true);
  }

  showMain(): void {
    this.login.widget.setVisible(false);
    this.main.setVisible(true);
  }

  setVisualizers(ids: VisualizerId[]): void {
    this.now.visualizers = [...ids];
    for (const [id, a] of this.menu.visualizerActions) a.setChecked(ids.includes(id));
    this.refreshPreferences();
    this.stream.setVisualizers(ids);
  }

  setMuted(muted: boolean): void {
    this.menu.muteAction.setChecked(muted);
    this.browser.voice.setMuted(muted);
  }

  showSounds(enabled: boolean, volume: number): void {
    this.now.sounds = { enabled, volume };
    this.refreshPreferences();
  }

  /** Shows the spectrogram settings and applies them to both spectrograms. */
  showSpectrograms(card: SpectrogramSettings, expanded: SpectrogramSettings): void {
    this.now.spectrograms = { card: { ...card }, expanded: { ...expanded } };
    this.stream.setSpectrogramSettings(this.now.spectrograms.card, this.now.spectrograms.expanded);
    this.refreshPreferences();
  }

  showLyrics(l: LyricsSettings): void {
    this.now.lyrics = { ...l };
    this.menu.lyricsApp.setChecked(l.app);
    this.goLive.render();
    this.camera.render(); // ticks the ones here too
    this.menu.showTiming(l.offsetMs);
    this.browser.lyrics.setSettings(l);
    this.refreshPreferences();
  }

  showLeveller(l: LevellerSettings): void {
    this.now.leveller = { ...l };
    this.menu.levellerAction.setChecked(l.enabled);
    this.refreshPreferences();
  }

  showLimiter(l: LimiterSettings): void {
    this.now.limiter = { ...l };
    this.refreshPreferences();
  }

  showGate(g: GateSettings): void {
    this.now.gate = { ...g };
    this.refreshPreferences();
  }

  /** Shows the now playing settings; `seen` is every app seen playing (id -> name). */
  showNowPlaying(s: NowPlayingSettings, seen: Record<string, string>): void {
    this.now.nowPlaying = { enabled: s.enabled, whitelist: s.whitelist, apps: [...s.apps] };
    this.now.seenApps = { ...seen };
    this.menu.nowPlayingAction.setChecked(s.enabled);
    this.refreshPreferences();
  }

  showScopeWindow(ms: number): void {
    this.now.scopeWindowMs = ms;
    this.stream.setScopeWindow(ms);
    this.browser.setMiniScopeWindow(ms);
    this.refreshPreferences();
  }

  showForceBitrate(on: boolean): void {
    this.now.forceBitrate = on;
    this.refreshPreferences();
  }

  showScopeTrails(level: number): void {
    this.now.scopeTrails = level;
    this.stream.setScopeTrails(level);
    this.browser.setMiniScopeTrails(level);
    this.refreshPreferences();
  }

  showMiniWaveform(on: boolean): void {
    this.now.miniWaveform = on;
    this.menu.miniWaveAction.setChecked(on);
    this.refreshPreferences();
    this.browser.setMiniWaveform(on);
  }

  showPresence(on: boolean): void {
    this.now.presence = on;
    this.menu.presenceAction.setChecked(on);
    this.refreshPreferences();
  }

  showThemeMode(mode: ThemeMode): void {
    this.now.theme = mode;
    this.refreshPreferences();
  }

  /** Switches the whole window to a theme, live. */
  setTheme(name: ThemeName): void {
    if (name === themeName && this.themed) return;
    this.themed = true;
    applyTheme(name);
    setMeterColors();
    clearIconCache();
    this.applyLook(true);
    this.status.refreshTheme();
    this.browser.refreshTheme();
    this.stream.refreshTheme();
    this.guide?.setTheme(name);
    this.preferences?.restyle(style());
    this.mixer.restyle(style());
    this.notes?.restyle(style());
  }
  private themed = false;

  showColors(c: ColorSettings): void {
    this.now.colors = { ...c };
    setMeterColors(c);
    this.stream.refreshTheme();
    this.refreshPreferences();
  }

  /** The Light Show window's size and whether it stays on top. */
  showLightShowWindow(s: LightShowWindowSettings): void {
    this.now.lightShowWindow = { ...s };
    this.popout?.setOnTop(s.onTop);
    this.refreshPreferences();
  }

  /** Opens or closes the Light Show's own window. It shows the same frames as the panels and the stream. */
  setPopout(on: boolean): void {
    if (!on) return this.popout?.close();
    if (!this.popout) {
      const w = this.popout = new LightShowWindow(appIcon());
      settingsMenu(w.widget, 'Light Show', () => this.openPreferences('lightshow'));
      w.onClosed = () => {
        this.background.removeView(w.widget);
        this.showPopoutOpen(false);
      };
      w.onResized = (width, height) => {
        this.change.lightShowWindow({ width, height });
      };
    }
    this.popout.show(this.now.lightShowWindow);
    const ok = this.background.addView(this.popout.widget);
    if (!ok) {
      this.popout.close();
      this.status.setText('The light show could not start (see latest.log)');
    }
    this.showPopoutOpen(ok);
  }

  private lightShowFailed(): void {
    this.popout?.close();
    if (this.now.background.enabled) this.showBackground({ ...this.now.background, enabled: false });
    this.status.setText('The light show could not start (see latest.log)');
  }

  private showPopoutOpen(on: boolean): void {
    this.now.popoutOpen = on;
    this.menu.popoutAction.setChecked(on);
    this.refreshPreferences();
  }

  /** Opens the Preferences window, at a category if one is named. */
  openPreferences(page?: string): void {
    this.onPreferences(); // some settings may have been changed outside the app
    if (!this.preferences) {
      this.preferences = this.makePreferences();
      this.preferences.onGuide = (tutorial) => this.guide?.open('tutorials', tutorial);
    }
    this.preferences.open(style(), page);
  }

  private makePreferences(): PreferencesWindow {
    const bg = this.background;
    const draft = this.draft = new Draft(this.now, this.change);
    draft.onEdit = () => this.refreshPreferences();
    let shown = '';
    return new PreferencesWindow(preferencePages(this, draft), {
      problem: bg.available ? undefined : `No preview: ${bg.problem}`,
      effect: effectChoice(draft),
      show: (playing, widget, window) => {
        const settings = draft.now.background;
        const key = JSON.stringify(settings);
        if (key === shown) return;
        if (!shown) bg.addView(playing, window);
        shown = key;
        bg.setPreview({ widget, window, settings });
      },
      hide: (playing) => {
        shown = '';
        bg.setPreview(undefined);
        bg.removeView(playing);
      },
      playing: () => bg.current.join(' + '),
      about: () => {
        const { layers, effect2 } = draft.now.background;
        return layers ? `With ${effect2} over it (Second layer).` : 'Your settings here, before you apply them.';
      },
    }, this.videoPreviews(draft), draft, appIcon());
  }

  private videoPreviews({ now }: SettingsDraft): VideoPreviewSource {
    const view = this.videoPreview;
    let shown = '';
    return {
      widget: view.widget,
      show: (which) => {
        const { goLive, camera, lyrics } = now;
        const want: VideoPreviewRequest = { lyrics };
        if (which.includes('goLive')) want.goLive = { settings: goLive, lyricsOn: lyrics.stream };
        if (which.includes('camera')) {
          want.camera = { settings: camera.same ? { ...camera, ...goLive } : camera, lyricsOn: camera.same ? lyrics.stream : camera.lyrics };
        }
        const key = JSON.stringify(want);
        if (key === shown) return;
        if (!shown) this.onLookForWindows();
        shown = key;
        view.open(which);
        this.onVideoPreview(want);
      },
      hide: () => {
        shown = '';
        view.close();
        this.onVideoPreview();
      },
    };
  }

  /** The app is quitting: closes what is open besides the main window. */
  closeWindows(): void {
    this.setPopout(false);
    this.preferences?.close();
    this.mixer.close();
    this.guide?.close();
    this.notes?.close();
  }

  /** The strips' levels are on screen: in the mixer's window or in the panel. */
  get showsMixLevels(): boolean {
    return this.mixer.isOpen || this.stream.shows('mixer');
  }

  /** Shows what is new, written in Markdown. */
  openNotes(source: string, onLink: (url: string) => void, next?: [label: string, run: () => void]): void {
    this.notes ??= new NotesWindow(appIcon());
    this.notes.onLink = onLink;
    this.notes.open(source, style(), next);
  }

  openMixer(): void {
    this.mixer.openWindow(style());
  }

  /** A setting was shown anew: the Preferences window shows it too. */
  refreshPreferences(): void {
    this.preferences?.refresh();
  }

  /** Shows and applies the background settings. */
  showBackground(s: BackgroundSettings): void {
    const bg = this.now.background = { ...s };
    const ok = this.background.configure(bg);
    if (!ok) bg.enabled = false;
    this.menu.bgAction.setChecked(bg.enabled);
    this.menu.showPlaying();
    this.menu.bgLayers.setChecked(s.layers);
    this.refreshPreferences();
    this.applyLook();
  }

  /** Stylesheet and meter surfaces: solid, or see-through over the running background. */
  private applyLook(force = false): void {
    const on = this.background.showing;
    const key = on ? `see-through ${this.now.background.opacity}` : 'solid';
    if (key === this.lookKey && !force) return;
    this.lookKey = key;
    this.window.setStyleSheet(style(on ? this.now.background.opacity : undefined));
    setMeterSurface(on);
    this.browser.setSeeThrough(on);
    this.stream.refreshTheme();
  }

  showWaterfall(s: WaterfallSettings): void {
    this.now.waterfall = { ...s };
    this.stream.setWaterfall(this.now.waterfall);
    this.refreshPreferences();
  }

  showCircle(s: CircleSettings): void {
    this.now.circle = { ...s };
    this.stream.setCircle(this.now.circle);
    this.refreshPreferences();
  }

  showChroma(s: ChromaSettings): void {
    this.now.chroma = { ...s };
    this.stream.setChroma(this.now.chroma);
    this.refreshPreferences();
  }

  showMixerView(s: MixerViewSettings): void {
    this.now.mixerView = { ...s };
    this.stream.setMixerView(this.now.mixerView);
    this.refreshPreferences();
  }

  showVu(s: VuSettings): void {
    this.now.vu = { ...s };
    this.stream.setVu(this.now.vu);
    this.refreshPreferences();
  }

  showBpm(s: BpmSettings): void {
    this.now.bpm = { ...s };
    this.stream.setBpmFade(s.fadeMs);
    this.refreshPreferences();
  }

  /** Ticks streamer mode in its menu, and hides what the window itself knows. Names come masked from the app. */
  showStreamerMode(s: StreamerModeSettings): void {
    this.now.streamerMode = { ...s };
    this.menu.streamerAction.setChecked(s.enabled);
    this.refreshPreferences();
    this.stream.setCodeHidden(s.enabled && s.code);
    this.browser.account.setCustomHidden(s.enabled && s.account);
  }

  askExport(): void {
    const path = this.askFile('Export settings', true);
    if (path) this.onExportSettings(path);
  }

  askImport(): void {
    const path = this.askFile('Import settings', false);
    if (path && confirm('Import settings', 'Replace your settings and presets with the ones in this file? Your accounts stay as they are.', 'Import')) {
      this.draft?.clear(); // edits to the settings that are being replaced
      this.onImportSettings(path);
    }
  }

  /** Asks for a settings file to write or read; undefined when cancelled. */
  private askFile(title: string, save: boolean): string | undefined {
    const d = new QFileDialog(this.window, title, save ? join(homedir(), 'relay-settings.json') : homedir(), 'Settings (*.json)');
    d.setAcceptMode(save ? AcceptMode.AcceptSave : AcceptMode.AcceptOpen);
    d.setFileMode(save ? FileMode.AnyFile : FileMode.ExistingFile);
    if (save) d.setDefaultSuffix('json');
    d.exec();
    return d.result() === 1 ? d.selectedFiles()[0] : undefined;
  }

  showLocked(on: boolean): void {
    this.now.locked = on;
    this.menu.lockAction.setChecked(on);
    this.stream.setLocked(on);
    this.refreshPreferences();
  }

  showXYTrails(level: number): void {
    this.now.xyTrails = level;
    this.stream.setXYTrails(level);
    this.refreshPreferences();
  }

  showRejoin(on: boolean): void {
    this.now.rejoin = on;
    this.refreshPreferences();
  }

  showPauseAlone(on: boolean): void {
    this.now.pauseAlone = on;
    this.refreshPreferences();
  }

  showTrails(level: number): void {
    this.now.goniometerTrails = level;
    this.stream.setGoniometerTrails(level);
    this.refreshPreferences();
  }

  showWaveformWindow(ms: number): void {
    this.now.waveformWindowMs = ms;
    this.stream.setWaveformWindow(ms);
    this.refreshPreferences();
  }

  showSpectrumColors(on: boolean): void {
    this.now.spectrumColors = on;
    this.stream.setSpectrumColors(on);
    this.refreshPreferences();
  }

  showSpectrumDecay(dbPerSec: number): void {
    this.now.spectrumDecay = dbPerSec;
    this.stream.setSpectrumDecay(dbPerSec);
    this.refreshPreferences();
  }

  showAudioTo(to: AudioToSettings): void {
    this.now.audioTo = to;
    this.menu.audioToCall.setChecked(to.call);
    this.menu.audioToShare.setChecked(to.share);
    this.refreshPreferences();
  }

  setMono(mono: boolean): void {
    this.now.mono = mono;
    this.refreshPreferences();
  }

  showFade(enabled: boolean, ms: number): void {
    this.now.fade = { enabled, ms };
    this.refreshPreferences();
  }

  showBuffers(captureMs: number, blockMs: number): void {
    this.now.buffers = { captureMs, blockMs };
    this.refreshPreferences();
  }

  setHealthPanel(on: boolean): void {
    this.now.healthPanel = on;
    this.menu.healthAction.setChecked(on);
    this.stream.setHealthVisible(on);
    this.refreshPreferences();
  }

  showBanners(s: BannerSettings): void {
    this.now.banners = { ...s };
    this.banners.configure(s);
    if (s.place !== this.bannersAt) {
      this.bannersAt = s.place;
      this.views.removeWidget(this.banners.widget);
      this.views.insertWidget(s.place === 'bottom' ? -1 : 0, this.banners.widget);
    }
    this.refreshPreferences();
  }

  showAutoUpdateCheck(on: boolean): void {
    this.now.checkUpdates = on;
    this.refreshPreferences();
  }

  /** Whether the app launches on startup; undefined when this copy can't (run from source). */
  showAutostart(on: boolean | undefined): void {
    this.now.autostart = on;
    this.refreshPreferences();
  }

}
