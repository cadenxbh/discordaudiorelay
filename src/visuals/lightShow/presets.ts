/**
 * Background effects. Each is a function of time and the audio that returns the GPU parameters for
 * one frame (anything left out keeps its value from BASE). To add one, add an entry to EFFECTS.
 *
 * `flash` and `invert` here are how strongly the effect flashes / goes negative on a beat (0..1);
 * the beat itself, and the Flashing setting, decide when and how much (see background.ts).
 */

/** Parameter names, in the order the native renderer reads them (see native/src/glviz.cc, enum P). */
export const PARAMS = [
  'time', 'bass', 'mid', 'treb', 'vol',
  'zoom', 'zoomBass', 'rot', 'swirl', 'warp', 'warpSpeed', 'warpScale', 'decay', 'dx', 'dy', 'cx', 'cy', 'kaleido', 'blur', 'hueShift',
  'waveMode', 'waveScale', 'waveThick', 'waveAlpha', 'waveR', 'waveG', 'waveB', 'waveY',
  'ring', 'ringR', 'ringG', 'ringB', 'dots', 'dotSize',
  'exposure', 'vignette',
  'ripple', 'rippleFreq', 'mirror',
  'flash', 'flashR', 'flashG', 'flashB', 'invert', 'lasers', 'laserSpeed',
] as const;
export type ParamName = (typeof PARAMS)[number];
export type Params = Record<ParamName, number>;

/** Audio levels for the effects: bass / mid / treb are about 1 on average and jump on hits; 0 in silence. */
export interface Audio {
  bass: number;
  mid: number;
  treb: number;
  /** Loudness, about 0.5 on average for the current music, 0 in silence. */
  vol: number;
  /** 1 right on a beat, falling to 0 within a fraction of a second. */
  beat: number;
}

/** Wave modes (waveMode). */
export const WAVE = { line: 0, circle: 1, xy: 2, mirror: 3 } as const;

export const BASE: Params = {
  time: 0, bass: 0, mid: 0, treb: 0, vol: 0,
  zoom: 1.01, zoomBass: 0, rot: 0, swirl: 0, warp: 0, warpSpeed: 1, warpScale: 4, decay: 0.97, dx: 0, dy: 0, cx: 0.5, cy: 0.5,
  kaleido: 0, blur: 0, hueShift: 0,
  waveMode: WAVE.line, waveScale: 0.6, waveThick: 2.5, waveAlpha: 0.8, waveR: 1, waveG: 1, waveB: 1, waveY: 0,
  ring: 0, ringR: 1, ringG: 1, ringB: 1, dots: 0, dotSize: 0.012,
  exposure: 1.8, vignette: 0.6,
  ripple: 0, rippleFreq: 30, mirror: 0,
  flash: 0, flashR: 1, flashG: 1, flashB: 1, invert: 0, lasers: 0, laserSpeed: 0.4,
};

/** Hue (0..1, wraps), saturation and value to 0..1 RGB. */
export function hsv(h: number, s = 0.8, v = 1): [number, number, number] {
  h = ((h % 1) + 1) % 1;
  const f = (n: number) => {
    const k = (n + h * 6) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
}

const wave = (h: number, s?: number, v?: number) => {
  const [waveR, waveG, waveB] = hsv(h, s, v);
  return { waveR, waveG, waveB };
};
const ring = (h: number, s?: number, v?: number) => {
  const [ringR, ringG, ringB] = hsv(h, s, v);
  return { ringR, ringG, ringB };
};
const flashOf = (h: number, s = 0.6) => {
  const [flashR, flashG, flashB] = hsv(h, s, 1);
  return { flashR, flashG, flashB };
};

export type Effect = (t: number, a: Audio) => Partial<Params>;

export const EFFECTS: Record<string, Effect> = {
  // ---------- calm / flowing ----------
  Nebula: (t, a) => ({
    zoom: 1.006, zoomBass: 0.012, swirl: 0.015, warp: 1.6, warpSpeed: 0.6, warpScale: 3, decay: 0.975, hueShift: 0.004,
    waveMode: WAVE.circle, waveScale: 0.7, ...wave(t * 0.03), ring: 0.6, ...ring(t * 0.03 + 0.5), blur: 0.3,
    rot: 0.002 * Math.sin(t * 0.2) + 0.002 * a.mid,
  }),
  Aurora: (t, a) => ({
    zoom: 1.0, dy: -0.0025, warp: 2.2, warpSpeed: 0.35, warpScale: 2.5, decay: 0.985, blur: 0.6,
    waveMode: WAVE.line, waveY: -0.6, waveScale: 0.35, waveThick: 4, waveAlpha: 0.5 + 0.4 * a.vol,
    ...wave(0.38 + 0.12 * Math.sin(t * 0.07), 0.7), exposure: 1.5, hueShift: 0.001,
  }),
  'Deep Sea': (t, a) => ({
    zoom: 1.003, dy: 0.0015, warp: 2.6, warpSpeed: 0.25, warpScale: 5, decay: 0.982, blur: 0.5,
    waveMode: WAVE.line, waveScale: 0.3, waveThick: 3, ...wave(0.55, 0.7, 0.8), dots: 5, dotSize: 0.006 + 0.004 * a.treb,
    ...ring(0.5, 0.4), exposure: 1.4,
  }),
  'Ink Drift': (t, a) => ({
    zoom: 0.997, swirl: 0.01, warp: 3.2, warpSpeed: 0.3, warpScale: 2, decay: 0.99, blur: 0.7, hueShift: 0.0015,
    waveMode: WAVE.circle, waveScale: 0.4, waveThick: 5, waveAlpha: 0.35 + 0.3 * a.vol, ...wave(t * 0.01 + 0.7, 0.5), exposure: 1.3,
  }),
  'Lava Lamp': (t, a) => ({
    zoom: 1.0, dy: -0.002, warp: 4, warpSpeed: 0.2, warpScale: 1.6, decay: 0.988, blur: 0.8,
    waveMode: WAVE.mirror, waveScale: 0.3, waveThick: 6, waveAlpha: 0.4 + 0.3 * a.bass, ...wave(0.03 + 0.05 * Math.sin(t * 0.1), 0.9),
    exposure: 1.6, vignette: 0.8,
  }),
  Glacier: (t, a) => ({
    zoom: 1.002, rot: 0.0008, warp: 1.2, warpScale: 6, warpSpeed: 0.2, decay: 0.986, blur: 0.4, mirror: 1,
    waveMode: WAVE.line, waveScale: 0.4, ...wave(0.55 + 0.05 * Math.sin(t * 0.05), 0.35), exposure: 1.5 + 0.3 * a.vol,
  }),
  'Mirror Lake': (t, a) => ({
    mirror: 2, zoom: 1.004, warp: 1.5, warpSpeed: 0.4, warpScale: 4, decay: 0.98, blur: 0.4,
    waveMode: WAVE.line, waveY: 0.3, waveScale: 0.5, ...wave(t * 0.02 + 0.6, 0.6), hueShift: 0.002, exposure: 1.6 + 0.4 * a.vol,
  }),
  Dreamcatcher: (t, a) => ({
    kaleido: 5, zoom: 1.004, rot: 0.003, warp: 1, decay: 0.982, blur: 0.5, hueShift: 0.003,
    waveMode: WAVE.circle, waveScale: 0.5, waveThick: 1.6, ...wave(t * 0.02 + 0.8, 0.5), ring: 0.3 + 0.3 * a.bass, ...ring(t * 0.02),
  }),

  // ---------- grooving ----------
  Tunnel: (t, a) => ({
    zoom: 1.03, zoomBass: 0.025, rot: 0.006 * Math.sin(t * 0.13), decay: 0.955, warp: 0.6,
    waveMode: WAVE.line, waveScale: 0.5, waveThick: 2, ...wave(t * 0.05), dots: 6, dotSize: 0.01, ...ring(t * 0.05 + 0.3),
    cx: 0.5 + 0.05 * Math.sin(t * 0.3), cy: 0.5 + 0.05 * Math.cos(t * 0.23), exposure: 2.2 + 0.4 * a.vol,
  }),
  Kaleidoscope: (t, a) => ({
    kaleido: 6, zoom: 1.012, zoomBass: 0.01, rot: 0.008 + 0.004 * a.treb, decay: 0.965, hueShift: 0.006,
    waveMode: WAVE.xy, waveScale: 0.9, ...wave(t * 0.07), ring: 0.4, ...ring(t * 0.07 + 0.33),
  }),
  Ripple: (t, a) => ({
    zoom: 0.992, warp: 3 + a.bass, warpSpeed: 1.4, warpScale: 9, decay: 0.97, blur: 0.4, ripple: 0.4 + 0.4 * a.bass, rippleFreq: 40,
    waveMode: WAVE.mirror, waveScale: 0.45, waveThick: 2, ...wave(0.55 + 0.1 * Math.sin(t * 0.1), 0.6), hueShift: 0.002,
  }),
  Vortex: (t, a) => ({
    swirl: 0.05 + 0.03 * a.mid, zoom: 1.018, zoomBass: 0.015, decay: 0.978, hueShift: 0.01,
    waveMode: WAVE.circle, waveScale: 0.9, ...wave(t * 0.1, 0.9), dots: 3, dotSize: 0.015, ...ring(t * 0.1 + 0.5),
  }),
  Lissajous: (t) => ({
    zoom: 0.998, rot: 0.003, decay: 0.9, waveMode: WAVE.xy, waveScale: 1.1, waveThick: 1.8,
    ...wave(t * 0.04, 0.5), ring: 0.5, ...ring(t * 0.04 + 0.5, 0.5), exposure: 2.4, vignette: 0.8,
  }),
  Mandala: (t, a) => ({
    kaleido: 10, zoom: 1.008, rot: -0.004, swirl: 0.01, decay: 0.972, hueShift: 0.005,
    waveMode: WAVE.circle, waveScale: 0.6, ...wave(t * 0.06 + 0.2), dots: 10, dotSize: 0.006 + 0.004 * a.bass, ...ring(t * 0.06 + 0.7),
  }),
  'Spiral Galaxy': (t, a) => ({
    swirl: 0.035, zoom: 0.995, rot: 0.006, decay: 0.985, blur: 0.3, hueShift: 0.002,
    dots: 8, dotSize: 0.006 + 0.004 * a.treb, ...ring(t * 0.03 + 0.6, 0.4), ring: 0.3 * a.bass,
    waveMode: WAVE.circle, waveScale: 0.3, waveAlpha: 0.4, ...wave(t * 0.03 + 0.1, 0.5),
  }),
  Prism: (t, a) => ({
    kaleido: 3, mirror: 1, zoom: 1.015, rot: 0.01, decay: 0.96, hueShift: 0.02,
    waveMode: WAVE.xy, waveScale: 1, waveThick: 2, ...wave(t * 0.15), exposure: 2 + 0.5 * a.vol,
  }),
  Heartbeat: (t, a) => ({
    zoom: 1.0 + 0.02 * a.beat, zoomBass: 0.02, decay: 0.94, ring: 1.2, ...ring(0.98, 0.9), ripple: 0.3 * a.bass, rippleFreq: 25,
    waveMode: WAVE.line, waveScale: 0.7, ...wave(0.98, 0.7), exposure: 2.2, vignette: 0.9,
  }),
  Fireflies: (t, a) => ({
    zoom: 0.999, dy: -0.001, warp: 1.5, warpSpeed: 0.4, decay: 0.975, blur: 0.4,
    dots: 12, dotSize: 0.004 + 0.006 * a.treb, ...ring(0.14 + 0.05 * Math.sin(t * 0.2), 0.7),
    waveAlpha: 0, exposure: 2.2,
  }),
  Bloom: (t, a) => ({
    kaleido: 8, zoom: 0.99 - 0.01 * a.bass, rot: 0.002, decay: 0.97, blur: 0.6, hueShift: 0.004,
    waveMode: WAVE.circle, waveScale: 0.8, waveThick: 3, ...wave(t * 0.05 + 0.9), exposure: 1.9,
  }),
  Ember: (t, a) => ({
    zoom: 1.0, dy: -0.004, warp: 2.4, warpSpeed: 0.8, warpScale: 6, decay: 0.965, blur: 0.3,
    waveMode: WAVE.line, waveY: -0.75, waveScale: 0.4, ...wave(0.06, 0.95), dots: 6, dotSize: 0.004 + 0.004 * a.bass,
    ...ring(0.08, 0.9), exposure: 2,
  }),
  Tidal: (t, a) => ({
    zoom: 1.0, dx: 0.003 * Math.sin(t * 0.3), warp: 3, warpSpeed: 0.7, warpScale: 3, decay: 0.975, ripple: 0.3, rippleFreq: 18,
    waveMode: WAVE.mirror, waveScale: 0.5, ...wave(0.5 + 0.08 * Math.sin(t * 0.2), 0.7), exposure: 1.7 + 0.4 * a.vol,
  }),
  Comet: (t, a) => ({
    zoom: 1.012, rot: 0.02 * Math.sin(t * 0.2), decay: 0.955, dots: 2, dotSize: 0.02 + 0.01 * a.bass,
    ...ring(t * 0.08, 0.6), waveAlpha: 0.3, waveMode: WAVE.circle, ...wave(t * 0.08 + 0.5), exposure: 2.4,
  }),

  // ---------- energetic ----------
  Starburst: (t, a) => ({
    kaleido: 8, zoom: 1.05, zoomBass: 0.04, decay: 0.94, rot: -0.004, dots: 12, dotSize: 0.008 + 0.006 * a.bass,
    ...ring(t * 0.08), ring: 0.8, waveMode: WAVE.circle, waveScale: 0.5, ...wave(t * 0.08 + 0.5), hueShift: 0.008,
    flash: 0.25, ...flashOf(t * 0.08),
  }),
  Hyperspace: (t, a) => ({
    zoom: 1.08 + 0.05 * a.bass, decay: 0.92, rot: 0.003, dots: 12, dotSize: 0.004, ...ring(0.6, 0.2),
    waveMode: WAVE.circle, waveScale: 0.3, waveThick: 1.5, ...wave(0.6, 0.3), exposure: 2.6, vignette: 1, flash: 0.2,
  }),
  'Warp Drive': (t, a) => ({
    zoom: 1.06, zoomBass: 0.05, swirl: 0.02 * Math.sin(t * 0.4), decay: 0.93, warp: 0.5,
    waveMode: WAVE.mirror, waveScale: 0.5, ...wave(t * 0.1 + 0.6), ring: 1, ...ring(t * 0.1), exposure: 2.4, flash: 0.3,
    ...flashOf(t * 0.1 + 0.6, 0.4),
  }),
  'Solar Flare': (t, a) => ({
    zoom: 1.02, zoomBass: 0.03, swirl: 0.03, warp: 2, warpScale: 4, decay: 0.96, hueShift: 0.003,
    ring: 1.4, ...ring(0.08 + 0.04 * Math.sin(t), 0.9), waveMode: WAVE.circle, waveScale: 1, ...wave(0.12, 0.9),
    exposure: 2.4, flash: 0.35, ...flashOf(0.1, 0.5),
  }),
  Supernova: (t, a) => ({
    zoom: 1.04 + 0.04 * a.beat, kaleido: 12, rot: 0.01, decay: 0.95, dots: 12, dotSize: 0.01 + 0.01 * a.beat,
    ...ring(t * 0.12), ring: 1.5, waveMode: WAVE.circle, ...wave(t * 0.12 + 0.5), exposure: 2.6, flash: 0.5, ...flashOf(t * 0.12),
  }),
  'Stained Glass': (t, a) => ({
    kaleido: 6, mirror: 2, zoom: 1.01, rot: 0.005, warp: 2, warpScale: 10, decay: 0.975, hueShift: 0.015,
    waveMode: WAVE.xy, waveScale: 0.8, ...wave(t * 0.2), exposure: 2 + 0.6 * a.vol, invert: 0.3,
  }),
  Orbitals: (t, a) => ({
    zoom: 0.996, rot: 0.01, decay: 0.95, dots: 9, dotSize: 0.01 + 0.006 * a.mid, ring: 0.6, ...ring(t * 0.09),
    waveMode: WAVE.xy, waveScale: 0.7, ...wave(t * 0.09 + 0.5), exposure: 2.2,
  }),
  'Echo Chamber': (t, a) => ({
    zoom: 0.985 - 0.01 * a.bass, rot: 0.004, decay: 0.975, ripple: 0.5, rippleFreq: 60,
    waveMode: WAVE.circle, waveScale: 0.9, ...wave(t * 0.04 + 0.3), ring: 0.5, ...ring(t * 0.04 + 0.8), exposure: 1.9,
  }),
  'Ribbon Dance': (t, a) => ({
    zoom: 1.006, dx: 0.004 * Math.sin(t * 0.5), dy: 0.003 * Math.cos(t * 0.4), swirl: 0.01, decay: 0.97,
    waveMode: WAVE.line, waveScale: 0.8 + 0.4 * a.mid, waveThick: 4, ...wave(t * 0.07), exposure: 2,
  }),

  // ---------- rave (flashes on the beat; see the Flashing setting) ----------
  'Laser Show': (t, a) => ({
    zoom: 1.0, decay: 0.86, lasers: 8, laserSpeed: 0.6 + 0.4 * a.mid, ring: 0.6, ...ring(t * 0.2), cy: 0.95,
    waveAlpha: 0.4, waveMode: WAVE.line, waveY: -0.8, ...wave(t * 0.2 + 0.5), exposure: 2.6, flash: 0.5, ...flashOf(t * 0.2),
  }),
  Strobe: (t, a) => ({
    zoom: 1.04, zoomBass: 0.04, decay: 0.9, kaleido: 4, rot: 0.02, waveMode: WAVE.xy, waveScale: 1, ...wave(t * 0.3),
    exposure: 2.4, flash: 1, flashR: 1, flashG: 1, flashB: 1,
  }),
  'Acid Tunnel': (t, a) => ({
    zoom: 1.05, zoomBass: 0.05, swirl: 0.04, rot: 0.01, decay: 0.95, hueShift: 0.05, warp: 1.5, warpScale: 8,
    waveMode: WAVE.circle, waveScale: 0.9, ...wave(t * 0.4), ring: 1, ...ring(t * 0.4 + 0.5),
    exposure: 2.6, flash: 0.6, ...flashOf(t * 0.4 + 0.3, 0.9), invert: 0.4,
  }),
  'Neon Rings': (t, a) => ({
    zoom: 0.97, decay: 0.93, ring: 2, ...ring(t * 0.25, 1), ripple: 0.6, rippleFreq: 50,
    waveMode: WAVE.circle, waveScale: 0.6, ...wave(t * 0.25 + 0.5, 1), exposure: 2.6, flash: 0.5, ...flashOf(t * 0.25, 0.9),
  }),
  'Club Lasers': (t, a) => ({
    zoom: 1.01, decay: 0.84, lasers: 14, laserSpeed: 1 + a.bass, kaleido: 2, mirror: 1, cy: 0.2,
    waveAlpha: 0, exposure: 2.8, flash: 0.7, ...flashOf(t * 0.5, 0.8),
  }),
  'Hard Techno': (t, a) => ({
    zoom: 1.07, zoomBass: 0.06, decay: 0.88, mirror: 2, rot: 0.02 * Math.sign(Math.sin(t * 0.5)),
    waveMode: WAVE.mirror, waveScale: 0.9, waveThick: 3, ...wave(0, 0), lasers: 4, laserSpeed: 1.5,
    exposure: 2.6, flash: 1, invert: 0.6, vignette: 1,
  }),
  'Rainbow Rave': (t, a) => ({
    kaleido: 6, zoom: 1.03, zoomBass: 0.03, rot: 0.015, swirl: 0.02, decay: 0.95, hueShift: 0.08,
    waveMode: WAVE.xy, waveScale: 1.1, ...wave(t * 0.5, 1), lasers: 6, laserSpeed: 0.8, dots: 12, dotSize: 0.008, ...ring(t * 0.5 + 0.5, 1),
    exposure: 2.6, flash: 0.7, ...flashOf(t * 0.5, 1),
  }),
  Bassquake: (t, a) => ({
    zoom: 1.0 + 0.08 * a.beat, zoomBass: 0.02, warp: 6 * a.beat, warpScale: 12, warpSpeed: 4, decay: 0.93,
    ring: 2.5, ...ring(0.75, 0.8), waveMode: WAVE.line, waveScale: 1.2, waveThick: 4, ...wave(0.75, 0.6),
    exposure: 2.5, flash: 0.8, ...flashOf(0.75, 0.5), invert: 0.3,
  }),
  'Light Grid': (t, a) => ({
    mirror: 2, kaleido: 4, zoom: 1.02, rot: 0.005, decay: 0.9, lasers: 10, laserSpeed: 0.3, cx: 0.5, cy: 0.5,
    waveAlpha: 0.5, waveMode: WAVE.mirror, ...wave(t * 0.15 + 0.4, 0.9), exposure: 2.7, flash: 0.6, ...flashOf(t * 0.15 + 0.4, 0.7),
  }),
  Pulsar: (t, a) => ({
    zoom: 0.96 - 0.03 * a.beat, rot: -0.01, decay: 0.92, ring: 2.2, ...ring(t * 0.3, 0.9), dots: 6, dotSize: 0.02 * a.beat + 0.004,
    lasers: 3, laserSpeed: 2, waveAlpha: 0.6, waveMode: WAVE.circle, ...wave(t * 0.3 + 0.5, 0.9),
    exposure: 2.6, flash: 0.6, ...flashOf(t * 0.3 + 0.5, 0.7), invert: 0.25,
  }),
};

export const EFFECT_NAMES = Object.keys(EFFECTS);

/** Menu groups (every effect is in one; anything new and unlisted lands in the last). */
export const EFFECT_GROUPS: [string, string[]][] = (() => {
  const groups: [string, string[]][] = [
    ['Calm', ['Nebula', 'Aurora', 'Deep Sea', 'Ink Drift', 'Lava Lamp', 'Glacier', 'Mirror Lake', 'Dreamcatcher']],
    ['Grooving', ['Tunnel', 'Kaleidoscope', 'Ripple', 'Vortex', 'Lissajous', 'Mandala', 'Spiral Galaxy', 'Prism', 'Heartbeat',
      'Fireflies', 'Bloom', 'Ember', 'Tidal', 'Comet']],
    ['Energetic', ['Starburst', 'Hyperspace', 'Warp Drive', 'Solar Flare', 'Supernova', 'Stained Glass', 'Orbitals',
      'Echo Chamber', 'Ribbon Dance']],
    ['Rave (flashing)', ['Laser Show', 'Strobe', 'Acid Tunnel', 'Neon Rings', 'Club Lasers', 'Hard Techno', 'Rainbow Rave',
      'Bassquake', 'Light Grid', 'Pulsar']],
  ];
  const listed = new Set(groups.flatMap(([, names]) => names));
  groups[groups.length - 1][1].push(...EFFECT_NAMES.filter((n) => !listed.has(n)));
  return groups.map(([g, names]) => [g, names.filter((n) => n in EFFECTS)] as [string, string[]]);
})();
