/** Scales a picture down: each pixel is the average of four from its part of the big one. */
export function shrink(from: Uint8Array, fw: number, fh: number, to: Uint8Array, tw: number, th: number): void {
  const A = new Uint32Array(from.buffer, from.byteOffset, fw * fh);
  const B = new Uint32Array(to.buffer, to.byteOffset, tw * th);
  const sx = fw / tw;
  const sy = fh / th;
  const x0 = new Int32Array(tw);
  const x1 = new Int32Array(tw);
  for (let x = 0; x < tw; x++) {
    x0[x] = Math.floor((x + 0.25) * sx);
    x1[x] = Math.floor((x + 0.75) * sx);
  }
  for (let y = 0, i = 0; y < th; y++) {
    const a = Math.floor((y + 0.25) * sy) * fw;
    const b = Math.floor((y + 0.75) * sy) * fw;
    for (let x = 0; x < tw; x++, i++) {
      const p = A[a + x0[x]], q = A[a + x1[x]], r = A[b + x0[x]], s = A[b + x1[x]];
      // Two colors per sum, kept apart by the masks.
      const rb = ((p & 0xff00ff) + (q & 0xff00ff) + (r & 0xff00ff) + (s & 0xff00ff)) >>> 2;
      const g = ((p & 0xff00) + (q & 0xff00) + (r & 0xff00) + (s & 0xff00)) >>> 2;
      B[i] = 0xff000000 | (rb & 0xff00ff) | (g & 0xff00);
    }
  }
}
