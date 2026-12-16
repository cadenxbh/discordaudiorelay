/**
 * Picks the next effect for auto-switching. An effect does not come back until every other one in
 * the list has been shown, on either layer, and never goes on both layers at once.
 */
export class EffectPicker {
  /** When each effect was last put on (a counter, not a time). */
  private shownAt = new Map<string, number>();
  /** Effects shown since the list last ran out. */
  private played = new Set<string>();
  private count = 0;

  constructor(private readonly random: () => number = Math.random) {}

  /** Notes that an effect was put on, by auto-switching or by hand. */
  shown(name: string): void {
    this.shownAt.set(name, ++this.count);
    this.played.add(name);
  }

  /**
   * `list`: the effects to choose from, in order. `current`: what the layer shows now. `other`: what
   * the other layer shows. Returns `current` when there is nothing else to show.
   */
  next(list: string[], current: string, other: string | undefined, shuffle: boolean): string {
    const onScreen = [current, other].filter((n) => n !== undefined);
    const free = list.filter((n) => !onScreen.includes(n));
    if (!free.length) return current;
    for (const n of onScreen) this.played.add(n);
    let open = free.filter((n) => !this.played.has(n));
    if (!open.length) {
      // All shown: start over.
      for (const n of free) this.played.delete(n);
      open = free;
    }
    if (shuffle) {
      // One of those never shown, else of the half shown longest ago, so the last ones of a round
      // don't come straight back in the next.
      const at = (n: string) => this.shownAt.get(n) ?? 0;
      const oldest = [...open].sort((a, b) => at(a) - at(b));
      const choice = Math.max(oldest.filter((n) => !at(n)).length, Math.ceil(oldest.length / 2));
      return oldest[Math.floor(this.random() * choice)];
    }
    // In order: the first open one after the current one (which may itself not be in the list).
    const order = list.includes(current) ? list : [current, ...list];
    const at = order.indexOf(current);
    for (let k = 1; k < order.length; k++) {
      const n = order[(at + k) % order.length];
      if (open.includes(n)) return n;
    }
    return current;
  }
}
