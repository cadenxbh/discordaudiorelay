/**
 * Minimal Ogg demuxer: feed it bytes, it calls onPacket for every complete Opus packet.
 * The OpusHead / OpusTags header packets are skipped.
 */
export class OggDemuxer {
  private buf: Buffer = Buffer.alloc(0);
  private partial: Buffer[] = [];
  private headersLeft = 2;

  constructor(private readonly onPacket: (packet: Buffer) => void) {}

  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.buf.length < 27) return;
      if (this.buf.readUInt32BE(0) !== 0x4f676753 /* "OggS" */) {
        // Lost sync: skip to the next page marker.
        const next = this.buf.indexOf('OggS', 1);
        this.buf = next < 0 ? Buffer.alloc(0) : this.buf.subarray(next);
        continue;
      }
      const segments = this.buf[26];
      const headerLen = 27 + segments;
      if (this.buf.length < headerLen) return;
      const table = this.buf.subarray(27, headerLen);
      let bodyLen = 0;
      for (const s of table) bodyLen += s;
      if (this.buf.length < headerLen + bodyLen) return;

      let pos = headerLen;
      for (const size of table) {
        this.partial.push(this.buf.subarray(pos, pos + size));
        pos += size;
        if (size < 255) this.emit(); // a lacing value < 255 ends the packet
      }
      this.buf = this.buf.subarray(pos);
    }
  }

  private emit(): void {
    const packet = Buffer.concat(this.partial);
    this.partial = [];
    if (this.headersLeft > 0) {
      this.headersLeft--;
      return;
    }
    if (packet.length) this.onPacket(packet);
  }
}
