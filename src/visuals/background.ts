import { join } from 'node:path';
import { QColor, QWidget, QPainter, QImage, QImageFormat, RenderHint, WidgetEventTypes, TimerType } from '@nodegui/nodegui';
import { freeImage } from './freeImage';
import { CoverReader, COVER_SIZE } from './coverArt';
import { EffectPicker } from './picker';
import { BASE, EFFECTS, EFFECT_NAMES, PARAMS, type Audio, type Params } from './presets';

/** The GPU renderer (native/src/glviz.cc), built with `npm run build:native`. */
interface GlViz {
  /** A picture of this size. Several share one GPU context. */
  create(w: number, h: number): GlPicture;
  info(): string;
}

interface GlPicture {
  resize(w: number, h: number): boolean;
  /** With a second layer: its parameters, how it is blended over the first, and how much (0..1). */
  render(out: Buffer, params: Float32Array, wave: Float32Array, ...layer2: [] | [Float32Array, number, number]): boolean;
  /** A new cover (BGRA, top row first), and how covers are shown: style, amount, and how far the new one has faded in. */
  setCover(bgra: Buffer, w: number, h: number): boolean;
  coverLook(style: number, amount: number, fade: number): boolean;
  destroy(): boolean;
}

function loadNative(): { gl?: GlViz; error?: string } {
  try {
    // dist/visuals -> src/visuals/native/build/Release
    return { gl: require(join(__dirname, '..', '..', 'src', 'visuals', 'native', 'build', 'Release', 'glviz.node')) };
  } catch (e) {
    return { error: e instanceof Error ? e.message.split('\n')[0] : String(e) };
  }
}

/** How the second layer is laid over the first, in the order the renderer numbers them (glviz.cc). */
export const BLEND_MODES = ['mix', 'screen', 'add', 'lighten', 'overlay', 'multiply', 'difference'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

/**
 * The song's cover in the picture: pulled apart by the effect, or bent over the whole of it behind
 * the effects. In the order the renderer numbers them (glviz.cc).
 */
export const COVER_STYLES = ['off', 'melt', 'liquid', 'swirl', 'tunnel', 'kaleido'] as const;
export type CoverStyle = (typeof COVER_STYLES)[number];

/** Which layer: 0 is the main effect, 1 the one over it. */
export type LayerIndex = 0 | 1;

export interface BackgroundSettings {
  enabled: boolean;
  effect: string;
  /** Auto-switch: seconds between effects; 0 keeps one effect. */
  cycleSec: number;
  /** Auto-switch in random order instead of the list order. */
  shuffle: boolean;
  /** Auto-switch on a big beat too (never sooner than 8 s after the last change). */
  switchOnBeat: boolean;
  /** Crossfade between effects, seconds (0 cuts). */
  fadeSec: number;
  /** Effects left out of auto-switching. */
  skip: string[];
  /** How strongly effects react to the audio (1 = as designed). */
  reactivity: number;
  /** How fast effects move (1 = as designed). */
  speed: number;
  brightness: number;
  /** Beat flashes and negative flashes: 0 off, 0.5 soft, 1 full. */
  flashing: number;
  /** Render size relative to the window (1 = full). */
  scale: number;
  fps: number;
  /** Stop animating while another app has focus. */
  pauseUnfocused: boolean;
  /** Panel opacity in front of the background, 0..1. */
  opacity: number;
  /** A second effect over the first. */
  layers: boolean;
  effect2: string;
  blend: BlendMode;
  /** How much of the second effect, 0..1. */
  blendAmount: number;
  /** With two layers: which of them auto-switch. */
  switch1: boolean;
  switch2: boolean;
  /**
   * When both switch: at the same time, one at a time in turn, the second `shiftSec` after the
   * first, or the second on a timer of its own (`cycleSec2`, 0 = never).
   */
  switchOrder: 'together' | 'turns' | 'shifted' | 'separate';
  shiftSec: number;
  cycleSec2: number;
  /** Effects left out of auto-switching on the second layer; null uses `skip`. */
  skip2: string[] | null;
  /** Beats from the tempo tracker, steady through fills and quiet parts, instead of from jumps in the bass. */
  beatSync: boolean;
  /** With beatSync: react on every beat, every 2nd or every 4th. */
  beatEvery: number;
  /** Movement follows the tempo (120 BPM is the normal speed). */
  beatSpeed: boolean;
  /** Auto-switch after this many beats, on a beat, instead of after cycleSec; 0 uses the seconds. */
  cycleBeats: number;
  cover: CoverStyle;
  /** How much of the cover, 0..1. */
  coverAmount: number;
}

export const BACKGROUND_DEFAULTS: BackgroundSettings = {
  enabled: false, effect: 'Nebula', cycleSec: 0, shuffle: false, switchOnBeat: false, fadeSec: 2.5, skip: [],
  reactivity: 1, speed: 1, brightness: 1, flashing: 1,
  scale: 1, fps: 30, pauseUnfocused: false, opacity: 0.85,
  layers: false, effect2: 'Fireflies', blend: 'screen', blendAmount: 1,
  switch1: true, switch2: true, switchOrder: 'together', shiftSec: 5, cycleSec2: 30, skip2: null,
  beatSync: false, beatEvery: 1, beatSpeed: false, cycleBeats: 0, cover: 'off', coverAmount: 0.75,
};

/** The settings a still look goes by: two shows with the same ones draw the same picture. */
const LOOK = [
  'effect', 'reactivity', 'speed', 'brightness', 'flashing', 'layers', 'effect2', 'blend', 'blendAmount',
  'beatSync', 'beatEvery', 'beatSpeed', 'cover', 'coverAmount',
] as const satisfies readonly (keyof BackgroundSettings)[];

/** The audio the show follows, about 30 times a second. */
export interface VisualFrame {
  rms: [number, number];
  /** Log-spaced bands, 20 Hz to 20 kHz, dBFS. */
  spectrum: Float32Array;
  /** Every sample of the frame, interleaved L,R in -1..1. */
  wave?: Float32Array;
  /** Tempo and beats counted so far (when wantsTempo); bpm is 0 while there is none. */
  tempo?: { bpm: number; beats: number };
}

/**
 * A second consumer of the frames besides the window: e.g. a Go Live stream. Frames are rendered at
 * its size and rate, and handed over as BGRA (top row first); the buffer is reused 4 frames later.
 */
export interface VisualOutput {
  width: number;
  height: number;
  fps: number;
  onFrame(bgra: Buffer, atMs: number): void;
}

const WAVE_POINTS = 512;
/** Frame buffers in rotation: one being drawn, up to two queued at the video encoder, one spare. */
const POOL = 4;
/** Fastest beat flashes: 3 a second, the usual limit for flashing content. */
const MIN_BEAT_GAP = 1 / 3;
/** Above this tempo, every second beat: the limit would drop beats unevenly. */
const MAX_BEAT_BPM = 165;
/** Earliest auto-switch after the last change, on a beat. */
const MIN_SWITCH_GAP = 8;
/** Strongest flash, as added brightness. */
const MAX_FLASH = 0.85;
const FLASH = PARAMS.indexOf('flash');
const BLACK = new QColor(0, 0, 0);

/** Seconds the second layer takes to come in or go away. */
const LAYER_FADE = 0.6;
/** Seconds the cover takes to come in or go away, and to change to the next. */
const COVER_FADE = 1.2;

/** One effect on screen (the second is laid over the first). */
interface Layer {
  effect: string;
  /** The effect being faded out, and since when. */
  from?: { name: string; at: number };
  lastSwitch: number;
  params: Float32Array;
}

/**
 * An audio-reactive, GPU-rendered picture behind the whole window, in other widgets (a window of its
 * own, a preview), and/or for an output such as a Go Live stream. Every frame is rendered once and
 * shown everywhere. In the window it is a child sized to it and lowered below everything else, so
 * every panel is drawn on top of it. With nothing to show it, nothing runs.
 *
 * The effect in the settings is the one chosen; auto-switching moves on from it without changing it
 * (see `playing`). A preview shows other settings next to the running show (see `setPreview`).
 */
export class VisualBackground {
  readonly available: boolean;
  /** Why it is not available (no native build, no OpenGL 3.3), for the menu and the log. */
  readonly problem?: string;
  /** GPU name and OpenGL version, once started. */
  renderer = '';
  onLog: (msg: string) => void = () => {};
  /** Another effect plays (to tick it in the menu). */
  onEffect: () => void = () => {};
  /** Rendering started or stopped, or what it wants (the tempo, the cover) may have changed. */
  onRunning: () => void = () => {};

  private gl?: GlViz;
  private picture?: GlPicture;
  private widget: QWidget;
  private settings: BackgroundSettings = { ...BACKGROUND_DEFAULTS };
  /** Qt precise timer id (libuv timers follow Windows' 15.6 ms tick, too coarse for 60 fps). */
  private timer?: number;
  private output?: VisualOutput;
  /** Other widgets showing the picture (its own window, the Preferences preview), each with the window it is in. */
  private readonly views = new Map<QWidget, QWidget>();
  private readonly hooked = new WeakSet<QWidget>();
  /** The preview: where it is shown, the settings it shows, and a show of its own for when they differ. */
  private preview?: { widget: QWidget; window: QWidget; settings: BackgroundSettings };
  private trial?: VisualBackground;
  private pool: Buffer[] = [];
  private poolAt = 0;
  private image?: QImage;
  private w = 0;
  private h = 0;
  private wave = new Float32Array(WAVE_POINTS * 2);
  private audio: Audio = { bass: 0, mid: 0, treb: 0, vol: 0, beat: 0 };
  private avg = [1e-6, 1e-6, 1e-6];
  private avgRms = 1e-3;
  private prevBass = [0, 0];
  private waveEnv = 0.1;
  private layers: [Layer, Layer] = [
    { effect: BACKGROUND_DEFAULTS.effect, lastSwitch: 0, params: new Float32Array(PARAMS.length) },
    { effect: BACKGROUND_DEFAULTS.effect2, lastSwitch: 0, params: new Float32Array(PARAMS.length) },
  ];
  private picker = new EffectPicker();
  /** How far the second layer is faded in, 0..1. */
  private layerFade = 0;
  /** Clock (s) for switching and fades, and effect time, which runs at the speed setting. */
  private clock = 0;
  private effectTime = 0;
  private lastTick = performance.now();
  private lastPush = -Infinity;
  private due = 0;
  /** When auto-switching last did something, whose turn is next, and when a shifted switch is due. */
  private lastRound = 0;
  private turn: LayerIndex = 0;
  private followAt?: number;
  private lastBeat = -1;
  private bigBeat = false;
  /** The tempo tracker's last word: the tempo, beats counted, and a beat not seen by auto-switching yet. */
  private bpm = 0;
  private beatCount = 0;
  private onBeat = false;
  /** Speed from the tempo (1 at 120 BPM, or when not following it). */
  private tempoSpeed = 1;
  private readonly covers = new CoverReader();
  private coverKey = '';
  /** The current cover's pixels (kept for when rendering starts), and whether there is one. */
  private coverData?: Buffer;
  private coverShown = false;
  private coverStyle = 0;
  private coverLevel = 0;
  private coverFade = 1;

  constructor(private readonly host: QWidget) {
    const n = loadNative();
    this.gl = n.gl;
    this.available = !!n.gl;
    this.problem = n.error && `the GPU renderer is not built (${n.error}). Run: npm run build:native`;
    this.widget = new QWidget(host);
    this.widget.setVisible(false);
    this.widget.addEventListener(WidgetEventTypes.Paint, () => this.paint(this.widget));
    this.widget.addEventListener(WidgetEventTypes.Timer, () => this.synced() || this.tick());
    host.addEventListener(WidgetEventTypes.Resize, () => this.fit());
  }

  /** Animating (for the window, an output, or both). */
  get running(): boolean {
    return this.timer !== undefined;
  }

  /** Shown behind the window (the panels go see-through). */
  get showing(): boolean {
    return this.running && this.settings.enabled;
  }

  /** Shown in the window or another place (not only sent somewhere). */
  get onScreen(): boolean {
    return this.settings.enabled || this.views.size > 0;
  }

  /** Something here follows the tempo, so frames should carry it. */
  get wantsTempo(): boolean {
    const s = this.settings;
    return !!this.trial?.wantsTempo || (this.running && (s.beatSync || s.beatSpeed || s.cycleBeats > 0));
  }

  /** The song's cover is part of the picture now. */
  get wantsCover(): boolean {
    return !!this.trial?.wantsCover || (this.running && this.settings.cover !== 'off');
  }

  /** The current song's cover (an image file's bytes); none when there is no song or no cover. */
  setCover(key: string, file: Buffer | undefined): void {
    if (this.trial?.wantsCover) this.trial.setCover(key, file);
    if (!file) {
      this.coverKey = '';
      this.coverShown = false;
      return;
    }
    if (key === this.coverKey) return;
    this.coverKey = key;
    void this.covers.read(file).then((bgra) => {
      if (this.coverKey !== key) return; // another song meanwhile
      this.coverShown = !!bgra;
      this.coverData = bgra;
      this.uploadCover();
    });
  }

  private uploadCover(): void {
    if (!this.picture || !this.coverData) return;
    this.picture.setCover(this.coverData, COVER_SIZE, COVER_SIZE);
    this.coverData = undefined;
    this.coverFade = this.coverLevel > 0 ? 0 : 1;
  }

  /** The effects on screen (one or two). */
  get current(): string[] {
    return this.playing.slice(0, this.settings.layers ? 2 : 1);
  }

  /** The effect playing on each layer, whether or not the second is on. */
  get playing(): [string, string] {
    return [this.layers[0].effect, this.layers[1].effect];
  }

  /** Shows an effect now, also when auto-switching has moved on from it. */
  play(layer: LayerIndex, name: string): void {
    if (EFFECTS[name]) this.switchTo(layer, name, false);
    this.updatePreview();
  }

  /** Applies settings; starts or stops the animation. Returns false if it could not start. */
  configure(s: BackgroundSettings): boolean {
    const old = this.settings;
    this.settings = { ...s, skip: [...s.skip], skip2: s.skip2 && [...s.skip2] };
    // Auto-switching may have moved on: other settings changing must not bring the chosen effect back.
    const moves = s.cycleSec > 0 || s.cycleBeats > 0 || s.switchOnBeat;
    const separate = s.layers && s.switch1 && s.switch2 && s.switchOrder === 'separate';
    const own = [moves && (s.switch1 || !s.layers), s.layers && s.switch2 && (separate ? s.cycleSec2 > 0 || s.switchOnBeat : moves)];
    if (EFFECTS[s.effect] && (s.effect !== old.effect || !own[0])) this.switchTo(0, s.effect, false);
    if (EFFECTS[s.effect2] && (s.effect2 !== old.effect2 || !own[1])) this.switchTo(1, s.effect2, false);
    if (s.layers !== old.layers || s.switchOrder !== old.switchOrder) this.followAt = undefined;
    const ok = this.update();
    this.updatePreview();
    return ok;
  }

  /**
   * Previews settings in a widget (none: stops): what is set there, with the chosen effect staying on
   * whatever auto-switching does. While the show itself looks just like that, its frames are used.
   */
  setPreview(p: { widget: QWidget; window: QWidget; settings: BackgroundSettings } | undefined): void {
    if (this.preview && this.preview.widget !== p?.widget) this.removeView(this.preview.widget);
    this.preview = p && { ...p, settings: { ...p.settings } };
    this.updatePreview();
  }

  private updatePreview(): void {
    const p = this.preview;
    if (!p) return this.trial?.setOff();
    const s = p.settings;
    const now: BackgroundSettings = { ...this.settings, effect: this.layers[0].effect, effect2: this.layers[1].effect };
    const layered = s.layers || now.layers;
    const same = LOOK.every((k) => s[k] === now[k] || (!layered && (k === 'effect2' || k.startsWith('blend'))) || (k === 'coverAmount' && s.cover === 'off'));
    if (same) {
      this.trial?.setOff();
      if (!this.views.has(p.widget)) this.addView(p.widget, p.window);
      return;
    }
    const wanted = [this.wantsTempo, this.wantsCover].join();
    this.removeView(p.widget);
    const trial = (this.trial ??= new VisualBackground(this.host));
    trial.onLog = (m) => m.startsWith('visuals failed') && this.onLog(m);
    trial.configure({
      ...s, enabled: false, cycleSec: 0, cycleBeats: 0, switchOnBeat: false, switchOrder: 'together', scale: 1, fps: Math.min(30, s.fps),
    });
    if (!trial.views.has(p.widget)) trial.addView(p.widget, p.window);
    if (wanted !== [this.wantsTempo, this.wantsCover].join()) this.onRunning();
  }

  /** Nothing to show any more. */
  private setOff(): void {
    for (const widget of [...this.views.keys()]) this.removeView(widget);
  }

  /**
   * Shows every frame in this widget too, which is in `window` (or is one). Returns false if
   * rendering could not start.
   */
  addView(widget: QWidget, window = widget): boolean {
    if (!this.hooked.has(widget)) {
      this.hooked.add(widget);
      widget.addEventListener(WidgetEventTypes.Paint, () => this.views.has(widget) && this.paint(widget));
      widget.addEventListener(WidgetEventTypes.Resize, () => this.views.has(widget) && this.fit());
    }
    this.views.set(widget, window);
    const ok = this.update();
    if (!ok) this.views.delete(widget);
    return ok;
  }

  removeView(widget: QWidget): void {
    if (this.views.delete(widget)) this.update();
  }

  /** Sets (or with undefined, removes) the output that receives every frame. */
  setOutput(o: VisualOutput | undefined): boolean {
    this.output = o;
    return this.update();
  }

  /** Starts, retunes or stops rendering for whatever wants frames now. */
  private update(): boolean {
    const show = this.settings.enabled;
    if (!show && !this.output && !this.views.size) {
      this.stop();
      return true;
    }
    if (!this.gl) return false;
    if (!this.picture) {
      try {
        this.size();
        this.picture = this.gl.create(this.w, this.h);
        this.renderer = this.gl.info();
        this.onLog(`visuals: ${this.renderer}`);
        this.uploadCover();
      } catch (e) {
        this.onLog(`visuals failed: ${e instanceof Error ? e.message : e}`);
        return false;
      }
    }
    this.fit();
    this.widget.setVisible(show);
    if (show) this.widget.lower();
    const wasRunning = this.running;
    if (this.timer !== undefined) this.widget.killTimer(this.timer);
    this.lastTick = performance.now();
    const fps = this.output?.fps ?? this.settings.fps;
    // Between audio frames, or with none (input stopped), the timer keeps it moving.
    this.timer = this.widget.startTimer(Math.max(1, Math.floor(1000 / fps)), TimerType.PreciseTimer);
    if (!wasRunning) this.onRunning();
    return true;
  }

  stop(): void {
    const wasRunning = this.running;
    if (this.timer !== undefined) this.widget.killTimer(this.timer);
    this.timer = undefined;
    this.widget.setVisible(false);
    this.show();
    this.pool = [];
    if (wasRunning) this.onRunning();
  }

  /** Frees the GPU context (on quit). */
  destroy(): void {
    this.trial?.destroy();
    this.views.clear();
    this.stop();
    this.picture?.destroy();
    this.picture = undefined;
    this.covers.dispose();
  }

  /** Audio for the next frames. */
  push(f: VisualFrame, dt: number): void {
    this.trial?.push(f, dt);
    if (this.timer === undefined) return;
    // Bass / mid / treble power from the spectrum (log bands, 20 Hz to 20 kHz), each relative to its
    // own recent average, so the effects react to changes rather than to how loud the mix is.
    const s = f.spectrum;
    const n = s.length;
    const sum = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const hz = 20 * Math.pow(1000, (i + 0.5) / n);
      sum[hz < 150 ? 0 : hz < 2000 ? 1 : 2] += Math.pow(10, s[i] / 10);
    }
    const silent = sum[0] + sum[1] + sum[2] < 1e-7; // below about -70 dB
    const rel = [0, 1, 2].map((i) => {
      this.avg[i] += (sum[i] - this.avg[i]) * Math.min(1, dt / 3);
      return silent ? 0 : Math.min(3, sum[i] / (this.avg[i] + 1e-9));
    });
    (['bass', 'mid', 'treb'] as const).forEach((k, i) => {
      const v = this.audio[k];
      this.audio[k] = v + (rel[i] - v) * (rel[i] > v ? 0.6 : 0.15);
    });
    // Loudness relative to the recent average: about 0.5 normally, toward 1 when it gets louder.
    const rms = Math.pow(10, Math.max(f.rms[0], f.rms[1]) / 20);
    this.avgRms += (rms - this.avgRms) * Math.min(1, dt / 4);
    const vol = silent ? 0 : Math.min(1, rms / (this.avgRms * 2 + 1e-6));
    this.audio.vol += (vol - this.audio.vol) * 0.3;

    // Beats: the tempo tracker's when synced to it, else the bass jumping well above its average.
    // At most 3 a second either way.
    const now = this.clock;
    const set = this.settings;
    this.bpm = f.tempo?.bpm ?? 0;
    const counted = !!this.bpm && f.tempo!.beats !== this.beatCount;
    if (f.tempo) this.beatCount = f.tempo.beats;
    if (counted) this.onBeat = true;
    const jump = !silent && rel[0] > 1.5 && rel[0] - Math.min(...this.prevBass) > 0.3;
    let nth = set.beatEvery;
    while (this.bpm / nth > MAX_BEAT_BPM) nth *= 2;
    const beat = set.beatSync && this.bpm ? counted && this.beatCount % nth === 0 : jump;
    if (beat && now - this.lastBeat >= MIN_BEAT_GAP) {
      this.lastBeat = now;
      this.audio.beat = 1;
    }
    if (jump && rel[0] > 2.2) this.bigBeat = true;
    const pace = set.beatSpeed && this.bpm ? Math.max(0.5, Math.min(2, this.bpm / 120)) : 1;
    this.tempoSpeed += (pace - this.tempoSpeed) * Math.min(1, dt * 1.5);
    this.prevBass = [this.prevBass[1], rel[0]]; // a kick can straddle two frames

    // The newest samples for the waveform, scaled up when quiet (not in silence).
    const w = f.wave;
    if (w) {
      const frames = w.length >> 1;
      const start = Math.max(0, frames - WAVE_POINTS);
      let peak = 0;
      for (let i = start; i < frames; i++) peak = Math.max(peak, Math.abs(w[i * 2]), Math.abs(w[i * 2 + 1]));
      this.waveEnv = peak > this.waveEnv ? peak : this.waveEnv + (peak - this.waveEnv) * Math.min(1, dt * 0.8);
      const g = this.waveEnv < 0.003 ? 1 : Math.min(8, 0.7 / this.waveEnv);
      for (let i = 0; i < WAVE_POINTS; i++) {
        const j = start + Math.min(i, frames - start - 1);
        this.wave[i * 2] = w[j * 2] * g;
        this.wave[i * 2 + 1] = w[j * 2 + 1] * g;
      }
    }

    // Render in step with the meters, so Qt composites the window once per frame, not twice
    // (every background frame repaints everything on top of it, which is most of the cost).
    // Frames come about every 33 ms; `due` paces lower rates (20 fps renders 2 frames of 3).
    const at = (this.lastPush = performance.now());
    const every = 1000 / this.settings.fps;
    if (this.synced() && at >= this.due - 16) {
      this.due = this.due + every < at - every ? at + every : this.due + every;
      this.tick();
    }
  }

  /** Frames arrive (about 30 a second) and the frame rate does not ask for more than that. */
  private synced(): boolean {
    // An output (a stream) keeps its own steady frame rate instead.
    return !this.output && this.settings.fps <= 30 && performance.now() - this.lastPush < 150;
  }

  private switchTo(layer: LayerIndex, name: string, fade = true): void {
    const l = this.layers[layer];
    if (name === l.effect) return;
    l.from = fade && this.settings.fadeSec > 0 ? { name: l.effect, at: this.clock } : undefined;
    l.effect = name;
    l.lastSwitch = this.lastRound = this.clock;
    this.picker.shown(name);
  }

  /** Auto-switches one layer to the next effect, from the ones not left out for it. */
  private advance(layer: LayerIndex): void {
    const s = this.settings;
    const l = this.layers[layer];
    const skip = (layer === 1 && s.skip2) || s.skip;
    const pool = EFFECT_NAMES.filter((n) => !skip.includes(n));
    const other = s.layers ? this.layers[1 - layer].effect : undefined;
    this.switchTo(layer, this.picker.next(pool.length ? pool : EFFECT_NAMES, l.effect, other, s.shuffle));
    l.lastSwitch = this.clock; // also when there was nothing else to show
    this.updatePreview();
    this.onEffect();
  }

  /** Auto-switching: on the timer, or on a big beat (not too soon after the last change). */
  private autoSwitch(): void {
    const s = this.settings;
    const big = s.switchOnBeat && this.bigBeat;
    const onBeat = this.onBeat;
    this.bigBeat = this.onBeat = false;
    // Counted in beats: their length at this tempo, then the beat that is nearest to it.
    const cycle = s.cycleBeats > 0 ? (s.cycleBeats * 60) / (this.bpm || 120) : s.cycleSec;
    const inBeats = s.cycleBeats > 0 && this.bpm > 0;
    const due = (since: number, every: number) =>
      (every > 0 && (inBeats && every === cycle ? onBeat && since >= every - 30 / this.bpm : since >= every)) || (big && since >= Math.max(MIN_SWITCH_GAP, every / 2));
    const first = s.switch1 || !s.layers;
    const second = s.switch2 && s.layers;
    if (first && second && s.switchOrder === 'separate') {
      const waits = this.layers.map((l) => this.clock - l.lastSwitch);
      const ready = ([0, 1] as const).filter((i) => due(waits[i], i ? s.cycleSec2 : cycle));
      // A beat moves the one that has been on longest; the timers run on their own.
      if (big && ready.length === 2) ready.splice(waits[0] >= waits[1] ? 1 : 0, 1);
      ready.forEach((i) => this.advance(i));
      return;
    }
    if (this.followAt !== undefined) {
      if (this.clock < this.followAt) return;
      this.followAt = undefined;
      const round = this.lastRound;
      if (second) this.advance(1);
      this.lastRound = round; // the timer runs from the first layer's switch
      return;
    }
    if ((!first && !second) || !due(this.clock - this.lastRound, cycle)) return;
    this.lastRound = this.clock;
    if (!first || !second) this.advance(first ? 0 : 1);
    else if (s.switchOrder === 'turns') {
      this.advance(this.turn);
      this.turn = this.turn ? 0 : 1;
    } else {
      this.advance(0);
      if (s.switchOrder === 'together') this.advance(1);
      else this.followAt = this.clock + (cycle > 0 ? Math.min(s.shiftSec, cycle * 0.9) : s.shiftSec);
    }
  }

  /**
   * Render size: the output's, else that of the biggest window showing it, at the resolution
   * setting. The others scale the same picture to fit.
   */
  private size(): void {
    if (this.output) {
      this.w = this.output.width;
      this.h = this.output.height;
      return;
    }
    const sc = this.settings.scale;
    const sizes = [...(this.settings.enabled ? [this.host] : []), ...this.views.keys()].map((x) => [x.width(), x.height()]);
    const [w, h] = sizes.sort((a, b) => b[0] * b[1] - a[0] * a[1])[0] ?? [this.host.width(), this.host.height()];
    this.w = Math.max(16, Math.round(w * sc));
    this.h = Math.max(16, Math.round(h * sc));
  }

  private fit(): void {
    this.widget.setGeometry(0, 0, this.host.width(), this.host.height());
    this.widget.lower();
    if (!this.picture) return;
    const [w, h] = [this.w, this.h];
    this.size();
    if (w !== this.w || h !== this.h) {
      this.picture.resize(this.w, this.h);
      this.show();
      this.pool = [];
    }
  }

  /** One effect's parameters at the current time, with the speed, reactivity and brightness settings. */
  private paramsOf(name: string): Params {
    const s = this.settings;
    const r = s.reactivity;
    const a: Audio = { ...this.audio, bass: this.audio.bass * r, mid: this.audio.mid * r, treb: this.audio.treb * r };
    const p: Params = { ...BASE, ...EFFECTS[name](this.effectTime, a) };
    // Motion per frame scales with speed (decay too, so trails last the same time).
    const v = s.speed * this.tempoSpeed;
    p.zoom = 1 + (p.zoom - 1) * v;
    p.zoomBass *= v;
    p.rot *= v;
    p.swirl *= v;
    p.dx *= v;
    p.dy *= v;
    p.hueShift *= v;
    p.decay = Math.pow(p.decay, v);
    p.exposure *= s.brightness;
    p.bass = a.bass;
    p.mid = a.mid;
    p.treb = a.treb;
    return p;
  }

  /** A layer's parameters for this frame, mid-fade or not, into its array for the renderer. */
  private fill(l: Layer): void {
    const s = this.settings;
    let p = this.paramsOf(l.effect);
    if (l.from) {
      const u = (this.clock - l.from.at) / Math.max(0.01, s.fadeSec);
      if (u >= 1) l.from = undefined;
      else {
        const q = this.paramsOf(l.from.name);
        const k = u * u * (3 - 2 * u);
        const mixed = { ...p };
        for (const key of PARAMS) mixed[key] = q[key] + (p[key] - q[key]) * k;
        for (const key of ['waveMode', 'kaleido', 'mirror', 'lasers', 'dots'] as const) mixed[key] = k < 0.5 ? q[key] : p[key];
        p = mixed;
      }
    }
    p.time = this.effectTime;
    p.vol = this.audio.vol;
    // Beat flashes: the effect's strength x the beat envelope x the Flashing setting.
    const beat = this.audio.beat;
    p.flash = Math.min(MAX_FLASH, p.flash * beat * s.flashing);
    p.invert = Math.min(1, p.invert * beat * beat * s.flashing);
    PARAMS.forEach((k, i) => (l.params[i] = p[k]));
  }

  private tick(): void {
    if (!this.picture) return;
    const nowMs = performance.now();
    const dt = Math.min(0.1, (nowMs - this.lastTick) / 1000);
    this.lastTick = nowMs;
    // The window alone pauses when hidden (or unfocused, if set); a stream or another view keeps going.
    const s = this.settings;
    const hidden = this.host.isMinimized() || (s.pauseUnfocused && !this.output && !this.host.isActiveWindow());
    const views = [...this.views].filter(([, window]) => !window.isMinimized()).map(([widget]) => widget);
    if (!this.output && !views.length && hidden) return;
    this.clock += dt;
    this.effectTime += dt * s.speed * this.tempoSpeed;
    this.audio.beat *= Math.exp(-dt / 0.12);
    this.autoSwitch();

    const [first, second] = this.layers;
    this.fill(first);
    this.layerFade = Math.max(0, Math.min(1, this.layerFade + (s.layers ? dt : -dt) / LAYER_FADE));
    const layered = this.layerFade > 0 && s.blendAmount > 0;
    if (layered) {
      this.fill(second);
      // Flashes of both layers together stay within the limit of one.
      second.params[FLASH] = Math.min(second.params[FLASH] * s.blendAmount * this.layerFade, MAX_FLASH - first.params[FLASH]);
    }
    // The cover comes in when there is one and goes when there is not (or it is turned off).
    const cover = s.cover !== 'off' && this.coverShown;
    if (cover) this.coverStyle = COVER_STYLES.indexOf(s.cover);
    this.coverLevel = Math.max(0, Math.min(1, this.coverLevel + (cover ? dt : -dt) / COVER_FADE));
    this.coverFade = Math.min(1, this.coverFade + dt / COVER_FADE);
    this.picture.coverLook(this.coverStyle, this.coverLevel * s.coverAmount, this.coverFade);
    const bytes = this.w * this.h * 4;
    if (this.pool.length !== POOL || this.pool[0].length !== bytes) {
      this.pool = Array.from({ length: POOL }, () => Buffer.alloc(bytes));
    }
    const out = this.pool[this.poolAt++ % POOL];
    const got = layered
      ? this.picture.render(out, first.params, this.wave, second.params, Math.max(0, BLEND_MODES.indexOf(s.blend)), s.blendAmount * this.layerFade)
      : this.picture.render(out, first.params, this.wave);
    if (!got) return;
    this.output?.onFrame(out, nowMs);
    const behind = s.enabled && !hidden;
    if (!behind && !views.length) return;
    this.show(QImage.fromBuffer(out, this.w, this.h, QImageFormat.RGB32));
    if (behind) this.widget.update();
    for (const v of views) v.update();
  }

  /** The newest frame, in place of the last one (every place paints from this one image). */
  private show(img?: QImage): void {
    freeImage(this.image);
    this.image = img;
  }

  private paint(widget: QWidget): void {
    const img = this.image;
    if (!img && widget === this.widget) return; // what is behind it shows
    const p = new QPainter(widget);
    try {
      const w = widget.width();
      const h = widget.height();
      if (!img) return p.fillRect(0, 0, w, h, BLACK);
      const iw = img.width();
      const ih = img.height();
      if (iw === w && ih === h) p.drawImage(0, 0, img, 0, 0, w, h);
      else {
        // Rendered at another size: fill the widget without stretching, cropping the overflow.
        const k = Math.max(w / iw, h / ih);
        const sw = Math.min(iw, Math.ceil(w / k));
        const sh = Math.min(ih, Math.ceil(h / k));
        p.setRenderHint(RenderHint.SmoothPixmapTransform, true);
        p.scale(k, k);
        p.drawImage(0, 0, img, Math.floor((iw - sw) / 2), Math.floor((ih - sh) / 2), sw, sh);
      }
    } finally {
      p.end();
    }
  }
}
