import {
  QMainWindow, QWidget, QShortcut, QMenuBar, QMenu, QAction, QBoxLayout, QStatusBar, QLabel, QKeySequence, Direction, WidgetEventTypes,
  QInputDialog, QMessageBox, QPushButton, ButtonRole,
} from '@nodegui/nodegui';
import { style, applyTheme, themeName, C, type ThemeName } from './theme';
import { GoLiveMenu } from './goLiveMenu';
import { VisualBackground, BACKGROUND_DEFAULTS, type BackgroundSettings } from '../visuals/background';
import { EFFECT_NAMES, EFFECT_GROUPS } from '../visuals/presets';
import { setMeterColors, setMeterSurface, METER_PRESETS, SCOPE_PRESETS, SPECTROGRAM_PRESETS, type MeterPreset, type ScopePreset, type SpectrogramPreset } from './meters';
import { clearIconCache } from './icons';
import { appIcon } from './icons';
import { LoginView } from './loginView';
import { ChannelBrowser, RAIL_DEFAULT } from './channelBrowser';
import { StreamPanel } from './streamPanel';
import { dragHandle, setPaneSize, type PaneSizes } from './handle';
import { VISUALIZER_NAMES, type AccountItem, type SpectrogramSettings, type VisualizerId, type GoLiveState, type LyricsSettings } from './types';
import { LYRICS_DEFAULTS } from '../core/lyricsMotion';

type SpectrogramKind = 'card' | 'expanded';

/** Spectrogram menu choices: setting, section title, values, label for a value. */
const SG_CHOICES: [keyof SpectrogramSettings, string, number[], (v: number) => string][] = [
  ['bands', 'Frequency rows', [128, 256, 480, 960], (v) => `${v}`],
  ['fft', 'FFT size (higher = finer low end, slower)', [2048, 4096, 8192, 16384], (v) => `${v}`],
  ['rate', 'Speed', [30, 60, 120], (v) => `${v} columns/s`],
  ['history', 'History', [5, 10, 20, 30, 60], (v) => `${v} s`],
  ['floor', 'Floor', [-80, -100, -120], (v) => `${v} dB`],
];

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

/** Background settings picked from a list in the menu. */
type BgChoice = 'effect' | 'cycleSec' | 'opacity' | 'scale' | 'fps' | 'fadeSec' | 'reactivity' | 'speed' | 'brightness' | 'flashing';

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

  onClose: () => void = () => {};
  /** Pane sizes changed by dragging (all of them, to save). */
  onSizesChanged: (sizes: PaneSizes) => void = () => {};
  onQuit: () => void = () => {};
  onCheckUpdates: () => void = () => {};
  onAutoUpdateCheckChanged: (on: boolean) => void = () => {};
  onAutostartChanged: (on: boolean) => void = () => {};
  /** The File menu is opening: the startup setting may have been changed outside the app. */
  onFileMenu: () => void = () => {};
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
  onLockChanged: (locked: boolean) => void = () => {};
  onBackgroundChanged: (s: BackgroundSettings) => void = () => {};
  /** The GPU background behind the whole window (see src/visuals). */
  readonly background: VisualBackground;
  /** Go Live menu (created with the background, which renders the stream). */
  goLive!: GoLiveMenu;
  onXYTrailsChanged: (level: number) => void = () => {};
  onSavePreset: (name: string) => void = () => {};
  onLoadPreset: (name: string) => void = () => {};
  onUpdatePreset: (name: string) => void = () => {};
  onRenamePreset: (from: string, to: string) => void = () => {};
  onDeletePreset: (name: string) => void = () => {};

  private main = new QWidget();
  private accountMenu: QMenu;
  private logOut = new QAction();
  private addAccount = new QAction();
  private accountActions: QAction[] = [];
  private visualizerActions = new Map<VisualizerId, QAction>();
  private healthAction = new QAction();
  private colorsAction = new QAction();
  private gateAction = new QAction();
  private limiterAction = new QAction();
  private limiter: LimiterSettings = { enabled: false, ceilingDb: -1, releaseMs: 100 };
  private levellerAction = new QAction();
  private lyrics: LyricsSettings = { ...LYRICS_DEFAULTS };
  private lyricsApp = new QAction();
  private lyricsStream = new QAction();
  private lyricsWrap = new QAction();
  private showLyricsChoices: ((s: LyricsSettings) => void)[] = [];
  /** Menu items with no other owner, kept alive (a dropped action Qt still shows crashes). */
  private kept: QAction[] = [];
  private leveller: LevellerSettings = { enabled: false, targetLufs: -16, strength: 'normal' };
  private showLevellerTarget: (v: number) => void = () => {};
  private showLevellerStrength: (v: LevellerSettings['strength']) => void = () => {};
  private showLimiterCeiling: (v: number) => void = () => {};
  private showLimiterRelease: (v: number) => void = () => {};
  private nowPlayingAction = new QAction();
  private miniWaveAction = new QAction();
  private forceBitrateAction = new QAction();
  private presenceAction = new QAction();
  private showThemeChoice: (v: ThemeMode) => void = () => {};
  private colors: ColorSettings = { meter: 'classic', scope: 'green', spectrogram: 'inferno' };
  private showColorChoice: { [K in keyof ColorSettings]: (v: ColorSettings[K]) => void } = {
    meter: () => {}, scope: () => {}, spectrogram: () => {},
  };
  private whitelistAction = new QAction();
  private appsMenu!: QMenu;
  private appActions = new Map<string, QAction>();
  private nowPlaying: NowPlayingSettings = { enabled: true, whitelist: false, apps: [] };
  private aloneAction = new QAction();
  private rejoinAction = new QAction();
  private autostartAction = new QAction();
  private updatesAction = new QAction();
  private gate: GateSettings = { enabled: false, thresholdDb: -60, holdMs: 2000 };
  private showGateThreshold: (v: number) => void = () => {};
  private showGateHold: (v: number) => void = () => {};
  private showTrailsChoice: (v: number) => void = () => {};
  private showWaveChoice: (v: number) => void = () => {};
  private showScopeChoice: (v: number) => void = () => {};
  private showScopeTrailsChoice: (v: number) => void = () => {};
  private showXYTrailsChoice: (v: number) => void = () => {};
  private lockAction = new QAction();
  private bg: BackgroundSettings = { ...BACKGROUND_DEFAULTS };
  /** The look last applied by applyLook, so unrelated background changes skip the restyle. */
  private lookKey = '';
  private bgAction = new QAction();
  private bgPauseAction = new QAction();
  private bgShow: { [K in BgChoice]: (v: BackgroundSettings[K]) => void } = {
    effect: () => {}, cycleSec: () => {}, opacity: () => {}, scale: () => {}, fps: () => {}, fadeSec: () => {},
    reactivity: () => {}, speed: () => {}, brightness: () => {}, flashing: () => {},
  };
  private bgShuffle = new QAction();
  private bgBeatSwitch = new QAction();
  private bgInclude = new Map<string, QAction>();
  private presetNames: string[] = [];
  /** Pooled preset entries per list (load, update, rename, delete): actions are only ever added. */
  private presetPools: Record<'load' | 'update' | 'rename' | 'remove', { menu: QMenu; actions: QAction[] }> = {} as never;
  private noPresets = new QAction();
  /** The fixed top of the Presets menu (it is rebuilt with clear(), like the Account menu). */
  private presetTop: QAction[] = [];
  private sg: Record<SpectrogramKind, SpectrogramSettings> = {
    card: { fft: 4096, bands: 128, rate: 30, history: 10, floor: -100 },
    expanded: { fft: 8192, bands: 480, rate: 60, history: 20, floor: -100 },
  };
  private sgActions: Record<SpectrogramKind, Map<string, QAction>> = { card: new Map(), expanded: new Map() };
  private muteAction = new QAction();
  private sizes: PaneSizes = {};
  private escape: QShortcut;
  private monoAction = new QAction();
  private fadeAction = new QAction();
  private fadeTimes = new Map<number, QAction>();
  private soundAction = new QAction();
  private soundVolumes = new Map<number, QAction>();
  private soundVolume = 100;
  private fadeMs = 250;
  private captureActions = new Map<number, QAction>();
  private blockActions = new Map<number, QAction>();
  private captureMs = 20;
  private blockMs = 20;
  private statusText = new QLabel();
  private statsText = new QLabel();
  private voiceText = new QLabel();
  private liveText = new QLabel();
  private usageText = new QLabel();
  private statusSpacer = new QLabel();
  private voiceState: 'idle' | 'connecting' | 'streaming' | 'error' = 'idle';
  private liveState: [GoLiveState, string[]] = ['off', []];

  constructor() {
    this.window.setWindowTitle('Discord Audio Relay');
    const ai = appIcon();
    if (ai) this.window.setWindowIcon(ai);
    this.window.resize(820, 560);
    this.window.setMinimumSize(600, 420);
    this.window.setStyleSheet(style());
    this.background = new VisualBackground(this.window);

    // Menu bar
    const bar = new QMenuBar();
    const file = new QMenu();
    file.setTitle('&File');
    file.addEventListener('aboutToShow', () => this.onFileMenu());
    this.autostartAction.setText('Launch on startup');
    this.autostartAction.setCheckable(true);
    this.autostartAction.addEventListener('triggered', () => this.onAutostartChanged(this.autostartAction.isChecked()));
    file.addAction(this.autostartAction);
    file.addSeparator();
    const checkNow = new QAction();
    checkNow.setText('Check for updates now');
    checkNow.addEventListener('triggered', () => this.onCheckUpdates());
    file.addAction(checkNow);
    this.updatesAction.setText('Check for updates automatically');
    this.updatesAction.setCheckable(true);
    this.updatesAction.addEventListener('triggered', () => this.onAutoUpdateCheckChanged(this.updatesAction.isChecked()));
    file.addAction(this.updatesAction);
    file.addSeparator();
    const quit = new QAction();
    quit.setText('Quit');
    quit.addEventListener('triggered', () => this.onQuit());
    file.addAction(quit);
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
    audio.addSeparator();
    this.forceBitrateAction.setText("Force channel bitrate (your bitrate is the ceiling)");
    this.forceBitrateAction.setCheckable(true);
    this.forceBitrateAction.addEventListener('triggered', () => this.onForceBitrateChanged(this.forceBitrateAction.isChecked()));
    audio.addAction(this.forceBitrateAction);
    this.monoAction.setText('Mono');
    this.monoAction.setCheckable(true);
    this.monoAction.addEventListener('triggered', () => this.onMonoChanged(this.monoAction.isChecked()));
    audio.addAction(this.monoAction);
    audio.addSeparator();
    this.fadeAction.setText('Fade on mute / unmute');
    this.fadeAction.setCheckable(true);
    this.fadeAction.addEventListener('triggered', () => this.emitFade());
    audio.addAction(this.fadeAction);
    const fadeMenu = submenu(audio, 'Fade time');
    for (const ms of [100, 250, 500, 1000, 2000]) {
      const a = new QAction();
      a.setText(ms < 1000 ? `${ms} ms` : `${ms / 1000} s`);
      a.setCheckable(true);
      a.addEventListener('triggered', () => {
        this.fadeMs = ms;
        this.showFade(this.fadeAction.isChecked(), ms);
        this.emitFade();
      });
      fadeMenu.addAction(a);
      this.fadeTimes.set(ms, a);
    }
    audio.addSeparator();
    const buffers = submenu(audio, 'Buffers');
    section(buffers, 'Capture buffer (lower = less latency)');
    for (const ms of [10, 20, 40, 80]) {
      const a = new QAction();
      a.setText(`${ms} ms${ms === 20 ? ' (default)' : ''}`);
      a.setCheckable(true);
      a.addEventListener('triggered', () => {
        this.showBuffers(ms, this.blockMs);
        this.onBuffersChanged(ms, this.blockMs);
      });
      buffers.addAction(a);
      this.captureActions.set(ms, a);
    }
    buffers.addSeparator();
    section(buffers, 'Encoder block');
    for (const ms of [10, 20]) {
      const a = new QAction();
      a.setText(`${ms} ms${ms === 20 ? ' (default)' : ''}`);
      a.setCheckable(true);
      a.addEventListener('triggered', () => {
        this.showBuffers(this.captureMs, ms);
        this.onBuffersChanged(this.captureMs, ms);
      });
      buffers.addAction(a);
      this.blockActions.set(ms, a);
    }
    audio.addSeparator();
    this.soundAction.setText('Sound effects');
    this.soundAction.setCheckable(true);
    this.soundAction.addEventListener('triggered', () => this.onSoundsChanged(this.soundAction.isChecked(), this.soundVolume));
    audio.addAction(this.soundAction);
    const volMenu = submenu(audio, 'Sound volume');
    for (const v of [25, 50, 75, 100]) {
      const a = new QAction();
      a.setText(`${v}%`);
      a.setCheckable(true);
      a.addEventListener('triggered', () => {
        this.showSounds(this.soundAction.isChecked(), v);
        this.onSoundsChanged(this.soundAction.isChecked(), v);
      });
      volMenu.addAction(a);
      this.soundVolumes.set(v, a);
    }
    audio.addSeparator();
    this.levellerAction.setText('Loudness levelling');
    this.levellerAction.setCheckable(true);
    this.levellerAction.addEventListener('triggered', () => this.emitLeveller({ enabled: this.levellerAction.isChecked() }));
    audio.addAction(this.levellerAction);
    const levMenu = submenu(audio, 'Levelling settings');
    section(levMenu, 'Aim for (louder is higher)');
    this.showLevellerTarget = choices(levMenu, [[-20, '-20 LUFS (quiet)'], [-18, '-18 LUFS'], [-16, '-16 LUFS'], [-14, '-14 LUFS (streaming services)'], [-12, '-12 LUFS (loud)']],
      (v) => this.emitLeveller({ targetLufs: v }));
    levMenu.addSeparator();
    section(levMenu, 'Strength');
    this.showLevellerStrength = choices<LevellerSettings['strength']>(levMenu,
      [['gentle', 'Gentle (up to ±6 dB, slow)'], ['normal', 'Normal (up to ±10 dB)'], ['strong', 'Strong (up to ±15 dB, quicker)']],
      (v) => this.emitLeveller({ strength: v }));
    this.limiterAction.setText('Limiter');
    this.limiterAction.setCheckable(true);
    this.limiterAction.addEventListener('triggered', () => this.emitLimiter({ enabled: this.limiterAction.isChecked() }));
    audio.addAction(this.limiterAction);
    const limMenu = submenu(audio, 'Limiter settings');
    section(limMenu, 'Ceiling (never goes above)');
    this.showLimiterCeiling = choices(limMenu, [-0.1, -0.5, -1, -3, -6].map((v) => [v, `${v} dBFS`]),
      (v) => this.emitLimiter({ ceilingDb: v }));
    limMenu.addSeparator();
    section(limMenu, 'Release (how fast it lets go)');
    this.showLimiterRelease = choices(limMenu, [[30, '30 ms (punchy)'], [100, '100 ms'], [250, '250 ms'], [600, '600 ms (smooth)']],
      (v) => this.emitLimiter({ releaseMs: v }));
    audio.addSeparator();
    this.gateAction.setText('Silence gate');
    this.gateAction.setCheckable(true);
    this.gateAction.addEventListener('triggered', () => this.emitGate({ enabled: this.gateAction.isChecked() }));
    audio.addAction(this.gateAction);
    const gateMenu = submenu(audio, 'Silence gate settings');
    section(gateMenu, 'Stop sending below');
    this.showGateThreshold = choices(gateMenu, [-70, -60, -50, -40].map((v) => [v, `${v} dBFS`]),
      (v) => this.emitGate({ thresholdDb: v }));
    gateMenu.addSeparator();
    section(gateMenu, 'After it has been quiet for');
    this.showGateHold = choices(gateMenu, [[500, '0.5 s'], [1000, '1 s'], [2000, '2 s'], [5000, '5 s'], [10000, '10 s']],
      (v) => this.emitGate({ holdMs: v }));
    this.aloneAction.setText('Pause when nobody else is in the call');
    this.aloneAction.setCheckable(true);
    this.aloneAction.addEventListener('triggered', () => this.onPauseAloneChanged(this.aloneAction.isChecked()));
    audio.addAction(this.aloneAction);
    audio.addSeparator();
    this.rejoinAction.setText('Rejoin my call automatically after restarting the app');
    this.rejoinAction.setCheckable(true);
    this.rejoinAction.addEventListener('triggered', () => this.onRejoinChanged(this.rejoinAction.isChecked()));
    audio.addAction(this.rejoinAction);
    bar.addMenu(audio);

    // View: what is shown, then each visualizer's own settings, then the look.
    const view = new QMenu();
    view.setTitle('&View');
    const visMenu = submenu(view, 'Visualizers');
    for (const [id, name] of Object.entries(VISUALIZER_NAMES) as [VisualizerId, string][]) {
      const a = new QAction();
      a.setText(name);
      a.setCheckable(true);
      a.addEventListener('triggered', () => this.onVisualizersChanged(this.checkedVisualizers()));
      visMenu.addAction(a);
      this.visualizerActions.set(id, a);
    }
    this.healthAction.setText('Health panel');
    this.healthAction.setCheckable(true);
    this.healthAction.addEventListener('triggered', () => {
      this.stream.setHealthVisible(this.healthAction.isChecked());
      this.onHealthPanelChanged(this.healthAction.isChecked());
    });
    view.addAction(this.healthAction);
    this.miniWaveAction.setText('Mini oscilloscope under the voice panel');
    this.miniWaveAction.setCheckable(true);
    this.miniWaveAction.addEventListener('triggered', () => {
      this.browser.setMiniWaveform(this.miniWaveAction.isChecked());
      this.onMiniWaveformChanged(this.miniWaveAction.isChecked());
    });
    view.addAction(this.miniWaveAction);
    this.lyricsApp.setText('Synced lyrics above the player');
    this.lyricsApp.setCheckable(true);
    this.lyricsApp.addEventListener('triggered', () => this.emitLyrics({ app: this.lyricsApp.isChecked() }));
    view.addAction(this.lyricsApp);
    this.lockAction.setText('Lock panel layout');
    this.lockAction.setCheckable(true);
    this.lockAction.addEventListener('triggered', () => {
      this.stream.setLocked(this.lockAction.isChecked());
      this.onLockChanged(this.lockAction.isChecked());
    });
    view.addAction(this.lockAction);
    view.addSeparator();

    const settings = submenu(view, 'Visualizer settings');
    const loudMenu = submenu(settings, 'Loudness');
    const reset = new QAction();
    reset.setText('Reset integrated loudness');
    reset.addEventListener('triggered', () => this.onResetLoudness());
    loudMenu.addAction(reset);
    const specMenu = submenu(settings, 'Spectrum analyzer');
    this.colorsAction.setText('Color bars by band');
    this.colorsAction.setCheckable(true);
    this.colorsAction.addEventListener('triggered', () => {
      this.stream.setSpectrumColors(this.colorsAction.isChecked());
      this.onSpectrumColorsChanged(this.colorsAction.isChecked());
    });
    specMenu.addAction(this.colorsAction);
    const scopeMenu = submenu(settings, 'Oscilloscope (over time)');
    section(scopeMenu, 'Window');
    this.showScopeChoice = choices(scopeMenu, [10, 20, 40, 80, 160].map((v) => [v, `${v} ms`]), (v) => {
      this.stream.setScopeWindow(v);
      this.browser.setMiniScopeWindow(v);
      this.onScopeWindowChanged(v);
    });
    scopeMenu.addSeparator();
    section(scopeMenu, 'Trails');
    this.showScopeTrailsChoice = choices(scopeMenu, [[0, 'Off'], [1, 'Short'], [2, 'Long']], (v) => {
      this.stream.setScopeTrails(v);
      this.browser.setMiniScopeTrails(v);
      this.onScopeTrailsChanged(v);
    });
    const xyMenu = submenu(settings, 'Oscilloscope (X-Y)');
    section(xyMenu, 'Trails');
    this.showXYTrailsChoice = choices(xyMenu, [[0, 'Off'], [1, 'Short'], [2, 'Long']], (v) => {
      this.stream.setXYTrails(v);
      this.onXYTrailsChanged(v);
    });
    const waveMenu = submenu(settings, 'Waveform history');
    section(waveMenu, 'Window');
    this.showWaveChoice = choices(waveMenu,
      [500, 1000, 2000, 4000].map((v) => [v, v >= 1000 ? `${v / 1000} s` : `${v} ms`]),
      (v) => {
        this.stream.setWaveformWindow(v);
        this.onWaveformWindowChanged(v);
      });
    this.spectrogramMenu(settings, 'card', 'Spectrogram (card)');
    this.spectrogramMenu(settings, 'expanded', 'Spectrogram (expanded)');
    const gonioMenu = submenu(settings, 'Goniometer');
    section(gonioMenu, 'Trails');
    this.showTrailsChoice = choices(gonioMenu, [[0, 'Off'], [1, 'Short'], [2, 'Long']], (v) => {
      this.stream.setGoniometerTrails(v);
      this.onTrailsChanged(v);
    });
    view.addSeparator();

    this.showThemeChoice = choices<ThemeMode>(submenu(view, 'Theme'),
      [['system', 'System default'], ['dark', 'Dark'], ['light', 'Light']], (v) => this.onThemeModeChanged(v));
    const colorMenu = submenu(view, 'Colors');
    const colorGroup = <K extends keyof ColorSettings>(key: K, title: string, names: Record<ColorSettings[K], string>) => {
      section(colorMenu, title);
      (this.showColorChoice as Record<K, (v: ColorSettings[K]) => void>)[key] = choices<ColorSettings[K]>(colorMenu,
        Object.entries(names).map(([k, v]) => [k as ColorSettings[K], v as string]),
        (v) => {
          this.colors = { ...this.colors, [key]: v };
          setMeterColors(this.colors);
          this.stream.refreshTheme();
          this.onColorsChanged({ ...this.colors });
        });
    };
    colorGroup('meter', 'Level meters', METER_PRESETS);
    colorMenu.addSeparator();
    colorGroup('scope', 'Goniometer, oscilloscopes and waveform', SCOPE_PRESETS);
    colorMenu.addSeparator();
    colorGroup('spectrogram', 'Spectrogram', SPECTROGRAM_PRESETS);
    bar.addMenu(view);
    bar.addMenu(this.lightShowMenu());
    this.goLive = new GoLiveMenu(this.background.available, this.background.problem);
    bar.addMenu(this.goLive.menu);

    // Now Playing: the panel, the Discord status, and which apps count.
    const media = new QMenu();
    media.setTitle('&Now Playing');
    this.nowPlayingAction.setText('Show now playing panel');
    this.nowPlayingAction.setCheckable(true);
    this.nowPlayingAction.addEventListener('triggered', () =>
      this.emitNowPlaying({ enabled: this.nowPlayingAction.isChecked() }));
    media.addAction(this.nowPlayingAction);
    this.presenceAction.setText('Show as my Discord status ("Listening to ...")');
    this.presenceAction.setCheckable(true);
    this.presenceAction.addEventListener('triggered', () => this.onPresenceChanged(this.presenceAction.isChecked()));
    media.addAction(this.presenceAction);
    media.addSeparator();
    this.whitelistAction.setText('Only show the apps ticked below');
    this.whitelistAction.setCheckable(true);
    this.whitelistAction.addEventListener('triggered', () =>
      this.emitNowPlaying({ whitelist: this.whitelistAction.isChecked() }));
    media.addAction(this.whitelistAction);
    section(media, 'Apps seen playing');
    this.appsMenu = media;
    bar.addMenu(media);
    bar.addMenu(this.lyricsMenu());
    bar.addMenu(this.presetsMenu());
    this.window.setMenuBar(bar);

    const status = new QStatusBar();
    status.setSizeGripEnabled(true);
    // Left: what's happening, then the voice and live badges; right: stats and machine usage.
    status.addWidget(this.statusText);
    status.addWidget(this.voiceText);
    status.addWidget(this.liveText);
    status.addWidget(this.statusSpacer, 1);
    status.addPermanentWidget(this.statsText);
    status.addPermanentWidget(this.usageText);
    this.setVoiceState('idle');
    this.setLiveState('off', []);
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
    cl.addWidget(this.login.widget, 1);
    cl.addWidget(this.main, 1);
    cl.addWidget(this.stream.focusView, 1);
    central.setLayout(cl);
    this.window.setCentralWidget(central);

    this.window.addEventListener(WidgetEventTypes.Close, () => this.onClose());
    // Neither view yet: main.ts picks one before showing the window (no sign-in page flash when signed in).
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
    for (const [id, a] of this.visualizerActions) a.setChecked(ids.includes(id));
    this.stream.setVisualizers(ids);
  }

  setMuted(muted: boolean): void {
    this.muteAction.setChecked(muted);
    this.browser.setMuted(muted);
  }

  showSounds(enabled: boolean, volume: number): void {
    this.soundAction.setChecked(enabled);
    this.soundVolume = volume;
    for (const [v, a] of this.soundVolumes) a.setChecked(v === volume);
  }

  /** Shows the spectrogram settings and applies them to both spectrograms. */
  showSpectrograms(card: SpectrogramSettings, expanded: SpectrogramSettings): void {
    this.sg = { card: { ...card }, expanded: { ...expanded } };
    for (const kind of ['card', 'expanded'] as const) {
      for (const [key, a] of this.sgActions[kind]) {
        const [setting, value] = key.split('=');
        a.setChecked(this.sg[kind][setting as keyof SpectrogramSettings] === Number(value));
      }
    }
    this.stream.setSpectrogramSettings(this.sg.card, this.sg.expanded);
  }

  /**
   * Lyrics: on the screenshare, how they look in the app and on the stream, how they move, and
   * the timing. (Showing them in the app is in View, with the other panels.)
   */
  private lyricsMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('Ly&rics');
    this.lyricsStream.setText('Show on the screenshare');
    this.lyricsStream.setCheckable(true);
    this.lyricsStream.addEventListener('triggered', () => this.emitLyrics({ stream: this.lyricsStream.isChecked() }));
    menu.addAction(this.lyricsStream);
    const where = new QAction();
    where.setText('Show above the player: View > Synced lyrics above the player');
    where.setEnabled(false);
    menu.addAction(where);
    this.kept.push(where);
    menu.addSeparator();
    const counts: [number, string][] = [[0, 'None'], [1, '1'], [2, '2'], [3, '3']];

    const app = submenu(menu, 'In the app');
    section(app, 'Lines before the sung one');
    const appBefore = choices<number>(app, counts, (v) => this.emitLyrics({ appBefore: v }));
    section(app, 'Lines after the sung one');
    const appAfter = choices<number>(app, counts, (v) => this.emitLyrics({ appAfter: v }));
    app.addSeparator();
    section(app, 'Text size');
    const appSize = choices<LyricsSettings['appSize']>(app, [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['huge', 'Huge']],
      (v) => this.emitLyrics({ appSize: v }));
    section(app, 'Alignment');
    const appAlign = choices<LyricsSettings['appAlign']>(app, [['left', 'Left'], ['center', 'Centre']], (v) => this.emitLyrics({ appAlign: v }));

    const stream = submenu(menu, 'On the screenshare');
    section(stream, 'Lines before the sung one');
    const streamBefore = choices<number>(stream, counts, (v) => this.emitLyrics({ streamBefore: v }));
    section(stream, 'Lines after the sung one');
    const streamAfter = choices<number>(stream, counts, (v) => this.emitLyrics({ streamAfter: v }));
    stream.addSeparator();
    section(stream, 'Text size (on top of the overlay size)');
    const streamSize = choices<number>(stream, [[0.75, '75%'], [1, '100%'], [1.25, '125%'], [1.5, '150%'], [2, '200%']],
      (v) => this.emitLyrics({ streamSize: v }));
    section(stream, 'Width');
    const streamWidth = choices<number>(stream, [[0.4, '40% of the frame'], [0.6, '60%'], [0.8, '80%'], [1, 'Full width']],
      (v) => this.emitLyrics({ streamWidth: v }));
    section(stream, 'Position');
    const streamPlace = choices<LyricsSettings['streamPlace']>(stream, [['card', 'Bottom left, above the song card'], ['center', 'Bottom centre']],
      (v) => this.emitLyrics({ streamPlace: v }));
    section(stream, 'Alignment');
    const streamAlign = choices<LyricsSettings['streamAlign']>(stream, [['left', 'Left'], ['center', 'Centre']], (v) => this.emitLyrics({ streamAlign: v }));
    const bgNote = new QAction();
    bgNote.setText('Background opacity follows Screenshare > Song overlay');
    bgNote.setEnabled(false);
    stream.addSeparator();
    stream.addAction(bgNote);
    this.kept.push(bgNote);

    menu.addSeparator();
    const anim = submenu(menu, 'Animation');
    section(anim, 'Scrolling to the next line');
    const animation = choices<LyricsSettings['animation']>(anim, [['smooth', 'Smooth'], ['quick', 'Quick'], ['off', 'Off (jump)']],
      (v) => this.emitLyrics({ animation: v }));
    section(anim, 'Sung line');
    const fill = choices<LyricsSettings['fill']>(anim, [['sweep', 'Lights up as it is sung'], ['line', 'Lights up all at once']],
      (v) => this.emitLyrics({ fill: v }));
    section(anim, 'Other lines');
    const dim = choices<LyricsSettings['dim']>(anim, [['subtle', 'Slightly dimmed'], ['normal', 'Dimmed'], ['strong', 'Strongly dimmed']],
      (v) => this.emitLyrics({ dim: v }));

    const vocals = submenu(menu, 'Background vocals');
    const backing = choices<LyricsSettings['backing']>(vocals, [
      ['below', 'Smaller, under the main line'], ['inline', 'In the line, as written'], ['hide', 'Hidden'],
    ], (v) => this.emitLyrics({ backing: v }));
    const vNote = new QAction();
    vNote.setText('Background vocals are the parts in brackets');
    vNote.setEnabled(false);
    vocals.addSeparator();
    vocals.addAction(vNote);
    this.kept.push(vNote);

    this.lyricsWrap.setText('Wrap long lines');
    this.lyricsWrap.setCheckable(true);
    this.lyricsWrap.addEventListener('triggered', () => this.emitLyrics({ wrap: this.lyricsWrap.isChecked() }));
    menu.addAction(this.lyricsWrap);

    const timing = submenu(menu, 'Timing');
    const offset = choices<number>(timing, [[-1000, 'Earlier by 1 s'], [-500, 'Earlier by 0.5 s'], [-250, 'Earlier by 0.25 s'], [0, 'As published'],
      [250, 'Later by 0.25 s'], [500, 'Later by 0.5 s'], [1000, 'Later by 1 s']], (v) => this.emitLyrics({ offsetMs: v }));

    menu.addSeparator();
    const note = new QAction();
    note.setText('From LRCLIB (lrclib.net): only the song name, artist, album and length are sent');
    note.setEnabled(false);
    menu.addAction(note);
    const note2 = new QAction();
    note2.setText('Only for apps Now Playing allows (its "Only show the apps ticked" list)');
    note2.setEnabled(false);
    menu.addAction(note2);
    this.kept.push(note, note2);
    this.showLyricsChoices = [
      (s) => appBefore(s.appBefore), (s) => appAfter(s.appAfter), (s) => appSize(s.appSize), (s) => appAlign(s.appAlign),
      (s) => streamBefore(s.streamBefore), (s) => streamAfter(s.streamAfter), (s) => streamSize(s.streamSize),
      (s) => streamWidth(s.streamWidth), (s) => streamPlace(s.streamPlace), (s) => streamAlign(s.streamAlign),
      (s) => animation(s.animation), (s) => fill(s.fill), (s) => dim(s.dim), (s) => backing(s.backing), (s) => offset(s.offsetMs),
    ];
    return menu;
  }

  showLyrics(l: LyricsSettings): void {
    this.lyrics = { ...l };
    this.lyricsApp.setChecked(l.app);
    this.lyricsStream.setChecked(l.stream);
    this.lyricsWrap.setChecked(l.wrap);
    for (const f of this.showLyricsChoices) f(l);
    this.browser.lyrics.setSettings(l);
  }

  private emitLyrics(change: Partial<LyricsSettings>): void {
    this.showLyrics({ ...this.lyrics, ...change });
    this.onLyricsChanged({ ...this.lyrics });
  }

  showLeveller(l: LevellerSettings): void {
    this.leveller = { ...l };
    this.levellerAction.setChecked(l.enabled);
    this.showLevellerTarget(l.targetLufs);
    this.showLevellerStrength(l.strength);
  }

  private emitLeveller(change: Partial<LevellerSettings>): void {
    this.showLeveller({ ...this.leveller, ...change });
    this.onLevellerChanged({ ...this.leveller });
  }

  showLimiter(l: LimiterSettings): void {
    this.limiter = { ...l };
    this.limiterAction.setChecked(l.enabled);
    this.showLimiterCeiling(l.ceilingDb);
    this.showLimiterRelease(l.releaseMs);
  }

  private emitLimiter(change: Partial<LimiterSettings>): void {
    this.showLimiter({ ...this.limiter, ...change });
    this.onLimiterChanged({ ...this.limiter });
  }

  showGate(g: GateSettings): void {
    this.gate = { ...g };
    this.gateAction.setChecked(g.enabled);
    this.showGateThreshold(g.thresholdDb);
    this.showGateHold(g.holdMs);
  }

  private emitGate(change: Partial<GateSettings>): void {
    this.showGate({ ...this.gate, ...change });
    this.onGateChanged({ ...this.gate });
  }

  /** Shows the now playing settings, and lists every app seen playing (id -> name). */
  showNowPlaying(s: NowPlayingSettings, seen: Record<string, string>): void {
    this.nowPlaying = { ...s, apps: [...s.apps] };
    this.nowPlayingAction.setChecked(s.enabled);
    this.whitelistAction.setChecked(s.whitelist);
    for (const [app, name] of Object.entries(seen)) {
      let a = this.appActions.get(app);
      if (!a) {
        // Actions are only ever added (removing menu actions is fragile in NodeGui).
        a = new QAction();
        a.setText(name);
        a.setCheckable(true);
        a.addEventListener('triggered', () => {
          const apps = new Set(this.nowPlaying.apps);
          if (a!.isChecked()) apps.add(app);
          else apps.delete(app);
          // Ticking an app means you want the list used.
          this.emitNowPlaying({ apps: [...apps], whitelist: this.nowPlaying.whitelist || a!.isChecked() });
        });
        this.appsMenu.addAction(a);
        this.appActions.set(app, a);
      }
      a.setChecked(s.apps.includes(app));
    }
  }

  private emitNowPlaying(change: Partial<NowPlayingSettings>): void {
    const next = { ...this.nowPlaying, ...change };
    this.nowPlaying = next;
    this.nowPlayingAction.setChecked(next.enabled);
    this.whitelistAction.setChecked(next.whitelist);
    for (const [app, a] of this.appActions) a.setChecked(next.apps.includes(app));
    this.onNowPlayingChanged({ ...next, apps: [...next.apps] });
  }

  showScopeWindow(ms: number): void {
    this.showScopeChoice(ms);
    this.stream.setScopeWindow(ms);
    this.browser.setMiniScopeWindow(ms);
  }

  showForceBitrate(on: boolean): void {
    this.forceBitrateAction.setChecked(on);
  }

  showScopeTrails(level: number): void {
    this.showScopeTrailsChoice(level);
    this.stream.setScopeTrails(level);
    this.browser.setMiniScopeTrails(level);
  }

  showMiniWaveform(on: boolean): void {
    this.miniWaveAction.setChecked(on);
    this.browser.setMiniWaveform(on);
  }

  showPresence(on: boolean): void {
    this.presenceAction.setChecked(on);
  }

  showThemeMode(mode: ThemeMode): void {
    this.showThemeChoice(mode);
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
    this.browser.refreshTheme();
    this.stream.refreshTheme();
  }
  private themed = false;

  showColors(c: ColorSettings): void {
    this.colors = { ...c };
    this.showColorChoice.meter(c.meter);
    this.showColorChoice.scope(c.scope);
    this.showColorChoice.spectrogram(c.spectrogram);
    setMeterColors(c);
    this.stream.refreshTheme();
  }

  /** The Light Show menu: the GPU visuals behind the panels. */
  private lightShowMenu(): QMenu {
    const menu = new QMenu();
    menu.setTitle('&Light Show');
    const bg = this.background;
    this.bgAction.setText(bg.available ? 'Light show behind the panels' : 'Light show behind the panels (not built: npm run build:native)');
    this.bgAction.setCheckable(true);
    this.bgAction.setEnabled(bg.available);
    this.bgAction.addEventListener('triggered', () => this.emitBackground({ enabled: this.bgAction.isChecked() }));
    menu.addAction(this.bgAction);
    this.bgPauseAction.setText('Pause while the window is not focused');
    this.bgPauseAction.setCheckable(true);
    this.bgPauseAction.addEventListener('triggered', () => this.emitBackground({ pauseUnfocused: this.bgPauseAction.isChecked() }));
    menu.addAction(this.bgPauseAction);
    menu.addSeparator();

    // Effects, by group.
    const effects = submenu(menu, 'Effect');
    const shows: ((v: string) => void)[] = [];
    EFFECT_GROUPS.forEach(([group, names], i) => {
      if (i) effects.addSeparator();
      section(effects, group);
      shows.push(choices(effects, names.map((n) => [n, n]), (v) => this.emitBackground({ effect: v })));
    });
    this.bgShow.effect = (v) => shows.forEach((show) => show(v));
    bg.onEffect = (name) => {
      this.bg.effect = name; // auto-switched: tick it, without counting as a change of setting
      this.bgShow.effect(name);
    };

    // Auto-switching and fades.
    const auto = submenu(menu, 'Auto-switch and fade');
    section(auto, 'Switch effect');
    this.bgShow.cycleSec = choices(auto,
      [[0, 'Never (stay on one)'], [15, 'Every 15 s'], [30, 'Every 30 s'], [60, 'Every minute'], [120, 'Every 2 minutes'], [300, 'Every 5 minutes']],
      (v) => this.emitBackground({ cycleSec: v }));
    this.bgBeatSwitch.setText('Also switch on big beats (at most every 8 s)');
    this.bgBeatSwitch.setCheckable(true);
    this.bgBeatSwitch.addEventListener('triggered', () => this.emitBackground({ switchOnBeat: this.bgBeatSwitch.isChecked() }));
    auto.addAction(this.bgBeatSwitch);
    this.bgShuffle.setText('Shuffle (random order)');
    this.bgShuffle.setCheckable(true);
    this.bgShuffle.addEventListener('triggered', () => this.emitBackground({ shuffle: this.bgShuffle.isChecked() }));
    auto.addAction(this.bgShuffle);
    auto.addSeparator();
    section(auto, 'Fade between effects');
    this.bgShow.fadeSec = choices(auto, [[0, 'Cut (no fade)'], [1, '1 s'], [2.5, '2.5 s'], [5, '5 s'], [10, '10 s']],
      (v) => this.emitBackground({ fadeSec: v }));
    auto.addSeparator();
    const include = submenu(auto, 'Effects to switch between');
    const all = new QAction();
    all.setText('Include all');
    all.addEventListener('triggered', () => this.emitBackground({ skip: [] }));
    include.addAction(all);
    const raveOff = new QAction();
    raveOff.setText('Leave out the rave (flashing) ones');
    raveOff.addEventListener('triggered', () => {
      const rave = EFFECT_GROUPS[EFFECT_GROUPS.length - 1][1];
      this.emitBackground({ skip: [...new Set([...this.bg.skip, ...rave])] });
    });
    include.addAction(raveOff);
    const raveOnly = new QAction();
    raveOnly.setText('Only the rave ones');
    raveOnly.addEventListener('triggered', () => {
      const rave = new Set(EFFECT_GROUPS[EFFECT_GROUPS.length - 1][1]);
      this.emitBackground({ skip: EFFECT_NAMES.filter((n) => !rave.has(n)) });
    });
    include.addAction(raveOnly);
    EFFECT_GROUPS.forEach(([group, names]) => {
      include.addSeparator();
      section(include, group);
      for (const n of names) {
        const a = new QAction();
        a.setText(n);
        a.setCheckable(true);
        a.addEventListener('triggered', () => {
          const skip = new Set(this.bg.skip);
          if (a.isChecked()) skip.delete(n);
          else skip.add(n);
          this.emitBackground({ skip: [...skip] });
        });
        include.addAction(a);
        this.bgInclude.set(n, a);
      }
    });

    // How it looks and moves.
    const look = submenu(menu, 'Look and feel');
    section(look, 'Flashing on beats (strobe, negative flashes; at most 3 a second)');
    this.bgShow.flashing = choices(look, [[0, 'Off'], [0.5, 'Soft'], [1, 'Full']], (v) => this.emitBackground({ flashing: v }));
    look.addSeparator();
    section(look, 'Reacts to the music');
    this.bgShow.reactivity = choices(look, [[0.5, 'Gently'], [1, 'Normally'], [1.5, 'Strongly'], [2, 'Wildly']],
      (v) => this.emitBackground({ reactivity: v }));
    look.addSeparator();
    section(look, 'Speed');
    this.bgShow.speed = choices(look, [[0.5, 'Slow'], [0.75, 'Relaxed'], [1, 'Normal'], [1.5, 'Fast'], [2, 'Very fast']],
      (v) => this.emitBackground({ speed: v }));
    look.addSeparator();
    section(look, 'Brightness');
    this.bgShow.brightness = choices(look, [[0.6, 'Dim'], [0.8, 'Lower'], [1, 'Normal'], [1.3, 'Bright']],
      (v) => this.emitBackground({ brightness: v }));

    const panels = submenu(menu, 'Panel opacity (behind text)');
    this.bgShow.opacity = choices(panels, [0.2, 0.35, 0.5, 0.65, 0.75, 0.85, 0.95].map((v) => [v, `${Math.round(v * 100)}%${v === 0.85 ? ' (default)' : ''}`]),
      (v) => this.emitBackground({ opacity: v }));
    const quality = submenu(menu, 'Quality');
    section(quality, 'Resolution');
    this.bgShow.scale = choices(quality, [[1, 'Full'], [0.5, 'Half (lighter)']], (v) => this.emitBackground({ scale: v }));
    quality.addSeparator();
    section(quality, 'Frame rate');
    this.bgShow.fps = choices(quality, [[15, '15 fps (lightest)'], [20, '20 fps'], [30, '30 fps'], [60, '60 fps']], (v) => this.emitBackground({ fps: v }));
    return menu;
  }

  /** Shows and applies the background settings. */
  showBackground(s: BackgroundSettings): void {
    this.bg = { ...s };
    const ok = this.background.configure(this.bg);
    if (!ok) this.bg.enabled = false;
    this.bgAction.setChecked(this.bg.enabled);
    this.bgPauseAction.setChecked(s.pauseUnfocused);
    this.bgShow.effect(s.effect);
    this.bgShow.cycleSec(s.cycleSec);
    this.bgShow.opacity(s.opacity);
    this.bgShow.scale(s.scale);
    this.bgShow.fps(s.fps);
    this.bgShow.fadeSec(s.fadeSec);
    this.bgShow.reactivity(s.reactivity);
    this.bgShow.speed(s.speed);
    this.bgShow.brightness(s.brightness);
    this.bgShow.flashing(s.flashing);
    this.bgShuffle.setChecked(s.shuffle);
    this.bgBeatSwitch.setChecked(s.switchOnBeat);
    for (const [n, a] of this.bgInclude) a.setChecked(!s.skip.includes(n));
    this.applyLook();
  }

  private emitBackground(change: Partial<BackgroundSettings>): void {
    this.showBackground({ ...this.bg, ...change });
    this.onBackgroundChanged({ ...this.bg });
  }

  /** Stylesheet and meter surfaces: solid, or see-through over the running background. */
  private applyLook(force = false): void {
    const on = this.background.showing;
    const key = on ? `see-through ${this.bg.opacity}` : 'solid';
    if (key === this.lookKey && !force) return;
    this.lookKey = key;
    this.window.setStyleSheet(style(on ? this.bg.opacity : undefined));
    setMeterSurface(on);
    this.browser.setSeeThrough(on);
    this.stream.refreshTheme();
  }

  showLocked(on: boolean): void {
    this.lockAction.setChecked(on);
    this.stream.setLocked(on);
  }

  showXYTrails(level: number): void {
    this.showXYTrailsChoice(level);
    this.stream.setXYTrails(level);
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
  private confirm(text: string, yes: string, only = false): boolean {
    const box = new QMessageBox();
    box.setWindowTitle('Presets');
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
    box.setDefaultButton(y);
    box.exec();
    return ok;
  }

  showRejoin(on: boolean): void {
    this.rejoinAction.setChecked(on);
  }

  showPauseAlone(on: boolean): void {
    this.aloneAction.setChecked(on);
  }

  showTrails(level: number): void {
    this.showTrailsChoice(level);
    this.stream.setGoniometerTrails(level);
  }

  showWaveformWindow(ms: number): void {
    this.showWaveChoice(ms);
    this.stream.setWaveformWindow(ms);
  }

  showSpectrumColors(on: boolean): void {
    this.colorsAction.setChecked(on);
    this.stream.setSpectrumColors(on);
  }

  private spectrogramMenu(parent: QMenu, kind: SpectrogramKind, title: string): void {
    const menu = submenu(parent, title);
    SG_CHOICES.forEach(([setting, heading, values, label], i) => {
      if (i) menu.addSeparator();
      section(menu, heading);
      for (const v of values) {
        const a = new QAction();
        a.setText(label(v));
        a.setCheckable(true);
        a.addEventListener('triggered', () => {
          const next = { ...this.sg, [kind]: { ...this.sg[kind], [setting]: v } };
          this.showSpectrograms(next.card, next.expanded);
          this.onSpectrogramsChanged(this.sg.card, this.sg.expanded);
        });
        menu.addAction(a);
        this.sgActions[kind].set(`${setting}=${v}`, a);
      }
    });
  }

  setMono(mono: boolean): void {
    this.monoAction.setChecked(mono);
  }

  /** Shows the fade settings. Any duration works; the menu offers common ones. */
  showFade(enabled: boolean, ms: number): void {
    this.fadeMs = ms;
    this.fadeAction.setChecked(enabled);
    for (const [v, a] of this.fadeTimes) a.setChecked(v === ms);
  }

  showBuffers(captureMs: number, blockMs: number): void {
    this.captureMs = captureMs;
    this.blockMs = blockMs;
    for (const [v, a] of this.captureActions) a.setChecked(v === captureMs);
    for (const [v, a] of this.blockActions) a.setChecked(v === blockMs);
  }

  private emitFade(): void {
    this.onFadeChanged(this.fadeAction.isChecked(), this.fadeMs);
  }

  setHealthPanel(on: boolean): void {
    this.healthAction.setChecked(on);
    this.stream.setHealthVisible(on);
  }

  /** Left side of the status bar (connection state). */
  showAutoUpdateCheck(on: boolean): void {
    this.updatesAction.setChecked(on);
  }

  /** Whether the app launches on startup; undefined when this copy can't (run from source). */
  showAutostart(on: boolean | undefined): void {
    this.autostartAction.setChecked(!!on);
    this.autostartAction.setEnabled(on !== undefined);
    this.autostartAction.setText(on === undefined ? 'Launch on startup (downloaded version only)' : 'Launch on startup');
  }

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

  /** Status bar: the Go Live stream. */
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

  /** Status bar: this app's CPU and GPU use (all its processes), % of the machine. */
  setUsage(cpu: number, gpu?: number): void {
    const pct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
    this.usageText.setText(`CPU ${pct(cpu)}${gpu === undefined ? '' : `   GPU ${pct(gpu)}`}`);
  }

  private checkedVisualizers(): VisualizerId[] {
    return [...this.visualizerActions].filter(([, a]) => a.isChecked()).map(([id]) => id);
  }
}
