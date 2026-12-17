/**
 * Audio analysis for the meters, fed with 48 kHz interleaved stereo s16 PCM.
 * Produces one AnalysisFrame every 1600 samples (~30 per second).
 */

import { ChromaReader, type ChromaFrame, type ChromaResponse } from './chroma';
import { TempoTracker, type TempoFrame, type TempoRange } from './tempo';

export const SAMPLE_RATE = 48000;
export const BANDS = 128;
export const BAND_MIN_HZ = 20;
export const BAND_MAX_HZ = 20000;

export interface AnalysisFrame {
  /** Sample peak per channel in this frame, dBFS. */
  peak: [number, number];
  /** RMS per channel over the last 300 ms, dBFS. */
  rms: [number, number];
  /** EBU R128 / BS.1770 loudness in LUFS (-Infinity when silent). */
  momentary: number;
  shortTerm: number;
  integrated: number;
  /** L/R correlation over this frame: +1 mono, 0 unrelated, -1 out of phase. */
  correlation: number;
  /** BANDS log-spaced bands from 20 Hz to 20 kHz, dBFS. */
  spectrum: Float32Array;
  /**
   * Spectrogram columns since the last frame, per spectrogram that asked for them (see
   * setSpectrograms), oldest first: 1, 2 or 4 per frame for 30, 60 or 120 columns a second.
   */
  spectrograms: Record<string, Float32Array[]>;
  /** Recent samples as interleaved L,R pairs in -1..1, for the goniometer. */
  scope: Float32Array;
  /** Every sample of this frame as interleaved L,R pairs in -1..1 (for the waveform view). */
  wave: Float32Array;
  /** Tempo and beats, while something asks for them (see setTempo). */
  tempo?: TempoFrame;
  /** The notes and the key, while something asks for them (see setChroma). */
  chroma?: ChromaFrame;
}

const FRAME = 1600; // 33.3 ms
const FFT_SIZE = 4096;
/** History of mono samples for the FFTs: long enough for the biggest allowed. */
const RING = 16384;
export const FFT_SIZES = [2048, 4096, 8192, 16384] as const;

/** What one spectrogram needs: FFT length, number of log bands, and columns per second. */
export interface SpectrogramSpec {
  fft: number;
  bands: number;
  /** 30, 60 or 120 (one, two or four columns per 33 ms frame). */
  rate: number;
}
/** The notes are read from a long FFT (3 Hz a bin), on every third frame: ten times a second. */
const CHROMA_FFT = 16384;
const CHROMA_EVERY = 3;
const SCOPE_PAIRS = 512;
const RMS_FRAMES = 9; // 9 x 33.3 ms = 300 ms
const SUB_BLOCK = 4800; // 100 ms, the BS.1770 gating step

const toDb = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const lufs = (meanSquare: number) => (meanSquare > 0 ? -0.691 + 10 * Math.log10(meanSquare) : -Infinity);

/** One biquad section, Direct Form I, per channel state. */
class Biquad {
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  constructor(private b0: number, private b1: number, private b2: number, private a1: number, private a2: number) {}
  run(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/** BS.1770 K-weighting at 48 kHz: high-shelf pre-filter followed by the RLB high-pass. */
const kWeighting = () => [
  new Biquad(1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585),
  new Biquad(1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621),
];

export class Analyzer {
  private spectrumOn = true;
  private sgSpecs = new Map<string, { setup: SpectrumSetup; every: number; columns: Float32Array[] }>();
  private setups = new Map<string, SpectrumSetup>();
  private readonly silentSpectrum = new Float32Array(BANDS).fill(-Infinity);

  // current frame accumulators
  private n = 0;
  private peakL = 0; private peakR = 0;
  private sqL = 0; private sqR = 0; private sumLR = 0;

  private rmsHistory: [number, number][] = [];

  // loudness
  private kL = kWeighting();
  private kR = kWeighting();
  private subN = 0;
  private subSum = 0;
  private subBlocks: number[] = []; // mean-square per 100 ms, last 30 (3 s)
  private gatedBlocks: number[] = []; // 400 ms block energies above the -70 LUFS absolute gate

  // spectrum / scope history
  private mono = new Float32Array(RING);
  private monoPos = 0;
  private scope = new Float32Array(SCOPE_PAIRS * 2);
  private scopePos = 0;
  private wave = new Float32Array(FRAME * 2);

  private tempo?: TempoTracker;
  private chroma?: ChromaReader;
  private chromaIn = 0;

  private readonly normal = spectrumSetup(FFT_SIZE, BANDS);

  constructor(private readonly onFrame: (f: AnalysisFrame) => void) {}

  /** Clears the integrated loudness measurement. */
  resetLoudness(): void {
    this.gatedBlocks = [];
  }

  /** Skips the FFT when nothing shows the spectrum (saves CPU). */
  setSpectrumEnabled(on: boolean): void {
    this.spectrumOn = on;
  }

  /** Follows the tempo and the beats, within this range; undefined stops it (no CPU spent). */
  setTempo(range: TempoRange | undefined): void {
    if (!range) return void (this.tempo = undefined);
    this.tempo ??= new TempoTracker(SAMPLE_RATE, new FFT(1024));
    this.tempo.setRange(range);
  }

  /** Reads the notes in the sound, lingering this long; undefined stops it (no CPU spent). */
  setChroma(response: ChromaResponse | undefined): void {
    if (!response) return void (this.chroma = undefined);
    this.chroma ??= new ChromaReader();
    this.chroma.setResponse(response);
  }

  /**
   * The spectrograms to compute columns for, by name; leave one out to stop it (no CPU spent).
   * FFT setups are cached by size and band count, so changing settings back and forth is cheap.
   */
  setSpectrograms(specs: Record<string, SpectrogramSpec | undefined>): void {
    this.sgSpecs.clear();
    for (const [name, spec] of Object.entries(specs)) {
      if (!spec) continue;
      const fft = FFT_SIZES.includes(spec.fft as any) ? spec.fft : 4096;
      const key = `${fft}/${spec.bands}`;
      let setup = this.setups.get(key);
      if (!setup) this.setups.set(key, (setup = spectrumSetup(fft, spec.bands)));
      const perFrame = spec.rate >= 120 ? 4 : spec.rate >= 60 ? 2 : 1;
      this.sgSpecs.set(name, { setup, every: FRAME / perFrame, columns: [] });
    }
  }

  /** Feeds whole stereo s16 frames (as produced by Capture: 4-byte multiples, 2-byte aligned). */
  push(chunk: Buffer): void {
    const s = new Int16Array(chunk.buffer, chunk.byteOffset, chunk.length >> 1);
    for (let i = 0; i + 1 < s.length; i += 2) this.sample(s[i] / 32768, s[i + 1] / 32768);
  }

  private sample(l: number, r: number): void {
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > this.peakL) this.peakL = al;
    if (ar > this.peakR) this.peakR = ar;
    this.sqL += l * l;
    this.sqR += r * r;
    this.sumLR += l * r;

    // Loudness: K-weighted energy, summed over channels (L and R both weight 1).
    let kl = l, kr = r;
    for (const f of this.kL) kl = f.run(kl);
    for (const f of this.kR) kr = f.run(kr);
    this.subSum += kl * kl + kr * kr;
    if (++this.subN === SUB_BLOCK) this.endSubBlock();

    this.mono[this.monoPos] = (l + r) / 2;
    this.monoPos = (this.monoPos + 1) % RING;
    this.tempo?.push((l + r) / 2);
    this.scope[this.scopePos * 2] = l;
    this.scope[this.scopePos * 2 + 1] = r;
    this.scopePos = (this.scopePos + 1) % SCOPE_PAIRS;

    this.wave[this.n * 2] = l;
    this.wave[this.n * 2 + 1] = r;
    ++this.n;
    for (const sg of this.sgSpecs.values()) if (this.n % sg.every === 0) sg.columns.push(this.spectrum(sg.setup));
    if (this.n === FRAME) this.endFrame();
  }

  private endSubBlock(): void {
    this.subBlocks.push(this.subSum / SUB_BLOCK);
    if (this.subBlocks.length > 30) this.subBlocks.shift();
    this.subSum = 0;
    this.subN = 0;
    // A 400 ms gating block ends every 100 ms (75% overlap).
    if (this.subBlocks.length >= 4) {
      const block = mean(this.subBlocks.slice(-4));
      if (lufs(block) > -70) this.gatedBlocks.push(block);
    }
  }

  private integrated(): number {
    if (!this.gatedBlocks.length) return -Infinity;
    const relativeGate = lufs(mean(this.gatedBlocks)) - 10;
    const kept = this.gatedBlocks.filter((b) => lufs(b) > relativeGate);
    return kept.length ? lufs(mean(kept)) : -Infinity;
  }

  private endFrame(): void {
    this.rmsHistory.push([this.sqL / FRAME, this.sqR / FRAME]);
    if (this.rmsHistory.length > RMS_FRAMES) this.rmsHistory.shift();
    const msL = mean(this.rmsHistory.map((x) => x[0]));
    const msR = mean(this.rmsHistory.map((x) => x[1]));

    const denom = Math.sqrt(this.sqL * this.sqR);
    if (this.chroma && ++this.chromaIn >= CHROMA_EVERY) this.readNotes(this.chroma);
    const sb = this.subBlocks;

    this.onFrame({
      peak: [toDb(this.peakL), toDb(this.peakR)],
      rms: [toDb(Math.sqrt(msL)), toDb(Math.sqrt(msR))],
      momentary: sb.length >= 4 ? lufs(mean(sb.slice(-4))) : -Infinity,
      shortTerm: sb.length >= 30 ? lufs(mean(sb)) : -Infinity,
      integrated: this.integrated(),
      correlation: denom > 1e-12 ? this.sumLR / denom : 0,
      spectrum: this.spectrumOn ? this.spectrum(this.normal) : this.silentSpectrum,
      spectrograms: this.takeColumns(),
      scope: this.orderedScope(),
      wave: this.wave,
      tempo: this.tempo?.read(),
      chroma: this.chroma?.read(),
    });
    this.wave = new Float32Array(FRAME * 2);

    this.n = 0;
    this.peakL = this.peakR = this.sqL = this.sqR = this.sumLR = 0;
  }

  private readNotes(reader: ChromaReader): void {
    this.chromaIn = 0;
    const key = `${CHROMA_FFT}/${BANDS}`;
    let setup = this.setups.get(key);
    if (!setup) this.setups.set(key, (setup = spectrumSetup(CHROMA_FFT, BANDS)));
    const { fft } = setup;
    this.transform(setup);
    const mag = new Float32Array(1024); // up to 3 kHz
    for (let i = 0; i < mag.length; i++) mag[i] = (Math.hypot(fft.re[i], fft.im[i]) * 4) / CHROMA_FFT;
    reader.push(mag, SAMPLE_RATE / CHROMA_FFT);
  }

  private takeColumns(): Record<string, Float32Array[]> {
    const out: Record<string, Float32Array[]> = {};
    for (const [name, sg] of this.sgSpecs) {
      out[name] = sg.columns;
      sg.columns = [];
    }
    return out;
  }

  /** Runs the FFT over the newest `size` samples. */
  private transform({ size, fft, window }: SpectrumSetup): void {
    const start = this.monoPos - size + RING; // the oldest of them
    for (let i = 0; i < size; i++) {
      fft.re[i] = this.mono[(start + i) % RING] * window[i];
      fft.im[i] = 0;
    }
    fft.run();
  }

  /** Log-band spectrum of the newest `size` samples. */
  private spectrum(sp: SpectrumSetup): Float32Array {
    const { size, fft, edges, bands } = sp;
    const { re, im } = fft;
    this.transform(sp);
    // Bin magnitude normalised so a full-scale sine reads about 0 dBFS (Hann window gain is 0.5).
    const scale = 4 / size;
    const hzPerBin = SAMPLE_RATE / size;
    const out = new Float32Array(bands);
    for (let b = 0; b < bands; b++) {
      const lo = edges[b] / hzPerBin;
      const hi = edges[b + 1] / hzPerBin;
      let max = 0;
      if (Math.floor(hi) <= Math.ceil(lo)) {
        // Band narrower than one bin (low end): interpolate at the band centre.
        const c = (lo + hi) / 2;
        const i = Math.floor(c);
        const t = c - i;
        max = (1 - t) * Math.hypot(re[i], im[i]) + t * Math.hypot(re[i + 1], im[i + 1]);
      } else {
        for (let i = Math.ceil(lo); i < hi; i++) max = Math.max(max, Math.hypot(re[i], im[i]));
      }
      out[b] = toDb(max * scale);
    }
    return out;
  }

  private orderedScope(): Float32Array {
    const out = new Float32Array(SCOPE_PAIRS * 2);
    const head = this.scopePos * 2;
    out.set(this.scope.subarray(head), 0);
    out.set(this.scope.subarray(0, head), this.scope.length - head);
    return out;
  }
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

type SpectrumSetup = { size: number; bands: number; fft: FFT; window: Float32Array; edges: Float64Array };

/** FFT, Hann window and log band edges (20 Hz to 20 kHz) for one spectrum resolution. */
function spectrumSetup(size: number, bands: number): SpectrumSetup {
  return {
    size,
    bands,
    fft: new FFT(size),
    window: Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)),
    edges: Float64Array.from({ length: bands + 1 }, (_, i) => BAND_MIN_HZ * Math.pow(BAND_MAX_HZ / BAND_MIN_HZ, i / bands)),
  };
}

/** In-place iterative radix-2 complex FFT. */
class FFT {
  readonly re: Float64Array;
  readonly im: Float64Array;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(private readonly size: number) {
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    const bits = Math.log2(size);
    this.rev = Uint32Array.from({ length: size }, (_, i) => {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      return r;
    });
    this.cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / size));
    this.sin = Float64Array.from({ length: size / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / size));
  }

  run(): void {
    const { re, im, rev, size } = this;
    for (let i = 0; i < size; i++) {
      const j = rev[i];
      if (j > i) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let len = 2; len <= size; len <<= 1) {
      const half = len >> 1;
      const step = size / len;
      for (let start = 0; start < size; start += len) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step];
          const wi = this.sin[k * step];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
}
