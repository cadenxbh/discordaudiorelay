import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LYRICS_DEFAULTS } from '../lyrics';
import { cleanStrips, dataDir, withoutWindows } from '../shared';
import { DEFAULTS, isPresetKind, presetKeys, VISUALIZERS, type Config, type Preset } from './config';

/** Marks a file as ours. */
const APP = 'discord-audio-relay';
const VERSION = 1;

/**
 * Left out of an exported file: what belongs to a person or one computer rather than to the setup.
 * (Which window was shown is left out too, see withoutWindows. Logins are not part of Config at all: see Stored in config.ts.)
 */
const PRIVATE = ['serverId', 'lastCall', 'dismissedUpdate', 'follow', 'customStatus', 'presenceStatus'] as const;

/** The settings as a file to keep or take to another computer. Never holds accounts or tokens. */
export function exportSettings(cfg: Config): string {
  const settings: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULTS).concat('device', 'layout')) {
    const v = (cfg as unknown as Record<string, unknown>)[key];
    if (v !== undefined && !(PRIVATE as readonly string[]).includes(key)) settings[key] = v;
  }
  // Of the apps seen playing, only the ticked ones: the rest is a list of what is installed here.
  const np = cfg.nowPlaying;
  settings.nowPlaying = { ...np, seen: Object.fromEntries(Object.entries(np.seen).filter(([app]) => np.apps.includes(app))) };
  return JSON.stringify({ app: APP, version: VERSION, settings: withoutWindows(settings) }, null, 2);
}

/**
 * Reads an exported file: the settings in it, each checked against what this version knows (a
 * value of the wrong kind or out of range is dropped). Throws an Error to show when it is not such a
 * file. The settings in use are written next to config.json first, in case the import was a mistake.
 */
export function importSettings(text: string, cfg: Config): Partial<Config> {
  let file: { app?: unknown; version?: unknown; settings?: unknown } | null;
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('that file is not a settings file (it could not be read).');
  }
  if (!isObject(file) || file.app !== APP || !isObject(file.settings)) throw new Error('that file was not exported by this app.');
  if (typeof file.version !== 'number' || file.version > VERSION) throw new Error('that file is from a newer version of the app. Update first.');
  const given = file.settings;
  const out = checkAll(given, Object.keys(DEFAULTS));
  if (Array.isArray(given.presets)) {
    out.presets = given.presets
      .filter((p): p is { name: string; kind?: unknown; settings: Dict } => isObject(p) && typeof p.name === 'string' && !!p.name.trim() && isObject(p.settings))
      .slice(0, 200)
      .map((p): Preset => {
        const kind = isPresetKind(p.kind) ? p.kind : 'all';
        const keys: readonly string[] = presetKeys(kind);
        const settings = Object.fromEntries(Object.entries(checkAll(p.settings, keys)).filter(([key]) => keys.includes(key)));
        return { name: p.name.trim().slice(0, 60), kind, settings };
      });
  }
  if (!Object.keys(out).length) throw new Error('there are no settings in that file.');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir, 'settings-before-import.json'), exportSettings(cfg), { mode: 0o600 });
  return out as Partial<Config>;
}

type Dict = Record<string, unknown>;
const isObject = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The same for a setting of the screenshare and the camera's. */
function both<T>(key: string, v: T): Record<string, T> {
  return { [`goLive.${key}`]: v, [`camera.${key}`]: v };
}

/** Words a setting may hold; its default is always one of them. */
const WORDS: Record<string, readonly string[]> = {
  theme: ['system', 'dark', 'light'],
  'leveller.strength': ['gentle', 'normal', 'strong'],
  'streamerMode.names': ['plain', 'initial'],
  'banners.place': ['top', 'bottom'],
  'vu.needles': ['stereo', 'mono'],
  'vu.face': ['theme', 'classic'],
  'bpm.range': ['auto', 'slow', 'medium', 'fast'],
  'waterfall.color': ['scope', 'heat'],
  'chroma.response': ['fast', 'normal', 'slow'],
  'background.blend': ['mix', 'screen', 'add', 'lighten', 'overlay', 'multiply', 'difference'],
  'background.switchOrder': ['together', 'turns', 'shifted', 'separate'],
  'background.cover': ['off', 'melt', 'liquid', 'swirl', 'tunnel', 'kaleido'],
  ...both('transition', ['cut', 'fade', 'dip']),
  ...both('overlayCorner', ['bottom-left', 'bottom-right', 'top-left', 'top-right']),
  'lyrics.appSize': ['small', 'medium', 'large', 'huge'],
  'lyrics.appAlign': ['left', 'center'],
  'lyrics.streamAlign': ['left', 'center', 'right'],
  'lyrics.streamPlace': ['card', 'center', 'top', 'bottom-left', 'bottom-right', 'top-left', 'top-right'],
  'lyrics.animation': ['smooth', 'quick', 'off'],
  'lyrics.fill': ['sweep', 'line'],
  'lyrics.dim': ['subtle', 'normal', 'strong'],
  'lyrics.backing': ['below', 'inline', 'hide'],
};

/** Smallest and largest value of a number (others: 0 to 100000). */
const LIMITS: Record<string, [number, number]> = {
  bitrate: [32, 510], gainDb: [-30, 48], soundVolume: [0, 100], captureBufferMs: [10, 80], encoderBlockMs: [10, 20], fadeMs: [0, 10_000],
  goniometerTrails: [0, 2], xyTrails: [0, 2], scopeTrails: [0, 2], waveformWindowMs: [10, 8000], scopeWindowMs: [5, 500],
  'silenceGate.thresholdDb': [-100, 0], 'limiter.ceilingDb': [-24, 0], 'limiter.releaseMs': [1, 5000], 'leveller.targetLufs': [-40, 0],
  'banners.hideAfterSec': [0, 3600], spectrumDecay: [5, 200], 'vu.referenceDb': [-30, 0], 'bpm.fadeMs': [50, 1000],
  'waterfall.lines': [10, 80], 'waterfall.seconds': [1, 30], 'circle.windowMs': [5, 500], 'circle.trails': [0, 2],
  'spectrograms.card.fft': [2048, 16384], 'spectrograms.card.bands': [16, 960], 'spectrograms.card.rate': [30, 120],
  'spectrograms.card.history': [1, 120], 'spectrograms.card.floor': [-160, -20],
  'spectrograms.expanded.fft': [2048, 16384], 'spectrograms.expanded.bands': [16, 960], 'spectrograms.expanded.rate': [30, 120],
  'spectrograms.expanded.history': [1, 120], 'spectrograms.expanded.floor': [-160, -20],
  'background.scale': [0.1, 1], 'background.fps': [5, 60], 'background.opacity': [0, 1], 'background.flashing': [0, 1],
  'background.reactivity': [0, 4], 'background.speed': [0.1, 4], 'background.brightness': [0.1, 2], 'background.blendAmount': [0, 1],
  'background.coverAmount': [0, 1], 'background.coverColorAmount': [0, 1], 'background.beatEvery': [1, 8], 'background.fadeSec': [0, 60],
  'monitor.volume': [0, 100], 'lightShowWindow.width': [160, 7680], 'lightShowWindow.height': [90, 4320],
  ...both('height', [240, 1440]), ...both('fps', [10, 60]), ...both('kbps', [0, 20_000]), ...both('transitionMs', [0, 10_000]),
  ...both('overlayScale', [0.25, 4]), ...both('overlayOpacity', [0, 1]), ...both('overlayMarginX', [0, 600]), ...both('overlayMarginY', [0, 340]),
  'lyrics.appBefore': [0, 3], 'lyrics.appAfter': [0, 3], 'lyrics.streamBefore': [0, 3], 'lyrics.streamAfter': [0, 3],
  'lyrics.streamSize': [0.25, 4], 'lyrics.streamWidth': [0.1, 1], 'lyrics.offsetMs': [-10_000, 10_000],
};

/** The settings among `keys` that are there and usable. */
function checkAll(given: Dict, keys: readonly string[]): Dict {
  const out: Dict = {};
  for (const key of keys) {
    if ((PRIVATE as readonly string[]).includes(key) || key === 'presets' || !(key in given)) continue;
    const like = key === 'lyrics' ? LYRICS_DEFAULTS : (DEFAULTS as unknown as Dict)[key];
    if (like === undefined) continue; // device and layout: below
    const v = check(key, given[key], like);
    if (v !== undefined) out[key] = v;
  }
  if (typeof given.device === 'string' && given.device) out.device = given.device.slice(0, 400);
  if (Array.isArray(given.visualizers)) out.visualizers = VISUALIZERS.filter((id) => (given.visualizers as unknown[]).includes(id));
  const layout = checkLayout(given.layout);
  if (layout) out.layout = layout;
  return out;
}

/** `v` if it is the same kind of thing as `like`, with anything missing or wrong inside it as in `like`. */
function check(path: string, v: unknown, like: unknown): unknown {
  if (path === 'mixer') return isObject(v) ? { strips: cleanStrips(v.strips) } : undefined;
  if (path === 'background.skip2') return v === null ? null : texts(v) ?? like;
  if (Array.isArray(like)) return texts(v);
  if (isObject(like)) {
    if (!isObject(v)) return undefined;
    if (!Object.keys(like).length) {
      // Free-form: names with numbers (pane sizes) or texts (apps seen).
      const kind = path === 'paneSizes' ? 'number' : 'string';
      return Object.fromEntries(Object.entries(v).filter(([k, x]) => k !== '__proto__' && typeof x === kind && (kind === 'string' || inRange('', x as number))));
    }
    return Object.fromEntries(Object.entries(like).map(([k, x]) => [k, Object.hasOwn(v, k) ? check(`${path}.${k}`, v[k], x) ?? x : x]));
  }
  if (typeof v !== typeof like) return undefined;
  if (typeof v === 'number') return inRange(path, v) ? v : undefined;
  if (typeof v === 'string') return WORDS[path] && !WORDS[path].includes(v) ? undefined : v.slice(0, 300);
  return v;
}

function inRange(path: string, v: number): boolean {
  const [min, max] = LIMITS[path] ?? [0, 100_000];
  return Number.isFinite(v) && v >= min && v <= max;
}

const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 500) : undefined);

function checkLayout(v: unknown): Config['layout'] {
  if (!isObject(v) || !Array.isArray(v.rows)) return undefined;
  const px = (x: unknown) => (typeof x === 'number' && inRange('', x) ? Math.round(x) : undefined);
  const rows = v.rows.filter(isObject).map((r) => ({
    h: px(r.h),
    cells: (Array.isArray(r.cells) ? r.cells : []).filter(isObject)
      .flatMap((c) => VISUALIZERS.filter((id) => id === c.id).map((id) => ({ id, w: px(c.w) }))),
  }));
  return { rows: rows.filter((r) => r.cells.length), locked: v.locked === true };
}
