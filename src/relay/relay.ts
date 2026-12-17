import { EventEmitter } from 'node:events';
import { Analyzer, Capture, type AnalysisFrame, type BufferSettings, type LevellerStrength, type ChromaResponse, type SpectrogramSpec, type TempoRange } from '../audio';
import {
  joinVoiceChannel,
  entersState,
  VoiceConnectionStatus,
  VoiceConnectionDisconnectReason,
  type VoiceConnection,
  type DiscordGatewayAdapterLibraryMethods,
} from '@discordjs/voice';
import { api, type Directory, type Gateway, type StreamVideo, type VoiceTarget } from '../discord';
import { log, type MixerStrip, type MonitorSettings } from '../shared';
import { CallVideo } from './callVideo';

export type Phase = 'idle' | 'connecting' | 'streaming' | 'error';

export interface Health {
  connection: string;
  /** Leveller gain now, dB (undefined while off). */
  levellerDb?: number;
  /** How late the app's main thread ran, worst in the last second, ms (filled in by the app). */
  appLagMs?: number;
  wsPing?: number;
  udpPing?: number;
  encryption?: string;
  /** End-to-end encryption, e.g. "DAVE v1" or "Off". */
  e2ee?: string;
  privacyCode?: string;
  /** Other clients connected to the call. */
  peers: number;
  /** Opus payload actually sent, last second. */
  sendKbps: number;
  /** Should be 50 (one 20 ms frame each). */
  packetsPerSec: number;
  /** Worst deviation from the 20 ms frame interval in the last second. */
  jitterMs: number;
  /** Time from a 20 ms block entering the encoder to its packet leaving it (average / worst, last second). */
  encodeLatencyMs?: number;
  encodeLatencyMaxMs?: number;
  /** Times the input delivered nothing for over 60 ms. */
  gaps: number;
  /** Packets that could not be sent because voice was not ready. */
  dropped: number;
  encoderRestarts: number;
  reconnects: number;
  uptimeSec: number;
  /** What is being sent: audio, or nothing and why. */
  sending: 'live' | 'muted' | 'gate' | 'alone' | 'off' | 'share';
  /** Other people in the call (from the gateway). */
  others: number;
  /** The channel's bitrate setting, the server's maximum and the user limit (server channels only). */
  channelKbps?: number;
  maxChannelKbps?: number;
  userLimit?: number;
  /** The camera, while it is on: sent in the last second, and what the server says of the connection. */
  camera?: { fps: number; kbps: number; dropped: number; estimateKbps?: number; loss?: number };
}

/** Why the account sends nothing: 'off' is by choice (see setAudioTo). */
type Pause = 'gate' | 'alone' | 'off';
const PAUSES: Record<Pause, string> = { gate: 'silence', alone: 'nobody else in the call', off: "the account's audio is off" };

/** An Opus frame of silence; five are sent before pausing so listeners' decoders fade out cleanly. */
const SILENCE = Buffer.from([0xf8, 0xff, 0xfe]);
/** Being alone this long pauses sending (a quick leave and rejoin does not). */
const ALONE_GRACE_MS = 3000;

/**
 * Joins one voice target (server channel, DM or group DM) and streams the capture into it.
 * Events: 'phase' (Phase, message, when idle: on the way to another call), 'frame' (AnalysisFrame), 'health' (Health), 'inputError' (message),
 * 'cameraFeedback' (bandwidth estimate kbps, loss 0..1), 'cameraKeyframe' (someone needs one),
 * 'sources' (Record<strip id, SourceState>, MonitorReport: what the mixer's sources do), 'mixLevels' (MixLevels, while asked for),
 * 'muted' (boolean), 'serverMute' (muted, deafened: by a moderator), 'bitrate' (sending kbps, picked kbps), 'moved' (VoiceTarget: someone moved this account to another channel).
 */
export class Relay extends EventEmitter {
  private conn?: VoiceConnection;
  private adapter?: DiscordGatewayAdapterLibraryMethods;
  private target?: VoiceTarget;
  private device = '';
  /** The bitrate you picked: what is sent, or the ceiling when forcing the channel's bitrate. */
  private bitrate = 510;
  /** What the encoder is set to now. */
  private applied = 510;
  private forceChannel = false;
  private readonly capture = new Capture();
  private readonly analyzer = new Analyzer((f: AnalysisFrame) => {
    const lim = this.capture.fader.limiter;
    this.emit('frame', { ...f, limiter: { enabled: lim.enabled, ceilingDb: lim.ceilingDbfs, reductionDb: lim.takeReduction() } });
  });
  private readonly camera = new CallVideo();
  /** What Discord was last told of the camera in this call. */
  private saidCamera = false;
  private restartTimer?: NodeJS.Timeout;
  private healthTimer?: NodeJS.Timeout;
  private stats = newStats();
  private rejoinTimer?: NodeJS.Timeout;
  private rejoinAttempt = 0;
  // mute
  private muted = false;
  private sendingPaused = false; // true once a mute fade-out has finished
  private fadeEnabled = true;
  private fadeMs = 250;
  // automatic pausing (silence gate, alone in the call)
  private gate = { enabled: false, threshold: 32768 * 10 ** (-60 / 20), holdMs: 2000 };
  private lastLoud = 0;
  private pauseAlone = false;
  private aloneSince?: number;
  private pausedFor?: Pause;
  private silenceLeft = 0;
  // where it goes
  private audioTo = { call: true, share: false };
  private shareSilenceLeft = 0;
  /** A packet for the screenshare. */
  onShareAudio: (packet: Buffer) => void = () => {};

  constructor(
    private readonly gateway: Gateway,
    private readonly directory: Directory,
    private readonly getToken: () => string,
  ) {
    super();
    gateway.on('dispatch', (t: string, d: any) => this.onDispatch(t, d));
    // A brand-new gateway session drops the old voice session: join again. After a resume, voice may
    // still be up; rejoin only if it is not.
    gateway.on('ready', () => this.conn && this.rejoinNow('new gateway session'));
    gateway.on('resumed', () => {
      if (this.conn && this.conn.state.status !== VoiceConnectionStatus.Ready) this.rejoinNow('gateway resumed');
    });
    this.camera.onRefused = () => this.target && this.start(this.target);
    this.camera.sender.on('feedback', (estimate?: number, loss?: number) => this.emit('cameraFeedback', estimate, loss));
    this.camera.sender.on('keyframe', () => this.emit('cameraKeyframe'));
    this.capture.on('silent', () => {
      // Let the last faded frames get through the encoder, then stop sending like the client does on mute.
      setTimeout(() => {
        if (!this.muted || this.capture.fader.target !== 0) return;
        this.sendingPaused = true;
        this.applyMuteToVoice();
      }, 100);
    });

    this.capture.on('pcm', (c: Buffer) => {
      this.analyzer.push(c);
      if (this.gate.enabled) this.measureGate(c);
    });
    directory.on('changed', () => {
      this.updateAlone();
      this.checkServerState();
      this.applyBitrate(); // the channel's bitrate may have been edited
    });
    this.capture.on('states', (s, monitor) => this.emit('sources', s, monitor));
    this.capture.on('packet', (p: Buffer) => this.send(p));
    this.capture.on('error', (msg: string) => {
      if (!this.device) return;
      this.emit('inputError', msg);
      this.stats.encoderRestarts++;
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => this.device && this.capture.start(this.device, (this.applied = this.effectiveBitrate())), 2000);
    });
  }

  /** Fade settings for mute/unmute. */
  setFade(enabled: boolean, ms: number): void {
    this.fadeEnabled = enabled;
    this.fadeMs = ms;
  }

  /**
   * Silence gate: stops sending once the input has stayed below thresholdDb (dBFS peak, after the
   * gain) for holdMs, and starts again on the first louder block. Live.
   */
  setSilenceGate(enabled: boolean, thresholdDb: number, holdMs: number): void {
    log('relay', `silence gate ${enabled ? `on, ${thresholdDb} dBFS, hold ${holdMs} ms` : 'off'}`);
    this.gate = { enabled, threshold: 32768 * 10 ** (thresholdDb / 20), holdMs };
    this.lastLoud = performance.now(); // start open, so turning it on never cuts mid-sound
  }

  /**
   * Sends at the channel's bitrate (as Discord clients do), with the picked bitrate as the most it
   * may use. DMs and group calls have no channel bitrate, so they keep the picked one. Live.
   */
  setForceChannelBitrate(on: boolean): void {
    log('relay', `force channel bitrate ${on ? 'on' : 'off'}`);
    this.forceChannel = on;
    this.applyBitrate();
  }

  /** The bitrate to encode at right now, kbps. */
  private effectiveBitrate(): number {
    const channel = this.forceChannel && this.target ? this.directory.limits(this.target).bitrateKbps : undefined;
    return channel ? Math.min(this.bitrate, channel) : this.bitrate;
  }

  /** Moves the encoder to the effective bitrate if it changed (only the encoder restarts). */
  private applyBitrate(): void {
    const kbps = this.effectiveBitrate();
    this.emit('bitrate', kbps, this.bitrate);
    if (kbps === this.applied) return;
    this.applied = kbps;
    if (!this.device || !this.capture.running) return;
    log('relay', `bitrate ${kbps} kbps${kbps < this.bitrate ? ` (channel bitrate, picked ${this.bitrate})` : ''}`);
    this.capture.setBitrate(kbps);
  }

  private serverState = '';

  /** Emits 'serverMute' when a moderator mutes / deafens (or un-) this account in the current call. */
  private checkServerState(): void {
    const s = this.target ? this.directory.myServerState(this.target) : { muted: false, deafened: false };
    const key = `${s.muted}|${s.deafened}`;
    if (key === this.serverState) return;
    this.serverState = key;
    if (s.muted || s.deafened) log('voice', `server ${s.deafened ? 'deafened' : 'muted'} by a moderator`);
    this.emit('serverMute', s.muted || s.deafened, s.deafened);
  }

  /** Loudness leveller before the limiter: evens out quiet and loud songs toward targetLufs. Live; no delay. */
  setLeveller(enabled: boolean, targetLufs: number, strength: LevellerStrength): void {
    log('relay', `leveller ${enabled ? `on, target ${targetLufs} LUFS, ${strength}` : 'off'}`);
    this.capture.fader.leveller.configure(enabled, targetLufs, strength);
  }

  /** Peak limiter after the gain: holds the output under ceilingDb (dBFS). Live; adds 2 ms while on. */
  setLimiter(enabled: boolean, ceilingDb: number, releaseMs: number): void {
    log('relay', `limiter ${enabled ? `on, ceiling ${ceilingDb} dBFS, release ${releaseMs} ms` : 'off'}`);
    this.capture.fader.limiter.configure(enabled, ceilingDb, releaseMs);
  }

  /** Where the audio goes: from the account as in any call, into its screenshare, both or neither. Live. */
  setAudioTo(call: boolean, share: boolean): void {
    log('relay', `audio from the account ${call ? 'on' : 'off'}, through the screenshare ${share ? 'on' : 'off'}`);
    this.audioTo = { call, share };
  }

  /** Stops sending while nobody else is in the call. Live. */
  setPauseWhenAlone(on: boolean): void {
    log('relay', `pause when alone ${on ? 'on' : 'off'}`);
    this.pauseAlone = on;
    this.updateAlone();
  }

  private measureGate(chunk: Buffer): void {
    const s = new Int16Array(chunk.buffer, chunk.byteOffset, chunk.length >> 1);
    const t = this.gate.threshold;
    for (let i = 0; i < s.length; i++) {
      if (s[i] >= t || s[i] <= -t) {
        this.lastLoud = performance.now();
        return;
      }
    }
  }

  private updateAlone(): void {
    const alone = this.pauseAlone && !!this.target && this.directory.othersIn(this.target) === 0;
    if (!alone) this.aloneSince = undefined;
    else this.aloneSince ??= performance.now();
  }

  /** Why sending should pause right now, if it should. */
  private autoPause(now: number): 'gate' | 'alone' | undefined {
    if (this.aloneSince !== undefined && now - this.aloneSince >= ALONE_GRACE_MS) return 'alone';
    if (this.gate.enabled && now - this.lastLoud > this.gate.holdMs) return 'gate';
    return undefined;
  }

  /** Buffer sizes; applied live. */
  setBuffers(b: BufferSettings): void {
    log('relay', `buffers capture=${b.captureMs}ms encoderBlock=${b.encoderBlockMs}ms`);
    this.capture.setBuffers(b);
  }

  /** Spectrogram columns to compute, by name (see Analyzer.setSpectrograms). */
  setSpectrograms(specs: Record<string, SpectrogramSpec | undefined>): void {
    this.analyzer.setSpectrograms(specs);
  }

  /** Turns the FFT off when no spectrum view is visible. */
  setSpectrumEnabled(on: boolean): void {
    this.analyzer.setSpectrumEnabled(on);
  }

  /** Follows tempo and beats within this range (none: off). */
  setChroma(response: ChromaResponse | undefined): void {
    this.analyzer.setChroma(response);
  }

  setTempo(range: TempoRange | undefined): void {
    this.analyzer.setTempo(range);
  }

  /** Output gain in dB (0 = unchanged), applied before the meters and the encoder. Live. */
  setGain(db: number): void {
    this.capture.fader.setLevel(10 ** (db / 20));
  }

  setMono(mono: boolean): void {
    this.capture.setMono(mono);
  }

  /** Switches the account's camera on in the call (or to another size), or off. Carries over reconnects. */
  setCamera(video: StreamVideo | undefined): void {
    const was = this.camera.on;
    log('camera', video ? `on, ${video.width}x${video.height} ${video.fps} fps` : 'off');
    this.camera.set(video);
    if (was !== this.camera.on) this.sendVoiceState();
  }

  /** One H.264 frame for the camera, captured at `atMs` (performance.now() here). */
  sendCamera(au: Buffer, atMs: number): void {
    this.camera.send(au, atMs);
  }

  /** Tells Discord how this account is in the call (mute, camera), once it is. */
  private sendVoiceState(): void {
    if (!this.conn || !this.target || this.conn.state.status !== VoiceConnectionStatus.Ready) return;
    this.conn.rejoin({ channelId: this.target.id, selfDeaf: true, selfMute: this.sendingPaused });
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Mutes or unmutes, fading if enabled. Applies while idle too, and carries over to the next join. */
  setMuted(muted: boolean): void {
    if (muted === this.muted) return;
    this.muted = muted;
    const ms = this.fadeEnabled ? this.fadeMs : 0;
    log('relay', `${muted ? 'mute' : 'unmute'} (fade ${ms} ms)`);
    if (!muted) {
      this.sendingPaused = false;
      this.applyMuteToVoice();
    }
    this.capture.fader.fadeTo(muted ? 0 : 1, ms);
    this.emit('muted', muted);
  }

  /** Shows the mute state in Discord (self mute + speaking flag), as the client does. */
  private applyMuteToVoice(): void {
    const conn = this.conn;
    if (!conn || !this.target) return;
    const selfMute = this.sendingPaused;
    if (conn.state.status === VoiceConnectionStatus.Ready) {
      conn.setSpeaking(!selfMute && !this.pausedFor);
      this.sendVoiceState();
    } else {
      conn.joinConfig.selfMute = selfMute;
    }
  }

  resetLoudness(): void {
    this.analyzer.resetLoudness();
  }

  /** Leaves voice and stops the audio input. */
  shutdown(): void {
    this.stop();
    this.device = '';
    clearTimeout(this.restartTimer);
    this.capture.stop();
  }

  get active(): VoiceTarget | undefined {
    return this.target;
  }

  /**
   * Selects the input and starts capturing right away, so the meter works before going live.
   * Changing the bitrate restarts the encoder (a few ms gap).
   */
  setInput(device: string, bitrate: number): void {
    if (device === this.device && this.capture.running) {
      this.bitrate = bitrate;
      this.applyBitrate(); // capture keeps running; only the encoder restarts, if the rate changed
      return;
    }
    this.device = device;
    this.bitrate = bitrate;
    clearTimeout(this.restartTimer);
    this.applied = this.effectiveBitrate();
    this.emit('bitrate', this.applied, this.bitrate);
    if (device) this.capture.start(device, this.applied);
    else this.capture.stop();
  }

  /** The mixer's strips, for when it is the input. Live. */
  setStrips(strips: MixerStrip[]): void {
    this.capture.setStrips(strips);
  }

  /** Where the mixer's strips can be listened to, on this computer. */
  setMonitor(monitor: MonitorSettings): void {
    this.capture.setMonitor(monitor);
  }

  /** Reports the mixer's levels, 20 times a second, while its window is open. */
  setMixLevels(on: boolean): void {
    clearInterval(this.levelsTimer);
    if (on) this.levelsTimer = setInterval(() => this.capture.mixer.running && this.emit('mixLevels', this.capture.mixer.takeLevels()), 50);
  }
  private levelsTimer?: NodeJS.Timeout;

  start(target: VoiceTarget): void {
    this.stop(true);
    this.target = target;
    this.pausedFor = this.audioTo.call ? undefined : 'off';
    this.silenceLeft = 0;
    this.aloneSince = undefined;
    this.applyBitrate();
    this.capture.seamless = true;
    this.stats = newStats();
    log('voice', `join ${target.kind} "${target.name}" (${target.id}) guild=${target.guildId ?? 'none'}`);
    this.emit('phase', 'connecting', `Joining ${target.name}…`);

    const isPrivate = target.guildId === null;
    const conn = joinVoiceChannel({
      channelId: target.id,
      // DM calls are keyed by channel id; the voice server calls it server_id.
      guildId: target.guildId ?? target.id,
      selfDeaf: true,
      selfMute: this.sendingPaused,
      daveEncryption: true,
      debug: true,
      adapterCreator: (methods) => {
        this.adapter = methods;
        return {
          sendPayload: (payload) => {
            if (isPrivate) payload.d.guild_id = null;
            payload.d.self_video = this.camera.on && payload.d.channel_id !== null;
            this.saidCamera = payload.d.self_video;
            return this.gateway.send(payload.op, payload.d);
          },
          destroy: () => (this.adapter = undefined),
        };
      },
    });
    this.conn = conn;
    this.camera.watch(conn);

    let readyOnce = false;
    conn.on('debug', (m) => log('voice-debug', m));
    conn.on('stateChange', (old, s) => {
      if (old.status !== s.status) log('voice', `${old.status} -> ${s.status}`);
      if (this.conn !== conn) return;
      if (s.status === VoiceConnectionStatus.Ready) {
        readyOnce = this.stats.readyOnce = true;
        this.rejoinAttempt = 0;
        clearTimeout(this.rejoinTimer);
        conn.setSpeaking(!this.sendingPaused && !this.pausedFor);
        if (this.saidCamera !== this.camera.on) this.sendVoiceState(); // switched while connecting
        this.updateAlone();
        // The target may have changed since joining (moved by someone): name the current one.
        this.emit('phase', 'streaming', `Connected to ${this.target?.name ?? target.name}`);
      } else if (s.status === VoiceConnectionStatus.Connecting && readyOnce) {
        this.stats.reconnects++;
        this.emit('phase', 'connecting', 'Reconnecting voice…');
      }
    });
    conn.on(VoiceConnectionStatus.Disconnected, async (_old, state: any) => {
      // 4014: the server ended our voice session (kicked, moved, or the channel/call went away).
      const ended = state.reason === VoiceConnectionDisconnectReason.WebSocketClose && state.closeCode === 4014;
      log('voice', `disconnected reason=${state.reason} closeCode=${state.closeCode ?? '-'}`);
      try {
        // A move between channels shows up as a 4014 followed quickly by new signalling.
        await Promise.race([
          entersState(conn, VoiceConnectionStatus.Signalling, 5000),
          entersState(conn, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        if (this.conn !== conn) return;
        if (ended) {
          this.stop();
          this.emit('phase', 'error', 'Removed from voice (kicked, moved, or the channel was deleted).');
          return;
        }
        // Network trouble: keep trying until it comes back or the user presses Stop.
        this.scheduleRejoin();
      }
    });
    conn.on('error', (e) => {
      log('voice', 'error:', e);
      this.emit('phase', 'error', e.message);
    });

    if (isPrivate && !this.directory.hasActiveCall(target.id)) {
      // Starting a new call: ring the other people like the Discord client does.
      log('voice', 'no active call in this DM: ringing');
      api('POST', `/channels/${target.id}/call/ring`, { recipients: null }, { Authorization: this.getToken() }).catch(
        (e) => log('voice', 'ring failed:', e.message),
      );
    }

    let ticks = 0;
    this.healthTimer = setInterval(() => {
      const h = this.health();
      if (++ticks % 30 === 0) {
        log('health', JSON.stringify(h));
        const s = this.camera.on ? this.camera.sender.takeStats() : undefined;
        if (s) log('camera', `last 30 s: ${s.frames} frames, ${Math.round(s.kbps / 30)} kbps, dropped ${s.dropped}; ${s.detail}`);
      }
      this.emit('health', h);
    }, 1000);
  }

  /** Retries joining with backoff (2 s doubling to 30 s) while voice is down. */
  private scheduleRejoin(): void {
    clearTimeout(this.rejoinTimer);
    const delay = Math.min(30000, 2000 * 2 ** this.rejoinAttempt++);
    log('voice', `voice down, retrying in ${delay} ms (attempt ${this.rejoinAttempt})`);
    this.emit('phase', 'connecting', `Voice connection lost, retrying in ${Math.round(delay / 1000)} s…`);
    this.rejoinTimer = setTimeout(() => {
      const conn = this.conn;
      if (!conn || conn.state.status === VoiceConnectionStatus.Ready) return;
      this.rejoinNow('retry');
      // If that attempt does not get anywhere, schedule the next one.
      this.rejoinTimer = setTimeout(() => {
        if (this.conn === conn && conn.state.status !== VoiceConnectionStatus.Ready) this.scheduleRejoin();
      }, 15000);
    }, delay);
  }

  private rejoinNow(why: string): void {
    const conn = this.conn;
    const target = this.target;
    if (!conn || !target) return;
    log('voice', `rejoin (${why})`);
    if (conn.state.status === VoiceConnectionStatus.Destroyed) return this.start(target);
    conn.rejoin({ channelId: target.id, selfDeaf: true, selfMute: this.sendingPaused });
  }

  /** `moving`: straight on to another call. The camera stays on then. */
  stop(moving = false): void {
    clearTimeout(this.rejoinTimer);
    this.rejoinAttempt = 0;
    const wasActive = !!this.target;
    if (wasActive) log('voice', `leave "${this.target!.name}"`);
    this.target = undefined;
    this.capture.seamless = false;
    clearInterval(this.healthTimer);
    clearTimeout(this.restartTimer);
    const conn = this.conn;
    this.conn = undefined;
    conn?.destroy();
    if (wasActive) this.applyBitrate(); // back to the picked bitrate
    if (wasActive) this.checkServerState(); // clears the warning
    if (wasActive) this.emit('phase', 'idle', 'Not connected', moving);
  }

  private send(packet: Buffer): void {
    const s = this.stats;
    const now = performance.now();
    if (s.lastArrival) {
      const gap = now - s.lastArrival;
      s.jitter = Math.max(s.jitter, Math.abs(gap - 20));
      if (gap > 60) s.gaps++;
    }
    s.lastArrival = now;
    const conn = this.conn;
    if (!conn) return;
    const why = this.sendingPaused ? 'muted' : this.autoPause(now);
    this.sendToShare(why ? undefined : packet);
    if (this.sendingPaused) return;
    const pause: Pause | undefined = !this.audioTo.call ? 'off' : conn.state.status === VoiceConnectionStatus.Ready ? this.autoPause(now) : undefined;
    if (pause) {
      if (this.pausedFor !== pause) {
        log('relay', `sending paused: ${PAUSES[pause]}`);
        if (!this.pausedFor) this.silenceLeft = 5;
        this.pausedFor = pause;
      }
      if (this.silenceLeft > 0) {
        conn.playOpusPacket(SILENCE);
        if (--this.silenceLeft === 0) conn.setSpeaking(false);
      }
      return;
    }
    if (this.pausedFor) {
      log('relay', 'sending resumed');
      this.pausedFor = undefined;
      this.silenceLeft = 0;
      conn.setSpeaking(true);
    }
    if (conn.playOpusPacket(packet)) {
      s.bytes += packet.length;
      s.packets++;
    } else if (s.readyOnce) {
      s.dropped++;
    }
  }

  /** A packet into the screenshare; without one (paused), a little silence and then nothing. */
  private sendToShare(packet: Buffer | undefined): void {
    if (packet && this.audioTo.share) {
      this.shareSilenceLeft = 5;
      this.onShareAudio(packet);
    } else if (this.shareSilenceLeft > 0) {
      this.shareSilenceLeft--;
      this.onShareAudio(SILENCE);
    }
  }

  private health(): Health {
    const s = this.stats;
    const conn = this.conn;
    const net = (conn?.state as any)?.networking?.state;
    const lat = this.capture.takeLatency();
    const lev = this.capture.fader.leveller;
    const h: Health = {
      levellerDb: lev.enabled ? Math.round(lev.currentDb * 10) / 10 : undefined,
      encodeLatencyMs: lat.avgMs === undefined ? undefined : Math.round(lat.avgMs * 10) / 10,
      encodeLatencyMaxMs: lat.maxMs === undefined ? undefined : Math.round(lat.maxMs),
      connection: conn?.state.status ?? 'idle',
      wsPing: conn?.ping.ws,
      udpPing: conn?.ping.udp,
      encryption: net?.connectionData?.encryptionMode,
      e2ee: net?.code === 4 ? (net.dave?.protocolVersion ? `DAVE v${net.dave.protocolVersion}` : 'Off') : undefined,
      privacyCode: conn?.voicePrivacyCode,
      peers: net?.connectionData?.connectedClients?.size ?? 0,
      sendKbps: Math.round((s.bytes * 8) / 1000),
      packetsPerSec: s.packets,
      jitterMs: Math.round(s.jitter),
      gaps: s.gaps,
      dropped: s.dropped,
      encoderRestarts: s.encoderRestarts,
      reconnects: s.reconnects,
      uptimeSec: Math.round((Date.now() - s.startedAt) / 1000),
      sending: this.sendingPaused ? 'muted' : !this.audioTo.call ? (this.audioTo.share ? this.autoPause(performance.now()) ?? 'share' : 'off') : (this.pausedFor ?? 'live'),
      others: this.target ? this.directory.othersIn(this.target) : 0,
      camera: this.camera.on ? this.camera.sender.takeSecond() : undefined,
      ...(this.target ? limitsOf(this.directory.limits(this.target)) : {}),
    };
    s.bytes = s.packets = s.jitter = 0;
    return h;
  }

  private moved(channelId: string): void {
    const old = this.target!;
    this.target = this.directory.findTarget(channelId) ?? { ...old, id: channelId, name: 'another channel', members: [] };
    log('voice', `moved from "${old.name}" to "${this.target.name}" (${channelId})`);
    this.updateAlone();
    this.applyBitrate();
    this.checkServerState();
    this.emit('moved', this.target);
    const ready = this.conn?.state.status === VoiceConnectionStatus.Ready;
    this.emit('phase', ready ? 'streaming' : 'connecting', ready ? `Connected to ${this.target.name}` : `Moving to ${this.target.name}…`);
  }

  private onDispatch(t: string, d: any): void {
    const target = this.target;
    if (!target || !this.adapter) return;
    if (t === 'VOICE_STATE_UPDATE' && d.user_id === this.gateway.userId && (d.guild_id ?? null) === target.guildId) {
      // Someone moved us to another channel: follow it (voice carries on; the library follows too).
      if (d.channel_id && d.channel_id !== target.id) this.moved(d.channel_id);
      this.adapter.onVoiceStateUpdate(d);
    } else if (t === 'VOICE_SERVER_UPDATE') {
      const matches = target.guildId ? d.guild_id === target.guildId : d.channel_id === target.id;
      if (matches) this.adapter.onVoiceServerUpdate({ ...d, guild_id: d.guild_id ?? d.channel_id });
    }
  }
}

const limitsOf = (l: { bitrateKbps?: number; maxBitrateKbps?: number; userLimit?: number }) => ({
  channelKbps: l.bitrateKbps,
  maxChannelKbps: l.maxBitrateKbps,
  userLimit: l.userLimit,
});

function newStats() {
  return {
    startedAt: Date.now(),
    readyOnce: false,
    lastArrival: 0,
    bytes: 0,
    packets: 0,
    jitter: 0,
    gaps: 0,
    dropped: 0,
    encoderRestarts: 0,
    reconnects: 0,
  };
}
