import { LYRICS_DEFAULTS } from '../../lyrics';
import { BACKGROUND_DEFAULTS, type BackgroundSettings } from '../../visuals';
import type { FollowView } from '../channels/followMenu';
import type { ThemeName } from '../common/theme';
import type {
  AudioToSettings, BannerSettings, BpmSettings, CameraSettings, ChromaSettings, CircleSettings, GoLiveSettings, LyricsSettings, MixerViewSettings,
  SpectrogramSettings, StreamerModeSettings, VisualizerId, VuSettings, WaterfallSettings,
} from '../common/types';
import { CAMERA, SCREENSHARE } from '../menus/videoMenu';
import type { MeterPreset, ScopePreset, SpectrogramPreset } from '../views';
import type { LightShowWindowSettings } from '../windows/lightShowWindow';

export type SpectrogramKind = 'card' | 'expanded';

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

/** Every setting the window shows, until the app says what they really are. */
export const shownSettings = () => ({
  /** undefined: this copy cannot launch on startup. */
  autostart: undefined as boolean | undefined,
  checkUpdates: true,
  rejoin: false,
  theme: 'system' as ThemeMode,
  colors: { meter: 'classic', scope: 'green', spectrogram: 'inferno' } as ColorSettings,
  streamerMode: { enabled: false, account: true, people: true, places: true, code: true, names: 'plain', detect: true } as StreamerModeSettings,
  banners: { enabled: true, missing: true, muted: true, rejoin: true, follow: true, answers: true, update: true, streamer: true, place: 'top', hideAfterSec: 0 } as BannerSettings,
  mono: false,
  audioTo: { call: true, share: false } as AudioToSettings,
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
  spectrumDecay: 40,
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
  mixerView: { upright: false, mix: true } as MixerViewSettings,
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
  follow: { enabled: false, leave: true, skipAfk: true, leaveStuck: true, showServer: true, keepVideo: true } as FollowView,
});
