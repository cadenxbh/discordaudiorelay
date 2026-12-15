/**
 * A small QR code encoder for short links: always version 5 (37 x 37 modules) with medium error
 * correction, which holds up to 84 bytes.
 */
export const QR_SIZE = 37;
const DATA = 86; // data codewords, in 2 equal blocks
const BLOCKS = 2;
const EC = 24; // error correction codewords per block
const MAX_BYTES = DATA - 2; // minus the 4-bit mode, 8-bit length and 4-bit terminator

/** Multiplication in GF(256) with the QR polynomial. */
function mul(a: number, b: number): number {
  let r = 0;
  for (; b; b >>= 1) {
    if (b & 1) r ^= a;
    a = a & 0x80 ? (a << 1) ^ 0x11d : a << 1;
  }
  return r;
}

/** Reed-Solomon generator polynomial (leading 1 left out). */
const GENERATOR = (() => {
  let g = [1];
  for (let i = 0, root = 1; i < EC; i++, root = mul(root, 2)) {
    g = [...g, 0].map((c, j) => c ^ (j ? mul(g[j - 1], root) : 0));
  }
  return g.slice(1);
})();

function errorCorrection(data: Uint8Array): number[] {
  const rest = new Array<number>(EC).fill(0);
  for (const b of data) {
    const factor = b ^ rest.shift()!;
    rest.push(0);
    GENERATOR.forEach((g, i) => (rest[i] ^= mul(g, factor)));
  }
  return rest;
}

/** All codewords in the order they are drawn: both blocks interleaved, data first. */
function codewords(text: string): number[] {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > MAX_BYTES) throw new Error(`Too long for the QR code (${bytes.length} bytes).`);
  const data = new Uint8Array(DATA);
  // Mode 4 (bytes), then the length, then the text, all shifted by the 4-bit mode.
  data[0] = 0x40 | (bytes.length >> 4);
  data[1] = (bytes.length << 4) & 0xff;
  bytes.forEach((b, i) => {
    data[i + 1] |= b >> 4;
    data[i + 2] = (b << 4) & 0xff;
  });
  for (let i = bytes.length + 2, pad = 0xec; i < DATA; i++, pad ^= 0xec ^ 0x11) data[i] = pad;

  const per = DATA / BLOCKS;
  const blocks = Array.from({ length: BLOCKS }, (_, b) => data.subarray(b * per, (b + 1) * per));
  const out: number[] = [];
  for (let i = 0; i < per; i++) for (const b of blocks) out.push(b[i]);
  const ec = blocks.map(errorCorrection);
  for (let i = 0; i < EC; i++) for (const b of ec) out.push(b[i]);
  return out;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a finished code is to scan (lower is better), by the four rules of the QR standard. */
function penalty(m: Uint8Array): number {
  let score = 0;
  let dark = 0;
  for (let a = 0; a < QR_SIZE; a++) {
    let row = '';
    let col = '';
    for (let b = 0; b < QR_SIZE; b++) {
      row += m[a * QR_SIZE + b];
      col += m[b * QR_SIZE + a];
      dark += m[a * QR_SIZE + b];
      if (a && b) {
        const i = a * QR_SIZE + b;
        if (m[i] === m[i - 1] && m[i] === m[i - QR_SIZE] && m[i] === m[i - QR_SIZE - 1]) score += 3;
      }
    }
    for (const line of [row, col]) {
      for (const run of line.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
      score += 40 * (line.match(/(?=10111010000|00001011101)/g) ?? []).length;
    }
  }
  return score + 10 * Math.floor(Math.abs(dark / (QR_SIZE * QR_SIZE) - 0.5) * 20);
}

/** The code as QR_SIZE rows of QR_SIZE modules, 1 = dark. Show it with 4 light modules around it. */
export function qrCode(text: string): Uint8Array {
  const base = new Uint8Array(QR_SIZE * QR_SIZE);
  const fixed = new Uint8Array(QR_SIZE * QR_SIZE); // modules that are not data
  const set = (m: Uint8Array, x: number, y: number, on: boolean | number) => {
    if (x < 0 || y < 0 || x >= QR_SIZE || y >= QR_SIZE) return;
    m[y * QR_SIZE + x] = on ? 1 : 0;
    fixed[y * QR_SIZE + x] = 1;
  };

  for (let i = 0; i < QR_SIZE; i++) {
    set(base, i, 6, i % 2 === 0);
    set(base, 6, i, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [QR_SIZE - 4, 3], [3, QR_SIZE - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(base, cx + dx, cy + dy, ring !== 2 && ring !== 4);
      }
    }
  }
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) set(base, 30 + dx, 30 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }

  /** Both copies of the format: error correction level (medium = 0) and mask, with their own check bits. */
  const drawFormat = (m: Uint8Array, mask: number) => {
    let check = mask;
    for (let i = 0; i < 10; i++) check = (check << 1) ^ ((check >> 9) * 0x537);
    const bits = ((mask << 10) | check) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const on = (bits >> i) & 1;
      if (i < 8) set(m, 8, i < 6 ? i : i + 1, on);
      else set(m, i === 8 ? 7 : 14 - i, 8, on);
      if (i < 8) set(m, QR_SIZE - 1 - i, 8, on);
      else set(m, 8, QR_SIZE - 15 + i, on);
    }
    set(m, 8, QR_SIZE - 8, 1);
  };
  drawFormat(base, 0); // reserves the modules; redrawn for each mask

  // Data runs in two-module columns from the bottom right, up and down in turn.
  const words = codewords(text);
  let bit = 0;
  for (let right = QR_SIZE - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // the vertical timing line
    const up = ((right + 1) & 2) === 0;
    for (let n = 0; n < QR_SIZE; n++) {
      const y = up ? QR_SIZE - 1 - n : n;
      for (const x of [right, right - 1]) {
        const i = y * QR_SIZE + x;
        if (fixed[i] || bit >= words.length * 8) continue;
        base[i] = (words[bit >> 3] >> (7 - (bit & 7))) & 1;
        bit++;
      }
    }
  }

  let best = base;
  let bestScore = Infinity;
  MASKS.forEach((flip, mask) => {
    const m = base.map((v, i) => (fixed[i] ? v : v ^ Number(flip(i % QR_SIZE, Math.floor(i / QR_SIZE)))));
    drawFormat(m, mask);
    const score = penalty(m);
    if (score < bestScore) [best, bestScore] = [m, score];
  });
  return best;
}
