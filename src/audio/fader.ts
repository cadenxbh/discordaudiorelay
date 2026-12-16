import { Limiter } from './limiter';
import { Leveller } from './leveller';

/** Per-sample smoothing for level changes: about a 20 ms time constant at 48 kHz. */
const LEVEL_SMOOTHING = 1 - Math.exp(-1 / (0.02 * 48000));

/**
 * Gain stage for interleaved stereo s16 samples: the user's gain (level, smoothed so dragging the
 * slider does not click) times the mute fade (raised-cosine ramp), then the optional limiter.
 * Processes samples in place and clips at full scale (Int16Array would otherwise wrap boosted samples around).
 */
export class Fader {
  /** Peak limiter after the gain (off by default), so boosted audio is held under a ceiling instead of clipping. */
  readonly limiter = new Limiter();
  /** Loudness leveller before the limiter (off by default): evens out loud and quiet songs. */
  readonly leveller = new Leveller();
  private level = 1;
  private levelTarget = 1;
  private gain = 1;
  private from = 1;
  private to = 1;
  private pos = 0;
  private length = 0; // ramp length in frames; 0 = not ramping

  /** Called once a fade to 0 has fully finished. */
  onSilent: () => void = () => {};

  get target(): number {
    return this.to;
  }

  /** Sets the user gain, linear (1 = unity). Changes glide over about 20 ms. */
  setLevel(linear: number): void {
    this.levelTarget = linear;
  }

  /** Fades to `target` (0..1) over `ms` milliseconds; 0 ms jumps immediately. */
  fadeTo(target: number, ms: number): void {
    this.from = this.gain;
    this.to = target;
    this.pos = 0;
    this.length = Math.round((ms / 1000) * 48000);
    if (this.length === 0) this.finish();
  }

  process(s: Int16Array): void {
    const steady = this.length === 0 && this.level === this.levelTarget;
    const lim = this.limiter;
    const lev = this.leveller;
    if (steady && !lim.enabled && !lev.enabled) {
      if (this.gain === 0) return void s.fill(0);
      if (this.gain === 1 && this.level === 1) return; // unity: nothing to do
    }
    for (let i = 0; i < s.length; i += 2) {
      if (this.length) {
        const t = Math.min(1, ++this.pos / this.length);
        this.gain = this.from + (this.to - this.from) * (0.5 - 0.5 * Math.cos(Math.PI * t));
        if (this.pos >= this.length) this.finish();
      }
      if (this.level !== this.levelTarget) {
        this.level += (this.levelTarget - this.level) * LEVEL_SMOOTHING;
        if (Math.abs(this.levelTarget - this.level) < 1e-5) this.level = this.levelTarget;
      }
      // The leveller measures before the mute fade, so fading out does not make it turn up.
      const g = this.gain * this.level * (lev.enabled ? lev.gain(s[i] * this.level, s[i + 1] * this.level) : 1);
      if (lim.enabled) {
        lim.run(s[i] * g, s[i + 1] * g);
        s[i] = clip(lim.l);
        s[i + 1] = clip(lim.r);
      } else {
        s[i] = clip(s[i] * g);
        s[i + 1] = clip(s[i + 1] * g);
      }
    }
  }

  private finish(): void {
    this.gain = this.to;
    this.length = 0;
    if (this.to === 0) this.onSilent();
  }
}

function clip(v: number): number {
  return v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v);
}
