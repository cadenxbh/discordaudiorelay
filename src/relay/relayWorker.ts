/**
 * The audio relay on its own thread: capture, levelling, limiting, the Opus encoder, the voice
 * connection (UDP, encryption, DAVE) and the meter analysis all run here, so a busy window (heavy
 * visuals, the screenshare) can never hold up the audio packets.
 *
 * The main thread owns the Discord gateway and the directory; it forwards what the relay needs from
 * them (voice dispatches, a snapshot of the current channel's numbers) and sends out the gateway
 * payloads the relay asks for. See RelayHost for the other side.
 */
import { parentPort } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import { log, setLogSink } from '../shared';
import { onChildProcess } from '../audio';
import { Relay } from './relay';
import type { VoiceTarget } from '../discord';
import type { CameraFrame, DirectorySnapshot, FromWorker, ToWorker } from './relayProtocol';

const port = parentPort!;
const post = (m: FromWorker) => port.postMessage(m);

setLogSink((line) => post({ t: 'log', line }));
onChildProcess((pid, alive) => post({ t: 'pid', pid, alive }));

/** Stands in for the gateway: the user id, voice dispatches in, gateway payloads out. */
class GatewayLink extends EventEmitter {
  userId = '';
  send(op: number, d: unknown): boolean {
    post({ t: 'gateway', op, d });
    return true;
  }
}

/** Stands in for the directory: answers from the main thread's latest snapshot of the call. */
class DirectoryLink extends EventEmitter {
  snap?: DirectorySnapshot;
  /** Channels the main thread resolved for us (a move to another channel). */
  targets = new Map<string, VoiceTarget>();

  private for(target: VoiceTarget): DirectorySnapshot | undefined {
    return this.snap && this.snap.targetId === target.id ? this.snap : undefined;
  }
  limits(target: VoiceTarget) {
    return this.for(target)?.limits ?? {};
  }
  myServerState(target: VoiceTarget) {
    return this.for(target)?.serverState ?? { muted: false, deafened: false };
  }
  othersIn(target: VoiceTarget): number {
    return this.for(target)?.othersIn ?? 0;
  }
  hasActiveCall(channelId: string): boolean {
    return this.snap?.targetId === channelId ? this.snap.hasActiveCall : false;
  }
  findTarget(channelId: string): VoiceTarget | undefined {
    return this.targets.get(channelId);
  }
}

const gateway = new GatewayLink();
const directory = new DirectoryLink();
let token = '';
const relay = new Relay(gateway as any, directory as any, () => token);

// Every event goes to the main thread, with the call it is about (the host mirrors it).
const EVENTS = ['phase', 'frame', 'health', 'inputError', 'muted', 'serverMute', 'bitrate', 'moved', 'cameraFeedback', 'cameraKeyframe'] as const;
for (const name of EVENTS) {
  relay.on(name, (...args: unknown[]) => post({ t: 'event', name, args, active: relay.active }));
}

port.on('message', (m: ToWorker) => {
  switch (m.t) {
    case 'call': {
      const fn = (relay as any)[m.method];
      if (typeof fn !== 'function') return log('relay', `worker: no method ${m.method}`);
      try {
        fn.apply(relay, m.args);
      } catch (e) {
        log('crash', `relay worker: ${m.method} failed:`, e);
      }
      post({ t: 'active', active: relay.active });
      if (m.id !== undefined) post({ t: 'done', id: m.id });
      return;
    }
    case 'dispatch':
      if (m.target) directory.targets.set(m.target.id, m.target);
      gateway.emit('dispatch', m.name, m.d);
      return;
    case 'gatewayEvent':
      gateway.emit(m.name);
      return;
    case 'userId':
      gateway.userId = m.id;
      return;
    case 'token':
      token = m.token;
      return;
    case 'cameraPort':
      m.port.on('message', ({ au, at }: CameraFrame) => {
        // Each thread's clock starts at its own time.
        relay.sendCamera(Buffer.from(au.buffer, au.byteOffset, au.byteLength), at - performance.timeOrigin);
      });
      return;
    case 'directory':
      directory.snap = m.snap;
      directory.emit('changed');
      return;
  }
});

process.on('uncaughtException', (e) => log('crash', 'relay worker uncaught exception:', e));
process.on('unhandledRejection', (e) => log('crash', 'relay worker unhandled rejection:', e));
log('relay', 'audio thread started');
