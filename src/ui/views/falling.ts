/** The lowest level a meter shows, dB. */
export const FLOOR = -60;

/** Two levels (left and right) that jump up and fall slowly, each with a peak that is held for a while. */
export class FallingLevels {
  readonly level = [FLOOR, FLOOR];
  readonly hold = [FLOOR, FLOOR];
  private age = [0, 0];
  private still = true;

  /** Takes in linear peaks (none: silence). False when nothing changed: it was silent and still is. */
  push(peaks: readonly [number, number] | undefined, dt: number): boolean {
    const was = this.still;
    this.still = true;
    for (const ch of [0, 1]) {
      const db = Math.max(FLOOR, 20 * Math.log10(peaks?.[ch] || 1e-9));
      this.level[ch] = Math.max(db, this.level[ch] - 30 * dt, FLOOR);
      if (db >= this.hold[ch]) [this.hold[ch], this.age[ch]] = [db, 0];
      else if ((this.age[ch] += dt) > 1.5) this.hold[ch] = Math.max(FLOOR, this.hold[ch] - 20 * dt);
      if (this.level[ch] > FLOOR || this.hold[ch] > FLOOR) this.still = false;
    }
    return !was || !this.still;
  }
}
