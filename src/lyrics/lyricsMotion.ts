import type { LyricLine } from './lyrics';

/** Synced lyrics settings: the app panel, the screenshare, and how both look and move. */
export interface LyricsSettings {
  /** The panel above the player (toggled in View). */
  app: boolean;
  /** Lines shown before and after the sung one in the app (0-3). */
  appBefore: number;
  appAfter: number;
  appSize: 'small' | 'medium' | 'large' | 'huge';
  appAlign: 'left' | 'center';
  /** On the screenshare (with the song overlay or alone). */
  stream: boolean;
  streamBefore: number;
  streamAfter: number;
  /** Text size on the stream, relative to the overlay size. */
  streamSize: number;
  streamAlign: 'left' | 'center' | 'right';
  /** Next to the song card in its corner, centred at the bottom or the top, or in a corner of their own. */
  streamPlace: 'card' | 'center' | 'top' | 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
  /** Widest the lyrics get on the stream, as a share of the frame. */
  streamWidth: number;
  /** Scrolling to the next line: eased, quicker, or a jump. */
  animation: 'smooth' | 'quick' | 'off';
  /** The sung line lights up as it goes (sweep) or all at once. */
  fill: 'sweep' | 'line';
  /** How far the other lines are dimmed. */
  dim: 'subtle' | 'normal' | 'strong';
  /** Background vocals (in brackets): smaller under the main line, left in line, or hidden. */
  backing: 'below' | 'inline' | 'hide';
  /** Long lines wrap onto more rows (otherwise they are cut short with "..."). */
  wrap: boolean;
  /** Shifts the timing: positive shows lines later, ms. */
  offsetMs: number;
}

export const LYRICS_DEFAULTS: LyricsSettings = {
  app: false, appBefore: 2, appAfter: 2, appSize: 'medium', appAlign: 'center',
  stream: false, streamBefore: 1, streamAfter: 2, streamSize: 1, streamAlign: 'left', streamPlace: 'card', streamWidth: 0.6,
  animation: 'smooth', fill: 'sweep', dim: 'normal', backing: 'below', wrap: true, offsetMs: 0,
};

/** Settings saved by older versions (line counts) brought forward. */
export function migrateLyrics(saved: Partial<LyricsSettings> & { appLines?: number; streamLines?: number } | undefined): LyricsSettings {
  const out = { ...LYRICS_DEFAULTS, ...saved } as LyricsSettings & { appLines?: number; streamLines?: number };
  if (saved?.appLines !== undefined && saved.appBefore === undefined) {
    out.appBefore = out.appAfter = Math.floor(saved.appLines / 2);
  }
  if (saved?.streamLines !== undefined && saved.streamBefore === undefined) {
    out.streamBefore = saved.streamLines >= 3 ? 1 : 0;
    out.streamAfter = saved.streamLines >= 2 ? 1 : 0;
  }
  delete out.appLines;
  delete out.streamLines;
  return out;
}

/** How bright a line is at each distance from the sung one. */
export const DIM_LEVELS: Record<LyricsSettings['dim'], [number, number]> = {
  // [next to the sung line, further away]
  subtle: [0.6, 0.42],
  normal: [0.42, 0.26],
  strong: [0.28, 0.14],
};

/** Scroll time for each animation setting, ms. */
export const SCROLL_MS: Record<LyricsSettings['animation'], number> = { smooth: 550, quick: 260, off: 0 };

/** Shown for an empty (instrumental) line. */
export const BREAK_TEXT = '•  •  •';

/** A line split into the lead vocal and the background vocals (bracketed parts). */
export interface LyricParts {
  main: string;
  sub: string;
}

/** Splits "(...)" background vocals off a line, as the setting says. */
export function splitBacking(text: string, mode: LyricsSettings['backing']): LyricParts {
  const t = text.trim();
  if (!t) return { main: BREAK_TEXT, sub: '' };
  if (mode === 'inline') return { main: t, sub: '' };
  const subs: string[] = [];
  const main = t.replace(/\s*\(([^()]*)\)\s*/g, (_m, inner: string) => {
    if (inner.trim()) subs.push(inner.trim());
    return ' ';
  }).replace(/\s+/g, ' ').trim();
  // A line that is only background vocals keeps them (there is nothing else to show).
  if (!main) return mode === 'hide' ? { main: subs.join(' '), sub: '' } : { main: '', sub: subs.join(' ') };
  return { main, sub: mode === 'hide' ? '' : subs.join(' ') };
}

/**
 * How far through line `i` the song is (0-1), for the highlight sweep. A line ends at the next
 * one, but not much later than its words take to sing (so a line before a long break fills at
 * singing pace, not over the whole break).
 */
export function lineProgress(lines: LyricLine[], i: number, ms: number): number {
  if (i < 0 || i >= lines.length) return 0;
  const start = lines[i].atMs;
  const next = i + 1 < lines.length ? lines[i + 1].atMs : start + 5000;
  const words = Math.max(1200, lines[i].text.length * 75);
  const end = Math.max(start + 1, Math.min(next, start + words));
  return Math.max(0, Math.min(1, (ms - start) / (end - start)));
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * The eased scroll position: a fractional line index that glides to the sung line when it
 * changes, picking up from wherever it was if lines change quickly. Seeks far away jump.
 */
export class LyricScroll {
  private from = -1;
  private to = -1;
  private startedAt = 0;
  private dur = 0;
  private key = '';

  /** The position now for this song (`key`) at sung line `index`. */
  at(key: string, index: number, nowMs: number, durMs: number): number {
    if (key !== this.key) {
      this.key = key;
      this.from = this.to = index;
      this.startedAt = nowMs;
      return index;
    }
    if (index !== this.to) {
      const pos = this.position(nowMs);
      this.from = Math.abs(index - pos) > 4 ? index : pos;
      this.to = index;
      this.startedAt = nowMs;
      this.dur = durMs;
    }
    return this.position(nowMs);
  }

  /** Still gliding (the view should keep redrawing). */
  moving(nowMs: number): boolean {
    return this.dur > 0 && nowMs - this.startedAt < this.dur;
  }

  private position(nowMs: number): number {
    if (this.dur <= 0) return this.to;
    const t = Math.min(1, (nowMs - this.startedAt) / this.dur);
    return this.from + (this.to - this.from) * easeOut(t);
  }
}

/** Where a line goes and how it is lit, for one frame of the view. */
export interface LinePlacement {
  i: number;
  /** Top of the line relative to the anchor (where the sung line's top sits), px. */
  top: number;
  /** Opacity of the lit part, and of the rest. */
  lit: number;
  unlit: number;
  /** How far the highlight has swept (0-1). */
  progress: number;
}

/**
 * The lines to draw around scroll position `pos`: `before` lines above the sung one and `after`
 * below, with the ones scrolling in or out faded by how far past the window they are.
 */
export function placeLines(
  lines: LyricLine[], index: number, pos: number, ms: number, heightOf: (i: number) => number, gap: number,
  before: number, after: number, s: Pick<LyricsSettings, 'fill' | 'dim'>,
): LinePlacement[] {
  const n = lines.length;
  if (!n) return [];
  const base = Math.max(0, Math.min(n - 1, Math.floor(pos)));
  const tops = new Map<number, number>([[base, 0]]);
  const first = Math.max(0, Math.floor(pos) - before - 1);
  const last = Math.min(n - 1, Math.ceil(pos) + after + 1);
  for (let i = base + 1; i <= last; i++) tops.set(i, tops.get(i - 1)! + heightOf(i - 1) + gap);
  for (let i = base - 1; i >= first; i--) tops.set(i, tops.get(i + 1)! - heightOf(i) - gap);
  const at = (pos - base) * (heightOf(base) + gap);
  const near = DIM_LEVELS[s.dim][0];
  const out: LinePlacement[] = [];
  for (let i = first; i <= last; i++) {
    const d = i - pos;
    const past = d < 0 ? -d - before : d - after;
    const fade = Math.max(0, Math.min(1, 1 - past));
    if (fade <= 0) continue;
    const bright = lineBrightness(d, s.dim) * fade;
    const sung = i === index;
    const progress = sung ? (s.fill === 'sweep' ? lineProgress(lines, i, ms) : 1) : 0;
    out.push({ i, top: tops.get(i)! - at, lit: bright, unlit: sung && s.fill === 'sweep' ? Math.min(bright, near) : bright, progress });
  }
  return out;
}

/** Brightness of a line at a fractional distance from the scroll position. */
export function lineBrightness(distance: number, dim: LyricsSettings['dim']): number {
  const [near, far] = DIM_LEVELS[dim];
  const d = Math.abs(distance);
  if (d <= 1) return 1 + (near - 1) * d;
  return Math.max(far, near + (far - near) * (d - 1));
}
