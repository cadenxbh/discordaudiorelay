import { SHARE_ENV, Worker, type MessagePort } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { log, writeLogLine, type MixerStrip, type MonitorSettings } from '../shared';
import type { Directory, Gateway, StreamVideo, VoiceTarget } from '../discord';
import type { BufferSettings, ChromaResponse, LevellerStrength, SpectrogramSpec, TempoRange } from '../audio';
import type { DirectorySnapshot, FromWorker, ToWorker } from './relayProtocol';
import { ShareHost } from './shareHost';

/**
 * The audio relay, run on its own thread (see relayWorker): this is its face on the main thread,
 * with the same methods and events as Relay. Calls go to the worker; its events come back here.
 * The worker's view of the gateway and directory is kept current from this side.
 *
 * Events: as Relay ('phase', 'frame', 'health', 'inputError', 'muted', 'serverMute', 'bitrate', 'moved', 'cameraFeedback',
 * 'cameraKeyframe', 'sources', 'mixLevels').
 */
export class RelayHost extends EventEmitter {
  /** The screenshare in the call (it sends from the same thread). */
  readonly share = new ShareHost((call) => this.post({ t: 'share', call }));
  private readonly worker: Worker;
  private _active?: VoiceTarget;
  private sentUserId = '';
  /** ffmpeg processes the worker started (killed from here if the app exits abruptly). */
  private readonly pids = new Set<number>();
  private nextId = 1;
  private readonly waits = new Map<number, () => void>();

  constructor(
    private readonly gateway: Gateway,
    private readonly directory: Directory,
    private readonly getToken: () => string,
  ) {
    super();
    // One environment: an ffmpeg installed while the app runs is then found there too (system/dependencies/dependencies.ts).
    this.worker = new Worker(join(__dirname, 'relayWorker.js'), { env: SHARE_ENV });
    this.worker.on('message', (m: FromWorker) => this.onMessage(m));
    this.worker.on('error', (e) => log('crash', 'audio thread error:', e));
    this.worker.on('exit', (code) => log('relay', `audio thread exited (code ${code})`));
    gateway.on('dispatch', (t: string, d: any) => {
      this.syncUser();
      if (t === 'VOICE_STATE_UPDATE' && d?.user_id === gateway.userId) {
        // A move to another channel: the worker needs that channel's details.
        const target = d.channel_id ? directory.findTarget(d.channel_id) : undefined;
        this.post({ t: 'dispatch', name: t, d, target });
      } else if (t === 'VOICE_SERVER_UPDATE' || t.startsWith('STREAM_')) {
        this.post({ t: 'dispatch', name: t, d });
      }
    });
    gateway.on('ready', () => {
      this.syncUser();
      this.post({ t: 'gatewayEvent', name: 'ready' });
    });
    gateway.on('resumed', () => this.post({ t: 'gatewayEvent', name: 'resumed' }));
    directory.on('changed', () => this.sendSnapshot());
  }

  /** The call the relay is in (or joining). */
  get active(): VoiceTarget | undefined {
    return this._active;
  }

  start(target: VoiceTarget): void {
    this._active = target;
    this.syncUser();
    this.post({ t: 'token', token: this.getToken() });
    this.sendSnapshot();
    this.call('start', target);
  }

  stop(): void {
    this.call('stop');
  }

  setInput(device: string, bitrate: number): void {
    this.call('setInput', device, bitrate);
  }
  /** The mixer's strips, for when it is the input. */
  setStrips(strips: MixerStrip[]): void {
    this.call('setStrips', strips);
  }
  /** Where the mixer's strips can be listened to, on this computer. */
  setMonitor(monitor: MonitorSettings): void {
    this.call('setMonitor', monitor);
  }
  /** Whether to send 'mixLevels' (only while the mixer's window is open). */
  setMixLevels(on: boolean): void {
    this.call('setMixLevels', on);
  }
  /** Where the audio goes: from the account, into the screenshare, both or neither. */
  setAudioTo(call: boolean, share: boolean): void {
    this.call('setAudioTo', call, share);
  }
  setFade(enabled: boolean, ms: number): void {
    this.call('setFade', enabled, ms);
  }
  setSilenceGate(enabled: boolean, thresholdDb: number, holdMs: number): void {
    this.call('setSilenceGate', enabled, thresholdDb, holdMs);
  }
  setForceChannelBitrate(on: boolean): void {
    this.call('setForceChannelBitrate', on);
  }
  setLeveller(enabled: boolean, targetLufs: number, strength: LevellerStrength): void {
    this.call('setLeveller', enabled, targetLufs, strength);
  }
  setLimiter(enabled: boolean, ceilingDb: number, releaseMs: number): void {
    this.call('setLimiter', enabled, ceilingDb, releaseMs);
  }
  setPauseWhenAlone(on: boolean): void {
    this.call('setPauseWhenAlone', on);
  }
  setBuffers(b: BufferSettings): void {
    this.call('setBuffers', b);
  }
  setSpectrograms(specs: Record<string, SpectrogramSpec | undefined>): void {
    this.call('setSpectrograms', specs);
  }
  setSpectrumEnabled(on: boolean): void {
    this.call('setSpectrumEnabled', on);
  }
  setChroma(response: ChromaResponse | undefined): void {
    this.call('setChroma', response);
  }

  setTempo(range: TempoRange | undefined): void {
    this.call('setTempo', range);
  }
  setGain(db: number): void {
    this.call('setGain', db);
  }
  setMono(mono: boolean): void {
    this.call('setMono', mono);
  }
  setMuted(muted: boolean): void {
    this.call('setMuted', muted);
  }
  setCamera(video: StreamVideo | undefined): void {
    this.call('setCamera', video);
  }
  /** The encoded frames of the camera, or the screenshare, come through here (as VideoFrame), straight from the thread that makes them. */
  takeFramesFrom(of: 'camera' | 'share', port: MessagePort): void {
    this.worker.postMessage({ t: 'framesPort', of, port } satisfies ToWorker, [port]);
  }
  resetLoudness(): void {
    this.call('resetLoudness');
  }

  /** Leaves voice and stops the input; resolves once the worker has sent its goodbyes (or after 1.5 s). */
  shutdown(): Promise<void> {
    return this.callAndWait('shutdown');
  }

  /** Leaves voice; resolves once the "left the channel" update is on its way (before closing the gateway). */
  stopAndWait(): Promise<void> {
    return this.callAndWait('stop');
  }

  private callAndWait(method: string): Promise<void> {
    return new Promise((resolve) => {
      const id = this.nextId++;
      const done = () => {
        this.waits.delete(id);
        resolve();
      };
      this.waits.set(id, done);
      this.post({ t: 'call', method, args: [], id });
      setTimeout(done, 1500);
    });
  }

  /** At process exit: kills the worker's ffmpeg processes and the worker (nothing async left). */
  killNow(): void {
    for (const pid of this.pids) {
      try {
        process.kill(pid);
      } catch {
        // already gone
      }
    }
    this.pids.clear();
    void this.worker.terminate();
  }

  private call(method: string, ...args: unknown[]): void {
    this.post({ t: 'call', method, args });
  }

  private post(m: ToWorker): void {
    this.worker.postMessage(m);
  }

  private syncUser(): void {
    const id = this.gateway.userId;
    if (id && id !== this.sentUserId) {
      this.sentUserId = id;
      this.post({ t: 'userId', id });
    }
  }

  /** The numbers the relay reads about its call (bitrate limits, who else is there, server mute). */
  private sendSnapshot(): void {
    const target = this._active;
    if (!target) return;
    const d = this.directory;
    const snap: DirectorySnapshot = {
      targetId: target.id,
      limits: d.limits(target),
      serverState: d.myServerState(target),
      othersIn: d.othersIn(target),
      hasActiveCall: d.hasActiveCall(target.id),
    };
    this.post({ t: 'directory', snap });
  }

  private onMessage(m: FromWorker): void {
    switch (m.t) {
      case 'event':
        this._active = m.active;
        if (m.name === 'moved') this.sendSnapshot();
        this.emit(m.name, ...m.args);
        return;
      case 'active':
        this._active = m.active;
        return;
      case 'share':
        return this.share.onEvent(m.run, m.event);
      case 'gateway':
        this.gateway.send(m.op, m.d as any);
        return;
      case 'log':
        writeLogLine(m.line);
        return;
      case 'pid':
        if (m.alive) this.pids.add(m.pid);
        else this.pids.delete(m.pid);
        return;
      case 'done':
        this.waits.get(m.id)?.();
        return;
    }
  }
}
