import { EventEmitter } from 'node:events';
import { VoiceWebSocket, VoiceUDPSocket, DAVESession } from '@discordjs/voice';
import { DAVE_PROTOCOL_VERSION } from '@snazzah/davey';
import type { Gateway } from '../client/gateway';
import type { VoiceTarget } from '../client/directory';
import { log } from '../../shared';
import { VIDEO_CODECS, VIDEO_ENCRYPTION, videoAttributes, VideoSender, videoSsrcs, type StreamVideo, type VideoSsrcs } from './videoSender';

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

export type GoLiveState = 'off' | 'starting' | 'live' | 'error';

interface Media {
  ws: VoiceWebSocket;
  udp?: VoiceUDPSocket;
  ssrcs?: VideoSsrcs;
  dave?: DAVESession;
  clients: Set<string>;
  ready: boolean;
}

/**
 * Go Live (screen share) of a video track into the voice call this account is in, written from the
 * Discord voice protocol on the official @discordjs/voice sockets and its DAVE session.
 *
 * Main gateway: STREAM_CREATE (op 18) -> STREAM_CREATE / STREAM_SERVER_UPDATE dispatches name the
 * stream's media server. That server speaks the voice protocol with `video: true`; the video is
 * sent by `sender`, and so is the sound, if there is any.
 *
 * Events: 'state' (GoLiveState, message), 'viewers' (user ids).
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
  /** Sends the stream's frames and counts them. */
  readonly sender = new VideoSender('golive');
  private retryTimer?: NodeJS.Timeout;
  private retries = 0;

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
    const m: Media = { ws, clients: new Set(), ready: false };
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
      const ssrcs = m.ssrcs = videoSsrcs(d);
      if (!d.modes?.includes(VIDEO_ENCRYPTION)) return this.fail('the stream server offered no supported encryption', false);
      const udp = new VoiceUDPSocket({ ip: d.ip, port: d.port });
      m.udp = udp;
      udp.on('error', (e: Error) => log('golive', `udp error: ${e.message}`));
      udp.once('close', () => this.media === m && this.restart('media connection timed out'));
      udp.performIPDiscovery(ssrcs.audio).then((local) => {
        if (this.media !== m) return;
        m.ws.sendPacket({
          op: V.SELECT_PROTOCOL,
          d: {
            protocol: 'udp',
            codecs: VIDEO_CODECS,
            data: { address: local.ip, port: local.port, mode: VIDEO_ENCRYPTION },
          },
        } as any);
      }).catch((e: Error) => this.restart(`IP discovery failed: ${e.message}`));
    } else if (op === V.SESSION_DESCRIPTION) {
      if (!m.udp || !m.ssrcs) return;
      m.dave = this.createDave(m, d.dave_protocol_version ?? 0);
      m.ready = true;
      let nonce = 0;
      this.sender.attach({ udp: m.udp, key: Buffer.from(d.secret_key), ssrcs: m.ssrcs, dave: () => m.dave, nextNonce: () => (nonce = (nonce + 1) >>> 0) });
      this.retries = 0;
      clearTimeout(this.retryTimer);
      this.sendVideoAttributes();
      m.ws.sendPacket({ op: V.SPEAKING, d: { speaking: 2, delay: 0, ssrc: m.ssrcs.audio } } as any);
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
    if (!m?.ssrcs || !v) return;
    m.ws.sendPacket({ op: V.VIDEO, d: videoAttributes(m.ssrcs, v, 10_000_000) } as any);
  }

  private closeMedia(): void {
    const m = this.media;
    this.media = undefined;
    this.sender.detach();
    if (!m) return;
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
