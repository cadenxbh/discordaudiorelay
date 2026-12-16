import type { MessagePort } from 'node:worker_threads';
import type { VoiceTarget } from '../discord';

/** What the relay needs to know about the call it is in, from the main thread's directory. */
export interface DirectorySnapshot {
  targetId: string;
  limits: { bitrateKbps?: number; maxBitrateKbps?: number; userLimit?: number };
  serverState: { muted: boolean; deafened: boolean };
  othersIn: number;
  hasActiveCall: boolean;
}

/** A camera frame (H.264), and when it was captured, ms since 1970. */
export interface CameraFrame {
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
  /** Where the camera's frames come in. */
  | { t: 'cameraPort'; port: MessagePort }
  | { t: 'directory'; snap: DirectorySnapshot };

/** Relay worker -> main thread. */
export type FromWorker =
  | { t: 'event'; name: string; args: unknown[]; active?: VoiceTarget }
  | { t: 'active'; active?: VoiceTarget }
  | { t: 'gateway'; op: number; d: unknown }
  | { t: 'log'; line: string }
  | { t: 'pid'; pid: number; alive: boolean }
  | { t: 'done'; id: number };
