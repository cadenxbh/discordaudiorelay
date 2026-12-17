import { QColor } from '@nodegui/nodegui';
import { C, themeName } from '../common/theme';
import { rgb } from './raster';

export const color = (hex: string, alpha = 255) => {
  const c = new QColor(hex);
  c.setAlpha(alpha);
  return c;
};

export type MeterPreset = 'classic' | 'ocean' | 'mono' | 'amber';
export type ScopePreset = 'green' | 'amber' | 'cyan' | 'white' | 'accent';
export type SpectrogramPreset = 'inferno' | 'ice' | 'viridis' | 'phosphor' | 'gray';

export const METER_PRESETS: Record<MeterPreset, string> = { classic: 'Classic', ocean: 'Ocean', mono: 'Mono', amber: 'Amber' };
export const SCOPE_PRESETS: Record<ScopePreset, string> = { green: 'Green', amber: 'Amber', cyan: 'Cyan', white: 'White', accent: 'Accent blue' };
export const SPECTROGRAM_PRESETS: Record<SpectrogramPreset, string> = {
  inferno: 'Inferno', ice: 'Ice', viridis: 'Viridis', phosphor: 'Phosphor', gray: 'Grayscale',
};

/** Level zones, low to high: below -18, -18 to -6, above -6 dBFS (theme color names or hex). */
const METER_ZONES: Record<MeterPreset, [string, string, string]> = {
  classic: ['green', 'yellow', 'red'],
  ocean: ['#2fa8a0', '#3b7fd9', 'red'],
  mono: ['accent', 'accent', 'red'],
  amber: ['#c98a2b', '#e6b24a', 'red'],
};
const SCOPE_HEX: Record<ScopePreset, string> = {
  green: '#57f287', amber: '#ffb347', cyan: '#4fd1e8', white: '#e8e8e8', accent: '#4a9be0',
};
const HEAT: Record<SpectrogramPreset, [number, number, number][]> = {
  inferno: [[0, 0, 4], [40, 15, 110], [140, 40, 140], [230, 90, 60], [252, 200, 40], [255, 255, 230]],
  ice: [[0, 0, 8], [10, 30, 90], [30, 90, 180], [90, 170, 230], [200, 235, 255], [255, 255, 255]],
  viridis: [[20, 0, 40], [68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]],
  phosphor: [[0, 0, 0], [0, 50, 15], [0, 140, 50], [90, 230, 120], [220, 255, 225]],
  gray: [[0, 0, 0], [255, 255, 255]],
};

let meterPreset: MeterPreset = 'classic';
let scopePreset: ScopePreset = 'green';
let heatPreset: SpectrogramPreset = 'inferno';

/** Darkens a color (f 0..1) so bright scope colors still read on a light background. */
function darken(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.round(v * (1 - f)).toString(16).padStart(2, '0');
  return `#${ch(n >> 16)}${ch((n >> 8) & 0xff)}${ch(n & 0xff)}`;
}

function lut(stops: [number, number, number][]): Uint32Array {
  return Uint32Array.from({ length: 256 }, (_, i) => {
    const t = (i / 255) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(t));
    const u = t - k;
    const [r, g, b] = [0, 1, 2].map((j) => Math.round(stops[k][j] * (1 - u) + stops[k + 1][j] * u));
    return (0xff << 24) | (r << 16) | (g << 8) | b;
  });
}

/** The colors for the active theme and presets. */
function makeLook(seeThrough: boolean, stamp: number) {
  const light = themeName === 'light';
  const bg = light ? '#fcfcfc' : '#1e1f22';
  const gridHex = light ? '#d9d9d9' : '#3f4147';
  const scopeHex = light ? darken(SCOPE_HEX[scopePreset], scopePreset === 'white' ? 0.75 : 0.3) : SCOPE_HEX[scopePreset];
  const zone = (z: string) => color((C as Record<string, string>)[z] ?? z);
  const [lo, mid, hi] = METER_ZONES[meterPreset];
  const zones: [number, number, QColor][] = [[-60, -18, zone(lo)], [-18, -6, zone(mid)], [-6, 0, zone(hi)]];
  return {
    bg,
    background: color(bg),
    gridHex,
    grid: color(gridHex),
    guide: light ? '#ececec' : '#2b2d31',
    /** Scale and caption text: full white over the animated background (black in the light theme). */
    label: color(seeThrough ? (light ? '#000000' : '#ffffff') : C.muted),
    trough: color(light ? '#e3e3e3' : '#111214'),
    clipOff: color(light ? '#f4dada' : '#3a1d1e'),
    clipOffText: color(light ? '#c48a8a' : '#7a3b3d'),
    scopeHex,
    scope: color(scopeHex),
    /** Level bar zones: from, to (dBFS), color. */
    zones,
    /** The spectrogram's colors, quiet to loud. */
    heat: lut(HEAT[heatPreset]),
    /** Views leave their background clear (over the animated background), instead of filling it. */
    seeThrough,
    /** Changes with any of these, so cached drawings are redrawn. */
    stamp,
  };
}

/** What every view draws with now. */
export let look = makeLook(false, 0);

/**
 * Sets the colors every view draws with, from the active theme (C, see theme.ts) and the presets.
 * Views pick them up on their next repaint; call again after a theme change.
 */
export function setMeterColors(presets: { meter?: MeterPreset; scope?: ScopePreset; spectrogram?: SpectrogramPreset } = {}): void {
  // Names this version does not have (from another version's settings) change nothing.
  if (presets.meter && presets.meter in METER_PRESETS) meterPreset = presets.meter;
  if (presets.scope && presets.scope in SCOPE_PRESETS) scopePreset = presets.scope;
  if (presets.spectrogram && presets.spectrogram in SPECTROGRAM_PRESETS) heatPreset = presets.spectrogram;
  look = makeLook(look.seeThrough, look.stamp + 1);
}

export function setSeeThrough(on: boolean): void {
  look = makeLook(on, look.stamp + 1);
}

/** The views' background: clear when see-through, else the theme's (as 0xAARRGGBB). */
export const surface = () => (look.seeThrough ? 0 : rgb(look.bg));
