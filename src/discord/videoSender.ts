import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { DAVESession, VoiceUDPSocket } from '@discordjs/voice';
import type { DAVESession as DaveyCore } from '@snazzah/davey';
import { log } from '../shared';

const H264_PT = 101;
const H264_RTX_PT = 102;
/** RFC 8285 one-byte element: id 5 (playout-delay), length 3 bytes, min/max delay 0. */
const PLAYOUT_DELAY = Buffer.from([0x51, 0x00, 0x00, 0x00]);
/** Largest RTP payload; keeps packets under a typical path MTU after headers and encryption. */
const MAX_PAYLOAD = 1100;
/** davey's MediaType.VIDEO and Codec.H264 (const enums, written out). */
const MEDIA_VIDEO = 1;
const CODEC_H264 = 4;

/** The transport encryption video is sent with (what Discord's voice servers prefer). */
export const VIDEO_ENCRYPTION = 'aead_aes256_gcm_rtpsize';

/** The codecs for Select Protocol (voice op 1) on a connection that carries video. */
export const VIDEO_CODECS = [
  { name: 'opus', type: 'audio', priority: 1000, payload_type: 120 },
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
 * into RTP packets (payload 101), then transport encrypted. Also sends RTCP sender reports and reads
 * what the server reports back. Both the screenshare and the call's camera send through one of these.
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

  /** `tag` is the log's. */
  constructor(private readonly tag: string) {
    super();
  }

  /** Sends over this connection from now on. */
  attach(link: VideoLink): void {
    this.detach();
    this.link = link;
    this.seq = crypto.randomInt(65536);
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
    const back = [...this.received].map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing';
    this.received = new Map();
    const d = this.link?.dave();
    const dave = d ? `DAVE v${d.protocolVersion} ${d.session?.ready ? 'ready' : 'not ready'}` : 'no DAVE';
    return { frames: s.frames, kbps: Math.round((s.bytes * 8) / 1000), dropped: s.dropped,
      detail: `${s.encrypted} frames E2E encrypted, ${s.plain} plain; ${dave}; from server: ${back}; ` +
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
    const ts = Math.floor(atMs * 90) >>> 0; // 90 kHz video clock
    const packets = packetizeH264(frame);
    packets.forEach((payload, i) => this.sendRtp(link, payload, ts, i === packets.length - 1));
    this.lastRtp = ts;
    this.lastWall = Date.now() - (performance.now() - atMs);
    this.stats.frames++;
    this.second.frames++;
  }

  private sendRtp(link: VideoLink, payload: Buffer, ts: number, marker: boolean): void {
    // Discord's own client puts a one-byte-form playout-delay extension (id 5, value 0) on every
    // video packet. Under rtpsize, only the 12-byte header plus the 4-byte BEDE preamble are
    // clear (authenticated); the extension body is encrypted as the start of the payload.
    const header = Buffer.alloc(16);
    header[0] = 0x90; // version 2, extension bit set
    header[1] = (marker ? 0x80 : 0) | H264_PT;
    header.writeUInt16BE(this.seq, 2);
    header.writeUInt32BE(ts, 4);
    header.writeUInt32BE(link.ssrcs.video, 8);
    header[12] = 0xbe;
    header[13] = 0xde;
    header.writeUInt16BE(1, 14); // extension length: one 32-bit word
    this.seq = (this.seq + 1) & 0xffff;
    link.udp.send(this.seal(link, header, Buffer.concat([PLAYOUT_DELAY, payload])));
    this.packets++;
    this.octets += payload.length;
    this.stats.bytes += payload.length;
    this.second.bytes += payload.length;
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
   * decryption). Counted for the log: picture loss / NACK requests show a viewer in trouble.
   */
  private readonly onMessage = (b: Buffer): void => {
    const { link } = this;
    if (!link || b.length < 8) return;
    const pt = b[1];
    const fmt = b[0] & 0x1f;
    const key = pt === 206 ? (fmt === 1 ? 'PLI' : fmt === 4 ? 'FIR' : `PSFB${fmt}`) : pt === 205 ? (fmt === 1 ? 'NACK' : `RTPFB${fmt}`) : pt >= 200 && pt <= 204 ? `RTCP${pt}` : b.length === 8 ? 'keepalive' : `other${pt}`;
    this.received.set(key, (this.received.get(key) ?? 0) + 1);
    if (key === 'PLI' || key === 'FIR') this.emit('keyframe');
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
 * to 4-byte start codes (see video/h264.ts), and DAVE keeps them while guaranteeing its ciphertext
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
