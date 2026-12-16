import type { LyricsSettings } from '../lyrics';

/** Shapes of the data the UI displays. The UI depends only on these, never on the packages behind them. */

export type Phase = 'idle' | 'connecting' | 'streaming' | 'error';

export type VisualizerId = 'rms' | 'loudness' | 'spectrum' | 'scope' | 'xy' | 'waveform' | 'spectrogram' | 'goniometer' | 'vu' | 'bpm' | 'waterfall' | 'circle' | 'chroma';

export const VISUALIZER_NAMES: Record<VisualizerId, string> = {
  rms: 'RMS meter',
  loudness: 'Loudness (LUFS)',
  spectrum: 'Spectrum analyzer',
  scope: 'Oscilloscope (over time)',
  xy: 'Oscilloscope (X-Y, left vs right)',
  waveform: 'Waveform history',
  spectrogram: 'Spectrogram',
  goniometer: 'Goniometer',
  vu: 'VU meter (needle)',
  bpm: 'BPM',
  waterfall: 'Waterfall (3D spectrum)',
  circle: 'Circular waveform',
  chroma: 'Chromagram (notes and key)',
};

export interface AccountItem {
  id: string;
  name: string;
}

export interface ServerItem {
  /** '@me' for direct messages. */
  id: string;
  name: string;
  iconUrl?: string;
}

/** A server folder in the rail. color is 0xRRGGBB, or undefined for the default. */
export interface FolderItem {
  id: string;
  name?: string;
  color?: number;
  servers: ServerItem[];
}

/** One rail entry: a server or a folder. */
export type RailItem = ServerItem | FolderItem;

export const isFolder = (r: RailItem): r is FolderItem => 'servers' in r;

export interface ParticipantItem {
  id: string;
  name: string;
  avatarUrl: string;
  muted: boolean;
  deafened: boolean;
  /** By a moderator: shown in red. */
  serverMuted?: boolean;
  serverDeafened?: boolean;
  /** Streaming with Go Live. */
  streaming?: boolean;
}

export interface ChannelItem {
  id: string;
  name: string;
  kind: 'voice' | 'dm' | 'group';
  /** DM avatar or group icon. */
  iconUrl?: string;
  callActive?: boolean;
  /** People connected right now. */
  members: ParticipantItem[];
}

export interface ChannelSection {
  name: string | null;
  channels: ChannelItem[];
}

export interface MeterFrame {
  peak: [number, number];
  rms: [number, number];
  momentary: number;
  shortTerm: number;
  integrated: number;
  correlation: number;
  /** Log-spaced bands, 20 Hz to 20 kHz, dBFS. */
  spectrum: Float32Array;
  /** Spectrogram columns since the last frame, by spectrogram ('card', 'expanded'). */
  spectrograms?: Record<string, Float32Array[]>;
  /** Interleaved L,R samples in -1..1. */
  scope: Float32Array;
  /** Every sample of the frame, interleaved L,R in -1..1 (waveform view). */
  wave?: Float32Array;
  /** Limiter state: on/off, its ceiling, and the most gain reduction during this frame (dB, 0 or less). */
  limiter?: { enabled: boolean; ceilingDb: number; reductionDb: number };
  /** Tempo (0: none found) and beats counted so far, while something shows it. */
  tempo?: { bpm: number; beats: number };
  /** The twelve notes, C to B, 0..1, and the likely key, while something shows them. */
  chroma?: { notes: Float32Array; key?: { note: number; minor: boolean } };
}

/** The needle meter: level that reads 0 VU, one needle for both channels or one each, and its face. */
export interface VuSettings {
  referenceDb: number;
  needles: 'stereo' | 'mono';
  face: 'theme' | 'classic';
}

/** The waterfall: how many lines, how many seconds they go back, and their colors. */
export interface WaterfallSettings {
  lines: number;
  seconds: number;
  color: 'scope' | 'heat';
}

/** The circular waveform: time around the circle, and its afterglow (0 off, 1 short, 2 long). */
export interface CircleSettings {
  windowMs: number;
  trails: number;
}

/** The chromagram: how fast it follows, and whether the black notes are named as flats. */
export interface ChromaSettings {
  response: 'fast' | 'normal' | 'slow';
  flats: boolean;
}

/** The tempo: which speeds count as the beat, and how fast the BPM view's box fades. */
export interface BpmSettings {
  range: 'auto' | 'slow' | 'medium' | 'fast';
  fadeMs: number;
}

/** Streamer mode, and what it hides. */
export interface StreamerModeSettings {
  enabled: boolean;
  account: boolean;
  people: boolean;
  places: boolean;
  code: boolean;
}

/** Synced lyrics settings (from the lyrics package). */
export type { LyricsSettings };

/** The screenshare or the camera, for the health panel (about once a second while it runs). */
export interface StreamStatsInfo {
  /** Screenshare only. */
  viewers?: number;
  width: number;
  height: number;
  /** Frame rate asked for, and sent over the last second. */
  fps: number;
  sentFps: number;
  encoder: string;
  /** Video sent over the last second; the encoder's bitrate now; the bitrate picked (ceiling). */
  sentKbps: number;
  targetKbps: number;
  pickedKbps: number;
  adaptive: boolean;
  /** Discord's bandwidth estimate, kbps, and the share of our video packets lost (0..1). */
  estimateKbps?: number;
  loss?: number;
  /** Frames not sent in the last second (connection not ready). */
  dropped: number;
}

export interface HealthInfo {
  connection: string;
  levellerDb?: number;
  appLagMs?: number;
  wsPing?: number;
  udpPing?: number;
  encryption?: string;
  e2ee?: string;
  privacyCode?: string;
  peers: number;
  encodeLatencyMs?: number;
  encodeLatencyMaxMs?: number;
  sendKbps: number;
  packetsPerSec: number;
  jitterMs: number;
  gaps: number;
  dropped: number;
  encoderRestarts: number;
  reconnects: number;
  uptimeSec: number;
  sending: 'live' | 'muted' | 'gate' | 'alone';
  others: number;
  channelKbps?: number;
  maxChannelKbps?: number;
  userLimit?: number;
}

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible';

/** The media session shown in the now playing panel. */
export interface MediaInfo {
  app: string;
  appName: string;
  title: string;
  artist: string;
  album: string;
  status: 'playing' | 'paused' | 'stopped' | 'other';
  positionMs: number;
  durationMs: number;
  updatedAt: number;
  canPlayPause: boolean;
  canNext: boolean;
  canPrevious: boolean;
  canSeek: boolean;
  canShuffle: boolean;
  canRepeat: boolean;
  shuffle: boolean;
  repeat: number;
  coverKey: string;
}

/** One visualizer in the panel grid; w is its width when set by dragging (else it shares the row). */
export interface PanelCell {
  id: VisualizerId;
  w?: number;
}

/** A row of the panel grid; h is its height (the last row stretches to fill). */
export interface PanelRow {
  h?: number;
  cells: PanelCell[];
}

/** Where the visualizers sit, and whether dragging and resizing them is locked. */
export interface PanelLayout {
  rows: PanelRow[];
  locked: boolean;
}

/** One spectrogram's settings (see Preferences). */
export interface SpectrogramSettings {
  fft: number;
  bands: number;
  rate: number;
  history: number;
  floor: number;
}

export type OverlayCorner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';

/** How the stream changes from one source to the next. */
export type GoLiveTransition = 'cut' | 'fade' | 'dip';

/** A picture sent to a call: a 16:9 height, frames per second, and kbps (0 picks one for the size). */
export interface PictureSettings {
  height: number;
  fps: number;
  kbps: number;
  /** '' streams the visuals; otherwise a camera's name. */
  source: string;
  transition: GoLiveTransition;
  /** Transition length, ms (unused for cuts). */
  transitionMs: number;
  /** Goes on by itself on joining a call. */
  onJoin: boolean;
  /** The current song (cover, name, progress) in a corner of the stream. */
  overlay: boolean;
  /** Its size: 1 is the 720p size, scaled with the stream. */
  overlayScale: number;
  /** The card's background opacity, 0..1. */
  overlayOpacity: number;
  overlayCorner: OverlayCorner;
  /** Distance from the edges, in px of a 720p stream. */
  overlayMarginX: number;
  overlayMarginY: number;
  /** The song and the lyrics show only while the source is the visuals, not a camera. */
  overlayVisualsOnly: boolean;
  /** Lower the bitrate when Discord reports a weak connection (up to the one picked). */
  adaptive: boolean;
}

export interface GoLiveSettings extends PictureSettings {
  /** A flashing lights warning over the stream's preview image (while it shows the visuals). */
  flashWarning: boolean;
}

export interface CameraSettings extends PictureSettings {
  /** The synced lyrics are over the camera's picture too. */
  lyrics: boolean;
  /** It goes by the screenshare's settings instead of these. */
  same: boolean;
}

/** What Discord lets this account stream at here (Nitro, or the server's boost level). */
export interface GoLiveLimits {
  maxHeight: number;
  maxFps: number;
  /** In words, e.g. "No Nitro: up to 720p at 30 fps". */
  note: string;
}

export type GoLiveState = 'off' | 'starting' | 'live' | 'error';

/** The pictures to preview, with the settings being edited (the camera's are the screenshare's while it goes by them). */
export interface VideoPreviewRequest {
  goLive?: { settings: GoLiveSettings; lyricsOn: boolean };
  camera?: { settings: CameraSettings; lyricsOn: boolean };
  lyrics: LyricsSettings;
}
