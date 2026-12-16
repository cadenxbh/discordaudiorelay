/**
 * Tempo and beats of the music, from the sound alone. Every 10 ms the spectrum's rise (notes and
 * drums starting) becomes one point of an onset curve; twice a second the curve is compared with
 * itself shifted in time, and the shift that fits best is the beat length. A running clock at that
 * tempo, nudged to where the onsets are, then gives every beat on time.
 */

export interface TempoFrame {
  /** Beats per minute; 0 while there is no clear tempo. */
  bpm: number;
  /** How clear the beat is, 0..1. */
  confidence: number;
  /** Beats counted so far: a beat fell in this frame when it went up. */
  beats: number;
  /** Where in the current beat this frame ends, 0..1. */
  phase: number;
}

/** Lowest and highest tempo to report. Music can be counted at half or double speed; this picks. */
export interface TempoRange {
  min: number;
  max: number;
}

const RATE = 100; // onset points a second
const SIZE = 1024; // samples per spectrum
const SECONDS = 8; // of onsets looked at
const N = RATE * SECONDS;
const EVERY = RATE / 2;
/** Onset bands, Hz: drums sit at both ends. */
const EDGES = [30, 60, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000];
/** The analysis window's middle and the curve's smoothing put an onset this many points late. */
const DELAY = 1;
/** Clear enough to show, and (lower, so it does not flicker) to keep showing. */
const FOUND = 0.25;
const LOST = 0.12;

type Fft = { re: Float64Array; im: Float64Array; run(): void };

export class TempoTracker {
  private readonly hop: number;
  private readonly ring = new Float32Array(SIZE);
  private pos = 0;
  private n = 0;
  private readonly window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  private readonly edges: number[];
  private last = new Float32Array(EDGES.length - 1);
  /** The onset curve, oldest first (a ring), and how much of it is filled. */
  private readonly curve = new Float32Array(N);
  private at = 0;
  private filled = 0;
  private since = 0;

  private range: TempoRange = { min: 70, max: 180 };
  private bpm = 0;
  private confidence = 0;
  private phase = 0;
  private beats = 0;
  /** A different tempo that keeps coming up, and how often it has. */
  private rival = 0;
  private rivalSeen = 0;
  private misses = 0;

  constructor(sampleRate: number, private readonly fft: Fft) {
    this.hop = Math.round(sampleRate / RATE);
    this.edges = EDGES.map((hz) => Math.max(1, Math.round((hz * SIZE) / sampleRate)));
  }

  setRange(r: TempoRange): void {
    if (r.min === this.range.min && r.max === this.range.max) return;
    this.range = { ...r };
    this.forget();
  }


  private forget(): void {
    this.bpm = this.confidence = this.phase = this.rival = this.rivalSeen = this.misses = 0;
  }

  /** One mono sample. */
  push(x: number): void {
    this.ring[this.pos] = x;
    this.pos = (this.pos + 1) % SIZE;
    if (++this.n === this.hop) {
      this.n = 0;
      this.step();
    }
  }

  read(): TempoFrame {
    return { bpm: this.bpm, confidence: this.confidence, beats: this.beats, phase: this.phase };
  }

  private step(): void {
    const { re, im } = this.fft;
    for (let i = 0; i < SIZE; i++) {
      re[i] = this.ring[(this.pos + i) % SIZE] * this.window[i];
      im[i] = 0;
    }
    this.fft.run();
    let onset = 0;
    for (let b = 0; b < this.last.length; b++) {
      let sum = 0;
      const to = Math.max(this.edges[b] + 1, this.edges[b + 1]);
      for (let i = this.edges[b]; i < to; i++) sum += re[i] * re[i] + im[i] * im[i];
      // Log scale, so a hit counts the same in quiet and loud music; noise near silence does not.
      const level = Math.log10(1 + sum * 10);
      const rise = level - this.last[b];
      if (rise > 0) onset += rise * (b < 3 ? 2 : 1);
      this.last[b] = level;
    }
    this.curve[this.at] = onset;
    this.at = (this.at + 1) % N;
    if (this.filled < N) this.filled++;

    if (this.bpm) {
      this.phase += this.bpm / 60 / RATE;
      if (this.phase >= 1) {
        this.phase -= 1;
        this.beats++;
      }
    }
    if (++this.since >= EVERY) {
      this.since = 0;
      if (this.filled >= RATE * 3) this.estimate();
    }
  }

  private estimate(): void {
    const len = this.filled;
    const c = new Float32Array(len);
    for (let i = 0; i < len; i++) c[i] = this.curve[(this.at - len + i + N) % N];
    // Take away the local average (a quarter second either side), smooth a little.
    const flat = new Float32Array(len);
    const half = RATE / 4;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < half && i < len; i++, count++) sum += c[i];
    for (let i = 0; i < len; i++) {
      if (i + half < len) { sum += c[i + half]; count++; }
      if (i - half - 1 >= 0) { sum -= c[i - half - 1]; count--; }
      flat[i] = Math.max(0, c[i] - sum / count);
    }
    const x = new Float32Array(len);
    let mean = 0;
    for (let i = 0; i < len; i++) mean += x[i] = ((flat[i - 1] ?? 0) + 2 * flat[i] + (flat[i + 1] ?? 0)) / 4;
    mean /= len;
    let power = 0;
    for (let i = 0; i < len; i++) power += (x[i] -= mean) * x[i];
    if (power / len < 1e-4) return this.miss();

    const maxLag = Math.min(len - RATE, Math.ceil((4 * 60 * RATE) / this.range.min) + 2);
    const ac = new Float32Array(maxLag + 1);
    for (let lag = 10; lag <= maxLag; lag++) {
      let s = 0;
      for (let i = lag; i < len; i++) s += x[i] * x[i - lag];
      ac[lag] = (s / (len - lag)) * (len / power);
    }
    const value = (lag: number): number => {
      const i = Math.floor(lag);
      return i + 1 > maxLag ? 0 : ac[i] + (ac[i + 1] - ac[i]) * (lag - i);
    };
    // Each tempo in range: how well one, two and four beats line up, leaning to about 120.
    let best = 0;
    let bestScore = -Infinity;
    for (let bpm = this.range.min; bpm <= this.range.max; bpm += 0.25) {
      const lag = (60 * RATE) / bpm;
      const lean = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
      // Close to the tempo already found counts extra, so it does not hop between half and double.
      const stay = this.bpm && Math.abs(bpm / this.bpm - 1) < 0.03 ? 1.15 : 1;
      const fit = value(lag) + 0.8 * value(lag * 2) + 0.6 * value(lag * 4) + 0.3 * value(lag * 3);
      const score = fit * (fit > 0 ? lean * stay : 1);
      if (score > bestScore) { bestScore = score; best = bpm; }
    }
    const lag = (60 * RATE) / best;
    const clear = Math.max(0, Math.min(1, (value(lag) + value(lag * 2)) / 1.2));
    if (clear < (this.bpm ? LOST : FOUND)) return this.miss();
    this.misses = 0;

    // The same peak several beats further on gives the beat length much more finely.
    let period = lag;
    for (const k of [2, 4]) {
      const mid = Math.round(period * k);
      if (mid + 4 > maxLag) break;
      let p = mid;
      for (let i = mid - 3; i <= mid + 3; i++) if (ac[i] > ac[p]) p = i;
      const [a, b, d] = [ac[p - 1], ac[p], ac[p + 1]];
      const bend = a - 2 * b + d;
      if (b > 0.05 && bend < 0) period = (p + Math.max(-0.5, Math.min(0.5, (0.5 * (a - d)) / bend))) / k;
    }
    const found = (60 * RATE) / period;
    this.confidence = this.bpm ? this.confidence + (clear - this.confidence) * 0.4 : clear;

    let jump = !this.bpm;
    if (this.bpm && Math.abs(found / this.bpm - 1) > 0.04) {
      // A different tempo: believed once it has come up for two seconds.
      this.rivalSeen = this.rival && Math.abs(found / this.rival - 1) < 0.04 ? this.rivalSeen + 1 : 1;
      this.rival = found;
      if (this.rivalSeen < 4) return;
      jump = true;
    }
    this.rivalSeen = 0;
    this.rival = 0;
    this.bpm = jump ? found : this.bpm + (found - this.bpm) * 0.3;
    this.align(x, jump);
  }

  /** Moves the clock to where the onsets of the last seconds say the beat is. */
  private align(x: Float32Array, jump: boolean): void {
    const period = (60 * RATE) / this.bpm;
    const len = x.length;
    let best = 0;
    let bestSum = -Infinity;
    for (let back = 0; back < period; back += 0.5) {
      let s = 0;
      let w = 1;
      for (let i = len - 1 - back; i >= 1; i -= period, w *= 0.9) {
        const j = Math.floor(i);
        s += w * (x[j] + ((x[j + 1] ?? 0) - x[j]) * (i - j));
      }
      if (s > bestSum) { bestSum = s; best = back; }
    }
    // The last beat was `best` points ago, seen DELAY points late.
    const phase = ((best + DELAY) / period) % 1;
    if (jump) {
      this.phase = phase;
      return;
    }
    let off = phase - this.phase;
    off -= Math.round(off);
    // Small steps keep it steady; far off (a break, an edit) it goes over quickly.
    this.phase += off * (Math.abs(off) > 0.2 ? 0.6 : 0.25);
    if (this.phase < 0) this.phase = 0; // never counts a beat twice
    if (this.phase >= 1) {
      this.phase -= 1;
      this.beats++;
    }
  }

  /** No clear beat this time: the tempo is kept through short breaks. */
  private miss(): void {
    this.confidence *= 0.75;
    if (++this.misses >= 8) this.forget();
  }
}
