const OUT_RATE = 48000;
/** Steps between two samples that filters are kept for (between those it interpolates). */
const PHASES = 256;
/** Samples on both sides of a filter, at 48 kHz. */
const HALF = 16;
/** The least to keep waiting, ms: how unevenly blocks may come without a gap. More after each gap. */
const LEAST_MS = 8;
const STEP_MS = 4;
const MOST_MS = 40;
/** The most the speed is bent to get back to that: 0.2 % can't be heard. */
const MAX_BEND = 0.002;
/** Further behind than this, it skips instead. */
const SKIP_MS = 120;
/** Sound that stops for longer than this had ended, rather than come late. */
const ENDED_MS = 200;
/** The first blocks of a device come unevenly, which says nothing about later. */
const SETTLE_MS = 2000;
const RAMP = 96;

interface Filter {
  half: number;
  table: Float32Array;
}
const filters = new Map<number, Filter>();

/** Windowed-sinc interpolation filters for a sample rate (and, going down to 48 kHz, its low-pass). */
function filterFor(rate: number): Filter {
  let f = filters.get(rate);
  if (f) return f;
  const cut = Math.min(1, OUT_RATE / rate);
  const half = Math.ceil(HALF / cut);
  const table = new Float32Array((PHASES + 1) * half * 2);
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0;
    for (let t = 0; t < half * 2; t++) {
      const x = t - half + 1 - p / PHASES; // from the position read, in samples
      const w = x / half;
      const v = Math.abs(w) >= 1 ? 0 : bessel(8 * Math.sqrt(1 - w * w)) * (x === 0 ? 1 : Math.sin(Math.PI * cut * x) / (Math.PI * cut * x));
      table[p * half * 2 + t] = v;
      sum += v;
    }
    for (let t = 0; t < half * 2; t++) table[p * half * 2 + t] /= sum;
  }
  f = { half, table };
  filters.set(rate, f);
  return f;
}

/** The modified Bessel function I0 (for the Kaiser window). */
function bessel(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; term > 1e-9 * sum; k++) sum += term *= (x / (2 * k)) ** 2;
  return sum;
}

/**
 * Stereo sound on its way from one device's clock to the mixer's: written as it comes, read in steady
 * 48 kHz blocks. No two clocks run equally fast, so the speed is bent very slightly to keep a
 * few milliseconds waiting; it also converts the sample rate.
 */
export class DriftBuffer {
  private readonly size: number;
  private readonly left: Float32Array;
  private readonly right: Float32Array;
  private readonly filter: Filter;
  private written = 0;
  private at = 0;
  private playing = false;
  private ramp = 0;
  private bend = 0;
  private wantMs = LEAST_MS;
  /** More to start again with after a gap, ms, so that it doesn't just run out again. Wears off. */
  private cushionMs = 0;
  private lowest = Infinity;
  private sinceCheck = 0;
  /** The longest wait for new sound lately, ms: that much has to be there to last until the next. */
  private burstMs = 0;
  private wroteAt = 0;
  private ranOutAt = 0;
  private startedAt = 0;
  gaps = 0;

  constructor(private readonly rate: number) {
    this.size = 2 ** Math.ceil(Math.log2(rate));
    this.left = new Float32Array(this.size);
    this.right = new Float32Array(this.size);
    this.filter = filterFor(rate);
  }

  /** How much waits to be read, ms. */
  get waitingMs(): number {
    return ((this.written - this.at - this.filter.half) / this.rate) * 1000;
  }

  /** How much has to wait before it starts, ms. */
  private get startMs(): number {
    return this.wantMs + this.burstMs + this.cushionMs;
  }

  write(stereo: Float32Array): void {
    const now = performance.now();
    this.startedAt ||= now;
    const mask = this.size - 1;
    const frames = Math.min(stereo.length >> 1, this.size / 2);
    for (let i = 0; i < frames; i++) {
      const o = (this.written + i) & mask;
      this.left[o] = stereo[i * 2];
      this.right[o] = stereo[i * 2 + 1];
    }
    this.written += frames;
    const waited = this.wroteAt ? now - this.wroteAt : 0;
    this.wroteAt = now;
    this.burstMs = Math.max((frames / this.rate) * 1000, waited < ENDED_MS / 2 ? waited : 0, this.burstMs * 0.995);
    if (this.written - this.at > this.size - this.filter.half * 2) this.skip(); // nobody read it for a while
  }

  /** Puts the next `frames` into `out` (stereo), silence where there is none. False: all of it is silence. */
  read(out: Float32Array, frames: number): boolean {
    if (!this.playing) {
      if (this.waitingMs < this.startMs) {
        out.fill(0, 0, frames * 2);
        return false;
      }
      this.skip();
      const now = performance.now();
      if (now - this.startedAt > SETTLE_MS && this.ranOutAt && now - this.ranOutAt < ENDED_MS) {
        this.gaps++;
        this.wantMs = Math.min(MOST_MS, this.wantMs + STEP_MS);
      }
      this.playing = true;
      this.ramp = 0;
      this.bend = 0;
      this.lowest = Infinity;
      this.sinceCheck = 0;
    }
    const step = (this.rate / OUT_RATE) * (1 + this.bend);
    const there = Math.max(0, Math.min(frames, Math.floor((this.written - this.filter.half - 1 - this.at) / step)));
    this.resample(out, there, step);
    for (let i = 0; this.ramp < RAMP && i < there; i++) {
      const g = ++this.ramp / RAMP;
      out[i * 2] *= g;
      out[i * 2 + 1] *= g;
    }
    if (there < frames) {
      // Ran out: fade what there is, and start again once enough is waiting.
      const n = Math.min(RAMP, there);
      for (let i = 0; i < n; i++) {
        out[(there - 1 - i) * 2] *= i / n;
        out[(there - 1 - i) * 2 + 1] *= i / n;
      }
      out.fill(0, there * 2, frames * 2);
      this.playing = false;
      this.ranOutAt = performance.now();
      this.cushionMs = Math.min(MOST_MS, this.cushionMs + STEP_MS * 2);
      return there > 0;
    }
    this.lowest = Math.min(this.lowest, this.waitingMs);
    this.sinceCheck += frames;
    if (this.sinceCheck >= OUT_RATE) this.adjust();
    return true;
  }

  /** Once a second: was too much waiting at the quietest moment, or too little? */
  private adjust(): void {
    const over = this.lowest - this.wantMs;
    if (over > SKIP_MS) {
      this.skip();
      this.ramp = 0;
    }
    this.cushionMs /= 2;
    this.bend = Math.max(-MAX_BEND, Math.min(MAX_BEND, over * 0.0004));
    this.lowest = Infinity;
    this.sinceCheck = 0;
  }

  /** Reads on from the newest sound, with just what is wanted waiting. */
  private skip(): void {
    const keep = Math.ceil((this.startMs / 1000) * this.rate) + this.filter.half;
    this.at = Math.max(this.at, this.written - keep);
  }

  private resample(out: Float32Array, frames: number, step: number): void {
    const { left, right, size } = this;
    const { half, table } = this.filter;
    const mask = size - 1;
    const taps = half * 2;
    let at = this.at;
    for (let i = 0; i < frames; i++) {
      const base = Math.floor(at);
      const phase = (at - base) * PHASES;
      const p = Math.floor(phase);
      const b = phase - p;
      const a = 1 - b;
      let l = 0, r = 0;
      let k = p * taps;
      let o = base - half + 1 + size; // (+ size: never negative)
      for (let t = 0; t < taps; t++, k++, o++) {
        const c = table[k] * a + table[k + taps] * b;
        l += left[o & mask] * c;
        r += right[o & mask] * c;
      }
      out[i * 2] = l;
      out[i * 2 + 1] = r;
      at += step;
    }
    this.at = at;
  }
}
