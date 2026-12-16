/** Below this peak (about -50 dBFS) a view is not scaled up, so an idle input's hiss stays invisible. */
export const QUIET = 0.003;

/**
 * Scales quiet audio up so a view always has some life: follows the peak quickly up and slowly down.
 * Near silence it eases back to x1 instead of magnifying noise.
 */
export class AutoGain {
  private env = 0.1;
  gain = 1;
  constructor(private readonly max: number, private readonly fill: number, private readonly release = 0.8) {}

  update(peak: number, dt: number): void {
    // When the sound stops, let go quickly, so the gain is not still high when only hiss is left.
    const release = peak < QUIET ? 6 : this.release;
    this.env = peak > this.env ? peak : this.env + (peak - this.env) * Math.min(1, dt * release);
    // Full auto-gain from 4x the quiet level up; less of it just above, none below.
    const ramp = Math.max(0, Math.min(1, (this.env - QUIET) / (3 * QUIET)));
    const target = Math.max(1, Math.min(this.max, 1 + (this.fill / Math.max(this.env, 1e-6) - 1) * ramp));
    this.gain += (target - this.gain) * Math.min(1, dt * (target < this.gain ? 14 : 4));
  }
}

export const peakOf = (a: Float32Array) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const v = a[i] < 0 ? -a[i] : a[i];
    if (v > m) m = v;
  }
  return m;
};

/** Trail persistence per frame for trails 0 (off), 1 (short), 2 (long). */
export const KEEP = [0, 0.55, 0.84];
