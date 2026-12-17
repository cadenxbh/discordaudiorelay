/**
 * Where sound is taken from, by id:
 *   `output:<id>|<name>`     what an output (speakers, headphones) plays; id `default` is whichever is the default
 *   `app:<program>|<name>`   what one program plays (its .exe on Windows, its bundle id on a Mac, its program on Linux)
 *   `asio:<driver>|<l>,<r>`  two channels of an ASIO driver, counted from 0 (`<l>,-1`: only one, on both sides)
 *   `mixer:`                 the mixer's strips together
 *   anything else            an input device, by its name
 */
export type AudioKind = 'input' | 'output' | 'app' | 'asio' | 'mixer';

export const MIXER = 'mixer:';
export const DEFAULT_OUTPUT = 'output:default|';

/** One strip of the mixer. */
export interface MixerStrip {
  /** Tells the strips apart. */
  id: string;
  source: string;
  /** The user's own name for it; '' shows the source's. */
  name: string;
  gainDb: number;
  /** -1 (left) to 1 (right). */
  pan: number;
  mono: boolean;
  mute: boolean;
  solo: boolean;
  /** Also heard on the monitor output. */
  listen: boolean;
}

/** Where the strips picked for it can be listened to: an output's id ('': off), and how loud. */
export interface MonitorSettings {
  device: string;
  volume: number;
}

export const STRIP_GAIN = { min: -60, max: 12 } as const;
/** More would be no simple mixer (and each is a program that captures). */
export const MOST_STRIPS = 16;

export function audioKind(id: string): AudioKind {
  return id === MIXER ? 'mixer' : (/^(output|app|asio):/.exec(id)?.[1] as AudioKind | undefined) ?? 'input';
}

const plain = (s: string) => s.replace(/[|\x00-\x1f]/g, ' ').trim().slice(0, 120);

export const outputId = (id: string, name: string) => `output:${id.replaceAll('|', ' ')}|${plain(name)}`;
export const appId = (program: string, name: string) => `app:${program.replaceAll('|', ' ')}|${plain(name)}`;
export const asioId = (driver: string, left: number, right: number) => `asio:${plain(driver)}|${left},${right}`;

/** What is before and after the bar: the id and the name (for ASIO: the driver and the channels). */
export function audioParts(id: string): { key: string; rest: string } {
  const body = id.slice(id.indexOf(':') + 1);
  const bar = body.lastIndexOf('|');
  return bar < 0 ? { key: body, rest: '' } : { key: body.slice(0, bar), rest: body.slice(bar + 1) };
}

export function asioChannels(id: string): [left: number, right: number] {
  const [l, r] = audioParts(id).rest.split(',').map(Number);
  return [Number.isInteger(l) && l >= 0 ? l : 0, Number.isInteger(r) ? r : -1];
}

/** Two ids for the same source (names can change, e.g. with a program's version). */
export function sameAudio(a: string, b: string): boolean {
  const kind = audioKind(a);
  if (a === b) return true;
  return kind === audioKind(b) && (kind === 'output' || kind === 'app') && audioParts(a).key === audioParts(b).key;
}

/** Its name, without what kind it is. */
export function audioName(id: string): string {
  const { key, rest } = audioParts(id);
  switch (audioKind(id)) {
    case 'mixer': return 'Mixer';
    case 'output': return key === 'default' ? 'Default output' : rest || key;
    case 'app': return rest || key;
    case 'asio': {
      const [l, r] = asioChannels(id);
      return `${key}, ${r < 0 || r === l ? `channel ${l + 1}` : `channels ${l + 1} and ${r + 1}`}`;
    }
    default: return id;
  }
}

/** For the log, which does not say what programs are used. */
export const audioLogName = (id: string) => (audioKind(id) === 'app' ? 'one app' : audioKind(id) === 'input' ? id : `${audioKind(id)} ${audioName(id)}`);

/** Strips from a saved file, with whatever is wrong in them put right or left out. */
export function cleanStrips(v: unknown): MixerStrip[] {
  if (!Array.isArray(v)) return [];
  const num = (x: unknown, min: number, max: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : 0);
  const seen = new Set<string>();
  return v.filter((s) => typeof s === 'object' && s && typeof s.source === 'string' && s.source && audioKind(s.source) !== 'mixer')
    .slice(0, MOST_STRIPS)
    .map((s, i) => {
      let id = typeof s.id === 'string' && s.id ? s.id.slice(0, 40) : `s${i}`;
      while (seen.has(id)) id += '_';
      seen.add(id);
      return {
        id, source: s.source.slice(0, 400), name: typeof s.name === 'string' ? s.name.slice(0, 60) : '',
        gainDb: num(s.gainDb, STRIP_GAIN.min, STRIP_GAIN.max), pan: num(s.pan, -1, 1),
        mono: s.mono === true, mute: s.mute === true, solo: s.solo === true, listen: s.listen === true,
      };
    });
}
