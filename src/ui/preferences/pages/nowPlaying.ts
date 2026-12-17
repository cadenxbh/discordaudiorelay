import type { PreferencePage } from '../preferenceTypes';
import { check, choice, COUNTS, note, slider, type SettingsDraft } from './rowMakers';

export function nowPlaying(draft: SettingsDraft): PreferencePage {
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
