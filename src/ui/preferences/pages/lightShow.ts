import { EFFECT_GROUPS, EFFECT_NAMES, type BackgroundSettings } from '../../../visuals';
import type { AppWindow } from '../../windows/appWindow';
import type { PreferencePage, PreferenceRow } from '../preferenceTypes';
import { check, choice, EFFECTS, EVERY, percent, slider, times, type SettingsDraft } from './rowMakers';

/** The effect to look at, next to the Light Show's preview. */
export function effectChoice({ now, change }: SettingsDraft): PreferenceRow & { kind: 'choice' } {
  return choice('Effect', EFFECTS, () => now.background.effect, (effect) => change.background({ effect })) as PreferenceRow & { kind: 'choice' };
}

export function lightShow(ui: AppWindow, { now, change: to }: SettingsDraft): PreferencePage {
  const bg = () => now.background;
  const set = (c: Partial<BackgroundSettings>) => to.background(c);
  const { available } = ui.background;
  const effects = () => EFFECT_GROUPS.map(([group, names]): [string, [string, string][]] => [group, names.map((n) => [n, n])]);
  const rave = EFFECT_GROUPS[EFFECT_GROUPS.length - 1][1];
  const layered = () => bg().layers;
  const shortcuts = (skipped: () => string[], change: (skip: string[]) => void): [string, () => void][] => [
    ['All', () => change([])],
    ['No rave (flashing) ones', () => change([...new Set([...skipped(), ...rave])])],
    ['Only rave', () => change(EFFECT_NAMES.filter((n) => !rave.includes(n)))],
  ];
  /** The effects not in `names`: settings keep the ones left out. */
  const others = (names: string[]) => EFFECT_NAMES.filter((n) => !names.includes(n));
  return {
    id: 'lightshow', title: 'Light Show', preview: 'lightShow', rows: [], children: [
      {
        id: 'effect', title: 'Effect', rows: [
          choice('Effect', EFFECTS, () => bg().effect, (effect) => set({ effect }),
            { hint: () => (bg().cycleSec || bg().cycleBeats || bg().switchOnBeat ? 'Auto-switch goes on from this one.' : '') }),
          slider('Flashing on beats', [0, 1, 0.05], (v) => (v ? percent(v) : 'Off'), () => bg().flashing, (flashing) => set({ flashing }),
            { hint: 'Strobe and negative flashes, at most 3 a second.', words: 'epilepsy strobe' }),
          slider('Reacts to the music', [0, 3, 0.1], times, () => bg().reactivity, (reactivity) => set({ reactivity }), { words: 'reactivity bass' }),
          slider('Speed', [0.1, 3, 0.1], times, () => bg().speed, (speed) => set({ speed })),
          slider('Brightness', [0.2, 2, 0.05], percent, () => bg().brightness, (brightness) => set({ brightness })),
        ],
      },
      {
        id: 'layer', title: 'Second layer', rows: [
          check('Layer a second effect over the first', layered, (layers) => set({ layers })),
          choice('Effect', EFFECTS, () => bg().effect2, (effect2) => set({ effect2, layers: true })),
          choice('Blend', [
            ['screen', 'Screen (both glow)'], ['add', 'Add (brightest)'], ['lighten', 'Lighten (the brighter one wins)'], ['mix', 'Mix (see-through)'],
            ['overlay', 'Overlay (more contrast)'], ['multiply', 'Multiply (only where both are bright)'], ['difference', 'Difference (inverts)'],
          ], () => bg().blend, (blend) => set({ blend }), { enabled: layered }),
          slider('Amount', [0, 1, 0.05], percent, () => bg().blendAmount, (blendAmount) => set({ blendAmount }), { enabled: layered }),
        ],
      },
      {
        id: 'cover', title: 'Cover art', rows: [
          choice("The song's cover", [
            ['off', 'Off'], ['melt', 'Melt into the effect'], ['liquid', 'Liquid'], ['swirl', 'Swirl'], ['tunnel', 'Tunnel'], ['kaleido', 'Kaleidoscope'],
          ], () => bg().cover, (cover) => set({ cover }), { hint: 'Uses the current song of the apps Now Playing allows.', words: 'album texture warp' }),
          slider('Amount', [0, 1, 0.05], percent, () => bg().coverAmount, (coverAmount) => set({ coverAmount }), { enabled: () => bg().cover !== 'off' }),
          check("Take the colors from the song's cover", () => bg().coverColors, (coverColors) => set({ coverColors }),
            { hint: 'Every effect is drawn in them, with or without the cover itself.', words: 'album palette colours' }),
          slider('Color strength', [0.05, 1, 0.05], percent, () => bg().coverColorAmount, (coverColorAmount) => set({ coverColorAmount }), { enabled: () => bg().coverColors, words: 'palette' }),
        ],
      },
      {
        id: 'sync', title: 'BPM sync', rows: [
          check('Sync beats to the BPM', () => bg().beatSync, (beatSync) => set({ beatSync }), { hint: 'Without a clear beat it goes by the bass.', words: 'tempo' }),
          choice('React on', [[1, 'Every beat'], [2, 'Every 2nd beat'], [4, 'Every 4th beat']], () => bg().beatEvery, (beatEvery) => set({ beatEvery }), { enabled: () => bg().beatSync }),
          check('Move at the speed of the music', () => bg().beatSpeed, (beatSpeed) => set({ beatSpeed }), { hint: '120 BPM is the normal speed.', words: 'tempo' }),
        ],
      },
      {
        id: 'switching', title: 'Auto-switch', rows: [
          choice('Switch effect', [[0, 'Never (stay on one)'], ...EVERY], () => bg().cycleSec, (cycleSec) => set({ cycleSec }), { enabled: () => !bg().cycleBeats, words: 'timer cycle' }),
          choice('Or count beats', [[0, 'No, by the time above'], [8, 'Every 8 beats'], [16, 'Every 16 beats'], [32, 'Every 32 beats'], [64, 'Every 64 beats'], [128, 'Every 128 beats']],
            () => bg().cycleBeats, (cycleBeats) => set({ cycleBeats }), { words: 'bpm tempo' }),
          check('Also switch on big beats', () => bg().switchOnBeat, (switchOnBeat) => set({ switchOnBeat }), { hint: 'At most every 8 seconds.' }),
          check('Shuffle', () => bg().shuffle, (shuffle) => set({ shuffle }), { hint: 'Random, with no repeats until all were shown.' }),
          slider('Fade between effects', [0, 10, 0.5], (v) => (v ? `${v} s` : 'Cut'), () => bg().fadeSec, (fadeSec) => set({ fadeSec }), { words: 'transition crossfade' }),
          {
            kind: 'ticks', label: 'Effects to switch between', groups: effects, get: () => others(bg().skip), set: (on) => set({ skip: others(on) }),
            shortcuts: shortcuts(() => bg().skip, (skip) => set({ skip })),
          },
        ],
        children: [
          {
            id: 'switching2', title: 'With two layers', rows: [
              check('Switch the first effect', () => bg().switch1, (switch1) => set({ switch1 })),
              check('Switch the second effect', () => bg().switch2, (switch2) => set({ switch2 })),
              choice('When both switch', [['together', 'At the same time'], ['turns', 'Take turns (one each time)'], ['shifted', 'The second one a little later'], ['separate', 'Each on its own timer']],
                () => bg().switchOrder, (switchOrder) => set({ switchOrder }), { enabled: () => bg().switch1 && bg().switch2 }),
              slider('How much later', [1, 60, 1], (v) => `${v} s`, () => bg().shiftSec, (shiftSec) => set({ shiftSec }), { enabled: () => bg().switchOrder === 'shifted' }),
              choice("The second one's own timer", [[0, 'Never'], ...EVERY], () => bg().cycleSec2, (cycleSec2) => set({ cycleSec2 }), { enabled: () => bg().switchOrder === 'separate' }),
              check('The second uses the same list of effects as the first', () => bg().skip2 === null, (same) => set({ skip2: same ? null : [...bg().skip] })),
              {
                kind: 'ticks', label: 'Effects for the second layer', groups: effects, get: () => others(bg().skip2 ?? bg().skip), set: (on) => set({ skip2: others(on) }),
                shortcuts: shortcuts(() => bg().skip2 ?? bg().skip, (skip2) => set({ skip2 })), enabled: () => bg().skip2 !== null,
              },
            ],
          },
        ],
      },
      {
        id: 'quality', title: 'Window and quality', rows: [
          check('Light show in its own window', () => now.popoutOpen, to.popoutOpen, { enabled: () => available, words: 'pop out second screen' }),
          check('Keep that window on top', () => now.lightShowWindow.onTop, (onTop) => to.lightShowWindow({ onTop })),
          choice('Resolution', [[1, 'Full'], [0.5, 'Half (lighter)']], () => bg().scale, (scale) => set({ scale })),
          choice('Frame rate', [[15, '15 fps (lightest)'], [20, '20 fps'], [30, '30 fps'], [60, '60 fps']], () => bg().fps, (fps) => set({ fps }),
            { hint: 'While the screenshare or the camera shows it, theirs is used.' }),
        ],
      },
    ],
  };
}
