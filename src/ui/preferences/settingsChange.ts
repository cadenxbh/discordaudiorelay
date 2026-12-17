import type { BackgroundSettings } from '../../visuals';
import type { FollowView } from '../channels/followMenu';
import {
  VISUALIZER_NAMES, type AudioToSettings, type BannerSettings, type BpmSettings, type CameraSettings, type ChromaSettings, type CircleSettings,
  type GoLiveSettings, type LyricsSettings, type MixerViewSettings, type SpectrogramSettings, type StreamerModeSettings, type VisualizerId,
  type VuSettings, type WaterfallSettings,
} from '../common/types';
import type { AppWindow } from '../windows/appWindow';
import type { LightShowWindowSettings } from '../windows/lightShowWindow';
import type {
  ColorSettings, GateSettings, LevellerSettings, LimiterSettings, NowPlayingSettings, SpectrogramKind, ThemeMode,
} from './shownSettings';

/**
 * What changing each setting does: the window shows it, then the app is told. Called by the menus,
 * and by the Preferences window with Apply.
 */
export const settingsChange = (ui: AppWindow) => ({
  autostart: (on: boolean) => ui.onAutostartChanged(on), // the app shows what came of it
  checkUpdates: (on: boolean) => {
    ui.showAutoUpdateCheck(on);
    ui.onAutoUpdateCheckChanged(on);
  },
  rejoin: (on: boolean) => {
    ui.showRejoin(on);
    ui.onRejoinChanged(on);
  },
  theme: (mode: ThemeMode) => ui.onThemeModeChanged(mode),
  colors: (c: Partial<ColorSettings>) => {
    ui.showColors({ ...ui.now.colors, ...c });
    ui.onColorsChanged({ ...ui.now.colors });
  },
  banners: (s: Partial<BannerSettings>) => {
    ui.showBanners({ ...ui.now.banners, ...s });
    ui.onBannersChanged({ ...ui.now.banners });
  },
  streamerMode: (s: Partial<StreamerModeSettings>) => {
    ui.showStreamerMode({ ...ui.now.streamerMode, ...s });
    ui.onStreamerModeChanged({ ...ui.now.streamerMode });
  },
  mono: (on: boolean) => {
    ui.setMono(on);
    ui.onMonoChanged(on);
  },
  audioTo: (to: Partial<AudioToSettings>) => {
    ui.showAudioTo({ ...ui.now.audioTo, ...to });
    ui.onAudioToChanged({ ...ui.now.audioTo });
  },
  forceBitrate: (on: boolean) => {
    ui.showForceBitrate(on);
    ui.onForceBitrateChanged(on);
  },
  pauseAlone: (on: boolean) => {
    ui.showPauseAlone(on);
    ui.onPauseAloneChanged(on);
  },
  fade: (f: Partial<{ enabled: boolean; ms: number }>) => {
    const { enabled, ms } = { ...ui.now.fade, ...f };
    ui.showFade(enabled, ms);
    ui.onFadeChanged(enabled, ms);
  },
  buffers: (b: Partial<{ captureMs: number; blockMs: number }>) => {
    const { captureMs, blockMs } = { ...ui.now.buffers, ...b };
    ui.showBuffers(captureMs, blockMs);
    ui.onBuffersChanged(captureMs, blockMs);
  },
  sounds: (s: Partial<{ enabled: boolean; volume: number }>) => {
    const { enabled, volume } = { ...ui.now.sounds, ...s };
    ui.showSounds(enabled, volume);
    ui.onSoundsChanged(enabled, volume);
  },
  leveller: (l: Partial<LevellerSettings>) => {
    ui.showLeveller({ ...ui.now.leveller, ...l });
    ui.onLevellerChanged({ ...ui.now.leveller });
  },
  limiter: (l: Partial<LimiterSettings>) => {
    ui.showLimiter({ ...ui.now.limiter, ...l });
    ui.onLimiterChanged({ ...ui.now.limiter });
  },
  gate: (g: Partial<GateSettings>) => {
    ui.showGate({ ...ui.now.gate, ...g });
    ui.onGateChanged({ ...ui.now.gate });
  },
  visualizers: (ids: VisualizerId[]) => {
    ui.setVisualizers((Object.keys(VISUALIZER_NAMES) as VisualizerId[]).filter((id) => ids.includes(id)));
    ui.onVisualizersChanged([...ui.now.visualizers]);
  },
  healthPanel: (on: boolean) => {
    ui.setHealthPanel(on);
    ui.onHealthPanelChanged(on);
  },
  miniWaveform: (on: boolean) => {
    ui.showMiniWaveform(on);
    ui.onMiniWaveformChanged(on);
  },
  locked: (on: boolean) => {
    ui.showLocked(on);
    ui.onLockChanged(on);
  },
  spectrumColors: (on: boolean) => {
    ui.showSpectrumColors(on);
    ui.onSpectrumColorsChanged(on);
  },
  spectrumDecay: (dbPerSec: number) => {
    ui.showSpectrumDecay(dbPerSec);
    ui.onSpectrumDecayChanged(dbPerSec);
  },
  spectrograms: (s: Partial<Record<SpectrogramKind, SpectrogramSettings>>) => {
    const { card, expanded } = { ...ui.now.spectrograms, ...s };
    ui.showSpectrograms(card, expanded);
    ui.onSpectrogramsChanged(card, expanded);
  },
  goniometerTrails: (level: number) => {
    ui.showTrails(level);
    ui.onTrailsChanged(level);
  },
  xyTrails: (level: number) => {
    ui.showXYTrails(level);
    ui.onXYTrailsChanged(level);
  },
  scopeTrails: (level: number) => {
    ui.showScopeTrails(level);
    ui.onScopeTrailsChanged(level);
  },
  scopeWindowMs: (ms: number) => {
    ui.showScopeWindow(ms);
    ui.onScopeWindowChanged(ms);
  },
  waveformWindowMs: (ms: number) => {
    ui.showWaveformWindow(ms);
    ui.onWaveformWindowChanged(ms);
  },
  vu: (s: Partial<VuSettings>) => {
    ui.showVu({ ...ui.now.vu, ...s });
    ui.onVuChanged({ ...ui.now.vu });
  },
  waterfall: (s: Partial<WaterfallSettings>) => {
    ui.showWaterfall({ ...ui.now.waterfall, ...s });
    ui.onWaterfallChanged({ ...ui.now.waterfall });
  },
  circle: (s: Partial<CircleSettings>) => {
    ui.showCircle({ ...ui.now.circle, ...s });
    ui.onCircleChanged({ ...ui.now.circle });
  },
  chroma: (s: Partial<ChromaSettings>) => {
    ui.showChroma({ ...ui.now.chroma, ...s });
    ui.onChromaChanged({ ...ui.now.chroma });
  },
  mixerView: (s: Partial<MixerViewSettings>) => {
    ui.showMixerView({ ...ui.now.mixerView, ...s });
    ui.onMixerViewChanged({ ...ui.now.mixerView });
  },
  bpm: (s: Partial<BpmSettings>) => {
    ui.showBpm({ ...ui.now.bpm, ...s });
    ui.onBpmChanged({ ...ui.now.bpm });
  },
  background: (s: Partial<BackgroundSettings>) => {
    ui.showBackground({ ...ui.now.background, ...s });
    // Picked by name: shown now, also when auto-switching has moved on from it.
    if (s.effect !== undefined) ui.background.play(0, s.effect);
    if (s.effect2 !== undefined) ui.background.play(1, s.effect2);
    ui.menu.showPlaying();
    ui.onBackgroundChanged({ ...ui.now.background });
  },
  popoutOpen: (on: boolean) => ui.setPopout(on),
  lightShowWindow: (s: Partial<LightShowWindowSettings>) => {
    ui.showLightShowWindow({ ...ui.now.lightShowWindow, ...s });
    ui.onLightShowWindowChanged({ ...ui.now.lightShowWindow });
  },
  lyrics: (l: Partial<LyricsSettings>) => {
    ui.showLyrics({ ...ui.now.lyrics, ...l });
    ui.onLyricsChanged({ ...ui.now.lyrics });
  },
  nowPlaying: (s: Partial<NowPlayingSettings>) => {
    const next = { ...ui.now.nowPlaying, ...s };
    ui.showNowPlaying(next, ui.now.seenApps);
    ui.onNowPlayingChanged({ ...next, apps: [...next.apps] });
  },
  presence: (on: boolean) => {
    ui.showPresence(on);
    ui.onPresenceChanged(on);
  },
  goLive: (s: Partial<GoLiveSettings>) => ui.goLive.change(s),
  camera: (s: Partial<CameraSettings>) => ui.camera.change(s),
  follow: ({ person, enabled, ...options }: Partial<FollowView>) => {
    if (Object.keys(options).length) ui.follow.onOptions(options);
    if (person) ui.follow.onPick(person.id); // which turns it on
    if (enabled !== undefined && enabled !== ui.now.follow.enabled) ui.follow.onEnabled(enabled);
  },
});
