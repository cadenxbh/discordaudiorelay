import { VISUALIZER_NAMES, type SpectrogramSettings, type VisualizerId } from '../../common/types';
import type { PreferencePage, PreferenceRow } from '../preferenceTypes';
import { check, choice, named, seconds, slider, TRAILS, type Extra, type SettingsDraft } from './rowMakers';

export function meters({ now, change }: SettingsDraft): PreferencePage {
  const spectrogram = (kind: 'card' | 'expanded'): PreferenceRow[] => {
    const one = (key: keyof SpectrogramSettings, label: string, values: number[], show: (v: number) => string, more: Extra = {}) =>
      choice(label, values.map((v): [number, string] => [v, show(v)]), () => now.spectrograms[kind][key], (v) => change.spectrograms({ [kind]: { ...now.spectrograms[kind], [key]: v } }), more);
    return [
      one('bands', 'Frequency rows', [128, 256, 480, 960], String, { words: 'resolution' }),
      one('fft', 'FFT size', [2048, 4096, 8192, 16384], String, { hint: 'Higher shows low notes more finely, but reacts slower.' }),
      one('rate', 'Speed', [30, 60, 120], (v) => `${v} columns a second`),
      one('history', 'History', [5, 10, 20, 30, 60], (v) => `${v} s`),
      one('floor', 'Floor', [-80, -100, -120], (v) => `${v} dB`, { hint: 'This level and below is black.' }),
    ];
  };
  return {
    id: 'meters', title: 'Panels and meters', rows: [], children: [
      {
        id: 'panels', title: 'Shown panels', rows: [
          {
            kind: 'ticks', label: 'Visualizers', words: 'meters graphs panels',
            groups: () => [['', named(VISUALIZER_NAMES)]], get: () => now.visualizers,
            set: (ids) => change.visualizers((Object.keys(VISUALIZER_NAMES) as VisualizerId[]).filter((id) => ids.includes(id))),
          },
          check('Health panel', () => now.healthPanel, change.healthPanel),
          check('Mini oscilloscope under the channels', () => now.miniWaveform, change.miniWaveform),
          check('Lock panel layout', () => now.locked, change.locked, { hint: 'Panels can then not be dragged or resized by accident.' }),
        ],
      },
      {
        id: 'spectrum', title: 'Spectrum analyzer', rows: [
          check('Color bars by band', () => now.spectrumColors, change.spectrumColors, { words: 'colour frequency' }),
          slider('Decay', [5, 200, 5], (v) => `${v} dB/s`, () => now.spectrumDecay, change.spectrumDecay, { hint: 'How fast the bars fall. Lower is slower and smoother.', words: 'falloff release speed smoothing' }),
        ],
      },
      {
        id: 'scopes', title: 'Oscilloscopes', rows: [
          choice('Window', [10, 20, 40, 80, 160].map((v): [number, string] => [v, `${v} ms`]), () => now.scopeWindowMs, change.scopeWindowMs, { hint: 'Time across the panel.' }),
          choice('Trails', TRAILS, () => now.scopeTrails, change.scopeTrails, { words: 'persistence afterglow' }),
          choice('Trails (X-Y)', TRAILS, () => now.xyTrails, change.xyTrails, { words: 'persistence afterglow' }),
        ],
      },
      {
        id: 'waveform', title: 'Waveform history', rows: [
          choice('Window', [500, 1000, 2000, 4000].map((v): [number, string] => [v, seconds(v)]), () => now.waveformWindowMs, change.waveformWindowMs, { hint: 'Time across the panel.' }),
        ],
      },
      { id: 'goniometer', title: 'Goniometer', rows: [choice('Trails', TRAILS, () => now.goniometerTrails, change.goniometerTrails, { words: 'persistence stereo' })] },
      {
        id: 'vu', title: 'VU meter', rows: [
          slider('Level that reads 0 VU', [-30, 0, 1], (v) => `${v} dBFS`, () => now.vu.referenceDb, (referenceDb) => change.vu({ referenceDb }),
            { hint: '-18 is usual; loud masters need about -9.', words: 'reference needle' }),
          choice('Needles', [['stereo', 'Left and right'], ['mono', 'One for both']], () => now.vu.needles, (needles) => change.vu({ needles })),
          choice('Face', [['theme', 'Like the other meters'], ['classic', 'Classic cream']], () => now.vu.face, (face) => change.vu({ face })),
        ],
      },
      {
        id: 'bpm', title: 'BPM', rows: [
          choice('Count the beat at', [['auto', 'Automatic (70 to 180)'], ['slow', 'Slow (50 to 100)'], ['medium', 'Medium (80 to 160)'], ['fast', 'Fast (120 to 240)']],
            () => now.bpm.range, (range) => change.bpm({ range }), { hint: 'For when it shows half or double the tempo. The Light Show goes by it too.', words: 'tempo' }),
          slider('Box fades out in', [50, 600, 10], (v) => `${v} ms`, () => now.bpm.fadeMs, (fadeMs) => change.bpm({ fadeMs }), { words: 'flash' }),
        ],
      },
      {
        id: 'waterfall', title: 'Waterfall', rows: [
          choice('Lines', [[20, 'Few (20)'], [40, 'Normal (40)'], [64, 'Many (64)']], () => now.waterfall.lines, (lines) => change.waterfall({ lines }), { words: '3d ridges' }),
          choice('Goes back', [2, 4, 8, 15].map((v): [number, string] => [v, `${v} s`]), () => now.waterfall.seconds, (s) => change.waterfall({ seconds: s }), { hint: 'From the front line to the farthest one.', words: 'speed history time' }),
          choice('Colors', [['scope', 'One color, like the oscilloscopes'], ['heat', 'By loudness, like the spectrogram']], () => now.waterfall.color, (c) => change.waterfall({ color: c }), { words: 'colour' }),
        ],
      },
      {
        id: 'circle', title: 'Circular waveform', rows: [
          choice('Window', [10, 20, 40, 80, 160].map((v): [number, string] => [v, `${v} ms`]), () => now.circle.windowMs, (windowMs) => change.circle({ windowMs }), { hint: 'Time around the circle.' }),
          choice('Trails', TRAILS, () => now.circle.trails, (trails) => change.circle({ trails }), { words: 'persistence afterglow' }),
        ],
      },
      {
        id: 'chroma', title: 'Chromagram', rows: [
          choice('Follows the notes', [['fast', 'Fast'], ['normal', 'Normal'], ['slow', 'Slow']], () => now.chroma.response, (response) => change.chroma({ response }), { hint: 'The key is a guess from about the last 15 seconds.', words: 'smoothing key notes' }),
          check('Name the black keys as flats', () => now.chroma.flats, (flats) => change.chroma({ flats }), { hint: 'E♭ instead of D♯, for example.', words: 'sharps' }),
        ],
      },
      {
        id: 'mixerView', title: 'Mixer volumes', rows: [
          choice('Strips', [[0, 'Below each other'], [1, 'Side by side, with upright bars']], () => Number(now.mixerView.upright), (v) => change.mixerView({ upright: v === 1 }), { hint: 'Drag a bar to change the volume, double-click it for 0 dB.', words: 'vertical horizontal faders levels' }),
          check('Show the mix too', () => now.mixerView.mix, (mix) => change.mixerView({ mix }), { words: 'sum total master' }),
        ],
      },
      {
        id: 'spectrogram', title: 'Spectrogram', rows: [], children: [
          { id: 'spectrogramCard', title: 'In its panel', rows: spectrogram('card') },
          { id: 'spectrogramExpanded', title: 'Filling the window', rows: spectrogram('expanded') },
        ],
      },
    ],
  };
}
