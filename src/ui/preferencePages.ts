import { EFFECT_GROUPS, EFFECT_NAMES, type BackgroundSettings } from '../visuals';
import type { AppWindow } from './appWindow';
import type { Draft } from './draft';
import { FollowPicker } from './followPicker';
import type { PreferencePage, PreferenceRow } from './preferencesWindow';
import { VISUALIZER_NAMES, type PictureSettings, type SpectrogramSettings, type VisualizerId } from './types';
import { METER_PRESETS, SCOPE_PRESETS, SPECTROGRAM_PRESETS } from './views';

/** The window's settings, edited but not in effect before Apply. */
export type SettingsDraft = Draft<AppWindow['now'], AppWindow['change']>;

type Extra = Pick<PreferenceRow, 'hint' | 'words' | 'enabled'>;

const check = (label: string, get: () => boolean, set: (on: boolean) => void, more: Extra = {}): PreferenceRow => ({ kind: 'check', label, get, set, ...more });
const choice = <T extends string | number>(label: string, options: [T, string][] | (() => [T, string][]), get: () => T, set: (v: T) => void, more: Extra = {}): PreferenceRow =>
  ({ kind: 'choice', label, options: typeof options === 'function' ? options : () => options, get, set: set as (v: never) => void, ...more });
const slider = (label: string, [min, max, step]: [number, number, number], show: (v: number) => string, get: () => number, set: (v: number) => void,
  more: Extra = {}): PreferenceRow => ({ kind: 'slider', label, min, max, step, show, get, set, ...more });
const button = (label: string, text: string, run: () => void, more: Extra = {}): PreferenceRow => ({ kind: 'button', label, button: text, run, ...more });
const note = (label: string): PreferenceRow => ({ kind: 'note', label });

const percent = (v: number) => `${Math.round(v * 100)}%`;
const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${ms / 1000} s`);
const times = (v: number) => `${v.toFixed(2).replace(/\.?0+$/, '')}x`;
const named = <K extends string>(names: Record<K, string>) => Object.entries(names) as [K, string][];
const TRAILS: [number, string][] = [[0, 'Off'], [1, 'Short'], [2, 'Long']];
const EVERY: [number, string][] = [[15, 'Every 15 s'], [30, 'Every 30 s'], [60, 'Every minute'], [120, 'Every 2 minutes'], [300, 'Every 5 minutes']];
const EFFECTS = EFFECT_GROUPS.flatMap(([group, names]) => names.map((n): [string, string] => [n, `${n} (${group})`]));
const COUNTS: [number, string][] = [[0, 'None'], [1, '1'], [2, '2'], [3, '3']];
const CORNERS: [PictureSettings['overlayCorner'], string][] = [
  ['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right'],
];

/**
 * Everything in the Preferences window: the categories, and for each setting its words, its choices,
 * and how to read and change it. All of it reads and changes the draft; only the buttons act at once.
 */
export function preferencePages(ui: AppWindow, draft: SettingsDraft): PreferencePage[] {
  return [
    general(ui, draft), appearance(ui, draft), audio(draft), calls(ui, draft), meters(draft), lightShow(ui, draft), video(ui, draft), nowPlaying(draft),
  ];
}

/** The effect to look at, next to the Light Show's preview. */
export function effectChoice({ now, change }: SettingsDraft): PreferenceRow & { kind: 'choice' } {
  return choice('Effect', EFFECTS, () => now.background.effect, (effect) => change.background({ effect })) as PreferenceRow & { kind: 'choice' };
}

function general(ui: AppWindow, { now, change }: SettingsDraft): PreferencePage {
  const hide = (key: 'account' | 'people' | 'places' | 'code', label: string) =>
    check(label, () => now.streamerMode[key], (on) => change.streamerMode({ [key]: on }), { words: 'hide' });
  return {
    id: 'general', title: 'General', rows: [], children: [
      {
        id: 'startup', title: 'Startup and updates', rows: [
          check('Launch on startup', () => !!now.autostart, change.autostart, {
            enabled: () => now.autostart !== undefined, words: 'boot login autostart',
            hint: () => (now.autostart === undefined ? 'Only in the downloaded version.' : ''),
          }),
          check('Check for updates automatically', () => now.checkUpdates, change.checkUpdates),
          button('Updates', 'Check now', () => ui.onCheckUpdates(), { hint: 'The answer is shown in the main window.' }),
        ],
      },
      {
        id: 'streamer', title: 'Streamer mode', rows: [
          check('Hide personal details in this app', () => now.streamerMode.enabled, (enabled) => change.streamerMode({ enabled }), { hint: 'Ctrl+Shift+S', words: 'privacy' }),
          note('What to hide:'),
          hide('account', 'My account (name, picture, custom status)'),
          hide('people', "Other people's names and pictures"),
          hide('places', 'Servers, channels and groups (names and icons)'),
          hide('code', "The call's privacy code"),
        ],
      },
      {
        id: 'sounds', title: 'Sound effects', rows: [
          check('Sound effects', () => now.sounds.enabled, (enabled) => change.sounds({ enabled }), { hint: 'On joining, leaving, muting and unmuting. Only you hear them.' }),
          slider('Volume', [5, 100, 5], (v) => `${v}%`, () => now.sounds.volume, (volume) => change.sounds({ volume }), { enabled: () => now.sounds.enabled }),
        ],
      },
      {
        id: 'files', title: 'Export and import', rows: [
          button('Export', 'Export settings...', () => ui.askExport(), { hint: 'All settings and presets in one file, without your accounts.', words: 'backup save' }),
          button('Import', 'Import settings...', () => ui.askImport(),
            { hint: 'Replaces your settings and presets with the ones in a file. Your accounts stay as they are.', words: 'restore load' }),
        ],
      },
    ],
  };
}

function appearance(ui: AppWindow, { now, change }: SettingsDraft): PreferencePage {
  const bg = () => now.background;
  const { available } = ui.background;
  return {
    id: 'appearance', title: 'Appearance', rows: [], children: [
      {
        id: 'theme', title: 'Theme and colors', rows: [
          choice('Theme', [['system', 'System default'], ['dark', 'Dark'], ['light', 'Light']], () => now.theme, change.theme, { words: 'mode colour color' }),
          choice('Level meter colors', named(METER_PRESETS), () => now.colors.meter, (meter) => change.colors({ meter }), { words: 'colours' }),
          choice('Scope and waveform colors', named(SCOPE_PRESETS), () => now.colors.scope, (scope) => change.colors({ scope }), { words: 'goniometer oscilloscope colours' }),
          choice('Spectrogram colors', named(SPECTROGRAM_PRESETS), () => now.colors.spectrogram, (spectrogram) => change.colors({ spectrogram }), { words: 'colours' }),
        ],
      },
      {
        id: 'behind', title: 'Behind the panels', rows: [
          check('Light show behind the panels', () => bg().enabled, (enabled) => change.background({ enabled }),
            { enabled: () => available, hint: available ? 'What it shows is set under Light Show.' : 'Not built: npm run build:native', words: 'background visuals' }),
          slider('Panel opacity', [0.1, 1, 0.05], percent, () => bg().opacity, (opacity) => change.background({ opacity }),
            { hint: 'How solid the panels are in front of it.', words: 'transparency see-through', enabled: () => bg().enabled }),
          check('Pause while the main window is not focused', () => bg().pauseUnfocused, (pauseUnfocused) => change.background({ pauseUnfocused }),
            { hint: 'Its own window, the screenshare and the camera keep going.', enabled: () => bg().enabled }),
        ],
      },
    ],
  };
}

/** Getting into calls and out of them. */
function calls(ui: AppWindow, { now, change }: SettingsDraft): PreferencePage {
  const v = () => now.follow;
  return {
    id: 'calls', title: 'Calls', rows: [], children: [
      {
        id: 'joining', title: 'Rejoin and pause', rows: [
          check('Rejoin my call automatically after restarting the app', () => now.rejoin, change.rejoin,
            { hint: 'Within 10 minutes. When off, a line at the top offers it.' }),
          check('Pause when nobody else is in the call', () => now.pauseAlone, change.pauseAlone, { hint: 'Nothing is sent until someone joins.', words: 'alone' }),
        ],
      },
      {
        id: 'follow', title: 'Follow', rows: [
          check('Follow someone between voice channels', () => v().enabled && !!v().person, (enabled) => change.follow({ enabled }),
            { enabled: () => !!v().person, hint: 'Joins the voice channel they are in, and moves when they move.' }),
          check('Leave the call when they leave', () => v().leave, (leave) => change.follow({ leave })),
          check('Stay out of AFK channels', () => v().skipAfk, (skipAfk) => change.follow({ skipAfk }),
            { hint: 'When they go to a server\'s AFK channel, the relay stays where it is. Nobody can speak there.', words: 'away idle' }),
          check('Disconnect when their channel can\'t be joined', () => v().leaveStuck, (leaveStuck) => change.follow({ leaveStuck }),
            { hint: 'When it is full or closed to the relay. When off, the relay stays in the call it is in.', words: 'full unable leave' }),
          {
            kind: 'widget', label: 'Who to follow', words: 'friends person user id',
            make: () => new FollowPicker(ui.follow, () => v().person, (person) => change.follow({ person, enabled: true })),
          },
        ],
      },
    ],
  };
}

function audio({ now, change }: SettingsDraft): PreferencePage {
  return {
    id: 'audio', title: 'Audio', rows: [], children: [
      {
        id: 'sending', title: 'Sending', rows: [
          check('Mono', () => now.mono, change.mono, { hint: 'Both channels carry the same mix of left and right.' }),
          check("Use the channel's bitrate", () => now.forceBitrate, change.forceBitrate, { hint: 'The bitrate picked in the main window is then the ceiling.', words: 'force kbps' }),
          check('Fade on mute and unmute', () => now.fade.enabled, (enabled) => change.fade({ enabled })),
          slider('Fade time', [50, 3000, 50], seconds, () => now.fade.ms, (ms) => change.fade({ ms }), { enabled: () => now.fade.enabled }),
        ],
      },
      {
        id: 'leveller', title: 'Loudness levelling', rows: [
          check('Loudness levelling', () => now.leveller.enabled, (enabled) => change.leveller({ enabled }),
            { hint: 'Slowly turns quiet songs up and loud ones down.', words: 'normalize lufs agc' }),
          slider('Aim for', [-30, -8, 1], (v) => `${v} LUFS`, () => now.leveller.targetLufs, (targetLufs) => change.leveller({ targetLufs }),
            { hint: 'Higher is louder. Streaming services use about -14.', words: 'target loudness', enabled: () => now.leveller.enabled }),
          choice('Strength', [['gentle', 'Gentle (up to ±6 dB, slow)'], ['normal', 'Normal (up to ±10 dB)'], ['strong', 'Strong (up to ±15 dB, quicker)']],
            () => now.leveller.strength, (strength) => change.leveller({ strength }), { enabled: () => now.leveller.enabled }),
        ],
      },
      {
        id: 'limiter', title: 'Limiter', rows: [
          check('Limiter', () => now.limiter.enabled, (enabled) => change.limiter({ enabled }), { hint: 'Keeps peaks from clipping, after the gain.', words: 'clip peak' }),
          slider('Ceiling', [-12, 0, 0.1], (v) => `${v.toFixed(1)} dBFS`, () => now.limiter.ceilingDb, (ceilingDb) => change.limiter({ ceilingDb }),
            { enabled: () => now.limiter.enabled }),
          slider('Release', [10, 1000, 10], (v) => `${v} ms`, () => now.limiter.releaseMs, (releaseMs) => change.limiter({ releaseMs }),
            { hint: 'How fast it lets go: short is punchy, long is smooth.', enabled: () => now.limiter.enabled }),
        ],
      },
      {
        id: 'gate', title: 'Silence gate', rows: [
          check('Silence gate', () => now.gate.enabled, (enabled) => change.gate({ enabled }), { hint: 'Sends nothing while the input is quiet.' }),
          slider('Stop sending below', [-90, -20, 1], (v) => `${v} dBFS`, () => now.gate.thresholdDb, (thresholdDb) => change.gate({ thresholdDb }),
            { words: 'threshold', enabled: () => now.gate.enabled }),
          slider('After it has been quiet for', [250, 15000, 250], seconds, () => now.gate.holdMs, (holdMs) => change.gate({ holdMs }),
            { words: 'hold', enabled: () => now.gate.enabled }),
        ],
      },
      {
        id: 'buffers', title: 'Buffers', rows: [
          choice('Capture buffer', [[10, '10 ms'], [20, '20 ms (default)'], [40, '40 ms'], [80, '80 ms']], () => now.buffers.captureMs, (captureMs) => change.buffers({ captureMs }),
            { hint: 'Lower is less delay. Raise it if the health panel counts input gaps.', words: 'latency' }),
          choice('Encoder block', [[10, '10 ms'], [20, '20 ms (default)']], () => now.buffers.blockMs, (blockMs) => change.buffers({ blockMs }), { words: 'latency' }),
        ],
      },
    ],
  };
}

function meters({ now, change }: SettingsDraft): PreferencePage {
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
        id: 'spectrogram', title: 'Spectrogram', rows: [], children: [
          { id: 'spectrogramCard', title: 'In its panel', rows: spectrogram('card') },
          { id: 'spectrogramExpanded', title: 'Filling the window', rows: spectrogram('expanded') },
        ],
      },
    ],
  };
}

function lightShow(ui: AppWindow, { now, change: to }: SettingsDraft): PreferencePage {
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

/** The screenshare and the camera: the same settings for each, and the lyrics over both. */
function video(ui: AppWindow, draft: SettingsDraft): PreferencePage {
  const { now, change } = draft;
  const l = () => now.lyrics;
  const set = change.lyrics;
  const same = () => now.camera.same;
  const warning = check('Flashing lights warning on the stream preview', () => now.goLive.flashWarning, (flashWarning) => change.goLive({ flashWarning }),
    { hint: 'On while the stream shows the visuals, so people see it before they watch.', words: 'epilepsy strobe' });
  return {
    id: 'video', title: 'Video', rows: [], children: [
      picturePages(ui, draft, 'goLive', [warning]),
      picturePages(ui, draft, 'camera'),
      {
        id: 'lyricsStream', title: 'Lyrics overlay', preview: 'bothVideos', rows: [
          check('Show on the screenshare', () => l().stream, (stream) => set({ stream })),
          check('Show on the camera', () => (same() ? l().stream : now.camera.lyrics), (lyrics) => change.camera({ lyrics }), { enabled: () => !same() }),
          choice('Lines before the sung one', COUNTS, () => l().streamBefore, (streamBefore) => set({ streamBefore })),
          choice('Lines after the sung one', COUNTS, () => l().streamAfter, (streamAfter) => set({ streamAfter })),
          slider('Text size', [0.5, 3, 0.05], percent, () => l().streamSize, (streamSize) => set({ streamSize }), { hint: "On top of the song overlay's size." }),
          slider('Width', [0.2, 1, 0.05], percent, () => l().streamWidth, (streamWidth) => set({ streamWidth }), { hint: 'Of the picture.' }),
          choice('Position', [
            ['card', 'With the song card, in its corner'], ['center', 'Bottom center'], ['top', 'Top center'],
            ['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right'],
          ], () => l().streamPlace, (streamPlace) => set({ streamPlace }), { hint: 'Margins and background opacity are those of the song overlay.' }),
          choice('Alignment', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], () => l().streamAlign, (streamAlign) => set({ streamAlign })),
        ],
      },
    ],
  };
}

/** The screenshare's pages, or the camera's (which may go by the screenshare's settings). */
function picturePages(ui: AppWindow, { now, change }: SettingsDraft, key: 'goLive' | 'camera', extra: PreferenceRow[] = []): PreferencePage {
  const camera = key === 'camera';
  const items = camera ? ui.camera : ui.goLive;
  const id = camera ? 'camera' : 'screenshare';
  const same = () => camera && now.camera.same;
  const s = (): PictureSettings => (same() ? now.goLive : now[key]);
  const set = (c: Partial<PictureSettings>) => change[key](c);
  const own = (more: Extra = {}): Extra => ({ ...more, enabled: () => !same() && (more.enabled?.() ?? true) });
  /** Said at the top of each greyed page. */
  const why = () => (same() ? "The same as the screenshare's. Change that under Video > Camera." : '');
  const { heights, fps, kbps } = items.kind;
  const offered = (key: 'heights' | 'fps' | 'kbps') => () => (same() ? ui.goLive.kind[key] : { heights, fps, kbps }[key]);
  const margin = (label: string, k: 'overlayMarginX' | 'overlayMarginY', max: number) =>
    slider(label, [0, max, 1], (v) => (v ? `${v} px` : 'At the edge'), () => s()[k], (v) => set({ [k]: v }),
      own({ hint: k === 'overlayMarginX' ? 'Pixels of a 720p picture; bigger ones scale it.' : undefined, words: 'margin position' }));
  const start = check(camera ? 'Turn the camera on when joining a call' : 'Screenshare when joining a call', () => now[key].onJoin, (onJoin) => set({ onJoin }), { words: 'automatic' });
  return {
    id, title: camera ? 'Camera' : 'Screenshare', preview: key,
    rows: camera ? [
      check("Use the screenshare's settings for the camera too", () => now.camera.same, (on) => change.camera({ same: on }),
        { hint: 'Source, overlays and quality, so there is one set to keep. The camera stays within the 720p at 30 fps that Discord allows it.', words: 'same both link copy' }),
      start,
    ] : [start, ...extra],
    children: [
      {
        id: `${id}Source`, title: 'Source', rows: [
          choice('Source', () => items.sourceList(s().source), () => s().source, (source) => set({ source }), own({ words: 'webcam obs visuals', hint: why })),
          button('Cameras', 'Look for cameras again', () => ui.onRefreshCameras()),
          choice('Transition', [['cut', 'Cut'], ['fade', 'Crossfade'], ['dip', 'Fade through black']], () => s().transition, (transition) => set({ transition }), own({ hint: 'When the source changes.' })),
          slider('Transition length', [100, 5000, 100], seconds, () => s().transitionMs, (transitionMs) => set({ transitionMs }), own({ enabled: () => s().transition !== 'cut' })),
        ],
      },
      {
        id: `${id}Overlay`, title: 'Overlays', rows: [
          check('Show the current song', () => s().overlay, (overlay) => set({ overlay }), own({ words: 'now playing card', hint: why })),
          check('Show synced lyrics', () => (camera && !same() ? now.camera.lyrics : now.lyrics.stream), (on) => (camera ? change.camera({ lyrics: on }) : change.lyrics({ stream: on })),
            own({ hint: 'How they look is in Video > Lyrics overlay.' })),
          check('Only over the visuals', () => s().overlayVisualsOnly, (overlayVisualsOnly) => set({ overlayVisualsOnly }),
            own({ hint: 'The song and the lyrics go away while a camera is the source.', words: 'hide camera source' })),
          choice('Corner', CORNERS, () => s().overlayCorner, (overlayCorner) => set({ overlayCorner }), own({ words: 'position' })),
          margin('Distance from the side', 'overlayMarginX', 600),
          margin('Distance from the top or bottom', 'overlayMarginY', 340),
          slider('Size', [0.5, 3, 0.05], percent, () => s().overlayScale, (overlayScale) => set({ overlayScale }), own({ words: 'scale' })),
          slider('Background opacity', [0, 1, 0.05], percent, () => s().overlayOpacity, (overlayOpacity) => set({ overlayOpacity }), own({ words: 'transparency' })),
        ],
      },
      {
        id: `${id}Quality`, title: 'Quality', rows: [
          choice('Resolution', offered('heights'), () => s().height, (height) => set({ height }), own({ hint: () => why() || items.limitNote })),
          choice('Frame rate', offered('fps'), () => s().fps, (v) => set({ fps: v }), own()),
          choice('Bitrate', offered('kbps'), () => s().kbps, (v) => set({ kbps: v }), own()),
          check('Adapt the bitrate to the connection', () => s().adaptive, (adaptive) => set({ adaptive }), own({ hint: 'Lower while it struggles, up to the one picked.' })),
        ],
      },
    ],
  };
}

function lyrics({ now, change }: SettingsDraft): PreferencePage {
  const l = () => now.lyrics;
  const set = change.lyrics;
  return {
    id: 'lyrics', title: 'Lyrics', rows: [
      note('From LRCLIB (lrclib.net): only the song name, artist, album and length are sent. Only for the apps Now Playing allows.'),
    ], children: [
      {
        id: 'lyricsApp', title: 'Above the player', rows: [
          check('Synced lyrics above the player', () => l().app, (app) => set({ app })),
          choice('Lines before the sung one', COUNTS, () => l().appBefore, (appBefore) => set({ appBefore })),
          choice('Lines after the sung one', COUNTS, () => l().appAfter, (appAfter) => set({ appAfter })),
          choice('Text size', [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['huge', 'Huge']], () => l().appSize, (appSize) => set({ appSize })),
          choice('Alignment', [['left', 'Left'], ['center', 'Center']], () => l().appAlign, (appAlign) => set({ appAlign })),
        ],
      },
      {
        id: 'lyricsLook', title: 'Animation and timing', rows: [
          choice('Scrolling to the next line', [['smooth', 'Smooth'], ['quick', 'Quick'], ['off', 'Off (jump)']], () => l().animation, (animation) => set({ animation })),
          choice('Sung line', [['sweep', 'Lights up as it is sung'], ['line', 'Lights up all at once']], () => l().fill, (fill) => set({ fill })),
          choice('Other lines', [['subtle', 'Slightly dimmed'], ['normal', 'Dimmed'], ['strong', 'Strongly dimmed']], () => l().dim, (dim) => set({ dim })),
          choice('Background vocals', [['below', 'Smaller, under the main line'], ['inline', 'In the line, as written'], ['hide', 'Hidden']], () => l().backing, (backing) => set({ backing }),
            { hint: 'The parts in brackets.' }),
          check('Wrap long lines', () => l().wrap, (wrap) => set({ wrap })),
          slider('Timing', [-2000, 2000, 50], (v) => (v ? `${Math.abs(v)} ms ${v < 0 ? 'earlier' : 'later'}` : 'As published'), () => l().offsetMs, (offsetMs) => set({ offsetMs }),
            { words: 'offset delay sync' }),
        ],
      },
    ],
  };
}

function nowPlaying(draft: SettingsDraft): PreferencePage {
  const { now, change } = draft;
  return {
    id: 'nowplaying', title: 'Now Playing', rows: [], children: [
      {
        id: 'nowplayingShow', title: 'Panel and status', rows: [
          check('Show the now playing panel', () => now.nowPlaying.enabled, (enabled) => change.nowPlaying({ enabled })),
          check('Show as my Discord status ("Listening to ...")', () => now.presence, change.presence),
        ],
      },
      {
        id: 'apps', title: 'Allowed apps', rows: [
          check('Only use the apps ticked below', () => now.nowPlaying.whitelist, (whitelist) => change.nowPlaying({ whitelist }),
            { hint: 'For the panel, the status, lyrics, cover art, and the song on the screenshare and camera.', words: 'whitelist privacy allow' }),
          {
            kind: 'ticks', label: 'Apps seen playing', none: 'None yet: an app is listed once it has played something.', words: 'whitelist allow',
            groups: () => [['', Object.entries(now.seenApps)]], get: () => now.nowPlaying.apps,
            // Ticking an app means you want the list used.
            set: (apps) => change.nowPlaying({ apps, whitelist: now.nowPlaying.whitelist || apps.length > now.nowPlaying.apps.length }),
          },
        ],
      },
      lyrics(draft),
    ],
  };
}
