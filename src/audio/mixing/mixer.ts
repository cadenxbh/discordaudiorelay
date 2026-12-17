import { EventEmitter } from 'node:events';
import { asioChannels, audioKind, audioParts, IS_LINUX, IS_MAC, log, STRIP_GAIN, type MixerStrip, type MonitorSettings } from '../../shared';
import { DriftBuffer } from './driftBuffer';
import { openAsio, openFeed, type Feed, type SourceState } from '../sources/feeds';
import { Limiter } from './limiter';
import { defaultSink, openPlayback, type Playback } from '../sources/playback';

const RATE = 48;
/** Mixed at a time, frames: the least, and the most. */
const LEAST = 240;
const BLOCK = 960;
/** Having been held up for longer than this, it goes on from now instead of catching up. */
const LATE_MS = 400;
/** Mute, solo, the fader and the rest glide over about 10 ms, so they don't click. */
const SMOOTH = 1 - Math.exp(-1 / (0.01 * 48000));

/** The loudest samples of each strip (after its fader, also while muted) and of the mix, 0..1 and more. */
export interface MixLevels {
  strips: Record<string, [left: number, right: number]>;
  mix: [left: number, right: number];
}

/** How listening to the strips goes. */
export interface MonitorReport {
  /** Undefined while nothing is played. */
  state?: SourceState;
  /** Strips that can't be listened to: they capture the output this plays on, which would go round in circles. */
  blocked: string[];
  /** Such a strip also sends the others that are listened to a second time. */
  twice: boolean;
}

class Strip {
  /** What its source sends, by stream. */
  readonly buffers = new Map<number, { rate: number; buffer: DriftBuffer }>();
  readonly states = new Map<number, SourceState>();
  left = 0;
  right = 0;
  mono = 0;
  /** Heard or not, apart from the fader: the meter goes on while muted. */
  on = 0;
  /** The same for the monitor. */
  heard = 0;
  peak: [number, number] = [0, 0];
  constructor(public cfg: MixerStrip) {}

  sound(stream: number, samples: Float32Array, rate: number): void {
    let b = this.buffers.get(stream);
    if (b?.rate !== rate) this.buffers.set(stream, b = { rate, buffer: new DriftBuffer(rate) });
    b.buffer.write(samples);
  }
}

/**
 * Captures several sources at once and adds them up. Every source comes at the speed of its own
 * clock; the mix goes by the computer's, so one that stops (or plays nothing) holds up no other.
 *
 * Events: 'pcm' (Buffer: 48 kHz stereo s16), 'states' (Record<strip id, SourceState>, MonitorReport).
 */
export class Mixer extends EventEmitter {
  private strips: Strip[] = [];
  /** What captures, by source (ASIO: by driver). `plan` tells whether it has to change. */
  private readonly feeds = new Map<string, { plan: string; feed: Feed; say: () => void }>();
  private bufferMs = 20;
  private timer?: NodeJS.Timeout;
  private from = 0;
  private done = 0;
  private statesTimer?: NodeJS.Timeout;
  private mixPeak: [number, number] = [0, 0];
  /** The sum can be louder than full scale: this turns it down instead of clipping. */
  private readonly limiter = new Limiter();
  private readonly one = new Float32Array(BLOCK * 2);
  private readonly sum = new Float32Array(BLOCK * 2);
  private readonly mix = new Float32Array(BLOCK * 2);
  private monitor: MonitorSettings = { device: '', volume: 100 };
  private player?: { device: string; out: Playback; state: SourceState };
  private playerTimer?: NodeJS.Timeout;
  private sink?: string;
  private sinkTimer?: NodeJS.Timeout;
  private volume = 0;
  private readonly ears = new Float32Array(BLOCK * 2);
  private readonly earLimiter = new Limiter();

  constructor() {
    super();
    this.limiter.configure(true, -0.1, 100);
    this.earLimiter.configure(true, -0.1, 100);
  }

  get running(): boolean {
    return !!this.timer;
  }

  /** Starts, or changes the strips while it runs: only sources that are new are opened. */
  run(strips: MixerStrip[], bufferMs: number): void {
    const old = new Map(this.strips.map((s) => [s.cfg.id, s]));
    this.strips = strips.map((cfg) => {
      const s = old.get(cfg.id);
      if (!s || s.cfg.source !== cfg.source) return new Strip(cfg);
      s.cfg = cfg;
      return s;
    });
    this.bufferMs = bufferMs;
    this.openFeeds();
    this.openPlayer();
    if (!this.timer) {
      this.from = performance.now();
      this.done = 0;
      this.timer = setInterval(() => this.pumpSoon(), 10);
    }
    this.tellStates();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const { feed } of this.feeds.values()) feed.stop();
    this.feeds.clear();
    this.strips = [];
    this.closePlayer();
    this.tellStates();
  }

  /** Where the strips with `listen` can be heard. Only plays there while there are any. */
  setMonitor(monitor: MonitorSettings): void {
    this.monitor = monitor;
    if (this.running) this.openPlayer();
  }

  takeLevels(): MixLevels {
    const levels: MixLevels = { strips: {}, mix: this.mixPeak };
    for (const s of this.strips) {
      levels.strips[s.cfg.id] = s.peak;
      s.peak = [0, 0];
    }
    this.mixPeak = [0, 0];
    return levels;
  }

  // ---------- sources ----------

  private openFeeds(): void {
    /** The strips each source goes to: for ASIO by stream, else all of them. */
    const wanted = new Map<string, { plan: string; pairs: [number, number][]; strips: string[][] }>();
    for (const { cfg } of this.strips) {
      const asio = audioKind(cfg.source) === 'asio';
      const key = asio ? `asio:${audioParts(cfg.source).key}` : cfg.source;
      let w = wanted.get(key);
      if (!w) wanted.set(key, w = { plan: '', pairs: [], strips: [] });
      const pair = asio ? asioChannels(cfg.source) : [0, 0] as [number, number];
      const i = w.pairs.findIndex((p) => `${p}` === `${pair}`);
      if (i >= 0) w.strips[i].push(cfg.id);
      else {
        w.pairs.push(pair);
        w.strips.push([cfg.id]);
      }
    }
    for (const [key, w] of wanted) w.plan = audioKind(key) === 'asio' ? w.pairs.join(' ') : `${this.bufferMs}`;
    for (const [key, f] of this.feeds) {
      if (wanted.get(key)?.plan === f.plan) continue;
      f.feed.stop();
      this.feeds.delete(key);
    }
    for (const [key, w] of wanted) {
      if (this.feeds.has(key)) {
        this.feeds.get(key)!.say(); // to strips new to it
        continue;
      }
      const asio = audioKind(key) === 'asio';
      /** (Looked up each time: strips with the same source can be added while it runs.) */
      const to = (stream: number) => this.strips.filter(({ cfg }) => (asio
        ? audioKind(cfg.source) === 'asio' && `asio:${audioParts(cfg.source).key}` === key && `${asioChannels(cfg.source)}` === `${w.pairs[stream]}`
        : cfg.source === key));
      const said = new Map<number, SourceState>();
      const on = {
        sound: (stream: number, samples: Float32Array, rate: number) => {
          for (const s of to(stream)) s.sound(asio ? 0 : stream, samples, rate);
          this.pumpSoon();
        },
        state: (stream: number, state: SourceState) => {
          const whole = stream < 0; // nothing of it comes any more
          if (whole || state.state === 'waiting') said.clear();
          said.set(stream, state);
          for (const s of whole ? w.pairs.flatMap((_, i) => to(i)) : to(stream)) {
            if (whole || state.state === 'waiting') s.states.clear();
            else for (const [k, x] of s.states) if (x.state !== 'open') s.states.delete(k);
            s.states.set(asio || whole ? 0 : stream, state);
          }
          this.tellStates();
        },
      };
      const say = () => {
        for (const [stream, state] of [...said]) on.state(stream, state);
      };
      for (const s of w.strips.flat()) this.strips.find((x) => x.cfg.id === s)!.buffers.clear();
      this.feeds.set(key, { plan: w.plan, say, feed: asio ? openAsio(audioParts(key).key, w.pairs, on) : openFeed(key, this.bufferMs, on) });
    }
  }

  // ---------- monitor ----------

  private openPlayer(): void {
    const { device } = this.monitor;
    const wanted = !!device && this.strips.some((s) => s.cfg.listen);
    if (this.player && (!device || this.player.device !== device)) this.closePlayer();
    if (!wanted) {
      // (The last strip fades out first.)
      if (this.player) this.playerTimer ??= setTimeout(() => this.closePlayer(), 100);
      return this.tellStates();
    }
    clearTimeout(this.playerTimer);
    this.playerTimer = undefined;
    if (this.player) return this.tellStates();
    const state: SourceState = { state: 'starting', message: '' };
    const player: NonNullable<Mixer['player']> = { device, state, out: openPlayback(device, (s) => {
      player.state = s;
      if (this.player === player) this.tellStates();
    }) };
    this.player = player;
    if (IS_LINUX) {
      const look = async () => {
        const sink = await defaultSink();
        if (sink === this.sink) return;
        this.sink = sink;
        this.tellStates();
      };
      void look();
      this.sinkTimer = setInterval(() => void look(), 2000);
    }
    this.tellStates();
  }

  private closePlayer(): void {
    clearTimeout(this.playerTimer);
    clearInterval(this.sinkTimer);
    this.playerTimer = undefined;
    this.player?.out.stop();
    this.player = undefined;
    this.volume = 0;
    for (const s of this.strips) s.heard = 0;
    this.tellStates();
  }

  /** The output an `output:` id is now, if that is known. */
  private outputNow(id: string, state?: SourceState): string | undefined {
    const { key } = audioParts(id);
    if (IS_LINUX) return key === 'default' ? this.sink : key;
    return state?.output ?? (key === 'default' ? undefined : key);
  }

  /** Whether a strip captures the output the monitor plays on. While that is not known: 'maybe'. */
  private circles(s: Strip): boolean | 'maybe' {
    if (!this.player || audioKind(s.cfg.source) !== 'output') return false;
    if (IS_MAC && audioParts(s.cfg.source).key === 'default') return true; // it captures every output
    const here = this.outputNow(s.cfg.source, [...s.states.values()].find((x) => x.output));
    const there = this.outputNow(this.player.device, this.player.state);
    return here && there ? here === there : 'maybe';
  }

  private report(): MonitorReport {
    const blocked = this.strips.filter((s) => this.circles(s) === true);
    const { player, strips } = this;
    return {
      state: player?.state, blocked: blocked.map((s) => s.cfg.id),
      twice: blocked.some((s) => !s.cfg.mute) && strips.some((s) => s.cfg.listen && !blocked.includes(s)),
    };
  }

  private tellStates(): void {
    this.statesTimer ??= setTimeout(() => {
      this.statesTimer = undefined;
      const states: Record<string, SourceState> = {};
      for (const { cfg, states: all } of this.strips) {
        const list = [...all.values()];
        states[cfg.id] = list.find((s) => s.state === 'open') ?? list[0] ?? { state: 'starting', message: '' };
      }
      this.emit('states', states, this.report());
    }, 50);
  }

  // ---------- sound ----------

  /**
   * Mixes whenever sound comes in (that is more regular than timers), and by timer when none does: after
   * everything that has come in by then is read, so one source's sound is not missed for another's.
   */
  private pumpSoon(): void {
    if (this.pumping) return;
    this.pumping = true;
    setImmediate(() => {
      this.pumping = false;
      this.pump();
    });
  }
  private pumping = false;

  /** Mixes what is due. */
  private pump(): void {
    if (!this.timer) return;
    const now = performance.now();
    let due = Math.floor((now - this.from) * RATE) - this.done;
    if (due > LATE_MS * RATE) {
      log('audio', `mixer held up for ${Math.round(due / RATE)} ms`);
      this.from = now - 10;
      this.done = 0;
      due = 10 * RATE;
    }
    while (due >= LEAST) {
      const n = Math.min(BLOCK, due);
      this.block(n);
      this.done += n;
      due -= n;
    }
  }

  private block(frames: number): void {
    const n = frames * 2;
    const { one, sum, mix } = this;
    mix.fill(0, 0, n);
    const { ears, player } = this;
    if (player) ears.fill(0, 0, n);
    const solo = this.strips.some((s) => s.cfg.solo);
    for (const s of this.strips) {
      const { cfg } = s;
      const g = cfg.gainDb <= STRIP_GAIN.min ? 0 : 10 ** (cfg.gainDb / 20);
      const toLeft = g * Math.min(1, 1 - cfg.pan);
      const toRight = g * Math.min(1, 1 + cfg.pan);
      const toMono = cfg.mono ? 1 : 0;
      const toOn = cfg.mute || (solo && !cfg.solo) ? 0 : 1;
      const toHeard = player && cfg.listen && !this.circles(s) ? 1 : 0;
      let any = false;
      for (const { buffer } of s.buffers.values()) {
        if (!buffer.read(any ? one : sum, frames)) continue;
        if (any) for (let i = 0; i < n; i++) sum[i] += one[i];
        any = true;
      }
      if (!any) { // nothing to glide for
        s.left = toLeft;
        s.right = toRight;
        s.mono = toMono;
        s.on = toOn;
        s.heard = toHeard;
        continue;
      }
      let [pl, pr] = s.peak;
      for (let i = 0; i < n; i += 2) {
        s.left += (toLeft - s.left) * SMOOTH;
        s.right += (toRight - s.right) * SMOOTH;
        s.mono += (toMono - s.mono) * SMOOTH;
        s.on += (toOn - s.on) * SMOOTH;
        const middle = ((sum[i] + sum[i + 1]) / 2) * s.mono;
        const l = (sum[i] * (1 - s.mono) + middle) * s.left;
        const r = (sum[i + 1] * (1 - s.mono) + middle) * s.right;
        pl = Math.max(pl, Math.abs(l));
        pr = Math.max(pr, Math.abs(r));
        mix[i] += l * s.on;
        mix[i + 1] += r * s.on;
        if (!player) continue;
        s.heard += (toHeard - s.heard) * SMOOTH;
        ears[i] += l * s.heard;
        ears[i + 1] += r * s.heard;
      }
      s.peak = [pl, pr];
    }
    const out = new Int16Array(n);
    let [pl, pr] = this.mixPeak;
    for (let i = 0; i < n; i += 2) {
      pl = Math.max(pl, Math.abs(mix[i]));
      pr = Math.max(pr, Math.abs(mix[i + 1]));
      this.limiter.run(mix[i] * 32767, mix[i + 1] * 32767);
      out[i] = Math.round(this.limiter.l);
      out[i + 1] = Math.round(this.limiter.r);
    }
    this.mixPeak = [pl, pr];
    this.emit('pcm', Buffer.from(out.buffer));
    if (!player) return;
    const heard = new Float32Array(n);
    const volume = (this.monitor.volume / 100) ** 2; // closer to how loud it sounds than a straight line
    for (let i = 0; i < n; i += 2) {
      this.volume += (volume - this.volume) * SMOOTH;
      this.earLimiter.run(ears[i] * this.volume * 32767, ears[i + 1] * this.volume * 32767);
      heard[i] = this.earLimiter.l / 32767;
      heard[i + 1] = this.earLimiter.r / 32767;
    }
    player.out.write(Buffer.from(heard.buffer));
  }
}
