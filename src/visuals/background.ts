import { join } from 'node:path';
import { QWidget, QPainter, QImage, QImageFormat, RenderHint, WidgetEventTypes, TimerType } from '@nodegui/nodegui';
import { BASE, EFFECTS, EFFECT_NAMES, PARAMS, type Audio, type Params } from './presets';
import type { MeterFrame } from '../ui/types';

/** The GPU renderer (native/src/glviz.cc), built with `npm run build:native`. */
interface GlViz {
  init(w: number, h: number): boolean;
  resize(w: number, h: number): boolean;
  render(out: Buffer, params: Float32Array, wave: Float32Array): boolean;
  info(): string;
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
}

export const BACKGROUND_DEFAULTS: BackgroundSettings = {
  enabled: false, effect: 'Nebula', cycleSec: 0, shuffle: false, switchOnBeat: false, fadeSec: 2.5, skip: [],
  reactivity: 1, speed: 1, brightness: 1, flashing: 1,
  scale: 1, fps: 30, pauseUnfocused: false, opacity: 0.85,
};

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
/** Earliest auto-switch after the last change, on a beat. */
const MIN_SWITCH_GAP = 8;

/**
 * An audio-reactive, GPU-rendered picture behind the whole window, and/or for an output such as a
 * Go Live stream. In the window it is a child sized to it and lowered below everything else, so
 * every panel is drawn on top of it. With neither the window nor an output, nothing runs.
 */
export class VisualBackground {
  readonly available: boolean;
  /** Why it is not available (no native build, no OpenGL 3.3), for the menu and the log. */
  readonly problem?: string;
  /** GPU name and OpenGL version, once started. */
  renderer = '';
  onLog: (msg: string) => void = () => {};
  /** The effect changed by auto-switching (to tick it in the menu). */
  onEffect: (name: string) => void = () => {};

  private gl?: GlViz;
  private started = false;
  private widget: QWidget;
  private settings: BackgroundSettings = { ...BACKGROUND_DEFAULTS };
  /** Qt precise timer id (libuv timers follow Windows' 15.6 ms tick, too coarse for 60 fps). */
  private timer?: number;
  private output?: VisualOutput;
  private pool: Buffer[] = [];
  private poolAt = 0;
  private image?: QImage;
  private w = 0;
  private h = 0;
  private params = new Float32Array(48);
  private wave = new Float32Array(WAVE_POINTS * 2);
  private audio: Audio = { bass: 0, mid: 0, treb: 0, vol: 0, beat: 0 };
  private avg = [1e-6, 1e-6, 1e-6];
  private avgRms = 1e-3;
  private prevBass = [0, 0];
  private waveEnv = 0.1;
  private effect = 'Nebula';
  private from?: { name: string; at: number };
  /** Clock (s) for switching and fades, and effect time, which runs at the speed setting. */
  private clock = 0;
  private effectTime = 0;
  private lastTick = performance.now();
  private lastPush = -Infinity;
  private due = 0;
  private lastSwitch = 0;
  private lastBeat = -1;
  private bigBeat = false;

  constructor(private readonly host: QWidget) {
    const n = loadNative();
    this.gl = n.gl;
    this.available = !!n.gl;
    this.problem = n.error && `the GPU renderer is not built (${n.error}). Run: npm run build:native`;
    this.widget = new QWidget(host);
    this.widget.setVisible(false);
    this.widget.addEventListener(WidgetEventTypes.Paint, () => this.paint());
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

  get current(): string {
    return this.effect;
  }

  /** Applies settings; starts or stops the animation. Returns false if it could not start. */
  configure(s: BackgroundSettings): boolean {
    const picked = s.effect !== this.settings.effect;
    this.settings = { ...s, skip: [...s.skip] };
    if (picked && EFFECTS[s.effect]) this.switchTo(s.effect, false);
    return this.update();
  }

  /** Sets (or with undefined, removes) the output that receives every frame. */
  setOutput(o: VisualOutput | undefined): boolean {
    this.output = o;
    return this.update();
  }

  /** Starts, retunes or stops rendering for whatever wants frames now. */
  private update(): boolean {
    const show = this.settings.enabled;
    if (!show && !this.output) {
      this.stop();
      return true;
    }
    if (!this.gl) return false;
    if (!this.started) {
      try {
        this.size();
        this.gl.init(this.w, this.h);
        this.renderer = this.gl.info();
        this.started = true;
        this.onLog(`visuals: ${this.renderer}`);
      } catch (e) {
        this.onLog(`visuals failed: ${e instanceof Error ? e.message : e}`);
        return false;
      }
    }
    if (!EFFECTS[this.effect]) this.effect = EFFECT_NAMES[0];
    this.fit();
    this.widget.setVisible(show);
    if (show) this.widget.lower();
    else this.image = undefined;
    if (this.timer !== undefined) this.widget.killTimer(this.timer);
    this.lastTick = performance.now();
    const fps = this.output?.fps ?? this.settings.fps;
    // Between audio frames, or with none (input stopped), the timer keeps it moving.
    this.timer = this.widget.startTimer(Math.max(1, Math.floor(1000 / fps)), TimerType.PreciseTimer);
    return true;
  }

  stop(): void {
    if (this.timer !== undefined) this.widget.killTimer(this.timer);
    this.timer = undefined;
    this.widget.setVisible(false);
    this.image = undefined;
    this.pool = [];
  }

  /** Frees the GPU context (on quit). */
  destroy(): void {
    this.stop();
    if (this.started) this.gl?.destroy();
    this.started = false;
  }

  /** Audio for the next frames. */
  push(f: MeterFrame, dt: number): void {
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

    // Beats: the bass jumping well above its average, at most 3 a second.
    const now = this.clock;
    if (!silent && rel[0] > 1.5 && rel[0] - Math.min(...this.prevBass) > 0.3 && now - this.lastBeat >= MIN_BEAT_GAP) {
      this.lastBeat = now;
      this.audio.beat = 1;
      if (rel[0] > 2.2) this.bigBeat = true;
    }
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

  private switchTo(name: string, fade = true): void {
    if (name === this.effect) return;
    this.from = fade && this.settings.fadeSec > 0 ? { name: this.effect, at: this.clock } : undefined;
    this.effect = name;
    this.lastSwitch = this.clock;
  }

  /** The next effect for auto-switching (in order or at random), from the effects not skipped. */
  private next(): string {
    const pool = EFFECT_NAMES.filter((n) => !this.settings.skip.includes(n));
    const list = pool.length ? pool : EFFECT_NAMES;
    if (this.settings.shuffle) {
      const others = list.filter((n) => n !== this.effect);
      return others.length ? others[Math.floor(Math.random() * others.length)] : this.effect;
    }
    const at = EFFECT_NAMES.indexOf(this.effect);
    for (let k = 1; k <= EFFECT_NAMES.length; k++) {
      const name = EFFECT_NAMES[(at + k) % EFFECT_NAMES.length];
      if (list.includes(name)) return name;
    }
    return this.effect;
  }

  /** Render size: the output's, else the window's at the resolution setting. */
  private size(): void {
    if (this.output) {
      this.w = this.output.width;
      this.h = this.output.height;
      return;
    }
    const sc = this.settings.scale;
    this.w = Math.max(16, Math.round(this.host.width() * sc));
    this.h = Math.max(16, Math.round(this.host.height() * sc));
  }

  private fit(): void {
    this.widget.setGeometry(0, 0, this.host.width(), this.host.height());
    this.widget.lower();
    if (!this.started) return;
    const [w, h] = [this.w, this.h];
    this.size();
    if (w !== this.w || h !== this.h) {
      this.gl!.resize(this.w, this.h);
      this.image = undefined;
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
    const v = s.speed;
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

  private tick(): void {
    if (!this.gl) return;
    const nowMs = performance.now();
    const dt = Math.min(0.1, (nowMs - this.lastTick) / 1000);
    this.lastTick = nowMs;
    // The window alone pauses when hidden (or unfocused, if set); a stream keeps going regardless.
    const hidden = this.host.isMinimized();
    if (!this.output && (hidden || (this.settings.pauseUnfocused && !this.host.isActiveWindow()))) return;
    const s = this.settings;
    this.clock += dt;
    this.effectTime += dt * s.speed;
    this.audio.beat *= Math.exp(-dt / 0.12);

    // Auto-switching: on the timer, or on a big beat (not too soon after the last change).
    const since = this.clock - this.lastSwitch;
    const timeUp = s.cycleSec > 0 && since >= s.cycleSec;
    const onBeat = s.switchOnBeat && this.bigBeat && since >= Math.max(MIN_SWITCH_GAP, s.cycleSec > 0 ? s.cycleSec / 2 : 0);
    this.bigBeat = false;
    if (timeUp || onBeat) {
      this.switchTo(this.next());
      this.onEffect(this.effect);
    }

    let p = this.paramsOf(this.effect);
    if (this.from) {
      const u = (this.clock - this.from.at) / Math.max(0.01, s.fadeSec);
      if (u >= 1) this.from = undefined;
      else {
        const q = this.paramsOf(this.from.name);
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
    p.flash = Math.min(0.85, p.flash * beat * s.flashing);
    p.invert = Math.min(1, p.invert * beat * beat * s.flashing);
    PARAMS.forEach((k, i) => (this.params[i] = p[k]));
    const bytes = this.w * this.h * 4;
    if (this.pool.length !== POOL || this.pool[0].length !== bytes) {
      this.pool = Array.from({ length: POOL }, () => Buffer.alloc(bytes));
    }
    const out = this.pool[this.poolAt++ % POOL];
    if (!this.gl.render(out, this.params, this.wave)) return;
    this.output?.onFrame(out, nowMs);
    if (s.enabled && !hidden) {
      this.image = QImage.fromBuffer(out, this.w, this.h, QImageFormat.RGB32);
      this.widget.update();
    }
  }

  private paint(): void {
    const img = this.image;
    if (!img) return;
    const p = new QPainter(this.widget);
    try {
      const w = this.widget.width();
      const h = this.widget.height();
      const iw = img.width();
      const ih = img.height();
      if (iw === w && ih === h) p.drawImage(0, 0, img, 0, 0, w, h);
      else if (this.output) {
        // Rendered at the stream's size: fill the window without stretching, cropping the overflow.
        const k = Math.max(w / iw, h / ih);
        const sw = w / k;
        const sh = h / k;
        p.setRenderHint(RenderHint.SmoothPixmapTransform, true);
        p.scale(k, k);
        p.drawImage(0, 0, img, Math.round((iw - sw) / 2), Math.round((ih - sh) / 2), Math.round(sw), Math.round(sh));
      } else {
        p.setRenderHint(RenderHint.SmoothPixmapTransform, true);
        p.scale(w / iw, h / ih);
        p.drawImage(0, 0, img, 0, 0, iw, ih);
      }
    } finally {
      p.end();
    }
  }
}
