import { EFFECT_GROUPS } from '../../../visuals';
import type { PictureSettings } from '../../common/types';
import type { AppWindow } from '../../windows/appWindow';
import type { Draft } from '../draft';
import type { PreferenceRow } from '../preferenceTypes';

/** The window's settings, edited but not in effect before Apply. */
export type SettingsDraft = Draft<AppWindow['now'], AppWindow['change']>;

export type Extra = Pick<PreferenceRow, 'hint' | 'words' | 'enabled'>;

export const check = (label: string, get: () => boolean, set: (on: boolean) => void, more: Extra = {}): PreferenceRow => ({ kind: 'check', label, get, set, ...more });
export const choice = <T extends string | number>(label: string, options: [T, string][] | (() => [T, string][]), get: () => T, set: (v: T) => void, more: Extra = {}): PreferenceRow =>
  ({ kind: 'choice', label, options: typeof options === 'function' ? options : () => options, get, set: set as (v: never) => void, ...more });
export const slider = (label: string, [min, max, step]: [number, number, number], show: (v: number) => string, get: () => number, set: (v: number) => void,
  more: Extra = {}): PreferenceRow => ({ kind: 'slider', label, min, max, step, show, get, set, ...more });
export const button = (label: string, text: string, run: () => void, more: Extra = {}): PreferenceRow => ({ kind: 'button', label, button: text, run, ...more });
export const note = (label: string): PreferenceRow => ({ kind: 'note', label });

export const percent = (v: number) => `${Math.round(v * 100)}%`;
export const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${ms / 1000} s`);
export const times = (v: number) => `${v.toFixed(2).replace(/\.?0+$/, '')}x`;
export const named = <K extends string>(names: Record<K, string>) => Object.entries(names) as [K, string][];
export const TRAILS: [number, string][] = [[0, 'Off'], [1, 'Short'], [2, 'Long']];
export const EVERY: [number, string][] = [[15, 'Every 15 s'], [30, 'Every 30 s'], [60, 'Every minute'], [120, 'Every 2 minutes'], [300, 'Every 5 minutes']];
export const EFFECTS = EFFECT_GROUPS.flatMap(([group, names]) => names.map((n): [string, string] => [n, `${n} (${group})`]));
export const COUNTS: [number, string][] = [[0, 'None'], [1, '1'], [2, '2'], [3, '3']];
export const CORNERS: [PictureSettings['overlayCorner'], string][] = [
  ['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right'],
];
