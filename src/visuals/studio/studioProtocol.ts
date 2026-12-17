import type { MessagePort } from 'node:worker_threads';
import type { FrameOverlay, Part, PictureChoice, PictureSize, Shareable, VideoFormat } from '../../video';
import type { BackgroundSettings, LayerIndex, Place, VisualFrame } from '../lightShow/lightShow';

/** One of the pictures going out. `run` counts how often it was started: what comes from an earlier run is stale. */
export type OutputCall =
  | { do: 'set'; format: VideoFormat; choice: PictureChoice }
  | { do: 'send' | 'stop' | 'keyframe' | 'tapTaken' }
  | { do: 'feedback'; estimate?: number; loss?: number }
  | { do: 'layers'; layers: FrameOverlay[]; visualsOnly: boolean }
  | { do: 'tap'; size?: { width: number; height: number } }
  | { do: 'grab'; id: number };

/** Main thread -> studio. Shows are the Light Show (0) and the preview of other settings (1). */
export type ToStudio =
  | { t: 'configure'; show: number; settings: BackgroundSettings }
  | { t: 'play'; show: number; layer: LayerIndex; effect: string }
  | { t: 'audio'; show: number; frame: VisualFrame; dt: number }
  | { t: 'places'; show: number; places: Place[] }
  | { t: 'taken'; show: number; place: number; seq: number }
  | { t: 'cover'; show: number; data?: Uint8Array; size: number }
  | { t: 'destroy'; show: number }
  | { t: 'output'; name: string; follows: boolean; run: number; call: OutputCall }
  /** The screens and windows, as just found. */
  | { t: 'screens'; list: Shareable }
  /** Where an output's encoded frames go: straight to the audio thread, past the main one. */
  | { t: 'framesPort'; name: string; port: MessagePort };

export type ShowEvent =
  | { e: 'started'; renderer: string }
  | { e: 'failed'; why: string }
  | { e: 'effects'; names: [string, string] }
  /** The video going out uses it, or no longer does. */
  | { e: 'sent'; on: boolean }
  | { e: 'frame'; place: Place; pixels: SharedArrayBuffer; seq: number };

/** A picture as it was when asked for. */
export interface Still {
  frame: Uint8Array;
  size: PictureSize;
  /** In it (ids, see shared/source.ts). Two while one changes to the other. */
  sources: string[];
  switching: boolean;
}

export type OutputEvent =
  /** `at`: when it was captured, ms since 1970. */
  | { e: 'frame'; au: Uint8Array; at: number }
  | { e: 'size'; size: PictureSize }
  | { e: 'shape'; part: Part }
  | { e: 'encoder'; name?: string; kbps?: number }
  | { e: 'tap'; pixels: SharedArrayBuffer; width: number; height: number }
  | { e: 'error' | 'note'; message: string }
  | { e: 'switched'; ms: number }
  | { e: 'still'; id: number; still?: Still };

/** Studio -> main thread. */
export type FromStudio =
  | { t: 'show'; show: number; event: ShowEvent }
  | { t: 'output'; name: string; run: number; event: OutputEvent }
  | { t: 'log'; line: string }
  | { t: 'pid'; pid: number; alive: boolean };
