/** Colors taken from a cover. */
export const PALETTE_SIZE = 5;

/**
 * The colors that stand out most in a cover (square BGRA), as PALETTE_SIZE times RGB in 0..1, in the
 * order of their hue. Brought to full brightness: how bright each spot is comes from the effect. A
 * cover with fewer colors has some more than once; a black and white one gives white.
 */
export function coverPalette(bgra: Uint8Array, size: number): Float32Array {
  // Similar colors together: 16 steps a channel.
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let y = 2; y < size; y += 4) {
    for (let x = 2; x < size; x += 4) {
      const i = (y * size + x) * 4;
      const [b, g, r] = [bgra[i], bgra[i + 1], bgra[i + 2]];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      let bin = bins.get(key);
      if (!bin) bins.set(key, (bin = { n: 0, r: 0, g: 0, b: 0 }));
      bin.n++;
      bin.r += r;
      bin.g += g;
      bin.b += b;
    }
  }
  const colors = [...bins.values()].map(({ n, r, g, b }) => {
    const c = [r / n / 255, g / n / 255, b / n / 255];
    const max = Math.max(...c);
    const strength = max - Math.min(...c);
    // Strong colors count for more than their area, near-black for next to nothing.
    const seen = (0.04 + strength) * Math.min(1, max * 2.5);
    return { weight: Math.sqrt(n) * seen, area: n * seen, rgb: c.map((v) => (max > 0.02 ? v / max : 1)) };
  });
  const picked: number[][] = [];
  let best = 0;
  while (picked.length < PALETTE_SIZE) {
    let top = { score: 0, rgb: [1, 1, 1] };
    for (const { weight, rgb } of colors) {
      const apart = Math.min(1, ...picked.map((p) => Math.hypot(p[0] - rgb[0], p[1] - rgb[1], p[2] - rgb[2])));
      const score = weight * apart * apart;
      if (score > top.score) top = { score, rgb };
    }
    best ||= top.score;
    if (picked.length && top.score < best * 0.06) break; // only more of the same is left
    picked.push(top.rgb);
  }
  // The places left over go to the colors there is most of.
  const areas = picked.map(() => 0);
  for (const { area, rgb } of colors) {
    const far = picked.map((p) => Math.hypot(p[0] - rgb[0], p[1] - rgb[1], p[2] - rgb[2]));
    areas[far.indexOf(Math.min(...far))] += area;
  }
  const places = picked.map(() => 1);
  for (let left = PALETTE_SIZE - picked.length; left > 0; left--) {
    const share = areas.map((area, i) => Math.sqrt(area) / places[i] ** 2); // an accent keeps its place
    places[share.indexOf(Math.max(...share))]++;
  }
  const palette = picked.map((rgb, i) => ({ rgb, n: places[i] })).sort((x, y) => hue(x.rgb) - hue(y.rgb));
  return new Float32Array(palette.flatMap(({ rgb, n }) => Array.from({ length: n }, () => rgb)).flat());
}

function hue([r, g, b]: number[]): number {
  return Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b);
}
