import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { LYRICS_DEFAULTS, migrateLyrics, type LyricsSettings } from './lyricsMotion';
import { join } from 'node:path';
import { protect, unprotect } from './secret';
import { userDataRoot } from './platform';

export const VISUALIZERS = ['rms', 'loudness', 'spectrum', 'scope', 'xy', 'waveform', 'spectrogram', 'goniometer'] as const;
export type Visualizer = (typeof VISUALIZERS)[number];

/** Settings remembered between runs. */
export interface Config {
  device?: string;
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
  /** Small oscilloscope under the voice panel. */
  miniWaveform: boolean;
  /** Now playing panel: on/off, and optionally only for the listed apps (ids). seen: app id -> name. */
  nowPlaying: NowPlayingConfig;
  /** Show the now playing track as your Discord status ("Listening to ..."). */
  nowPlayingPresence: boolean;
  /** Discord status of the relay account, and its custom status text. */
  presenceStatus: 'online' | 'idle' | 'dnd' | 'invisible';
  customStatus: string;
  /** Animated GPU background behind the window, and how see-through the panels are over it. */
  background: BackgroundConfig;
  /** Go Live of the visuals: 16:9 height, frames per second, kbps (0 = picked for the size). */
  goLive: {
    height: number; fps: number; kbps: number;
    /** '' for the visuals, else a camera's name. */
    source: string;
    transition: 'cut' | 'fade' | 'dip'; transitionMs: number;
    onJoin: boolean;
    overlay: boolean; overlayScale: number; overlayOpacity: number;
    adaptive: boolean;
    /** A flashing lights warning over the stream's preview image (while it shows the visuals). */
    flashWarning: boolean;
  };
  /** 'system' follows the system's light / dark mode. */
  theme: 'system' | 'dark' | 'light';
  /** Color presets: level meters, goniometer, spectrogram. */
  colors: { meter: string; scope: string; spectrogram: string };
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
}

export interface LayoutConfig {
  rows: { h?: number; cells: { id: Visualizer; w?: number }[] }[];
  locked: boolean;
}

/** What a preset holds: the things that differ between setups (not the account, theme or now playing). */
export const PRESET_KEYS = [
  'device', 'bitrate', 'forceChannelBitrate', 'mono', 'gainDb', 'limiter', 'leveller', 'silenceGate', 'pauseWhenAlone',
  'visualizers', 'layout', 'healthPanel', 'paneSizes', 'miniWaveform',
  'spectrograms', 'spectrumColors', 'goniometerTrails', 'xyTrails', 'waveformWindowMs', 'scopeWindowMs', 'scopeTrails',
  'background', 'goLive', 'lyrics',
] as const;
export type PresetSettings = Pick<Config, (typeof PRESET_KEYS)[number]>;

export interface Preset {
  name: string;
  settings: Partial<PresetSettings>;
}

/** The current setup, for saving as a preset. */
export function snapshot(cfg: Config): Partial<PresetSettings> {
  const out: Record<string, unknown> = {};
  for (const k of PRESET_KEYS) if (cfg[k] !== undefined) out[k] = structuredClone(cfg[k]);
  return out as Partial<PresetSettings>;
}

/** Puts a preset's settings into the config (anything it lacks stays as it is). */
export function applyPreset(cfg: Config, p: Preset): void {
  const before = cfg.goLive;
  for (const k of PRESET_KEYS) {
    const v = p.settings[k];
    if (v !== undefined) (cfg as unknown as Record<string, unknown>)[k] = structuredClone(v);
  }
  // Presets saved by older versions may lack newer settings.
  cfg.goLive = { ...before, ...cfg.goLive };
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
}

const DEFAULTS: Config = { bitrate: 510, forceChannelBitrate: false, visualizers: ['loudness', 'spectrum', 'goniometer'], presets: [], healthPanel: true,
  mono: false, fadeOnMute: true, fadeMs: 250, captureBufferMs: 20, encoderBlockMs: 20,
  soundEffects: true, soundVolume: 100, gainDb: 0, paneSizes: {},
  spectrograms: {
    card: { fft: 4096, bands: 128, rate: 30, history: 10, floor: -100 },
    expanded: { fft: 8192, bands: 480, rate: 60, history: 20, floor: -100 },
  },
  spectrumColors: false,
  silenceGate: { enabled: false, thresholdDb: -60, holdMs: 2000 },
  pauseWhenAlone: false,
  rejoinAfterRestart: false,
  checkUpdates: true,
  dismissedUpdate: '',
  limiter: { enabled: false, ceilingDb: -1, releaseMs: 100 },
  leveller: { enabled: false, targetLufs: -16, strength: 'normal' },
  lyrics: { ...LYRICS_DEFAULTS },
  goniometerTrails: 1,
  xyTrails: 1,
  waveformWindowMs: 2000,
  miniWaveform: true,
  scopeWindowMs: 40,
  scopeTrails: 1,
  nowPlaying: { enabled: true, whitelist: false, apps: [], seen: {} },
  nowPlayingPresence: false,
  presenceStatus: 'online',
  customStatus: '',
  background: {
    enabled: false, effect: 'Nebula', cycleSec: 0, shuffle: false, switchOnBeat: false, fadeSec: 2.5, skip: [],
    reactivity: 1, speed: 1, brightness: 1, flashing: 1, scale: 1, fps: 30, pauseUnfocused: false, opacity: 0.85,
  },
  goLive: { height: 720, fps: 30, kbps: 0, source: '', transition: 'fade', transitionMs: 1000, onJoin: false, overlay: false, overlayScale: 1, overlayOpacity: 0.75, adaptive: true, flashWarning: true },
  theme: 'system',
  colors: { meter: 'classic', scope: 'green', spectrogram: 'inferno' } };

/** Per-user data folder (%APPDATA%, ~/Library/Application Support or ~/.config, then DiscordAudioRelay). */
export const dataDir = join(userDataRoot, 'DiscordAudioRelay');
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
  const { accounts: _a, activeAccount: _b, ...saved } = read();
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
    limiter: { ...DEFAULTS.limiter, ...saved.limiter },
    leveller: { ...DEFAULTS.leveller, ...saved.leveller },
    lyrics: migrateLyrics(saved.lyrics),
    nowPlaying: { ...DEFAULTS.nowPlaying, ...saved.nowPlaying },
    colors: { ...DEFAULTS.colors, ...saved.colors },
    background: { ...DEFAULTS.background, ...saved.background },
    goLive: { ...DEFAULTS.goLive, ...saved.goLive },
  };
}

export function saveConfig(cfg: Config): void {
  write({ ...read(), ...cfg });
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
