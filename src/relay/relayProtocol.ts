import type { MessagePort } from 'node:worker_threads';
import type { GoLiveState, StreamVideo, VoiceTarget } from '../discord';

/** What the relay needs to know about the call it is in, from the main thread's directory. */
export interface DirectorySnapshot {
  targetId: string;
  limits: { bitrateKbps?: number; maxBitrateKbps?: number; userLimit?: number };
  serverState: { muted: boolean; deafened: boolean };
  othersIn: number;
  hasActiveCall: boolean;
}

/** The screenshare, told what to do. `run` counts how often it was started or stopped: what an earlier run says is stale. */
export type ShareCall = { run: number } & (
  | { do: 'start'; target: VoiceTarget; video: StreamVideo }
  | { do: 'video'; video: StreamVideo }
  | { do: 'stop' });

/** What was sent in the last second, and what the server says of the connection. */
export interface SentVideo {
  fps: number;
  kbps: number;
  dropped: number;
  estimateKbps?: number;
  loss?: number;
}

export type ShareEvent =
  | { e: 'state'; state: GoLiveState; message: string; key: string }
  | { e: 'viewers'; ids: string[] }
  | { e: 'feedback'; estimate?: number; loss?: number }
  | { e: 'keyframe' }
  | { e: 'second'; sent: SentVideo };

/** A frame of the camera or the screenshare (H.264), and when it was captured, ms since 1970. */
export interface VideoFrame {
  au: Uint8Array;
  at: number;
}

/** Main thread -> relay worker. */
export type ToWorker =
  | { t: 'call'; method: string; args: unknown[]; id?: number }
  | { t: 'dispatch'; name: string; d: unknown; target?: VoiceTarget }
  | { t: 'gatewayEvent'; name: 'ready' | 'resumed' }
  | { t: 'userId'; id: string }
  | { t: 'token'; token: string }
  /** Where the frames of the camera, or the screenshare, come in. */
  | { t: 'framesPort'; of: 'camera' | 'share'; port: MessagePort }
  | { t: 'share'; call: ShareCall }
  | { t: 'directory'; snap: DirectorySnapshot };

/** Relay worker -> main thread. */
export type FromWorker =
  | { t: 'event'; name: string; args: unknown[]; active?: VoiceTarget }
  | { t: 'active'; active?: VoiceTarget }
  | { t: 'share'; run: number; event: ShareEvent }
  | { t: 'gateway'; op: number; d: unknown }
  | { t: 'log'; line: string }
  | { t: 'pid'; pid: number; alive: boolean }
  | { t: 'done'; id: number };
