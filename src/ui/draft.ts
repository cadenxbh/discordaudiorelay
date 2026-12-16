/** What has been set for each key: some fields of an object, or the whole value. */
type Patches = Map<string, unknown>;
type Dict = Record<string, unknown>;
type Keys<T> = Extract<keyof T, string>;

const isObject = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Settings being edited but not in effect yet. `now` reads like the live settings with the edits in
 * them, and `change` is used like the live one but only notes the edit. Whatever was not edited keeps
 * following the live settings. `apply` hands the edits to the live `change`.
 */
export class Draft<Now extends object, Change extends object> {
  readonly now: Now;
  readonly change: Change;
  /** Something was edited, or the edits are gone. */
  onEdit: () => void = () => {};
  private readonly patches: Patches = new Map();

  constructor(private readonly live: Now, private readonly changeLive: Change) {
    const now = {};
    for (const key of Object.keys(live) as Keys<Now>[]) Object.defineProperty(now, key, { enumerable: true, get: () => this.read(key) });
    this.now = now as Now;
    const change: Dict = {};
    for (const key of Object.keys(changeLive)) change[key] = (v: unknown) => this.note(key, v);
    this.change = change as Change;
  }

  /** Settings that would change. */
  get count(): number {
    let n = 0;
    for (const [key, patch] of this.patches) {
      const live = this.live[key as keyof Now];
      n += isObject(patch) && isObject(live) ? Object.keys(patch).filter((k) => !same(patch[k], live[k])).length : Number(!same(patch, live));
    }
    return n;
  }

  apply(): void {
    const patches = [...this.patches];
    this.patches.clear();
    for (const [key, patch] of patches) {
      const live = this.live[key as keyof Now];
      let set = patch;
      if (isObject(patch) && isObject(live)) {
        set = Object.fromEntries(Object.entries(patch).filter(([k, v]) => !same(v, live[k])));
        if (!Object.keys(set as Dict).length) continue;
      } else if (same(patch, live)) continue;
      (this.changeLive as Record<string, (v: unknown) => void>)[key](set);
    }
    this.onEdit();
  }

  clear(): void {
    this.patches.clear();
    this.onEdit();
  }

  private read(key: string): unknown {
    const live = this.live[key as keyof Now];
    if (!this.patches.has(key)) return live;
    const patch = this.patches.get(key);
    return isObject(patch) && isObject(live) ? { ...live, ...patch } : patch;
  }

  private note(key: string, v: unknown): void {
    const was = this.patches.get(key);
    this.patches.set(key, isObject(v) && isObject(was) ? { ...was, ...v } : v);
    this.onEdit();
  }
}
