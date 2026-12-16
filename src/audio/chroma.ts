/** The twelve notes in the sound, and the key they suggest. */
export interface ChromaFrame {
  /** How strong each note is, C to B, 0..1 against the strongest (all 0 in silence). */
  notes: Float32Array;
  /** The likely key (note 0..11, C is 0), once the last seconds point to one. */
  key?: { note: number; minor: boolean };
}

/** How long notes linger in the result: the share of the old one kept per reading. */
export type ChromaResponse = 'fast' | 'normal' | 'slow';
const KEEP: Record<ChromaResponse, number> = { fast: 0.35, normal: 0.7, slow: 0.9 };

/** Where the notes are read: below, the bins are wider than a semitone; above, it is mostly overtones. */
const MIN_HZ = 110;
const MAX_HZ = 2000;
/** Quieter than this (strongest bin, full scale is 1) counts as silence. */
const SILENCE = 0.0004;
/** The key goes by about the last 15 s, at ten readings a second. */
const KEY_KEEP = 0.993;
/** How well the notes must match a key, and how much better than the next one, to name it. */
const KEY_MATCH = 0.55;
const KEY_LEAD = 0.03;

// How much each note belongs to a key, from its tonic up (Krumhansl and Kessler's listening tests).
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Finds the notes in spectra: every peak counts for the note nearest to it, whatever its octave. */
export class ChromaReader {
  private readonly smooth = new Float32Array(12);
  private readonly long = new Float32Array(12);
  private keep = KEEP.normal;
  private latest: ChromaFrame = { notes: new Float32Array(12) };

  setResponse(r: ChromaResponse): void {
    this.keep = KEEP[r] ?? KEEP.normal;
  }

  read(): ChromaFrame {
    return this.latest;
  }

  /** One spectrum: magnitudes by bin, and the width of a bin. */
  push(mag: Float32Array, hzPerBin: number): void {
    const now = new Float32Array(12);
    const from = Math.max(2, Math.floor(MIN_HZ / hzPerBin));
    const to = Math.min(mag.length - 2, Math.ceil(MAX_HZ / hzPerBin));
    let top = 0;
    for (let i = from; i < to; i++) if (mag[i] > top) top = mag[i];
    if (top > SILENCE) {
      for (let i = from; i < to; i++) {
        const m = mag[i];
        if (m < top * 0.02 || m < mag[i - 1] || m <= mag[i + 1]) continue;
        // The peak lies between bins: where a curve through the three of them is highest.
        const bend = mag[i - 1] - 2 * m + mag[i + 1];
        const hz = (i + (bend ? (0.5 * (mag[i - 1] - mag[i + 1])) / bend : 0)) * hzPerBin;
        const pitch = 69 + 12 * Math.log2(hz / 440);
        const note = Math.round(pitch);
        const off = pitch - note; // out of tune counts less: it may be noise
        now[((note % 12) + 12) % 12] += m * Math.exp(-8 * off * off);
      }
    }
    for (let n = 0; n < 12; n++) {
      this.smooth[n] = this.smooth[n] * this.keep + now[n] * (1 - this.keep);
      this.long[n] = top > SILENCE ? this.long[n] * KEY_KEEP + now[n] * (1 - KEY_KEEP) : this.long[n] * KEY_KEEP;
    }
    const most = Math.max(...this.smooth);
    this.latest = {
      notes: most > SILENCE / 10 ? this.smooth.map((v) => v / most) : new Float32Array(12),
      key: Math.max(...this.long) > SILENCE / 10 ? findKey(this.long) : undefined,
    };
  }
}

/** The key whose notes these are most like, unless it is a close call. */
export function findKey(notes: Float32Array): ChromaFrame['key'] {
  let best = { r: -1, note: 0, minor: false };
  let second = -1;
  for (const minor of [false, true]) {
    for (let note = 0; note < 12; note++) {
      const r = match(notes, minor ? MINOR : MAJOR, note);
      if (r > best.r) {
        second = best.r;
        best = { r, note, minor };
      } else if (r > second) second = r;
    }
  }
  return best.r >= KEY_MATCH && best.r - second >= KEY_LEAD ? { note: best.note, minor: best.minor } : undefined;
}

/** Correlation of the notes with a key's profile, moved to its tonic. */
function match(notes: Float32Array, profile: number[], tonic: number): number {
  const a = notes.reduce((x, y) => x + y, 0) / 12;
  const b = profile.reduce((x, y) => x + y, 0) / 12;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < 12; i++) {
    const x = notes[(tonic + i) % 12] - a;
    const y = profile[i] - b;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa > 0 ? ab / Math.sqrt(aa * bb) : 0;
}
