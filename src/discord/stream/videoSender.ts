import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { DAVESession, VoiceUDPSocket } from '@discordjs/voice';
import type { DAVESession as DaveyCore } from '@snazzah/davey';
import { log } from '../../shared';

const OPUS_PT = 120;
const H264_PT = 101;
const H264_RTX_PT = 102;
/** RFC 8285 one-byte element as Discord's client has it: id 5, two bytes of 0, one of padding. */
const PLAYOUT_DELAY = Buffer.from([0x51, 0x00, 0x00, 0x00]);
/** Largest RTP payload; keeps packets under a typical path MTU after headers and encryption. */
const MAX_PAYLOAD = 1100;
/** Packets kept to send again when the server missed them (a power of two; about a second of them). */
const HISTORY = 1024;
/** The same packet again at the soonest, ms: the last one may still be on its way. */
const RESEND_GAP_MS = 20;
/** The most sent again each second, so that a connection that is full isn't filled further. */
const MOST_RESENT = 300;
/** Packets that go out at once. A bigger frame's others are spread out: routers drop long bursts. */
const BURST = 12;
/** How long a big frame's packets may take to go out, ms. */
const SPREAD_MS = 16;
/** davey's MediaType.VIDEO and Codec.H264 (const enums, written out). */
const MEDIA_VIDEO = 1;
const CODEC_H264 = 4;

/** The transport encryption video is sent with (what Discord's voice servers prefer). */
export const VIDEO_ENCRYPTION = 'aead_aes256_gcm_rtpsize';

/** The codecs for Select Protocol (voice op 1) on a connection that carries video. */
export const VIDEO_CODECS = [
  { name: 'opus', type: 'audio', priority: 1000, payload_type: OPUS_PT },
  { name: 'H264', type: 'video', priority: 1000, payload_type: H264_PT, rtx_payload_type: H264_RTX_PT, encode: true, decode: true },
];

export interface StreamVideo {
  width: number;
  height: number;
  fps: number;
}

/** The SSRCs the voice server gave a connection: its audio, its video, and resent video. */
export interface VideoSsrcs {
  audio: number;
  video: number;
  rtx: number;
}

/** An open voice connection to send video over. */
export interface VideoLink {
  udp: VoiceUDPSocket;
  key: Uint8Array;
  ssrcs: VideoSsrcs;
  /** The connection's packet counter: every packet under one key needs its own (audio shares it). */
  nextNonce(): number;
  dave(): DAVESession | undefined;
}

/** A packet sent, or about to be. */
interface Sent {
  seq: number;
  ts: number;
  marker: boolean;
  payload: Buffer;
  resentAt: number;
  /** How often the server has asked for it. */
  asked: number;
}

/** The SSRCs out of a voice server's Ready (op 2). */
export function videoSsrcs(ready: { ssrc: number; streams?: { ssrc?: number; rtx_ssrc?: number }[] }): VideoSsrcs {
  const s = ready.streams?.[0];
  return { audio: ready.ssrc, video: s?.ssrc ?? ready.ssrc + 1, rtx: s?.rtx_ssrc ?? ready.ssrc + 2 };
}

/** Voice op 12: the video being sent on a connection, or (without one) that there is none. */
export function videoAttributes(ids: VideoSsrcs, v: StreamVideo | undefined, maxBitrate: number): object {
  if (!v) return { audio_ssrc: ids.audio, video_ssrc: 0, rtx_ssrc: 0, streams: [] };
  return {
    audio_ssrc: ids.audio,
    video_ssrc: ids.video,
    rtx_ssrc: ids.rtx,
    streams: [{
      type: 'video', rid: '100', ssrc: ids.video, active: true, quality: 100, rtx_ssrc: ids.rtx,
      max_bitrate: maxBitrate, max_framerate: v.fps, max_resolution: { type: 'fixed', width: v.width, height: v.height },
    }],
  };
}

/**
 * Sends H.264 over a voice connection's UDP socket: each frame end-to-end encrypted with DAVE, cut
 * into RTP packets (payload 101), then transport encrypted. Packets the server says it missed are
 * sent again (payload 102): without them the picture stands still until the next keyframe. Also sends RTCP sender reports and reads
 * what the server reports back. Both the screenshare and the call's camera send through one of these;
 * the screenshare's sound too (the call's goes through @discordjs/voice).
 *
 * Events: 'feedback' (the server's bandwidth estimate in kbps or undefined, video packet loss 0..1
 * or undefined), 'keyframe' (a viewer cannot decode and asks for one).
 */
export class VideoSender extends EventEmitter {
  private link?: VideoLink;
  private seq = 0;
  /** For sender reports: totals sent, and the last frame's RTP time with its wall clock time. */
  private packets = 0;
  private octets = 0;
  private lastRtp = 0;
  private lastWall = 0;
  private reportTimer?: NodeJS.Timeout;
  private stats = { frames: 0, bytes: 0, dropped: 0, encrypted: 0, plain: 0 };
  /** Counters for the health readout (taken about once a second). */
  private second = { frames: 0, bytes: 0, dropped: 0, at: performance.now() };
  private received = new Map<string, number>();
  private lastReport = '';
  private lastRemb?: number;
  private rembFor = '';
  /** Share of our video packets the server reported lost in its last report (0..1). */
  private lastLoss?: number;
  private shapes = 0;
  private history: (Sent | undefined)[] = [];
  private queue: Sent[] = [];
  private queueTimer?: NodeJS.Timeout;
  /** When the queue should be empty. */
  private queueEnd = 0;
  private rtxSeq = 0;
  private resentFrom = 0;
  private resentSince = 0;
  private missed = { asked: 0, resent: 0, gone: 0, again: 0, lost: 0 };
  /** For the log: the longest time between two frames, as sent and as captured, and the biggest frame. */
  private longest = { sent: 0, captured: 0, packets: 0 };
  private before?: { sent: number; captured: number };
  /** Packets the server said have come and have not (its transport-wide feedback). */
  private arrived = { yes: 0, no: 0 };
  private audio = { seq: 0, ts: 0, packets: 0 };

  /** `tag` is the log's. */
  constructor(private readonly tag: string) {
    super();
  }

  /** Sends over this connection from now on. */
  attach(link: VideoLink): void {
    this.detach();
    this.link = link;
    this.seq = crypto.randomInt(65536);
    this.rtxSeq = crypto.randomInt(65536);
    this.audio = { seq: crypto.randomInt(65536), ts: crypto.randomInt(2 ** 32), packets: 0 };
    this.packets = this.octets = this.lastRtp = this.lastWall = this.shapes = 0;
    link.udp.on('message', this.onMessage);
    this.reportTimer = setInterval(() => this.sendReport(), 1000);
  }

  /** Already sending over this socket. */
  sendsOver(udp: VoiceUDPSocket): boolean {
    return this.link?.udp === udp;
  }

  /** The connection is gone (frames are dropped until there is another). */
  detach(): void {
    clearInterval(this.reportTimer);
    clearTimeout(this.queueTimer);
    this.queueTimer = undefined;
    this.queue = [];
    this.history = [];
    this.before = undefined;
    this.link?.udp.off('message', this.onMessage);
    this.link = undefined;
    this.lastRemb = undefined; // a new connection starts its estimates afresh
    this.lastLoss = undefined;
  }

  /**
   * Since the last call: frames and video kbps per second, frames dropped, and the server's
   * latest bandwidth estimate and video packet loss (for the health readout).
   */
  takeSecond(): { fps: number; kbps: number; dropped: number; estimateKbps?: number; loss?: number } {
    const s = this.second;
    const now = performance.now();
    const secs = Math.max(0.001, (now - s.at) / 1000);
    this.second = { frames: 0, bytes: 0, dropped: 0, at: now };
    return { fps: s.frames / secs, kbps: (s.bytes * 8) / 1000 / secs, dropped: s.dropped, estimateKbps: this.lastRemb, loss: this.lastLoss };
  }

  /** Frames and bytes sent since the last call (for the log). */
  takeStats(): { frames: number; kbps: number; dropped: number; detail: string } {
    const s = this.stats;
    this.stats = { frames: 0, bytes: 0, dropped: 0, encrypted: 0, plain: 0 };
    const sound = this.audio.packets;
    this.audio.packets = 0;
    const back = [...this.received].map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing';
    this.received = new Map();
    const { asked, resent, gone, again, lost } = this.missed;
    this.missed = { asked: 0, resent: 0, gone: 0, again: 0, lost: 0 };
    const { longest, arrived } = this;
    this.longest = { sent: 0, captured: 0, packets: 0 };
    this.arrived = { yes: 0, no: 0 };
    const d = this.link?.dave();
    const dave = d ? `DAVE v${d.protocolVersion} ${d.session?.ready ? 'ready' : 'not ready'}` : 'no DAVE';
    return { frames: s.frames, kbps: Math.round((s.bytes * 8) / 1000), dropped: s.dropped,
      detail: `${s.encrypted} frames E2E encrypted, ${s.plain} plain; ${sound} audio packets; ${dave}; longest gap ${Math.round(longest.sent)} ms sent, ${Math.round(longest.captured)} ms captured; biggest frame ${longest.packets} packets; ` +
        `${asked ? `asked for ${asked} packets again, sent ${resent}, ${gone} too old, ${again} asked for twice, ${lost} more often; ` : ''}` +
        `${arrived.yes || arrived.no ? `feedback: ${arrived.yes} came, ${arrived.no} did not; ` : ''}from server: ${back}; ` +
        `${this.lastReport || 'no reception report'}; estimate ${this.lastRemb !== undefined ? `${this.lastRemb} kbps for ${this.rembFor}` : '-'}` };
  }

  /**
   * Sends one encoded frame (an H.264 access unit, Annex B). `atMs` is when it was captured
   * (performance.now()), which sets its RTP timestamp. Dropped while not connected.
   */
  send(au: Buffer, atMs: number): void {
    const { link } = this;
    if (!link) {
      this.stats.dropped++;
      this.second.dropped++;
      return;
    }
    let frame = au;
    const dave = link.dave();
    if (dave && dave.protocolVersion !== 0 && dave.session?.ready) {
      try {
        frame = (dave.session as unknown as DaveyCore).encrypt(MEDIA_VIDEO as any, CODEC_H264 as any, au);
        this.stats.encrypted++;
        if (this.shapes++ < 2) log(this.tag, `frame shape: in ${describeAu(au)} | out ${describeAu(frame)} tail ${frame.subarray(-4).toString('hex')}`);
      } catch (e) {
        this.stats.dropped++;
        this.second.dropped++;
        return log(this.tag, `DAVE video encrypt failed: ${(e as Error).message}`);
      }
    }
    if (frame === au) this.stats.plain++;
    const now = performance.now();
    if (this.before) {
      this.longest.sent = Math.max(this.longest.sent, now - this.before.sent);
      this.longest.captured = Math.max(this.longest.captured, atMs - this.before.captured);
    }
    this.before = { sent: now, captured: atMs };
    const ts = Math.floor(atMs * 90) >>> 0; // 90 kHz video clock
    const packets = packetizeH264(frame);
    this.longest.packets = Math.max(this.longest.packets, packets.length);
    packets.forEach((payload, i) => {
      const p: Sent = { seq: this.seq, ts, marker: i === packets.length - 1, payload, resentAt: 0, asked: 0 };
      this.seq = (this.seq + 1) & 0xffff;
      this.queue.push(p);
    });
    this.queueEnd = performance.now() + SPREAD_MS;
    if (!this.queueTimer) this.flush(BURST);
    this.lastRtp = ts;
    this.lastWall = Date.now() - (performance.now() - atMs);
    this.stats.frames++;
    this.second.frames++;
  }

  /** Sends one Opus packet (20 ms) as the connection's sound. Dropped while not connected. */
  sendAudio(packet: Buffer): void {
    const { link, audio } = this;
    if (!link) return;
    let sound = packet;
    try {
      sound = link.dave()?.encrypt(packet) ?? packet; // as @discordjs/voice does for the call's
    } catch (e) {
      return log(this.tag, `DAVE audio encrypt failed: ${(e as Error).message}`);
    }
    const header = Buffer.alloc(12);
    header[0] = 0x80; // version 2
    header[1] = OPUS_PT;
    header.writeUInt16BE(audio.seq, 2);
    header.writeUInt32BE(audio.ts, 4);
    header.writeUInt32BE(link.ssrcs.audio, 8);
    audio.seq = (audio.seq + 1) & 0xffff;
    audio.ts = (audio.ts + 960) >>> 0; // 48 kHz
    audio.packets++;
    link.udp.send(this.seal(link, header, sound));
  }

  /** Sends the next `count` packets waiting, and the others bit by bit until `queueEnd`. */
  private flush(count: number): void {
    const { link } = this;
    this.queueTimer = undefined;
    if (!link) return;
    for (const p of this.queue.splice(0, count)) {
      this.history[p.seq & (HISTORY - 1)] = p;
      this.sendRtp(link, H264_PT, link.ssrcs.video, p.seq, p, p.payload);
      this.packets++;
      this.octets += p.payload.length;
      this.stats.bytes += p.payload.length;
      this.second.bytes += p.payload.length;
    }
    if (!this.queue.length) return;
    const from = performance.now();
    this.queueTimer = setTimeout(() => {
      // As many as belong to the time that went by: timers can be much later than asked.
      const now = performance.now();
      const share = (now - from) / Math.max(1, this.queueEnd - from);
      this.flush(Math.max(BURST, Math.ceil(this.queue.length * share)));
    }, 1);
  }

  /**
   * The server missed this packet: sends it again, as RFC 4588 has it (the old number first). If it is
   * asked for once more, that did not arrive or was not taken, so then just as it was the first
   * time. After that, or when it is gone, only a new keyframe gets the picture moving soon.
   */
  private resend(link: VideoLink, seq: number): void {
    const now = performance.now();
    this.missed.asked++;
    const p = this.history[seq & (HISTORY - 1)];
    if (p?.seq !== seq) {
      this.missed.gone++;
      this.emit('keyframe');
      return;
    }
    if (p.resentAt && now - p.resentAt < RESEND_GAP_MS) return;
    if (now - this.resentFrom > 1000) {
      this.resentFrom = now;
      this.resentSince = 0;
    }
    if (this.resentSince++ >= MOST_RESENT) return;
    p.resentAt = now;
    this.missed.resent++;
    p.asked++;
    if (p.asked === 2) this.missed.again++;
    if (p.asked === 3) {
      this.missed.lost++;
      this.emit('keyframe');
    }
    if (p.asked > 1) return this.sendRtp(link, H264_PT, link.ssrcs.video, p.seq, p, p.payload);
    this.sendRtp(link, H264_RTX_PT, link.ssrcs.rtx, this.rtxSeq, p, Buffer.concat([Buffer.from([seq >> 8, seq & 0xff]), p.payload]));
    this.rtxSeq = (this.rtxSeq + 1) & 0xffff;
  }

  private sendRtp(link: VideoLink, type: number, ssrc: number, seq: number, { ts, marker }: Sent, payload: Buffer): void {
    // Discord's own client puts a one-byte-form playout-delay extension (id 5, value 0) on every
    // video packet. Under rtpsize, only the 12-byte header plus the 4-byte BEDE preamble are
    // clear (authenticated); the extension body is encrypted as the start of the payload.
    const header = Buffer.alloc(16);
    header[0] = 0x90; // version 2, extension bit set
    header[1] = (marker ? 0x80 : 0) | type;
    header.writeUInt16BE(seq, 2);
    header.writeUInt32BE(ts, 4);
    header.writeUInt32BE(ssrc, 8);
    header[12] = 0xbe;
    header[13] = 0xde;
    header.writeUInt16BE(1, 14); // extension length: one 32-bit word
    link.udp.send(this.seal(link, header, Buffer.concat([PLAYOUT_DELAY, payload])));
  }

  /** aead_aes256_gcm_rtpsize: clear header (authenticated), encrypted rest + tag, then the 4-byte nonce. */
  private seal(link: VideoLink, clear: Buffer, secret: Buffer): Buffer {
    const nonce = Buffer.alloc(12);
    nonce.writeUInt32BE(link.nextNonce(), 0);
    const cipher = crypto.createCipheriv('aes-256-gcm', link.key, nonce);
    cipher.setAAD(clear);
    return Buffer.concat([clear, cipher.update(secret), cipher.final(), cipher.getAuthTag(), nonce.subarray(0, 4)]);
  }

  /**
   * What comes back from the server: RTCP feedback (byte 1 is the packet type, readable before
   * decryption). Counted for the log, and what asks for something is answered.
   */
  private readonly onMessage = (b: Buffer): void => {
    const { link } = this;
    if (!link || b.length < 8) return;
    const pt = b[1];
    const fmt = b[0] & 0x1f;
    const key = pt === 206 ? (fmt === 1 ? 'PLI' : fmt === 4 ? 'FIR' : `PSFB${fmt}`) : pt === 205 ? (fmt === 1 ? 'NACK' : `RTPFB${fmt}`) : pt >= 200 && pt <= 204 ? `RTCP${pt}` : b.length === 8 ? 'keepalive' : `other${pt}`;
    this.received.set(key, (this.received.get(key) ?? 0) + 1);
    if (key === 'PLI' || key === 'FIR') this.emit('keyframe');
    if (key === 'NACK') this.noteMissed(link, b);
    if (key === 'RTPFB15') this.noteArrived(link, b);
    this.noteRtcp(link, b, pt);
  };

  /** The reverse, for RTCP from the server (8-byte clear header). Undefined if it does not decrypt. */
  private open(link: VideoLink, b: Buffer, clearLen: number): Buffer | undefined {
    if (b.length < clearLen + 20) return undefined;
    try {
      const nonce = Buffer.alloc(12);
      b.copy(nonce, 0, b.length - 4);
      const d = crypto.createDecipheriv('aes-256-gcm', link.key, nonce);
      d.setAAD(b.subarray(0, clearLen));
      d.setAuthTag(b.subarray(b.length - 20, b.length - 4));
      return Buffer.concat([d.update(b.subarray(clearLen, b.length - 20)), d.final()]);
    } catch {
      return undefined;
    }
  }

  /**
   * RTCP sender report for the video SSRC: maps its RTP clock to wall clock time and gives the
   * totals sent. Receivers use it to time and sync the stream; sent every second while there is video.
   */
  private sendReport(): void {
    const { link } = this;
    if (!link || !this.lastWall) return;
    const header = Buffer.alloc(8);
    header[0] = 0x80; // version 2, no reception report blocks
    header[1] = 200; // SR
    header.writeUInt16BE(6, 2); // length in 32-bit words, minus one
    header.writeUInt32BE(link.ssrcs.video, 4);
    const body = Buffer.alloc(20);
    const ntp = this.lastWall / 1000 + 2208988800; // seconds since 1900
    body.writeUInt32BE(Math.floor(ntp) >>> 0, 0);
    body.writeUInt32BE(Math.floor((ntp % 1) * 2 ** 32) >>> 0, 4);
    body.writeUInt32BE(this.lastRtp >>> 0, 8);
    body.writeUInt32BE(this.packets >>> 0, 12);
    body.writeUInt32BE(this.octets >>> 0, 16);
    link.udp.send(this.seal(link, header, body));
  }

  /** A NACK: numbers of missed packets, each with 16 bits for those that follow it. */
  private noteMissed(link: VideoLink, b: Buffer): void {
    const body = this.open(link, b, 8);
    if (!body || body.length < 4 || body.readUInt32BE(0) !== link.ssrcs.video) return;
    const end = Math.min(body.length, b.readUInt16BE(2) * 4 - 4); // other reports may follow in the same packet
    for (let at = 4; at + 4 <= end; at += 4) {
      const first = body.readUInt16BE(at);
      const more = body.readUInt16BE(at + 2);
      this.resend(link, first);
      for (let i = 0; i < 16; i++) if (more & (1 << i)) this.resend(link, (first + 1 + i) & 0xffff);
    }
  }

  /** Transport-wide feedback: which packets came, as runs of one state or as lists of states (draft-holmer-rmcat-transport-wide-cc). */
  private noteArrived(link: VideoLink, b: Buffer): void {
    const body = this.open(link, b, 8);
    if (!body || body.length < 12) return;
    let left = body.readUInt16BE(6);
    for (let at = 12; left > 0 && at + 2 <= body.length; at += 2) {
      const chunk = body.readUInt16BE(at);
      const states = !(chunk & 0x8000) ? undefined : chunk & 0x4000
        ? Array.from({ length: 7 }, (_, i) => (chunk >> (12 - i * 2)) & 3) : Array.from({ length: 14 }, (_, i) => (chunk >> (13 - i)) & 1);
      if (!states) {
        const n = Math.min(left, chunk & 0x1fff);
        this.arrived[(chunk >> 13) & 3 ? 'yes' : 'no'] += n;
        left -= n;
      } else for (const s of states.slice(0, left)) {
        this.arrived[s ? 'yes' : 'no']++;
        left--;
      }
    }
  }

  /** For the log: the server's last reception report on our video and its bandwidth estimate. */
  private noteRtcp(link: VideoLink, b: Buffer, pt: number): void {
    if (pt === 201 && (b[0] & 0x1f) > 0) {
      const rr = this.open(link, b, 8);
      if (!rr) this.lastReport = 'reception report did not decrypt';
      else {
        const blocks: string[] = [];
        for (let at = 0; at + 24 <= rr.length && blocks.length < (b[0] & 0x1f); at += 24) {
          const ssrc = rr.readUInt32BE(at);
          const name = ssrc === link.ssrcs.video ? 'video' : ssrc === link.ssrcs.audio ? 'audio' : ssrc === link.ssrcs.rtx ? 'rtx' : String(ssrc);
          if (ssrc === link.ssrcs.video) {
            this.lastLoss = rr[at + 4] / 256; // fraction lost since the previous report
            this.emit('feedback', this.lastRemb, this.lastLoss);
          }
          blocks.push(`${name}: lost ${rr.readIntBE(at + 5, 3)}, highest seq ${rr.readUInt32BE(at + 8) & 0xffff}`);
        }
        this.lastReport = `reports (ours seq ${(this.seq - 1) & 0xffff}) ${blocks.join(' | ')}`;
      }
    } else if (pt === 206 && (b[0] & 0x1f) === 15) {
      const fb = this.open(link, b, 8);
      if (fb && fb.length >= 12 && fb.toString('latin1', 4, 8) === 'REMB') {
        const exp = fb[9] >> 2;
        const mant = ((fb[9] & 3) << 16) | (fb[10] << 8) | fb[11];
        this.lastRemb = Math.round((mant * 2 ** exp) / 1000);
        const n = fb[8];
        const ssrcs: string[] = [];
        for (let i = 0; i < n && 12 + i * 4 + 4 <= fb.length; i++) {
          const x = fb.readUInt32BE(12 + i * 4);
          ssrcs.push(x === link.ssrcs.video ? 'video' : x === link.ssrcs.audio ? 'audio' : String(x));
        }
        this.rembFor = ssrcs.join(',') || 'none listed';
        this.emit('feedback', this.lastRemb, this.lastLoss);
      }
    }
  }
}

/**
 * RTP payloads for one H.264 access unit (RFC 6184): NAL units that fit go whole; bigger ones are
 * split into FU-A fragments, whose first two bytes carry the NAL header's bits and start / end flags.
 */
export function packetizeH264(frame: Buffer): Buffer[] {
  const packets: Buffer[] = [];
  for (const nal of splitNals(frame)) {
    if (nal.length <= MAX_PAYLOAD) {
      packets.push(nal);
      continue;
    }
    const indicator = (nal[0] & 0xe0) | 28;
    const type = nal[0] & 0x1f;
    for (let at = 1; at < nal.length; at += MAX_PAYLOAD - 2) {
      const end = Math.min(nal.length, at + MAX_PAYLOAD - 2);
      const header = (at === 1 ? 0x80 : 0) | (end === nal.length ? 0x40 : 0) | type;
      packets.push(Buffer.concat([Buffer.from([indicator, header]), nal.subarray(at, end)]));
    }
  }
  return packets;
}

/**
 * NAL units of an Annex B access unit, without their start codes. The encoder output is normalised
 * to 4-byte start codes (see video/encoding/h264.ts), and DAVE keeps them while guaranteeing its ciphertext
 * never contains a start code, so splitting on 00 00 00 01 is exact.
 */
function splitNals(au: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let start = -1;
  for (let i = 0; i + 3 < au.length; i++) {
    if (au[i + 2] > 1) {
      i += 2;
      continue;
    }
    if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 0 && au[i + 3] === 1) {
      if (start >= 0 && i > start) out.push(au.subarray(start, i));
      start = i + 4;
      i += 3;
    }
  }
  if (start >= 0 && start < au.length) out.push(au.subarray(start));
  return out;
}

/** For the log: NAL types and sizes of an access unit, and its start code lengths. */
function describeAu(au: Buffer): string {
  const parts: string[] = [];
  let three = 0;
  let four = 0;
  for (let i = 0; i + 3 < au.length; i++) {
    if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 1) {
      if (i > 0 && au[i - 1] === 0) four++;
      else three++;
      parts.push(`${au[i + 3] & 0x1f}`);
      i += 2;
    }
  }
  return `${au.length} B, NAL types [${parts.slice(0, 12).join(',')}${parts.length > 12 ? ',…' : ''}], start codes 4-byte ${four} 3-byte ${three}`;
}
