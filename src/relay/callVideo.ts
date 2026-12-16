import type { VoiceConnection } from '@discordjs/voice';
import { VIDEO_CODECS, VIDEO_ENCRYPTION, videoAttributes, VideoSender, videoSsrcs, type StreamVideo, type VideoSsrcs } from '../discord';
import { log } from '../shared';

/** Voice gateway opcodes used here (v8). */
const V = { IDENTIFY: 0, SELECT_PROTOCOL: 1, READY: 2, VIDEO: 12, MEDIA_SINK_WANTS: 15 } as const;
/** What Discord's clients send a camera at, at most. */
const MAX_BITRATE = 2_500_000;
/** NetworkingStatusCode.Ready (a const enum in the library, written out). */
const NETWORKING_READY = 4;

interface Packet {
  op: number;
  d: any;
}

/**
 * The account's camera in the call. Its video goes over the call's own voice connection, next to the
 * audio, which @discordjs/voice opens for audio only: this adds what Discord's clients say when
 * connecting (that there may be video, and H.264) and then sends the video itself.
 *
 * Switching the camera on or off never reconnects the audio. The camera also has to be announced
 * to the main gateway (`self_video` in the voice state), which the relay does.
 */
export class CallVideo {
  readonly sender = new VideoSender('camera');
  /** What is being sent; undefined while the camera is off. */
  private video?: StreamVideo;
  private networking?: any;
  private ws?: any;
  private ssrcs?: VideoSsrcs;
  /** Said when connecting: off after a server refused a connection that offered video. */
  private offered = true;
  private wasReady = false;

  /** The voice server refused the connection with video: connect again (it will be without). */
  onRefused: () => void = () => {};

  get on(): boolean {
    return !!this.video;
  }

  /** Looks after a new voice connection. */
  watch(conn: VoiceConnection): void {
    conn.on('stateChange', (_old, s) => this.follow((s as any).networking));
  }

  /** Switches the camera on (or to another size), or off. */
  set(video: StreamVideo | undefined): void {
    this.video = video;
    this.announce();
    this.connect();
  }

  send(au: Buffer, atMs: number): void {
    if (this.video) this.sender.send(au, atMs);
  }

  /** The voice connection got a new network connection (or lost it). */
  private follow(networking: any): void {
    if (networking === this.networking) return;
    this.networking = networking;
    this.ssrcs = undefined;
    this.wasReady = false;
    this.sender.detach();
    if (!networking) return;
    this.hook(networking.state?.ws);
    networking.on('stateChange', (_old: unknown, s: any) => {
      if (networking !== this.networking) return;
      this.hook(s.ws); // resuming opens another socket
      if (s.code === NETWORKING_READY) {
        this.wasReady = true;
        if (this.video) this.announce();
      }
      this.connect();
    });
    networking.on('close', (code: number) => {
      // 4xxx before it ever worked: this server may not take the video part. Audio comes first.
      if (networking !== this.networking || this.wasReady || !this.offered || ![4001, 4002, 4012, 4020].includes(code)) return;
      log('camera', `the voice server refused a connection with video (${code}); connecting without`);
      this.offered = false;
      setImmediate(() => this.onRefused());
    });
  }

  /** Adds the video parts to what the library says on this socket. */
  private hook(ws: any): void {
    if (!ws || ws === this.ws) return;
    this.ws = ws;
    if (!this.offered) return;
    const send = ws.sendPacket.bind(ws);
    ws.sendPacket = (p: Packet) => {
      if (p.op === V.IDENTIFY) p = { ...p, d: { ...p.d, video: true, streams: [{ type: 'video', rid: '100', quality: 100 }] } };
      else if (p.op === V.SELECT_PROTOCOL) p = { ...p, d: { ...p.d, codecs: VIDEO_CODECS } };
      send(p);
      // Others' cameras are not shown here, so the server need not send them.
      if (p.op === V.SELECT_PROTOCOL) send({ op: V.MEDIA_SINK_WANTS, d: { any: 0 } });
    };
    ws.on('packet', (p: Packet) => {
      if (p.op === V.READY) this.ssrcs = videoSsrcs(p.d);
    });
  }

  /** Tells the voice server (and so everyone in the call) what video there is. */
  private announce(): void {
    const state = this.networking?.state;
    if (state?.code !== NETWORKING_READY || !this.ssrcs || !this.offered) return;
    state.ws.sendPacket({ op: V.VIDEO, d: videoAttributes(this.ssrcs, this.video, MAX_BITRATE) });
  }

  /** Points the sender at the connection while it is up and the camera is on. */
  private connect(): void {
    const state = this.networking?.state;
    const data = state?.code === NETWORKING_READY ? state.connectionData : undefined;
    if (!data || !this.video || !this.ssrcs || !this.offered) return this.sender.detach();
    if (data.encryptionMode !== VIDEO_ENCRYPTION) {
      log('camera', `not sent: the voice server uses ${data.encryptionMode}`);
      return this.sender.detach();
    }
    if (this.sender.sendsOver(state.udp)) return;
    this.sender.attach({
      udp: state.udp,
      key: data.secretKey,
      ssrcs: this.ssrcs,
      dave: () => this.networking?.state?.dave,
      // The library counts the audio's packets with this: one count for both, as they share the key.
      nextNonce: () => (data.nonce = (data.nonce + 1) >>> 0),
    });
  }
}
