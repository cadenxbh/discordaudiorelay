import type { QWidget } from '@nodegui/nodegui';

/** A row on screen: its widget, and how to bring it in line with the setting. */
export interface Shown {
  widget: QWidget;
  refresh(): void;
}

interface RowBase {
  label: string;
  /** A line under it, for what the label does not say. */
  hint?: string | (() => string);
  /** More words the search finds it by. */
  words?: string;
  enabled?: () => boolean;
}

/** One line on a page. `get` gives the setting (with what is not applied yet), `set` changes it. */
export type PreferenceRow =
  | RowBase & { kind: 'check'; get: () => boolean; set: (on: boolean) => void }
  | RowBase & { kind: 'choice'; options: () => [unknown, string][]; get: () => unknown; set: (v: never) => void }
  | RowBase & { kind: 'slider'; min: number; max: number; step: number; show: (v: number) => string; get: () => number; set: (v: number) => void }
  | RowBase & { kind: 'ticks'; groups: () => [string, [string, string][]][]; get: () => string[]; set: (on: string[]) => void; shortcuts?: [string, () => void][]; none?: string }
  | RowBase & { kind: 'button'; button: string; run: () => void }
  /** Anything else: a widget of its own. */
  | RowBase & { kind: 'widget'; make: () => Shown }
  | RowBase & { kind: 'note' };

/** The Light Show's two pictures, or what people see of the screenshare or the camera. */
export type PreviewKind = 'lightShow' | 'goLive' | 'camera' | 'bothVideos';

export interface PreferencePage {
  id: string;
  title: string;
  rows: PreferenceRow[];
  children?: PreferencePage[];
  /** What to show above it, and above the pages in it. */
  preview?: PreviewKind;
}

/** The two pictures above the Light Show's pages: what plays now, and the settings being edited. */
export interface PreviewSource {
  /** Why there can be no picture. */
  problem?: string;
  /** Draws into the two widgets until `hide`; called again when a setting was edited. */
  show(playing: QWidget, preview: QWidget, window: QWidget): void;
  hide(playing: QWidget): void;
  playing(): string;
  /** The effect previewed. */
  effect: PreferenceRow & { kind: 'choice' };
  /** More about the preview. */
  about(): string;
}

/** The pictures above the video pages. */
export interface VideoPreviewSource {
  widget: QWidget;
  /** Called again when a setting was edited. */
  show(which: ('goLive' | 'camera')[]): void;
  hide(): void;
}

/** The edits the window's rows make, which take effect with Apply. */
export interface Edits {
  readonly count: number;
  apply(): void;
  clear(): void;
}
