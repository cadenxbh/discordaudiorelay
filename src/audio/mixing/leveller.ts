/** How hard the leveller works: most it will turn up / down (dB), and how fast (dB per second). */
export type LevellerStrength = 'gentle' | 'normal' | 'strong';

const STRENGTH: Record<LevellerStrength, { boost: number; cut: number; up: number; down: number }> = {
  gentle: { boost: 6, cut: 6, up: 1, down: 2 },
  normal: { boost: 10, cut: 10, up: 1.5, down: 4 },
  strong: { boost: 15, cut: 15, up: 3, down: 8 },
};

/** Loudness is measured over about this long (sliding, exponential). */
const WINDOW_MS = 400;
/** Below this loudness the input counts as quiet: the gain holds instead of boosting noise. */
const GATE_LUFS = -50;
/** Gain is recomputed this often, and glides per sample in between. */
const BLOCK = 480; // 10 ms at 48 kHz

/** Biquad coefficients (normalized: a0 = 1). */
type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number];

/** The two K-weighting stages of ITU-R BS.1770 at 48 kHz: a high shelf, then a high-pass. */
const SHELF: Biquad = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
const HIGHPASS: Biquad = [1, -2, 1, -1.99004745483398, 0.99007225036621];

/**
 * Loudness leveller (slow automatic gain) for interleaved stereo samples in int16 scale.
 * Measures K-weighted loudness like LUFS meters do and moves the gain toward a target slowly, so
 * quiet songs come up and loud ones go down without pumping within a song. Holds through quiet
 * passages (no boosting silence or noise). Adds no delay; the limiter after it catches any peaks
 * a boost pushes over.
 */
export class Leveller {
  enabled = false;
  private target = -16;
  private strength = STRENGTH.normal;
  // K-weighting filter state, per channel: [x1, x2, y1, y2] for each stage
  private sl = new Float64Array(4);
  private sr = new Float64Array(4);
  private hl = new Float64Array(4);
  private hr = new Float64Array(4);
  private meanSquare = 0;
  private readonly integrate = 1 - Math.exp(-1 / ((WINDOW_MS / 1000) * 48000));
  /** Gain now and the gain it is gliding to, dB. */
  private gainDb = 0;
  private from = 1;
  private to = 1;
  private n = 0;

  configure(enabled: boolean, targetLufs: number, strength: LevellerStrength): void {
    if (enabled && !this.enabled) this.reset();
    this.enabled = enabled;
    this.target = targetLufs;
    this.strength = STRENGTH[strength] ?? STRENGTH.normal;
  }

  /** The gain applied now, dB (0 while off). */
  get currentDb(): number {
    return this.enabled ? this.gainDb : 0;
  }

  private reset(): void {
    this.sl.fill(0);
    this.sr.fill(0);
    this.hl.fill(0);
    this.hr.fill(0);
    this.meanSquare = 0;
    this.gainDb = 0;
    this.from = this.to = 1;
    this.n = 0;
  }

  /** Measures one stereo sample and returns the gain (linear) to apply to it. */
  gain(l: number, r: number): number {
    const kl = stage(HIGHPASS, this.hl, stage(SHELF, this.sl, l / 32768));
    const kr = stage(HIGHPASS, this.hr, stage(SHELF, this.sr, r / 32768));
    this.meanSquare += (kl * kl + kr * kr - this.meanSquare) * this.integrate;
    const t = this.n / BLOCK;
    const g = this.from + (this.to - this.from) * t;
    if (++this.n >= BLOCK) {
      this.n = 0;
      this.from = this.to;
      this.step();
    }
    return g;
  }

  /** Every 10 ms: moves the gain toward what reaches the target, within the strength's limits. */
  private step(): void {
    const lufs = -0.691 + 10 * Math.log10(this.meanSquare + 1e-12);
    if (lufs > GATE_LUFS) {
      const s = this.strength;
      const want = Math.max(-s.cut, Math.min(s.boost, this.target - lufs));
      const dt = BLOCK / 48000;
      const d = want - this.gainDb;
      this.gainDb += d > 0 ? Math.min(d, s.up * dt) : Math.max(d, -s.down * dt);
    }
    this.to = 10 ** (this.gainDb / 20);
  }
}

/** One biquad step (direct form I); state is [x1, x2, y1, y2]. */
function stage(c: Biquad, z: Float64Array, x: number): number {
  const y = c[0] * x + c[1] * z[0] + c[2] * z[1] - c[3] * z[2] - c[4] * z[3];
  z[1] = z[0];
  z[0] = x;
  z[3] = z[2];
  z[2] = y;
  return y;
}
