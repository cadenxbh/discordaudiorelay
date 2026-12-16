import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  QMainWindow, QWidget, QShortcut, QMenuBar, QMenu, QAction, QBoxLayout, QStatusBar, QLabel, QKeySequence, Direction, WidgetEventTypes,
  QInputDialog, QMessageBox, QPushButton, ButtonRole, QFileDialog, AcceptMode, FileMode,
} from '@nodegui/nodegui';
import { style, applyTheme, themeName, C, type ThemeName } from './theme';
import { FollowMenu, type FollowView } from './followMenu';
import { CAMERA, SCREENSHARE, VideoItems } from './videoMenu';
import { VideoPreview } from './videoPreview';
import { BACKGROUND_DEFAULTS, EFFECT_GROUPS, VisualBackground, type BackgroundSettings, type Studio } from '../visuals';
import { setMeterColors, setMeterSurface, type MeterPreset, type ScopePreset, type SpectrogramPreset } from './views';
import { appIcon, clearIconCache } from './icons';
import { LoginView } from './loginView';
import { ChannelBrowser, RAIL_DEFAULT } from './channelBrowser';
import { StreamPanel } from './streamPanel';
import { Banners } from './banners';
import { DependenciesWindow, type DependencyItem } from './dependenciesWindow';
import { LightShowWindow, type LightShowWindowSettings } from './lightShowWindow';
import { Draft } from './draft';
import { PreferencesWindow, type VideoPreviewSource } from './preferencesWindow';
import { effectChoice, preferencePages, type SettingsDraft } from './preferencePages';
import { dragHandle, setPaneSize, type PaneSizes } from './handle';
import { VISUALIZER_NAMES, type AccountItem, type SpectrogramSettings, type VisualizerId, type WaterfallSettings, type CircleSettings, type ChromaSettings, type VideoPreviewRequest, type GoLiveState, type GoLiveSettings, type CameraSettings, type LyricsSettings, type VuSettings, type BpmSettings,
  type StreamerModeSettings } from './types';
import { LYRICS_DEFAULTS } from '../lyrics';

export type SpectrogramKind = 'card' | 'expanded';

/** A submenu (QMenu.addMenu(title) is broken in this NodeGui version, so attach it to an action). */
function submenu(parent: QMenu, title: string): QMenu {
  const menu = new QMenu();
  menu.setTitle(title);
  const a = new QAction();
  a.setText(title);
  a.setMenu(menu);
  parent.addAction(a);
  return menu;
}

/** A non-clickable label inside a menu. */
function section(menu: QMenu, text: string): void {
  const a = new QAction();
  a.setText(text);
  a.setEnabled(false);
  menu.addAction(a);
}

/** Checkable choices in a menu; returns a function that ticks the current value. */
function choices<T extends number | string>(menu: QMenu, options: [T, string][], onPick: (v: T) => void): (v: T) => void {
  const actions = new Map<T, QAction>();
  for (const [v, label] of options) {
    const a = new QAction();
    a.setText(label);
    a.setCheckable(true);
    a.addEventListener('triggered', () => {
      show(v);
      onPick(v);
    });
    menu.addAction(a);
    actions.set(v, a);
  }
  const show = (v: T) => {
    for (const [k, a] of actions) a.setChecked(k === v);
  };
  return show;
}

export type ThemeMode = 'system' | ThemeName;

export interface ColorSettings {
  meter: MeterPreset;
  scope: ScopePreset;
  spectrogram: SpectrogramPreset;
}

export interface NowPlayingSettings {
  enabled: boolean;
  whitelist: boolean;
  apps: string[];
}

export interface LevellerSettings {
  enabled: boolean;
  targetLufs: number;
  strength: 'gentle' | 'normal' | 'strong';
}

export interface LimiterSettings {
  enabled: boolean;
  ceilingDb: number;
  releaseMs: number;
}

export interface GateSettings {
  enabled: boolean;
  thresholdDb: number;
  holdMs: number;
}

/** Main window: menu bar, then either the sign-in card or the channel browser + stream panel. */
export class AppWindow {
  readonly window = new QMainWindow();
  readonly login = new LoginView();
  readonly browser = new ChannelBrowser();
  readonly stream = new StreamPanel();
  readonly banners = new Banners();

  onClose: () => void = () => {};
  /** Pane sizes changed by dragging (all of them, to save). */
  onSizesChanged: (sizes: PaneSizes) => void = () => {};
  onQuit: () => void = () => {};
  /** A file was picked to write the settings to, or to read them from. */
  onExportSettings: (file: string) => void = () => {};
  onImportSettings: (file: string) => void = () => {};
  onCheckUpdates: () => void = () => {};
  onCopyReport: () => void = () => {};
  onOpenIssue: (kind: 'problem' | 'feature') => void = () => {};
  /** Help > Dependencies was chosen; check them again; read about them. */
  onDependencies: () => void = () => {};
  onCheckDependencies: () => void = () => {};
  onReadDependencies: () => void = () => {};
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
  onFadeChanged: (enabled: boolean, ms: number) => void = () => {};
  onBuffersChanged: (captureMs: number, encoderBlockMs: number) => void = () => {};
  onSoundsChanged: (enabled: boolean, volume: number) => void = () => {};
  onSpectrogramsChanged: (card: SpectrogramSettings, expanded: SpectrogramSettings) => void = () => {};
  onSpectrumColorsChanged: (on: boolean) => void = () => {};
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
  onBpmChanged: (s: BpmSettings) => void = () => {};
  onStreamerModeChanged: (s: StreamerModeSettings) => void = () => {};
  onLockChanged: (locked: boolean) => void = () => {};
  onBackgroundChanged: (s: BackgroundSettings) => void = () => {};
  onLightShowWindowChanged: (s: LightShowWindowSettings) => void = () => {};
  /** The GPU background behind the whole window (see src/visuals). */
  readonly background: VisualBackground;
  /** What people see of the screenshare and the camera, while the Preferences window shows it. */
  readonly videoPreview = new VideoPreview();
  /** The pictures it wants (called again as settings are edited); none: it is closed. */
  onVideoPreview: (want?: VideoPreviewRequest) => void = () => {};
  /** The Video menu's parts (created with the background, which renders the visuals for both). */
  readonly goLive: VideoItems<GoLiveSettings>;
  readonly camera: VideoItems<CameraSettings>;
  /** The camera list was asked to be looked at again. */
  onRefreshCameras: () => void = () => {};
  readonly follow = new FollowMenu();
  onXYTrailsChanged: (level: number) => void = () => {};
  onSavePreset: (name: string) => void = () => {};
  onLoadPreset: (name: string) => void = () => {};
  onUpdatePreset: (name: string) => void = () => {};
  onRenamePreset: (from: string, to: string) => void = () => {};
  onDeletePreset: (name: string) => void = () => {};

  /**
   * The settings as last shown. The menus tick them and the Preferences window shows them (with its
   * own edits on top until they are applied), so the two always agree.
   */
  readonly now = {
    /** undefined: this copy cannot launch on startup. */
    autostart: undefined as boolean | undefined,
    checkUpdates: true,
    rejoin: false,
    theme: 'system' as ThemeMode,
    colors: { meter: 'classic', scope: 'green', spectrogram: 'inferno' } as ColorSettings,
    streamerMode: { enabled: false, account: true, people: true, places: true, code: true } as StreamerModeSettings,
    mono: false,
    forceBitrate: false,
    pauseAlone: false,
    fade: { enabled: true, ms: 250 },
    buffers: { captureMs: 20, blockMs: 20 },
    sounds: { enabled: true, volume: 100 },
    leveller: { enabled: false, targetLufs: -16, strength: 'normal' } as LevellerSettings,
    limiter: { enabled: false, ceilingDb: -1, releaseMs: 100 } as LimiterSettings,
    gate: { enabled: false, thresholdDb: -60, holdMs: 2000 } as GateSettings,
    visualizers: [] as VisualizerId[],
    healthPanel: true,
    miniWaveform: true,
    locked: false,
    spectrumColors: false,
    spectrograms: {
      card: { fft: 4096, bands: 128, rate: 30, history: 10, floor: -100 },
      expanded: { fft: 8192, bands: 480, rate: 60, history: 20, floor: -100 },
    } as Record<SpectrogramKind, SpectrogramSettings>,
    goniometerTrails: 1,
    xyTrails: 1,
    scopeTrails: 1,
    scopeWindowMs: 40,
    waveformWindowMs: 2000,
    vu: { referenceDb: -18, needles: 'stereo', face: 'theme' } as VuSettings,
    bpm: { range: 'auto', fadeMs: 150 } as BpmSettings,
    waterfall: { lines: 40, seconds: 4, color: 'scope' } as WaterfallSettings,
    circle: { windowMs: 40, trails: 1 } as CircleSettings,
    chroma: { response: 'normal', flats: false } as ChromaSettings,
    background: { ...BACKGROUND_DEFAULTS } as BackgroundSettings,
    lightShowWindow: { width: 960, height: 540, onTop: false } as LightShowWindowSettings,
    popoutOpen: false,
    lyrics: { ...LYRICS_DEFAULTS } as LyricsSettings,
    nowPlaying: { enabled: true, whitelist: false, apps: [] } as NowPlayingSettings,
    /** Apps seen playing: id -> name. */
    seenApps: {} as Record<string, string>,
    presence: false,
    goLive: { ...SCREENSHARE.defaults } as GoLiveSettings,
    camera: { ...CAMERA.defaults } as CameraSettings,
    follow: { enabled: false, leave: true, skipAfk: true, leaveStuck: true } as FollowView,
  };

  /** What the user changes, in a menu or with Apply in the Preferences window: shown in both, then passed on. */
  readonly change = {
    autostart: (on: boolean) => this.onAutostartChanged(on), // the app shows what came of it
    checkUpdates: (on: boolean) => {
      this.showAutoUpdateCheck(on);
      this.onAutoUpdateCheckChanged(on);
    },
    rejoin: (on: boolean) => {
      this.showRejoin(on);
      this.onRejoinChanged(on);
    },
    theme: (mode: ThemeMode) => this.onThemeModeChanged(mode),
    colors: (c: Partial<ColorSettings>) => {
      this.showColors({ ...this.now.colors, ...c });
      this.onColorsChanged({ ...this.now.colors });
    },
    streamerMode: (s: Partial<StreamerModeSettings>) => {
      this.showStreamerMode({ ...this.now.streamerMode, ...s });
      this.onStreamerModeChanged({ ...this.now.streamerMode });
    },
    mono: (on: boolean) => {
      this.setMono(on);
      this.onMonoChanged(on);
    },
    forceBitrate: (on: boolean) => {
      this.showForceBitrate(on);
      this.onForceBitrateChanged(on);
    },
    pauseAlone: (on: boolean) => {
      this.showPauseAlone(on);
      this.onPauseAloneChanged(on);
    },
    fade: (f: Partial<{ enabled: boolean; ms: number }>) => {
      const { enabled, ms } = { ...this.now.fade, ...f };
      this.showFade(enabled, ms);
      this.onFadeChanged(enabled, ms);
    },
    buffers: (b: Partial<{ captureMs: number; blockMs: number }>) => {
      const { captureMs, blockMs } = { ...this.now.buffers, ...b };
      this.showBuffers(captureMs, blockMs);
      this.onBuffersChanged(captureMs, blockMs);
    },
    sounds: (s: Partial<{ enabled: boolean; volume: number }>) => {
      const { enabled, volume } = { ...this.now.sounds, ...s };
      this.showSounds(enabled, volume);
      this.onSoundsChanged(enabled, volume);
    },
    leveller: (l: Partial<LevellerSettings>) => {
      this.showLeveller({ ...this.now.leveller, ...l });
      this.onLevellerChanged({ ...this.now.leveller });
    },
    limiter: (l: Partial<LimiterSettings>) => {
      this.showLimiter({ ...this.now.limiter, ...l });
      this.onLimiterChanged({ ...this.now.limiter });
    },
    gate: (g: Partial<GateSettings>) => {
      this.showGate({ ...this.now.gate, ...g });
      this.onGateChanged({ ...this.now.gate });
    },
    visualizers: (ids: VisualizerId[]) => {
      this.setVisualizers((Object.keys(VISUALIZER_NAMES) as VisualizerId[]).filter((id) => ids.includes(id)));
      this.onVisualizersChanged([...this.now.visualizers]);
    },
    healthPanel: (on: boolean) => {
      this.setHealthPanel(on);
      this.onHealthPanelChanged(on);
    },
    miniWaveform: (on: boolean) => {
      this.showMiniWaveform(on);
      this.onMiniWaveformChanged(on);
    },
    locked: (on: boolean) => {
      this.showLocked(on);
      this.onLockChanged(on);
    },
    spectrumColors: (on: boolean) => {
      this.showSpectrumColors(on);
      this.onSpectrumColorsChanged(on);
    },
    spectrograms: (s: Partial<Record<SpectrogramKind, SpectrogramSettings>>) => {
      const { card, expanded } = { ...this.now.spectrograms, ...s };
      this.showSpectrograms(card, expanded);
      this.onSpectrogramsChanged(card, expanded);
    },
    goniometerTrails: (level: number) => {
      this.showTrails(level);
      this.onTrailsChanged(level);
    },
    xyTrails: (level: number) => {
      this.showXYTrails(level);
      this.onXYTrailsChanged(level);
    },
    scopeTrails: (level: number) => {
      this.showScopeTrails(level);
      this.onScopeTrailsChanged(level);
    },
    scopeWindowMs: (ms: number) => {
      this.showScopeWindow(ms);
      this.onScopeWindowChanged(ms);
    },
    waveformWindowMs: (ms: number) => {
      this.showWaveformWindow(ms);
      this.onWaveformWindowChanged(ms);
    },
    vu: (s: Partial<VuSettings>) => {
      this.showVu({ ...this.now.vu, ...s });
      this.onVuChanged({ ...this.now.vu });
    },
    waterfall: (s: Partial<WaterfallSettings>) => {
      this.showWaterfall({ ...this.now.waterfall, ...s });
      this.onWaterfallChanged({ ...this.now.waterfall });
    },
    circle: (s: Partial<CircleSettings>) => {
      this.showCircle({ ...this.now.circle, ...s });
      this.onCircleChanged({ ...this.now.circle });
    },
    chroma: (s: Partial<ChromaSettings>) => {
      this.showChroma({ ...this.now.chroma, ...s });
      this.onChromaChanged({ ...this.now.chroma });
    },
    bpm: (s: Partial<BpmSettings>) => {
      this.showBpm({ ...this.now.bpm, ...s });
      this.onBpmChanged({ ...this.now.bpm });
    },
    background: (s: Partial<BackgroundSettings>) => {
      this.showBackground({ ...this.now.background, ...s });
      // Picked by name: shown now, also when auto-switching has moved on from it.
      if (s.effect !== undefined) this.background.play(0, s.effect);
      if (s.effect2 !== undefined) this.background.play(1, s.effect2);
      this.showPlaying();
      this.onBackgroundChanged({ ...this.now.background });
    },
    popoutOpen: (on: boolean) => this.setPopout(on),
    lightShowWindow: (s: Partial<LightShowWindowSettings>) => {
      this.showLightShowWindow({ ...this.now.lightShowWindow, ...s });
      this.onLightShowWindowChanged({ ...this.now.lightShowWindow });
    },
    lyrics: (l: Partial<LyricsSettings>) => {
      this.showLyrics({ ...this.now.lyrics, ...l });
      this.onLyricsChanged({ ...this.now.lyrics });
    },
    nowPlaying: (s: Partial<NowPlayingSettings>) => {
      const next = { ...this.now.nowPlaying, ...s };
      this.showNowPlaying(next, this.now.seenApps);
      this.onNowPlayingChanged({ ...next, apps: [...next.apps] });
    },
    presence: (on: boolean) => {
      this.showPresence(on);
      this.onPresenceChanged(on);
    },
    goLive: (s: Partial<GoLiveSettings>) => this.goLive.change(s),
    camera: (s: Partial<CameraSettings>) => this.camera.change(s),
    follow: ({ person, enabled, ...options }: Partial<FollowView>) => {
      if (Object.keys(options).length) this.follow.onOptions(options);
      if (person) this.follow.onPick(person.id); // which turns it on
      if (enabled !== undefined && enabled !== this.now.follow.enabled) this.follow.onEnabled(enabled);
    },
  };

  private main = new QWidget();
  private accountMenu: QMenu;
  private logOut = new QAction();
  private addAccount = new QAction();
  private accountActions: QAction[] = [];
  private visualizerActions = new Map<VisualizerId, QAction>();
  private healthAction = new QAction();
  private levellerAction = new QAction();
  private lyricsApp = new QAction();
  private lyricsStream = new QAction();
  private lyricsCamera = new QAction();
  /** Menu items with no other owner, kept alive (a dropped action Qt still shows crashes). */
  private kept: QAction[] = [];
  private nowPlayingAction = new QAction();
  private miniWaveAction = new QAction();
  private presenceAction = new QAction();
  private streamerAction = new QAction();
  private showTiming: (v: number) => void = () => {};
  private lockAction = new QAction();
  /** The look last applied by applyLook, so unrelated background changes skip the restyle. */
  private lookKey = '';
  private bgAction = new QAction();
  private bgLayers = new QAction();
  private showEffect: (v: string) => void = () => {};
  private showEffect2: (v: string) => void = () => {};
  /** The Light Show's own window, made when first opened. */
  private popout?: LightShowWindow;
  private popoutAction = new QAction();
  private presetNames: string[] = [];
  /** Pooled preset entries per list (load, update, rename, delete): actions are only ever added. */
  private presetPools: Record<'load' | 'update' | 'rename' | 'remove', { menu: QMenu; actions: QAction[] }> = {} as never;
  private noPresets = new QAction();
  /** The fixed top of the Presets menu (it is rebuilt with clear(), like the Account menu). */
  private presetTop: QAction[] = [];
  private muteAction = new QAction();
  private sizes: PaneSizes = {};
  private escape: QShortcut;
  private preferences?: PreferencesWindow;
  private draft?: SettingsDraft;
  private statusText = new QLabel();
  private statsText = new QLabel();
  private voiceText = new QLabel();
  private liveText = new QLabel();
  private cameraText = new QLabel();
  private usageText = new QLabel();
  private statusSpacer = new QLabel();
  private voiceState: 'idle' | 'connecting' | 'streaming' | 'error' = 'idle';
  private liveState: [GoLiveState, string[]] = ['off', []];
  private cameraState: GoLiveState = 'off';

  constructor(studio: Studio) {
    this.window.setWindowTitle('Discord Audio Relay');
    const ai = appIcon();
    if (ai) this.window.setWindowIcon(ai);
    this.window.resize(820, 560);
    this.window.setMinimumSize(600, 420);
    this.window.setStyleSheet(style());
    this.background = new VisualBackground(this.window, studio);
    this.background.onFailed = () => this.lightShowFailed();

    // Menu bar
    const bar = new QMenuBar();
    const file = new QMenu();
    file.setTitle('&File');
    const fileItem = (text: string, run: () => void) => {
      const a = new QAction();
      a.setText(text);
      a.addEventListener('triggered', run);
      file.addAction(a);
      this.kept.push(a);
      return a;
    };
    fileItem('Preferences...', () => this.openPreferences()).setShortcut(new QKeySequence('Ctrl+,'));
    file.addSeparator();
    fileItem('Export settings...', () => this.askExport());
    fileItem('Import settings...', () => this.askImport());
    file.addSeparator();
    fileItem('Check for updates now', () => this.onCheckUpdates());
    file.addSeparator();
    fileItem('Quit', () => this.onQuit());
    bar.addMenu(file);

    this.accountMenu = new QMenu();
    this.accountMenu.setTitle('&Account');
    this.addAccount.setText('Add account…');
    this.addAccount.addEventListener('triggered', () => this.onAddAccount());
    this.logOut.setText('Log out');
    this.logOut.addEventListener('triggered', () => this.onLogOut());
    bar.addMenu(this.accountMenu);

    // Audio menu
    const audio = new QMenu();
    audio.setTitle('A&udio');
    this.muteAction.setText('Mute');
    this.muteAction.setCheckable(true);
    this.muteAction.setShortcut(new QKeySequence('Ctrl+M'));
    this.muteAction.addEventListener('triggered', () => this.onMuteToggled(this.muteAction.isChecked()));
    audio.addAction(this.muteAction);
    this.toggle(audio, this.levellerAction, 'Loudness levelling', (enabled) => this.change.leveller({ enabled }));
    const reset = new QAction();
    reset.setText('Reset integrated loudness');
    reset.addEventListener('triggered', () => this.onResetLoudness());
    audio.addAction(reset);
    this.kept.push(reset);
    audio.addSeparator();
    this.more(audio, 'Audio settings...', 'audio');
    bar.addMenu(audio);

    // View: what is shown.
    const view = new QMenu();
    view.setTitle('&View');
    const visMenu = submenu(view, 'Visualizers');
    for (const [id, name] of Object.entries(VISUALIZER_NAMES) as [VisualizerId, string][]) {
      const a = new QAction();
      a.setText(name);
      a.setCheckable(true);
      a.addEventListener('triggered', () => this.change.visualizers(this.checkedVisualizers()));
      visMenu.addAction(a);
      this.visualizerActions.set(id, a);
    }
    this.toggle(view, this.healthAction, 'Health panel', this.change.healthPanel);
    this.toggle(view, this.miniWaveAction, 'Mini oscilloscope', this.change.miniWaveform);
    this.toggle(view, this.lyricsApp, 'Synced lyrics above the player', (app) => this.change.lyrics({ app }));
    this.toggle(view, this.lockAction, 'Lock panel layout', this.change.locked);
    view.addSeparator();
    this.toggle(view, this.streamerAction, 'Streamer mode (hide personal details)', (enabled) => this.change.streamerMode({ enabled }));
    this.streamerAction.setShortcut(new QKeySequence('Ctrl+Shift+S'));
    view.addSeparator();
    this.more(view, 'Appearance settings...', 'appearance');
    this.more(view, 'Panel and meter settings...', 'meters');
    bar.addMenu(view);
    bar.addMenu(this.lightShowMenu());

    // Video: the screenshare and the camera.
    const video = new QMenu();
    video.setTitle('Vi&deo');
    const visualsProblem = this.background.available ? undefined : this.background.problem ?? 'no GPU renderer';
    this.goLive = new VideoItems(video, SCREENSHARE, {
      visualsProblem, lyrics: () => this.now.lyrics.stream, setLyrics: (stream) => this.change.lyrics({ stream }),
    });
    video.addSeparator();
    this.camera = new VideoItems(video, CAMERA, {
      visualsProblem, lyrics: () => (this.now.camera.same ? this.now.lyrics.stream : this.now.camera.lyrics), setLyrics: (lyrics) => this.change.camera({ lyrics }),
      borrowed: () => (this.now.camera.same ? this.now.goLive : undefined), borrowedText: "the screenshare's",
    });
    this.goLive.onRefreshCameras = this.camera.onRefreshCameras = () => this.onRefreshCameras();
    this.goLive.onShown = () => {
      this.now.goLive = { ...this.goLive.current };
      if (this.now.camera.same) this.camera.render();
      this.refreshPreferences();
    };
    this.camera.onShown = () => {
      const was = this.now.camera.same;
      this.now.camera = { ...this.camera.current };
      if (this.now.camera.same !== was) this.camera.render();
      this.showLyricsTicks();
      this.refreshPreferences();
    };
    video.addSeparator();
    this.more(video, 'Video settings...', 'video');
    bar.addMenu(video);

    this.follow.onShown = () => {
      this.now.follow = { ...this.follow.current };
      this.refreshPreferences();
    };
    this.follow.onMore = () => this.openPreferences('follow');
    bar.addMenu(this.follow.menu);

    // Now Playing: the panel and the Discord status.
    const media = new QMenu();
    media.setTitle('&Now Playing');
    this.toggle(media, this.nowPlayingAction, 'Show now playing panel', (enabled) => this.change.nowPlaying({ enabled }));
    this.toggle(media, this.presenceAction, 'Show as my Discord status ("Listening to ...")', this.change.presence);
    media.addSeparator();
    this.more(media, 'Now Playing settings (allowed apps)...', 'nowplaying');
    bar.addMenu(media);
    bar.addMenu(this.lyricsMenu());
    bar.addMenu(this.presetsMenu());
    bar.addMenu(this.helpMenu());
    this.window.setMenuBar(bar);

    const status = new QStatusBar();
    status.setSizeGripEnabled(true);
    // Left: what's happening, then the voice and live badges; right: stats and machine usage.
    status.addWidget(this.statusText);
    status.addWidget(this.voiceText);
    status.addWidget(this.liveText);
    status.addWidget(this.cameraText);
    status.addWidget(this.statusSpacer, 1);
    status.addPermanentWidget(this.statsText);
    status.addPermanentWidget(this.usageText);
    this.setVoiceState('idle');
    this.setLiveState('off', []);
    this.setCameraState('off');
    this.window.setStatusBar(status);

    // Main view: rail | channels | stream panel. The bars after the rail and the channel column
    // set their widths; the stream panel takes the rest (it keeps at least MAIN_MIN).
    const MAIN_MIN = 320;
    const spare = () => this.stream.widget.width() - MAIN_MIN;
    const railHandle = dragHandle({
      axis: 'x', target: this.browser.rail, side: 1, min: RAIL_DEFAULT, room: () => Math.min(spare(), 260 - this.browser.rail.width()),
      onResize: (px, done) => this.sized('rail', px, done),
    });
    const sideHandle = dragHandle({
      axis: 'x', target: this.browser.side, side: 1, min: 120, room: spare,
      onResize: (px, done) => this.sized('side', px, done),
    });
    const ml = new QBoxLayout(Direction.LeftToRight);
    ml.setContentsMargins(0, 0, 0, 0);
    ml.setSpacing(0);
    ml.addWidget(this.browser.rail);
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
    const cl = new QBoxLayout(Direction.TopToBottom);
    cl.setContentsMargins(0, 0, 0, 0);
    cl.setSpacing(0);
    cl.addWidget(this.banners.widget);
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

  show(): void {
    this.window.show();
  }

  /** Applies saved pane sizes; anything missing keeps its default. */
  setSizes(sizes: PaneSizes): void {
    this.sizes = { ...sizes };
    setPaneSize(this.browser.rail, 'x', sizes.rail ?? RAIL_DEFAULT);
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

  /** Rebuilds the Account menu: one checkable entry per saved account. */
  setAccounts(list: AccountItem[], activeId?: string): void {
    this.accountMenu.clear();
    this.accountActions = [];
    for (const acc of list) {
      const a = new QAction();
      a.setText(acc.name);
      a.setCheckable(true);
      a.setChecked(acc.id === activeId);
      a.addEventListener('triggered', () => {
        a.setChecked(true); // re-clicking the active one must not uncheck it
        if (acc.id !== activeId) this.onSwitchAccount(acc.id);
      });
      this.accountMenu.addAction(a);
      this.accountActions.push(a);
    }
    if (list.length) this.accountMenu.addSeparator();
    this.accountMenu.addAction(this.addAccount);
    this.logOut.setEnabled(!!activeId);
    this.accountMenu.addAction(this.logOut);
  }

  setVisualizers(ids: VisualizerId[]): void {
    this.now.visualizers = [...ids];
    for (const [id, a] of this.visualizerActions) a.setChecked(ids.includes(id));
    this.refreshPreferences();
    this.stream.setVisualizers(ids);
  }

  setMuted(muted: boolean): void {
    this.muteAction.setChecked(muted);
    this.browser.setMuted(muted);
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

  /** Lyrics: where they are shown, and the timing. (The one above the player is in View too, with the other panels.) */
  private lyricsMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('Ly&rics');
    menu.addAction(this.lyricsApp);
    this.toggle(menu, this.lyricsStream, 'Synced lyrics on the screenshare', (stream) => this.change.lyrics({ stream }));
    this.toggle(menu, this.lyricsCamera, 'Synced lyrics on the camera', (lyrics) => this.change.camera({ lyrics }));
    menu.addSeparator();
    this.showTiming = choices<number>(submenu(menu, 'Timing'), [[-1000, 'Earlier by 1 s'], [-500, 'Earlier by 0.5 s'], [-250, 'Earlier by 0.25 s'], [0, 'As published'],
      [250, 'Later by 0.25 s'], [500, 'Later by 0.5 s'], [1000, 'Later by 1 s']], (offsetMs) => this.change.lyrics({ offsetMs }));
    menu.addSeparator();
    this.more(menu, 'Lyrics settings...', 'lyrics');
    return menu;
  }

  showLyrics(l: LyricsSettings): void {
    this.now.lyrics = { ...l };
    this.lyricsApp.setChecked(l.app);
    this.goLive.render();
    this.camera.render(); // ticks the ones here too
    this.showTiming(l.offsetMs);
    this.browser.lyrics.setSettings(l);
    this.refreshPreferences();
  }

  private showLyricsTicks(): void {
    const { camera, lyrics } = this.now;
    this.lyricsStream.setChecked(lyrics.stream);
    this.lyricsCamera.setChecked(camera.same ? lyrics.stream : camera.lyrics);
    this.lyricsCamera.setEnabled(!camera.same);
  }

  showLeveller(l: LevellerSettings): void {
    this.now.leveller = { ...l };
    this.levellerAction.setChecked(l.enabled);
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
    this.nowPlayingAction.setChecked(s.enabled);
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
    this.miniWaveAction.setChecked(on);
    this.refreshPreferences();
    this.browser.setMiniWaveform(on);
  }

  showPresence(on: boolean): void {
    this.now.presence = on;
    this.presenceAction.setChecked(on);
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
    this.setVoiceState(this.voiceState);
    this.setLiveState(...this.liveState);
    this.setCameraState(this.cameraState);
    this.browser.refreshTheme();
    this.stream.refreshTheme();
    this.setDependencies(this.dependencyItems);
    this.preferences?.restyle(style());
  }
  private themed = false;

  showColors(c: ColorSettings): void {
    this.now.colors = { ...c };
    setMeterColors(c);
    this.stream.refreshTheme();
    this.refreshPreferences();
  }

  /** The Light Show menu: the GPU visuals behind the panels. */
  private lightShowMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('&Light Show');
    const bg = this.background;
    this.toggle(menu, this.bgAction, bg.available ? 'Light show behind the panels' : 'Light show behind the panels (not built: npm run build:native)',
      (enabled) => this.change.background({ enabled }));
    this.bgAction.setEnabled(bg.available);
    this.toggle(menu, this.popoutAction, 'Light show in its own window', (on) => this.setPopout(on));
    this.popoutAction.setEnabled(bg.available);
    menu.addSeparator();
    this.showEffect = this.effectMenu(submenu(menu, 'Effect'), (effect) => this.change.background({ effect }));
    bg.onEffect = () => {
      this.showPlaying();
      this.refreshPreferences();
    };
    const layer = submenu(menu, 'Second layer');
    this.toggle(layer, this.bgLayers, 'Layer a second effect over the first', (layers) => this.change.background({ layers }));
    layer.addSeparator();
    // Picking one means you want to see it.
    this.showEffect2 = this.effectMenu(layer, (effect2) => this.change.background({ effect2, layers: true }));
    menu.addSeparator();
    this.more(menu, 'Light Show settings...', 'lightshow');
    return menu;
  }

  /** Ticks the effects playing (auto-switching may have moved on from the chosen ones). */
  private showPlaying(): void {
    const [first, second] = this.background.playing;
    this.showEffect(first);
    this.showEffect2(second);
  }

  /** Fills a menu with every effect, by group; returns a function that ticks one. */
  private effectMenu(menu: QMenu, onPick: (name: string) => void): (name: string) => void {
    const shows = EFFECT_GROUPS.map(([group, names], i) => {
      if (i) menu.addSeparator();
      section(menu, group);
      return choices(menu, names.map((n) => [n, n]), onPick);
    });
    return (name) => shows.forEach((show) => show(name));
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
      this.setStatus('The light show could not start (see latest.log)');
    }
    this.showPopoutOpen(ok);
  }

  private lightShowFailed(): void {
    this.popout?.close();
    if (this.now.background.enabled) this.showBackground({ ...this.now.background, enabled: false });
    this.setStatus('The light show could not start (see latest.log)');
  }

  private showPopoutOpen(on: boolean): void {
    this.now.popoutOpen = on;
    this.popoutAction.setChecked(on);
    this.refreshPreferences();
  }

  /** Opens the Preferences window, at a category if one is named. */
  openPreferences(page?: string): void {
    this.onPreferences(); // some settings may have been changed outside the app
    this.preferences ??= this.makePreferences();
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
  }

  /** A setting was shown anew: the Preferences window shows it too. */
  private refreshPreferences(): void {
    this.preferences?.refresh();
  }

  /** A menu item that is on or off. */
  private toggle(menu: QMenu, a: QAction, text: string, change: (on: boolean) => void): void {
    a.setText(text);
    a.setCheckable(true);
    a.addEventListener('triggered', () => change(a.isChecked()));
    menu.addAction(a);
  }

  /** A menu's last item: the rest of its settings. */
  private more(menu: QMenu, text: string, page: string): void {
    const a = new QAction();
    a.setText(text);
    a.addEventListener('triggered', () => this.openPreferences(page));
    menu.addAction(a);
    this.kept.push(a);
  }

  /** Help menu: what to send when something is wrong or missing. */
  private helpMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('&Help');
    this.banners.onShowDependencies = () => this.onDependencies();
    const item = (text: string, run: () => void) => {
      const a = new QAction();
      a.setText(text);
      a.addEventListener('triggered', run);
      menu.addAction(a);
      this.kept.push(a);
    };
    item('Dependencies...', () => this.onDependencies());
    menu.addSeparator();
    item('Copy problem report', () => this.onCopyReport());
    item('Report a problem on GitHub...', () => this.onOpenIssue('problem'));
    menu.addSeparator();
    item('Suggest a feature...', () => this.onOpenIssue('feature'));
    return menu;
  }

  /** Opens the window that lists what the app needs installed. */
  showDependencies(): void {
    if (!this.dependencies) {
      const w = this.dependencies = new DependenciesWindow(appIcon());
      w.onCheck = () => this.onCheckDependencies();
      w.onReadMore = () => this.onReadDependencies();
      w.setItems(this.dependencyItems, style());
    }
    this.dependencies.show();
  }

  setDependencies(items: DependencyItem[]): void {
    this.dependencyItems = items;
    this.dependencies?.setItems(items, style());
  }

  setCheckingDependencies(on: boolean): void {
    this.dependencies?.setChecking(on);
  }

  private dependencies?: DependenciesWindow;
  private dependencyItems: DependencyItem[] = [];

  /** Shows and applies the background settings. */
  showBackground(s: BackgroundSettings): void {
    const bg = this.now.background = { ...s };
    const ok = this.background.configure(bg);
    if (!ok) bg.enabled = false;
    this.bgAction.setChecked(bg.enabled);
    this.showPlaying();
    this.bgLayers.setChecked(s.layers);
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
    this.streamerAction.setChecked(s.enabled);
    this.refreshPreferences();
    this.stream.setCodeHidden(s.enabled && s.code);
    this.browser.setCustomHidden(s.enabled && s.account);
  }

  askExport(): void {
    const path = this.askFile('Export settings', true);
    if (path) this.onExportSettings(path);
  }

  askImport(): void {
    const path = this.askFile('Import settings', false);
    if (path && this.confirm('Replace your settings and presets with the ones in this file? Your accounts stay as they are.', 'Import', false, 'Import settings')) {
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
    this.lockAction.setChecked(on);
    this.stream.setLocked(on);
    this.refreshPreferences();
  }

  showXYTrails(level: number): void {
    this.now.xyTrails = level;
    this.stream.setXYTrails(level);
    this.refreshPreferences();
  }

  /** Presets menu: save the current setup, load one, or update, rename or delete one. */
  private presetsMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('&Presets');
    const save = new QAction();
    save.setText('Save current setup as a new preset...');
    save.addEventListener('triggered', () => {
      const name = this.askName('Save preset', 'Name for this setup (device, audio settings, panels and visualizer settings):', '');
      if (!name) return;
      if (this.presetNames.includes(name) && !this.confirm(`Replace the preset "${name}" with the current setup?`, 'Replace')) return;
      this.onSavePreset(name);
    });
    const sub = (title: string) => {
      const m = new QMenu();
      m.setTitle(title);
      const a = new QAction();
      a.setText(title);
      a.setMenu(m);
      return { m, a };
    };
    const update = sub('Update preset with the current setup');
    const rename = sub('Rename preset');
    const remove = sub('Delete preset');
    const sep = new QAction();
    sep.setSeparator(true);
    const head = new QAction();
    head.setText('Load');
    head.setEnabled(false);
    this.presetTop = [save, update.a, rename.a, remove.a, sep, head];
    this.noPresets.setText('(no presets yet)');
    this.noPresets.setEnabled(false);
    this.presetPools = {
      load: { menu, actions: [] },
      update: { menu: update.m, actions: [] },
      rename: { menu: rename.m, actions: [] },
      remove: { menu: remove.m, actions: [] },
    };
    this.showPresets([]);
    return menu;
  }

  /** Lists the saved presets in the Presets menu. */
  showPresets(names: string[]): void {
    this.presetNames = [...names];
    const run: Record<keyof typeof this.presetPools, (name: string) => void> = {
      load: (n) => this.onLoadPreset(n),
      update: (n) => {
        if (this.confirm(`Overwrite the preset "${n}" with the current setup?`, 'Overwrite')) this.onUpdatePreset(n);
      },
      rename: (n) => {
        const to = this.askName('Rename preset', `New name for "${n}":`, n);
        if (!to || to === n) return;
        if (this.presetNames.includes(to)) return void this.confirm(`There is already a preset called "${to}".`, 'OK', true);
        this.onRenamePreset(n, to);
      },
      remove: (n) => {
        if (this.confirm(`Delete the preset "${n}"?`, 'Delete')) this.onDeletePreset(n);
      },
    };
    for (const [kind, pool] of Object.entries(this.presetPools) as [keyof typeof this.presetPools, { menu: QMenu; actions: QAction[] }][]) {
      while (pool.actions.length < names.length) {
        const a = new QAction();
        const index = pool.actions.length;
        a.addEventListener('triggered', () => {
          const name = this.presetNames[index];
          if (name !== undefined) run[kind](name);
        });
        pool.actions.push(a);
      }
      pool.menu.clear();
      if (kind === 'load') for (const a of this.presetTop) pool.menu.addAction(a);
      if (!names.length) pool.menu.addAction(kind === 'load' ? this.noPresets : this.disabledNone(kind));
      names.forEach((n, i) => {
        pool.actions[i].setText(n.replace(/&/g, '&&'));
        pool.menu.addAction(pool.actions[i]);
      });
    }
  }

  private nones = new Map<string, QAction>();
  private disabledNone(kind: string): QAction {
    let a = this.nones.get(kind);
    if (!a) {
      a = new QAction();
      a.setText('(no presets yet)');
      a.setEnabled(false);
      this.nones.set(kind, a);
    }
    return a;
  }

  /** Asks for a name; undefined when cancelled or empty. */
  private askName(title: string, label: string, value: string): string | undefined {
    const d = new QInputDialog();
    d.setWindowTitle(title);
    d.setLabelText(label);
    d.setTextValue(value);
    d.setOkButtonText('Save');
    d.exec();
    if (d.result() !== 1) return undefined;
    return d.textValue().trim().slice(0, 60) || undefined;
  }

  /** A yes / cancel question; true when the first button was clicked. */
  private confirm(text: string, yes: string, only = false, title = 'Presets'): boolean {
    const box = new QMessageBox();
    box.setWindowTitle(title);
    box.setText(text);
    let ok = false;
    const y = new QPushButton();
    y.setText(yes);
    y.addEventListener('clicked', () => (ok = true));
    box.addButton(y, ButtonRole.AcceptRole);
    if (!only) {
      const n = new QPushButton();
      n.setText('Cancel');
      box.addButton(n, ButtonRole.RejectRole);
    }
    y.setDefault(true); // (box.setDefaultButton always throws in NodeGui)
    box.exec();
    return ok;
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
    this.healthAction.setChecked(on);
    this.stream.setHealthVisible(on);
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

  /** Left side of the status bar (connection state). */
  setStatus(text: string): void {
    this.statusText.setText(text);
  }

  /** Right side of the status bar (live numbers). */
  setStats(text: string): void {
    this.statsText.setText(text);
  }

  /** Status bar: the voice connection. */
  setVoiceState(state: 'idle' | 'connecting' | 'streaming' | 'error'): void {
    this.voiceState = state;
    const [text, color] = {
      idle: ['Not in a call', C.muted],
      connecting: ['Connecting…', C.yellow],
      streaming: ['Connected', C.green],
      error: ['Voice error', C.red],
    }[state];
    this.voiceText.setText(text);
    this.voiceText.setStyleSheet(`color: ${color};`);
  }

  /** Status bar: the Go Live badge; hovering it lists who is watching. */
  setLiveState(state: GoLiveState, viewers: string[]): void {
    this.liveState = [state, viewers];
    const live = state === 'live';
    const n = viewers.length;
    this.liveText.setText(live ? `LIVE${n ? ` · ${n} watching` : ''}` : state === 'starting' ? 'Starting screenshare…' : 'Not screensharing');
    this.liveText.setToolTip(!live ? '' : n ? `Watching:\n${viewers.join('\n')}` : 'Nobody is watching yet');
    this.liveText.setStyleSheet(live ? `color: #ffffff; background: ${C.red}; font-weight: 600; border-radius: 3px; padding: 0 5px;`
      : `color: ${state === 'starting' ? C.yellow : C.muted};`);
  }

  /** Status bar: the account's camera, while it is on. */
  setCameraState(state: GoLiveState): void {
    this.cameraState = state;
    const on = state === 'live';
    this.cameraText.setText(on ? 'Camera on' : state === 'starting' ? 'Turning the camera on…' : '');
    this.cameraText.setStyleSheet(`color: ${on ? C.green : C.yellow};`);
  }

  /** Status bar: this app's CPU and GPU use (all its processes), % of the machine. */
  setUsage(cpu: number, gpu?: number): void {
    const pct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
    this.usageText.setText(`CPU ${pct(cpu)}${gpu === undefined ? '' : `   GPU ${pct(gpu)}`}`);
  }

  private checkedVisualizers(): VisualizerId[] {
    return [...this.visualizerActions].filter(([, a]) => a.isChecked()).map(([id]) => id);
  }
}
