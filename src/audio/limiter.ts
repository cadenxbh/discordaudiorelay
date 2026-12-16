/** Look-ahead: the limiter sees peaks this many samples early (2 ms), so it can turn down smoothly. */
const LOOKAHEAD = 96;

/**
 * Stereo-linked look-ahead peak limiter on samples in int16 scale (floats, before clipping).
 * The gain falls toward what the loudest sample in the look-ahead needs over about a quarter of
 * the look-ahead, and recovers over the release time; a final clamp at the ceiling catches the
 * little that gets past, so the output never exceeds it. Adds 2 ms of delay while on.
 */
export class Limiter {
  enabled = false;
  /** Output of the last run(). */
  l = 0;
  r = 0;
  private ceiling = 32767 * 10 ** (-1 / 20);
  private ceilingDb = -1;
  private release = coef(100);
  private readonly attack = 1 - Math.exp(-4 / LOOKAHEAD);
  private dl = new Float32Array(LOOKAHEAD);
  private dr = new Float32Array(LOOKAHEAD);
  private pos = 0;
  private env = 1;
  private lowest = 1; // lowest gain since takeReduction()

  configure(enabled: boolean, ceilingDb: number, releaseMs: number): void {
    if (enabled && !this.enabled) {
      this.dl.fill(0);
      this.dr.fill(0);
      this.env = 1;
    }
    this.enabled = enabled;
    this.ceilingDb = ceilingDb;
    this.ceiling = 32767 * 10 ** (ceilingDb / 20);
    this.release = coef(releaseMs);
  }

  get ceilingDbfs(): number {
    return this.ceilingDb;
  }

  run(l: number, r: number): void {
    const peak = Math.max(Math.abs(l), Math.abs(r));
    const need = peak > this.ceiling ? this.ceiling / peak : 1;
    this.env += (need - this.env) * (need < this.env ? this.attack : this.release);
    if (this.env < this.lowest) this.lowest = this.env;
    const outL = this.dl[this.pos] * this.env;
    const outR = this.dr[this.pos] * this.env;
    this.dl[this.pos] = l;
    this.dr[this.pos] = r;
    this.pos = (this.pos + 1) % LOOKAHEAD;
    const c = this.ceiling;
    this.l = outL > c ? c : outL < -c ? -c : outL;
    this.r = outR > c ? c : outR < -c ? -c : outR;
  }

  /** Most gain reduction since the last call, dB (0 or negative). */
  takeReduction(): number {
    const db = 20 * Math.log10(this.lowest);
    this.lowest = this.env;
    return this.enabled ? Math.min(0, db) : 0;
  }
}

/** One-pole coefficient for a time constant in ms at 48 kHz. */
function coef(ms: number): number {
  return 1 - Math.exp(-1 / ((ms / 1000) * 48000));
}
