import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { VoiceWebSocket, VoiceUDPSocket, DAVESession } from '@discordjs/voice';
import { DAVE_PROTOCOL_VERSION, type DAVESession as DaveyCore } from '@snazzah/davey';
import type { Gateway } from './gateway';
import type { VoiceTarget } from './directory';
import { log } from '../log';

/** Main gateway opcodes for Go Live. */
const OP_STREAM_CREATE = 18;
const OP_STREAM_DELETE = 19;
const OP_STREAM_SET_PAUSED = 22;

/** Voice gateway opcodes used here (v8). */
const V = {
  IDENTIFY: 0, SELECT_PROTOCOL: 1, READY: 2, SESSION_DESCRIPTION: 4, SPEAKING: 5, HELLO: 8,
  CLIENTS_CONNECT: 11, VIDEO: 12, CLIENT_DISCONNECT: 13,
  DAVE_PREPARE_TRANSITION: 21, DAVE_EXECUTE_TRANSITION: 22, DAVE_TRANSITION_READY: 23, DAVE_PREPARE_EPOCH: 24,
  MLS_EXTERNAL_SENDER: 25, MLS_KEY_PACKAGE: 26, MLS_PROPOSALS: 27, MLS_COMMIT_WELCOME: 28,
  MLS_ANNOUNCE_COMMIT_TRANSITION: 29, MLS_WELCOME: 30, MLS_INVALID_COMMIT_WELCOME: 31,
} as const;

const H264_PT = 101;
/** RFC 8285 one-byte element: id 5 (playout-delay), length 3 bytes, min/max delay 0. */
const PLAYOUT_DELAY = Buffer.from([0x51, 0x00, 0x00, 0x00]);
const H264_RTX_PT = 102;
/** Largest RTP payload; keeps packets under a typical path MTU after headers and encryption. */
const MAX_PAYLOAD = 1100;
/** davey's MediaType.VIDEO and Codec.H264 (const enums, written out). */
const MEDIA_VIDEO = 1;
const CODEC_H264 = 4;

export interface StreamVideo {
  width: number;
  height: number;
  fps: number;
}

export type GoLiveState = 'off' | 'starting' | 'live' | 'error';

interface Media {
  ws: VoiceWebSocket;
  udp?: VoiceUDPSocket;
  audioSsrc: number;
  videoSsrc: number;
  rtxSsrc: number;
  key?: Buffer;
  dave?: DAVESession;
  clients: Set<string>;
  seq: number;
  nonce: number;
  ready: boolean;
  /** For RTCP sender reports: totals sent, and the last frame's RTP time with its wall clock time. */
  packets: number;
  octets: number;
  lastRtp: number;
  lastWall: number;
  srTimer?: NodeJS.Timeout;
}

/**
 * Go Live (screen share) of a video track into the voice call this account is in, written from the
 * Discord voice protocol on the official @discordjs/voice sockets and its DAVE session.
 *
 * Main gateway: STREAM_CREATE (op 18) -> STREAM_CREATE / STREAM_SERVER_UPDATE dispatches name the
 * stream's media server. That server speaks the voice protocol with `video: true`; the video is
 * H.264 over RTP (payload 101), end-to-end encrypted per frame with DAVE, then transport encrypted
 * (aead_aes256_gcm_rtpsize). No audio is sent in the stream.
 *
 * Events: 'state' (GoLiveState, message), 'viewers' (user ids), 'feedback' (the server's
 * bandwidth estimate in kbps or undefined, video packet loss 0..1 or undefined).
 */
export class GoLive extends EventEmitter {
  private target?: VoiceTarget;
  private video?: StreamVideo;
  private streamKey = '';
  private voiceSession?: string;
  private rtcServerId?: string;
  private server?: { endpoint: string; token: string };
  private media?: Media;
  private _state: GoLiveState = 'off';
  private retryTimer?: NodeJS.Timeout;
  private retries = 0;
  private startedAt = 0;
  private stats = { frames: 0, bytes: 0, dropped: 0, encrypted: 0, plain: 0 };
  private feedback = new Map<string, number>();
  private lastReport = '';
  private lastRemb?: number;
  private rembFor = '';
  /** Counters for the health readout (taken about once a second). */
  private second = { frames: 0, bytes: 0, dropped: 0, at: performance.now() };
  /** Share of our video packets the server reported lost in its last report (0..1). */
  private lastLoss?: number;

  constructor(private readonly gateway: Gateway) {
    super();
    gateway.on('dispatch', (t: string, d: any) => this.onDispatch(t, d));
    // A new gateway session ends streams: start again if we were live.
    gateway.on('ready', () => this.target && this.restart('new gateway session'));
  }

  /** The live stream's key (for its preview image), or '' when not streaming. */
  get key(): string {
    return this.streamKey;
  }

  get state(): GoLiveState {
    return this._state;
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
    const m = this.media;
    const dave = m?.dave ? `DAVE v${m.dave.protocolVersion} ${m.dave.session?.ready ? 'ready' : 'not ready'}` : 'no DAVE';
    return { frames: s.frames, kbps: Math.round((s.bytes * 8) / 1000), dropped: s.dropped,
      detail: `${s.encrypted} frames E2E encrypted, ${s.plain} plain; ${dave}; ${m?.clients.size ?? 0} other clients; ` +
        `from server: ${[...this.takeFeedback()].map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing'}; ` +
        `${this.lastReport || 'no reception report'}; estimate ${this.lastRemb !== undefined ? `${this.lastRemb} kbps for ${this.rembFor}` : '-'}` };
  }

  private takeFeedback(): Map<string, number> {
    const f = this.feedback;
    this.feedback = new Map();
    return f;
  }

  /** Starts streaming into the call in `target` (this account must already be in it). */
  start(target: VoiceTarget, video: StreamVideo): void {
    this.stop(false);
    this.target = target;
    this.video = video;
    this.retries = 0;
    this.begin();
  }

  /** Changes the announced resolution / frame rate while live. */
  setVideo(video: StreamVideo): void {
    this.video = video;
    if (this.media?.ready) this.sendVideoAttributes();
  }

  /** Ends the stream. */
  stop(announce = true): void {
    clearTimeout(this.retryTimer);
    const wasLive = !!this.target;
    if (this.streamKey && this.gateway.userId) this.gateway.send(OP_STREAM_DELETE, { stream_key: this.streamKey });
    this.closeMedia();
    this.target = undefined;
    this.streamKey = '';
    this.rtcServerId = undefined;
    this.server = undefined;
    if (wasLive) log('golive', 'stream ended');
    if (announce && wasLive) this.setState('off', 'Not screensharing');
  }

  /**
   * Sends one encoded frame (an H.264 access unit, Annex B). `atMs` is when it was captured
   * (performance.now()), which sets its RTP timestamp. Dropped while not connected.
   */
  sendFrame(au: Buffer, atMs: number): void {
    const m = this.media;
    if (!m?.ready || !m.udp || !m.key) {
      this.stats.dropped++;
      this.second.dropped++;
      return;
    }
    let frame = au;
    const dave = m.dave;
    if (dave && dave.protocolVersion !== 0 && dave.session?.ready) {
      try {
        frame = (dave.session as unknown as DaveyCore).encrypt(MEDIA_VIDEO as any, CODEC_H264 as any, au);
        this.stats.encrypted++;
        if (this.stats.encrypted <= 2) log('golive', `frame shape: in ${describeAu(au)} | out ${describeAu(frame)} tail ${frame.subarray(-4).toString('hex')}`);
      } catch (e) {
        this.stats.dropped++;
        this.second.dropped++;
        return log('golive', `DAVE video encrypt failed: ${(e as Error).message}`);
      }
    }
    if (frame === au) this.stats.plain++;
    const ts = Math.floor(atMs * 90) >>> 0; // 90 kHz video clock
    const packets = packetizeH264(frame);
    packets.forEach((payload, i) => this.sendRtp(m, payload, ts, i === packets.length - 1));
    m.lastRtp = ts;
    m.lastWall = Date.now() - (performance.now() - atMs);
    this.stats.frames++;
    this.second.frames++;
  }

  private sendRtp(m: Media, payload: Buffer, ts: number, marker: boolean): void {
    // Discord's own client puts a one-byte-form playout-delay extension (id 5, value 0) on every
    // video packet. Under rtpsize, only the 12-byte header plus the 4-byte BEDE preamble are
    // clear (authenticated); the extension body is encrypted as the start of the payload.
    const header = Buffer.alloc(16);
    header[0] = 0x90; // version 2, extension bit set
    header[1] = (marker ? 0x80 : 0) | H264_PT;
    header.writeUInt16BE(m.seq, 2);
    header.writeUInt32BE(ts, 4);
    header.writeUInt32BE(m.videoSsrc, 8);
    header[12] = 0xbe;
    header[13] = 0xde;
    header.writeUInt16BE(1, 14); // extension length: one 32-bit word
    m.seq = (m.seq + 1) & 0xffff;
    m.udp!.send(this.seal(m, header, Buffer.concat([PLAYOUT_DELAY, payload])));
    m.packets++;
    m.octets += payload.length;
    this.stats.bytes += payload.length;
    this.second.bytes += payload.length;
  }

  /** aead_aes256_gcm_rtpsize: clear header (authenticated), encrypted rest + tag, then the 4-byte nonce. */
  private seal(m: Media, clear: Buffer, secret: Buffer): Buffer {
    m.nonce = (m.nonce + 1) >>> 0;
    const nonce = Buffer.alloc(12);
    nonce.writeUInt32BE(m.nonce, 0);
    const cipher = crypto.createCipheriv('aes-256-gcm', m.key!, nonce);
    cipher.setAAD(clear);
    return Buffer.concat([clear, cipher.update(secret), cipher.final(), cipher.getAuthTag(), nonce.subarray(0, 4)]);
  }

  /** The reverse, for RTCP from the server (8-byte clear header). Undefined if it does not decrypt. */
  private open(m: Media, b: Buffer, clearLen: number): Buffer | undefined {
    if (!m.key || b.length < clearLen + 20) return undefined;
    try {
      const nonce = Buffer.alloc(12);
      b.copy(nonce, 0, b.length - 4);
      const d = crypto.createDecipheriv('aes-256-gcm', m.key, nonce);
      d.setAAD(b.subarray(0, clearLen));
      d.setAuthTag(b.subarray(b.length - 20, b.length - 4));
      return Buffer.concat([d.update(b.subarray(clearLen, b.length - 20)), d.final()]);
    } catch {
      return undefined;
    }
  }

  /**
   * RTCP sender report for the video SSRC: maps its RTP clock to wall clock time and gives the
   * totals sent. Receivers use it to time and sync the stream; sent every second while live.
   */
  private sendSenderReport(m: Media): void {
    if (!m.ready || !m.udp || !m.key || !m.lastWall) return;
    const header = Buffer.alloc(8);
    header[0] = 0x80; // version 2, no reception report blocks
    header[1] = 200; // SR
    header.writeUInt16BE(6, 2); // length in 32-bit words, minus one
    header.writeUInt32BE(m.videoSsrc, 4);
    const body = Buffer.alloc(20);
    const ntp = m.lastWall / 1000 + 2208988800; // seconds since 1900
    body.writeUInt32BE(Math.floor(ntp) >>> 0, 0);
    body.writeUInt32BE(Math.floor((ntp % 1) * 2 ** 32) >>> 0, 4);
    body.writeUInt32BE(m.lastRtp >>> 0, 8);
    body.writeUInt32BE(m.packets >>> 0, 12);
    body.writeUInt32BE(m.octets >>> 0, 16);
    m.udp.send(this.seal(m, header, body));
  }

  /** For the log: the server's last reception report on our video and its bandwidth estimate. */
  private noteRtcp(m: Media, b: Buffer): void {
    const pt = b[1];
    if (pt === 201 && (b[0] & 0x1f) > 0) {
      const rr = this.open(m, b, 8);
      if (!rr) this.lastReport = 'reception report did not decrypt';
      else {
        const blocks: string[] = [];
        for (let at = 0; at + 24 <= rr.length && blocks.length < (b[0] & 0x1f); at += 24) {
          const ssrc = rr.readUInt32BE(at);
          const name = ssrc === m.videoSsrc ? 'video' : ssrc === m.audioSsrc ? 'audio' : ssrc === m.rtxSsrc ? 'rtx' : String(ssrc);
          if (ssrc === m.videoSsrc) {
            this.lastLoss = rr[at + 4] / 256; // fraction lost since the previous report
            this.emit('feedback', this.lastRemb, this.lastLoss);
          }
          blocks.push(`${name}: lost ${rr.readIntBE(at + 5, 3)}, highest seq ${rr.readUInt32BE(at + 8) & 0xffff}`);
        }
        this.lastReport = `reports (ours seq ${(m.seq - 1) & 0xffff}) ${blocks.join(' | ')}`;
      }
    } else if (pt === 206 && (b[0] & 0x1f) === 15) {
      const fb = this.open(m, b, 8);
      if (fb && fb.length >= 12 && fb.toString('latin1', 4, 8) === 'REMB') {
        const exp = fb[9] >> 2;
        const mant = ((fb[9] & 3) << 16) | (fb[10] << 8) | fb[11];
        this.lastRemb = Math.round((mant * 2 ** exp) / 1000);
        const n = fb[8];
        const ssrcs: string[] = [];
        for (let i = 0; i < n && 12 + i * 4 + 4 <= fb.length; i++) {
          const x = fb.readUInt32BE(12 + i * 4);
          ssrcs.push(x === m.videoSsrc ? 'video' : x === m.audioSsrc ? 'audio' : String(x));
        }
        this.rembFor = ssrcs.join(',') || 'none listed';
        this.emit('feedback', this.lastRemb, this.lastLoss);
      }
    }
  }

  private setState(s: GoLiveState, message: string): void {
    this._state = s;
    this.emit('state', s, message);
  }

  private begin(): void {
    const target = this.target!;
    const me = this.gateway.userId;
    const type = target.guildId ? 'guild' : 'call';
    this.streamKey = target.guildId ? `guild:${target.guildId}:${target.id}:${me}` : `call:${target.id}:${me}`;
    this.rtcServerId = undefined;
    this.server = undefined;
    this.startedAt = Date.now();
    this.setState('starting', 'Starting screenshare…');
    log('golive', `start ${type} stream in "${target.name}" ${this.video!.width}x${this.video!.height} ${this.video!.fps} fps`);
    this.gateway.send(OP_STREAM_CREATE, { type, guild_id: target.guildId, channel_id: target.id, preferred_region: null });
    this.gateway.send(OP_STREAM_SET_PAUSED, { stream_key: this.streamKey, paused: false });
    // Nothing back from Discord (no permission, not in the call): give up instead of hanging.
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this._state === 'starting') this.fail('Discord did not start the stream (are you in the call, with the Video permission?)', false);
    }, 15000);
  }

  private onDispatch(t: string, d: any): void {
    if (t === 'VOICE_STATE_UPDATE' && d.user_id === this.gateway.userId) {
      this.voiceSession = d.channel_id ? d.session_id : undefined;
      // Left the call or moved: the stream belonged to the old channel.
      if (this.target && d.channel_id !== this.target.id) {
        this.stop(false);
        this.setState('off', 'Stream ended (left the call)');
      }
      return;
    }
    if (!this.target || !d?.stream_key || d.stream_key !== this.streamKey) return;
    if (t === 'STREAM_CREATE') {
      this.rtcServerId = d.rtc_server_id;
      this.emit('viewers', d.viewer_ids ?? []);
      this.connectMedia();
    } else if (t === 'STREAM_SERVER_UPDATE') {
      this.server = { endpoint: d.endpoint, token: d.token };
      this.connectMedia();
    } else if (t === 'STREAM_UPDATE') {
      this.emit('viewers', d.viewer_ids ?? []);
    } else if (t === 'STREAM_DELETE') {
      log('golive', `stream deleted by Discord: ${d.reason ?? '-'}${d.unavailable ? ' (unavailable)' : ''}`);
      const reason = d.reason === 'stream_full' ? 'the stream is full' : d.reason === 'unauthorized' ? 'not allowed to stream here' : d.reason;
      this.closeMedia();
      this.streamKey = '';
      if (d.unavailable) this.restart('server unavailable');
      else {
        this.target = undefined;
        this.setState('off', reason && reason !== 'user_requested' ? `Stream ended: ${reason}` : 'Not screensharing');
      }
    }
  }

  /** Once the stream server and token are known, opens its voice-protocol connection. */
  private connectMedia(): void {
    if (!this.rtcServerId || !this.server || !this.voiceSession || this.media) return;
    const { endpoint, token } = this.server;
    log('golive', `media server ${endpoint.split(':')[0]}`);
    const ws = new VoiceWebSocket(`wss://${endpoint}?v=8`, false);
    const m: Media = { ws, audioSsrc: 0, videoSsrc: 0, rtxSsrc: 0, clients: new Set(), seq: crypto.randomInt(65536), nonce: 0, ready: false,
      packets: 0, octets: 0, lastRtp: 0, lastWall: 0 };
    this.media = m;
    ws.on('error', (e: Error) => log('golive', `socket error: ${e?.message ?? e}`));
    ws.once('open', () => {
      ws.sendPacket({
        op: V.IDENTIFY,
        d: {
          server_id: this.rtcServerId,
          user_id: this.gateway.userId,
          session_id: this.voiceSession,
          token,
          video: true,
          streams: [{ type: 'screen', rid: '100', quality: 100 }],
          max_dave_protocol_version: DAVE_PROTOCOL_VERSION ?? 0,
        },
      } as any);
    });
    ws.on('close', (e: { code: number }) => {
      if (this.media !== m) return;
      log('golive', `media socket closed (${e?.code})`);
      this.closeMedia();
      if (e?.code === 4014 || e?.code === 4004) return this.fail('Stream ended by Discord', false);
      this.restart(`media socket closed (${e?.code})`);
    });
    ws.on('packet', (p: any) => this.onPacket(m, p));
    ws.on('binary', (msg: { op: number; payload: Buffer }) => this.onBinary(m, msg));
  }

  private onPacket(m: Media, p: any): void {
    if (this.media !== m) return;
    const { op, d } = p;
    if (op !== 6) log('golive', `<< op ${op} ${op === V.SESSION_DESCRIPTION ? JSON.stringify({ ...d, secret_key: '[redacted]' }) : JSON.stringify(d ?? null).slice(0, 300)}`);
    if (op === V.HELLO) m.ws.setHeartbeatInterval(d.heartbeat_interval);
    else if (op === V.READY) {
      const s = d.streams?.[0];
      m.audioSsrc = d.ssrc;
      m.videoSsrc = s?.ssrc ?? d.ssrc + 1;
      m.rtxSsrc = s?.rtx_ssrc ?? d.ssrc + 2;
      if (!d.modes?.includes('aead_aes256_gcm_rtpsize')) return this.fail('the stream server offered no supported encryption', false);
      const udp = new VoiceUDPSocket({ ip: d.ip, port: d.port });
      m.udp = udp;
      udp.on('error', (e: Error) => log('golive', `udp error: ${e.message}`));
      // What comes back from the media server: RTCP feedback (byte 1 is the packet type, readable
      // before decryption). Counted for the log: picture loss / NACK requests show a viewer in trouble.
      (udp as any).socket?.on('message', (b: Buffer) => {
        if (b.length < 8) return;
        const pt = b[1];
        const fmt = b[0] & 0x1f;
        const key = pt === 206 ? (fmt === 1 ? 'PLI' : fmt === 4 ? 'FIR' : `PSFB${fmt}`) : pt === 205 ? (fmt === 1 ? 'NACK' : `RTPFB${fmt}`) : pt >= 200 && pt <= 204 ? `RTCP${pt}` : b.length === 8 ? 'keepalive' : `other${pt}`;
        this.feedback.set(key, (this.feedback.get(key) ?? 0) + 1);
        if (this.media === m) this.noteRtcp(m, b);
      });
      udp.once('close', () => this.media === m && this.restart('media connection timed out'));
      udp.performIPDiscovery(m.audioSsrc).then((local) => {
        if (this.media !== m) return;
        m.ws.sendPacket({
          op: V.SELECT_PROTOCOL,
          d: {
            protocol: 'udp',
            codecs: [
              { name: 'opus', type: 'audio', priority: 1000, payload_type: 120 },
              { name: 'H264', type: 'video', priority: 1000, payload_type: H264_PT, rtx_payload_type: H264_RTX_PT, encode: true, decode: true },
            ],
            data: { address: local.ip, port: local.port, mode: 'aead_aes256_gcm_rtpsize' },
          },
        } as any);
      }).catch((e: Error) => this.restart(`IP discovery failed: ${e.message}`));
    } else if (op === V.SESSION_DESCRIPTION) {
      m.key = Buffer.from(d.secret_key);
      m.dave = this.createDave(m, d.dave_protocol_version ?? 0);
      m.ready = true;
      m.srTimer = setInterval(() => this.sendSenderReport(m), 1000);
      this.retries = 0;
      clearTimeout(this.retryTimer);
      this.sendVideoAttributes();
      m.ws.sendPacket({ op: V.SPEAKING, d: { speaking: 2, delay: 0, ssrc: m.audioSsrc } } as any);
      log('golive', `live (${d.mode}, ${m.dave?.protocolVersion ? `DAVE v${m.dave.protocolVersion}` : 'no DAVE'})`);
      this.setState('live', 'Screensharing');
    } else if (op === V.CLIENTS_CONNECT) for (const id of d.user_ids ?? []) m.clients.add(id);
    else if (op === V.CLIENT_DISCONNECT) m.clients.delete(d.user_id);
    else if (m.dave) {
      if (op === V.DAVE_PREPARE_TRANSITION) {
        if (m.dave.prepareTransition(d)) m.ws.sendPacket({ op: V.DAVE_TRANSITION_READY, d: { transition_id: d.transition_id } } as any);
      } else if (op === V.DAVE_EXECUTE_TRANSITION) m.dave.executeTransition(d.transition_id);
      else if (op === V.DAVE_PREPARE_EPOCH) m.dave.prepareEpoch(d);
    }
  }

  private onBinary(m: Media, { op, payload }: { op: number; payload: Buffer }): void {
    const dave = m.dave;
    log('golive', `<< binary op ${op} (${payload.length} bytes)${dave ? '' : ' before DAVE was set up: ignored'}`);
    if (this.media !== m || !dave) return;
    try {
      if (op === V.MLS_EXTERNAL_SENDER) dave.setExternalSender(payload);
      else if (op === V.MLS_PROPOSALS) {
        const out = dave.processProposals(payload, m.clients);
        if (out) m.ws.sendBinaryMessage(V.MLS_COMMIT_WELCOME as any, out);
      } else if (op === V.MLS_ANNOUNCE_COMMIT_TRANSITION || op === V.MLS_WELCOME) {
        const { transitionId, success } = op === V.MLS_WELCOME ? dave.processWelcome(payload) : dave.processCommit(payload);
        if (success && transitionId !== 0) m.ws.sendPacket({ op: V.DAVE_TRANSITION_READY, d: { transition_id: transitionId } } as any);
      }
    } catch (e) {
      log('golive', `DAVE: ${(e as Error).message}`);
    }
  }

  /** The stream's own DAVE group: its channel id is the stream server id minus one. */
  private createDave(m: Media, version: number): DAVESession {
    const channelId = (BigInt(this.rtcServerId!) - 1n).toString();
    const dave = new DAVESession(version, this.gateway.userId, channelId, {});
    dave.on('error', (e: Error) => log('golive', `DAVE error: ${e.message}`));
    dave.on('debug', (msg: string) => log('golive', `DAVE: ${msg}`));
    dave.on('keyPackage', (kp: Buffer) => m.ws.sendBinaryMessage(V.MLS_KEY_PACKAGE as any, kp));
    dave.on('invalidateTransition', (id: number) =>
      m.ws.sendPacket({ op: V.MLS_INVALID_COMMIT_WELCOME, d: { transition_id: id } } as any));
    dave.reinit();
    return dave;
  }

  private sendVideoAttributes(): void {
    const m = this.media;
    const v = this.video;
    if (!m || !v) return;
    m.ws.sendPacket({
      op: V.VIDEO,
      d: {
        audio_ssrc: m.audioSsrc,
        video_ssrc: m.videoSsrc,
        rtx_ssrc: m.rtxSsrc,
        streams: [{
          type: 'video', rid: '100', ssrc: m.videoSsrc, active: true, quality: 100, rtx_ssrc: m.rtxSsrc,
          max_bitrate: 10_000_000, max_framerate: v.fps, max_resolution: { type: 'fixed', width: v.width, height: v.height },
        }],
      },
    } as any);
  }

  private closeMedia(): void {
    const m = this.media;
    this.media = undefined;
    this.lastRemb = undefined; // a new media connection starts its estimates afresh
    this.lastLoss = undefined;
    if (!m) return;
    clearInterval(m.srTimer);
    try {
      m.udp?.destroy();
    } catch {
      // already closed
    }
    try {
      m.ws.destroy();
    } catch {
      // already closed
    }
  }

  /** Connection trouble: start the stream again (a few times, with backoff). */
  private restart(why: string): void {
    if (!this.target) return;
    this.closeMedia();
    if (this.streamKey) this.gateway.send(OP_STREAM_DELETE, { stream_key: this.streamKey });
    this.streamKey = '';
    if (this.retries >= 5) return this.fail(`Stream lost (${why})`, false);
    const delay = Math.min(30000, 2000 * 2 ** this.retries++);
    log('golive', `${why}: going live again in ${delay} ms`);
    this.setState('starting', 'Stream reconnecting…');
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.target && this.begin(), delay);
  }

  private fail(message: string, retry: boolean): void {
    log('golive', `failed: ${message}`);
    if (retry) return this.restart(message);
    this.stop(false);
    this.setState('error', message);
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
