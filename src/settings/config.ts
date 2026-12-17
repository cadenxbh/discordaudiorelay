import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { LYRICS_DEFAULTS, migrateLyrics, type LyricsSettings } from '../lyrics';
import { join } from 'node:path';
import { protect, unprotect } from './secret';
import { cleanStrips, dataDir, type MixerStrip, type MonitorSettings } from '../shared';

export const VISUALIZERS = ['rms', 'loudness', 'spectrum', 'scope', 'xy', 'waveform', 'spectrogram', 'goniometer', 'vu', 'bpm', 'waterfall', 'circle', 'chroma', 'mixer'] as const;
export type Visualizer = (typeof VISUALIZERS)[number];

/** Settings remembered between runs. */
export interface Config {
  /** The audio input, one source or the mixer (see shared/audioSource.ts). */
  device?: string;
  /** The mixer's strips, used while the mixer is the input. */
  mixer: { strips: MixerStrip[] };
  /** Listening to the mixer's strips. Belongs to the computer, so presets leave it alone. */
  monitor: MonitorSettings;
  /** Last server shown in the sidebar ('@me' for DMs). */
  serverId?: string;
  /** Opus bitrate in kbps (Opus allows up to 510 for stereo). */
  bitrate: number;
  /** Send at the channel's bitrate, with `bitrate` as the ceiling. */
  forceChannelBitrate: boolean;
  visualizers: Visualizer[];
  /** Where the visualizer panels sit (rows of cards), and whether moving them is locked. */
  layout?: LayoutConfig;
  /** Saved setups: device, audio settings, panels and view settings, by name. */
  presets: Preset[];
  healthPanel: boolean;
  /** Send mono (L+R)/2 instead of stereo. */
  mono: boolean;
  /** Fade out/in when muting/unmuting. */
  fadeOnMute: boolean;
  fadeMs: number;
  /** Capture buffer, ms. */
  captureBufferMs: number;
  /** PCM block the encoder reads at a time, ms (10 or 20). */
  encoderBlockMs: number;
  /** Join / leave / mute / unmute sounds, played on the default output. */
  soundEffects: boolean;
  /** Their volume, percent. */
  soundVolume: number;
  /** Gain applied to what is sent, dB. */
  gainDb: number;
  /** Pane sizes from dragging the dividers, px, by pane name. */
  paneSizes: Record<string, number>;
  /** Spectrogram settings for the card and for the expanded view. */
  spectrograms: { card: SpectrogramConfig; expanded: SpectrogramConfig };
  /** Color the spectrum analyzer's bars by frequency band. */
  spectrumColors: boolean;
  /** How fast the spectrum analyzer's bars fall, dB per second. */
  spectrumDecay: number;
  /** Stop sending while the input stays below a level (sends nothing during silence). */
  silenceGate: { enabled: boolean; thresholdDb: number; holdMs: number };
  /** Peak limiter after the gain. */
  limiter: { enabled: boolean; ceilingDb: number; releaseMs: number };
  /** Synced lyrics (LRCLIB): in the app above the player, and on the screenshare. */
  lyrics: LyricsSettings;
  /** Loudness leveller before the limiter: target loudness and how hard it works. */
  leveller: { enabled: boolean; targetLufs: number; strength: 'gentle' | 'normal' | 'strong' };
  /** Stop sending while nobody else is in the call. */
  pauseWhenAlone: boolean;
  /** Where the audio goes: from the account as in any call, into its screenshare, both or neither. */
  audioTo: { call: boolean; share: boolean };
  /**
   * After a restart (or crash) during a call, join that call again by itself, like Discord after a
   * reload. Off: a banner offers a Rejoin button instead.
   */
  rejoinAfterRestart: boolean;
  /** Look for a newer version at start and a few times a day. */
  checkUpdates: boolean;
  /** The version whose update banner was dismissed (a newer one shows again). */
  dismissedUpdate: string;
  /** The call this app was in, refreshed while connected; cleared when you leave it yourself. */
  lastCall?: { accountId: string; channelId: string; at: number };
  /** Goniometer persistence: 0 off, 1 short, 2 long. */
  goniometerTrails: number;
  /** X-Y oscilloscope persistence: 0 off, 1 short, 2 long. */
  xyTrails: number;
  /** Time across the waveform view, ms (100 or less: oscilloscope). */
  waveformWindowMs: number;
  /** Time across the oscilloscope, ms. */
  scopeWindowMs: number;
  /** Oscilloscope afterglow: 0 off, 1 short, 2 long. */
  scopeTrails: number;
  /** Needle VU meter: the level that reads 0 VU, one needle or two, and the look of its face. */
  vu: { referenceDb: number; needles: 'stereo' | 'mono'; face: 'theme' | 'classic' };
  /** Tempo: which speeds count as the beat, and how fast the BPM view's box fades. */
  bpm: { range: 'auto' | 'slow' | 'medium' | 'fast'; fadeMs: number };
  /** Waterfall: how many lines, how far back they go, and their colors. */
  waterfall: { lines: number; seconds: number; color: 'scope' | 'heat' };
  /** Circular waveform: time around the circle, and its afterglow (0 off, 1 short, 2 long). */
  circle: { windowMs: number; trails: number };
  /** Chromagram: how fast it follows, and whether black notes are named as flats. */
  chroma: { response: 'fast' | 'normal' | 'slow'; flats: boolean };
  /** Mixer volumes: strips side by side instead of below each other, and whether the mix is shown too. */
  mixerView: { upright: boolean; mix: boolean };
  /** Small oscilloscope in the channel column. */
  miniWaveform: boolean;
  /** Now playing panel: on/off, and optionally only for the listed apps (ids). seen: app id -> name. */
  nowPlaying: NowPlayingConfig;
  /**
   * Follow someone between voice channels. leave: also leave when they do. skipAfk: not into a
   * server's AFK channel. leaveStuck: out of the call when theirs can't be joined. showServer: the
   * channel list goes to the server it follows them to. keepVideo: the screenshare and the camera
   * stay as they were (on or off) when it moves to another call.
   */
  follow: { enabled: boolean; userId: string; name: string; leave: boolean; skipAfk: boolean; leaveStuck: boolean; showServer: boolean; keepVideo: boolean };
  /** Streamer mode: what is hidden in the window while it is on. */
  streamerMode: StreamerMode;
  /** The messages across the window: which are shown, where, and for how long (0: until dismissed). */
  banners: BannerConfig;
  /** Show the now playing track as your Discord status ("Listening to ..."). */
  nowPlayingPresence: boolean;
  /** Discord status of the relay account, and its custom status text. */
  presenceStatus: 'online' | 'idle' | 'dnd' | 'invisible';
  customStatus: string;
  /** Animated GPU background behind the window, and how see-through the panels are over it. */
  background: BackgroundConfig;
  /** The Light Show's own window: its last size, and whether it stays above other windows. */
  lightShowWindow: { width: number; height: number; onTop: boolean };
  /** The screenshare. flashWarning: a flashing lights warning over its preview image (while it shows the visuals). */
  goLive: PictureConfig & { flashWarning: boolean };
  /**
   * The account's camera in the call. lyrics: the synced lyrics are over it too. same: it goes by the
   * screenshare's settings instead of its own (see cameraPicture).
   */
  camera: PictureConfig & { lyrics: boolean; same: boolean };
  /** 'system' follows the system's light / dark mode. */
  theme: 'system' | 'dark' | 'light';
  /** Color presets: level meters, goniometer, spectrogram. */
  colors: { meter: string; scope: string; spectrogram: string };
}

/** A picture sent to a call (its height is that of a 16:9 one): its source, what is drawn over it, and its format. */
export interface PictureConfig {
  height: number;
  fps: number;
  /** 0 = picked for the size. */
  kbps: number;
  /** See shared/source.ts. */
  source: string;
  /** It takes the shape of its source (the visuals are always 16:9); otherwise others get black bars. */
  fit: boolean;
  transition: 'cut' | 'fade' | 'dip';
  transitionMs: number;
  /** Starts by itself on joining a call. */
  onJoin: boolean;
  overlay: boolean;
  overlayScale: number;
  overlayOpacity: number;
  /** The corner the song card sits in, and its distance from the edges (px of a 720p picture). */
  overlayCorner: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
  overlayMarginX: number;
  overlayMarginY: number;
  /** The song and the lyrics show only while the source is the visuals, not a camera. */
  overlayVisualsOnly: boolean;
  adaptive: boolean;
}

export interface BackgroundConfig {
  enabled: boolean;
  effect: string;
  cycleSec: number;
  shuffle: boolean;
  switchOnBeat: boolean;
  fadeSec: number;
  skip: string[];
  reactivity: number;
  speed: number;
  brightness: number;
  flashing: number;
  scale: number;
  fps: number;
  pauseUnfocused: boolean;
  opacity: number;
  layers: boolean;
  effect2: string;
  blend: 'mix' | 'screen' | 'add' | 'lighten' | 'overlay' | 'multiply' | 'difference';
  blendAmount: number;
  switch1: boolean;
  switch2: boolean;
  switchOrder: 'together' | 'turns' | 'shifted' | 'separate';
  shiftSec: number;
  cycleSec2: number;
  skip2: string[] | null;
  beatSync: boolean;
  beatEvery: number;
  beatSpeed: boolean;
  cycleBeats: number;
  cover: 'off' | 'melt' | 'liquid' | 'swirl' | 'tunnel' | 'kaleido';
  coverAmount: number;
  coverColors: boolean;
  coverColorAmount: number;
}

export interface StreamerMode {
  enabled: boolean;
  /** This account's name, picture and custom status. */
  account: boolean;
  /** Other people's names and pictures. */
  people: boolean;
  /** Server, channel and group names, and their icons. */
  places: boolean;
  /** The call's privacy code. */
  code: boolean;
  /** What stands for a hidden person: a plain name ("Person 1"), or their first letter ("C...") as in Discord. */
  names: 'plain' | 'initial';
  /** On by itself while OBS (or Streamlabs) runs. */
  detect: boolean;
}

export interface BannerConfig {
  enabled: boolean;
  missing: boolean;
  muted: boolean;
  rejoin: boolean;
  follow: boolean;
  /** Answers to something picked in a menu. */
  answers: boolean;
  update: boolean;
  streamer: boolean;
  place: 'top' | 'bottom';
  hideAfterSec: number;
}

export interface LayoutConfig {
  rows: { h?: number; cells: { id: Visualizer; w?: number }[] }[];
  locked: boolean;
}

/** The camera's settings in effect: its own, or the screenshare's (only starting by itself stays its own). */
export function cameraPicture(cfg: Config): Config['camera'] {
  const { camera, goLive, lyrics } = cfg;
  if (!camera.same) return camera;
  const { flashWarning: _, ...picture } = goLive;
  return { ...picture, onJoin: camera.onJoin, lyrics: lyrics.stream, same: true };
}

/** What the presets of each kind hold. Things that differ between setups only: not the account, theme or now playing. */
const PRESET_PARTS = {
  mixer: ['mixer'],
  layout: ['visualizers', 'layout', 'healthPanel', 'paneSizes', 'miniWaveform'],
  settings: [
    'device', 'bitrate', 'forceChannelBitrate', 'mono', 'gainDb', 'limiter', 'leveller', 'silenceGate', 'pauseWhenAlone', 'audioTo',
    'spectrograms', 'spectrumColors', 'spectrumDecay', 'goniometerTrails', 'xyTrails', 'waveformWindowMs', 'scopeWindowMs', 'scopeTrails', 'vu', 'bpm', 'waterfall', 'circle', 'chroma', 'mixerView',
    'background', 'goLive', 'camera', 'lyrics',
  ],
} as const;
type PresetKey = (typeof PRESET_PARTS)[keyof typeof PRESET_PARTS][number];
export type PresetKind = keyof typeof PRESET_PARTS | 'all';

export const presetKeys = (kind: PresetKind = 'all'): readonly PresetKey[] => (kind === 'all' ? Object.values(PRESET_PARTS).flat() : PRESET_PARTS[kind]);
export const isPresetKind = (v: unknown): v is PresetKind => v === 'all' || (typeof v === 'string' && Object.hasOwn(PRESET_PARTS, v));

export type PresetSettings = Pick<Config, PresetKey>;

export interface Preset {
  /** Two presets may share a name if they are of different kinds. */
  name: string;
  /** 'all' if absent (as in older versions, which had no others). */
  kind?: PresetKind;
  settings: Partial<PresetSettings>;
}

/** The current setup, or one part of it, for saving as a preset. */
export function snapshot(cfg: Config, kind?: PresetKind): Partial<PresetSettings> {
  const out: Record<string, unknown> = {};
  for (const k of presetKeys(kind)) if (cfg[k] !== undefined) out[k] = structuredClone(cfg[k]);
  return out as Partial<PresetSettings>;
}

/** Puts a preset's settings into the config (anything it lacks stays as it is). */
export function applyPreset(cfg: Config, p: Preset): void {
  const { goLive, camera } = cfg;
  for (const k of presetKeys(p.kind)) {
    const v = p.settings[k];
    if (v !== undefined) (cfg as unknown as Record<string, unknown>)[k] = structuredClone(v);
  }
  cfg.mixer = { strips: cleanStrips(cfg.mixer?.strips) };
  // Presets saved by older versions may lack newer settings.
  cfg.goLive = { ...goLive, ...cfg.goLive };
  cfg.camera = { ...camera, ...cfg.camera };
  cfg.vu = { ...DEFAULTS.vu, ...cfg.vu };
  cfg.waterfall = { ...DEFAULTS.waterfall, ...cfg.waterfall };
  cfg.circle = { ...DEFAULTS.circle, ...cfg.circle };
  cfg.chroma = { ...DEFAULTS.chroma, ...cfg.chroma };
  cfg.mixerView = { ...DEFAULTS.mixerView, ...cfg.mixerView };
  cfg.bpm = { ...DEFAULTS.bpm, ...cfg.bpm };
  cfg.background = { ...DEFAULTS.background, ...cfg.background };
  cfg.lyrics = migrateLyrics(cfg.lyrics);
}

export interface NowPlayingConfig {
  enabled: boolean;
  whitelist: boolean;
  apps: string[];
  seen: Record<string, string>;
}

export interface SpectrogramConfig {
  /** FFT length: longer resolves low frequencies better but smears in time. */
  fft: number;
  /** Frequency rows (log bands 20 Hz to 20 kHz). */
  bands: number;
  /** Columns per second: 30, 60 or 120. */
  rate: number;
  /** Seconds of history across the width. */
  history: number;
  /** dBFS shown as black. */
  floor: number;
}

export interface Account {
  id: string;
  name: string;
}

interface StoredAccount extends Account {
  /** Discord token, encrypted for the current user (see secret.ts). */
  token: string;
}

interface Stored extends Partial<Config> {
  accounts?: StoredAccount[];
  activeAccount?: string;
  /** The window that opens the first time was gone through (see setupDone). */
  setupDone?: boolean;
}

const PICTURE: PictureConfig = {
  height: 720, fps: 30, kbps: 0, source: '', fit: true, transition: 'fade', transitionMs: 1000, onJoin: false,
  overlay: false, overlayScale: 1, overlayOpacity: 0.75, overlayCorner: 'bottom-left', overlayMarginX: 16, overlayMarginY: 16, overlayVisualsOnly: false, adaptive: true,
};

export const DEFAULTS: Config = { mixer: { strips: [] }, monitor: { device: '', volume: 100 }, bitrate: 510, forceChannelBitrate: false, visualizers: ['loudness', 'spectrum', 'goniometer'], presets: [], healthPanel: true,
  mono: false, fadeOnMute: true, fadeMs: 250, captureBufferMs: 20, encoderBlockMs: 20,
  soundEffects: true, soundVolume: 100, gainDb: 0, paneSizes: {},
  spectrograms: {
    card: { fft: 4096, bands: 128, rate: 30, history: 10, floor: -100 },
    expanded: { fft: 8192, bands: 480, rate: 60, history: 20, floor: -100 },
  },
  spectrumColors: false,
  spectrumDecay: 40,
  silenceGate: { enabled: false, thresholdDb: -60, holdMs: 2000 },
  pauseWhenAlone: false,
  audioTo: { call: true, share: false },
  rejoinAfterRestart: false,
  checkUpdates: true,
  dismissedUpdate: '',
  limiter: { enabled: false, ceilingDb: -1, releaseMs: 100 },
  leveller: { enabled: false, targetLufs: -16, strength: 'normal' },
  lyrics: { ...LYRICS_DEFAULTS },
  goniometerTrails: 1,
  xyTrails: 1,
  waveformWindowMs: 2000,
  vu: { referenceDb: -18, needles: 'stereo', face: 'theme' },
  bpm: { range: 'auto', fadeMs: 150 },
  waterfall: { lines: 40, seconds: 4, color: 'scope' },
  circle: { windowMs: 40, trails: 1 },
  chroma: { response: 'normal', flats: false },
  mixerView: { upright: false, mix: true },
  miniWaveform: true,
  scopeWindowMs: 40,
  scopeTrails: 1,
  nowPlaying: { enabled: true, whitelist: false, apps: [], seen: {} },
  follow: { enabled: false, userId: '', name: '', leave: true, skipAfk: true, leaveStuck: true, showServer: true, keepVideo: true },
  streamerMode: { enabled: false, account: true, people: true, places: true, code: true, names: 'plain', detect: true },
  banners: { enabled: true, missing: true, muted: true, rejoin: true, follow: true, answers: true, update: true, streamer: true, place: 'top', hideAfterSec: 0 },
  nowPlayingPresence: false,
  presenceStatus: 'online',
  customStatus: '',
  background: {
    enabled: false, effect: 'Nebula', cycleSec: 0, shuffle: false, switchOnBeat: false, fadeSec: 2.5, skip: [],
    reactivity: 1, speed: 1, brightness: 1, flashing: 1, scale: 1, fps: 30, pauseUnfocused: false, opacity: 0.85,
    layers: false, effect2: 'Fireflies', blend: 'screen', blendAmount: 1,
    switch1: true, switch2: true, switchOrder: 'together', shiftSec: 5, cycleSec2: 30, skip2: null,
    beatSync: false, beatEvery: 1, beatSpeed: false, cycleBeats: 0, cover: 'off', coverAmount: 0.75, coverColors: false, coverColorAmount: 1,
  },
  lightShowWindow: { width: 960, height: 540, onTop: false },
  goLive: { ...PICTURE, flashWarning: true },
  camera: { ...PICTURE, lyrics: false, same: false },
  theme: 'system',
  colors: { meter: 'classic', scope: 'green', spectrogram: 'inferno' } };

const dir = dataDir;
const file = join(dir, 'config.json');

function read(): Stored {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {}; // first run or unreadable
  }
}

function write(data: Stored): void {
  // Only this user may read it (the modes mean nothing on Windows, where the folder is private already).
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

export function loadConfig(): Config {
  const { accounts: _a, activeAccount: _b, setupDone: _c, ...saved } = read();
  const sg = saved.spectrograms;
  return {
    ...DEFAULTS,
    ...saved,
    // Nested settings: fill in anything an older config lacks.
    spectrograms: {
      card: { ...DEFAULTS.spectrograms.card, ...sg?.card },
      expanded: { ...DEFAULTS.spectrograms.expanded, ...sg?.expanded },
    },
    silenceGate: { ...DEFAULTS.silenceGate, ...saved.silenceGate },
    mixer: { strips: cleanStrips(saved.mixer?.strips) },
    monitor: { ...DEFAULTS.monitor, ...saved.monitor },
    audioTo: { ...DEFAULTS.audioTo, ...saved.audioTo },
    limiter: { ...DEFAULTS.limiter, ...saved.limiter },
    leveller: { ...DEFAULTS.leveller, ...saved.leveller },
    lyrics: migrateLyrics(saved.lyrics),
    nowPlaying: { ...DEFAULTS.nowPlaying, ...saved.nowPlaying },
    colors: { ...DEFAULTS.colors, ...saved.colors },
    vu: { ...DEFAULTS.vu, ...saved.vu },
    bpm: { ...DEFAULTS.bpm, ...saved.bpm },
    waterfall: { ...DEFAULTS.waterfall, ...saved.waterfall },
    circle: { ...DEFAULTS.circle, ...saved.circle },
    chroma: { ...DEFAULTS.chroma, ...saved.chroma },
    mixerView: { ...DEFAULTS.mixerView, ...saved.mixerView },
    follow: { ...DEFAULTS.follow, ...saved.follow },
    streamerMode: { ...DEFAULTS.streamerMode, ...saved.streamerMode },
    banners: { ...DEFAULTS.banners, ...saved.banners },
    background: { ...DEFAULTS.background, ...saved.background },
    lightShowWindow: { ...DEFAULTS.lightShowWindow, ...saved.lightShowWindow },
    goLive: { ...DEFAULTS.goLive, ...saved.goLive },
    camera: { ...DEFAULTS.camera, ...saved.camera },
  };
}

export function saveConfig(cfg: Config): void {
  write({ ...read(), ...cfg });
}

/** False the first time the app runs here. Settings from a version without that window mean it is not. */
export function setupDone(): boolean {
  const saved = read();
  return saved.setupDone ?? Object.keys(saved).length > 0;
}

export function setSetupDone(done: boolean): void {
  write({ ...read(), setupDone: done });
}

/** Saved accounts, without tokens. */
export function listAccounts(): Account[] {
  return (read().accounts ?? []).map(({ id, name }) => ({ id, name }));
}

export function activeAccountId(): string | undefined {
  return read().activeAccount;
}

/** Decrypts an account's token. Undefined if it can't be read (other user, corrupted, keyring locked). */
export async function accountToken(id: string): Promise<string | undefined> {
  const acc = read().accounts?.find((a) => a.id === id);
  if (!acc) return undefined;
  try {
    return await unprotect(acc.token);
  } catch {
    return undefined;
  }
}

/** Adds or updates an account and makes it the active one. */
export async function saveAccount(account: Account, token: string): Promise<void> {
  const encrypted = await protect(token);
  const data = read();
  data.accounts = [...(data.accounts ?? []).filter((a) => a.id !== account.id), { ...account, token: encrypted }];
  data.activeAccount = account.id;
  write(data);
}

export function setActiveAccount(id: string | undefined): void {
  write({ ...read(), activeAccount: id });
}

export function removeAccount(id: string): void {
  const data = read();
  data.accounts = (data.accounts ?? []).filter((a) => a.id !== id);
  if (data.activeAccount === id) data.activeAccount = undefined;
  write(data);
}

/** DISCORD_TOKEN from a .env file in the working folder, if any. */
export function envToken(): string | undefined {
  if (existsSync('.env')) process.loadEnvFile('.env');
  return process.env.DISCORD_TOKEN || undefined;
}
