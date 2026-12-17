import type { BannerKind } from '../../common/types';
import type { AppWindow } from '../../windows/appWindow';
import type { PreferencePage } from '../preferenceTypes';
import { button, check, choice, note, slider, type SettingsDraft } from './rowMakers';

export function general(ui: AppWindow, { now, change }: SettingsDraft): PreferencePage {
  const hide = (key: 'account' | 'people' | 'places' | 'code', label: string) =>
    check(label, () => now.streamerMode[key], (on) => change.streamerMode({ [key]: on }), { words: 'hide' });
  const bannersOn = () => now.banners.enabled;
  const banner = (kind: BannerKind, label: string, hint = '') =>
    check(label, () => now.banners[kind], (on) => change.banners({ [kind]: on }), { enabled: bannersOn, hint, words: 'banner' });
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
          check('Switch it on while OBS is running', () => now.streamerMode.detect, (detect) => change.streamerMode({ detect }),
            { hint: 'And off again afterwards. Streamlabs too. When this is off, the app does not look for them.', words: 'detect automatic streaming recording' }),
          note('What to hide:'),
          hide('account', 'My account (name, picture, custom status)'),
          hide('people', "Other people's names and pictures"),
          hide('places', 'Servers, channels and groups (names and icons)'),
          hide('code', "The call's privacy code"),
          choice('Hidden people are called', [['plain', 'Person 1, Person 2'], ['initial', 'By their first letter: C...']], () => now.streamerMode.names, (names) => change.streamerMode({ names }),
            { hint: 'Your own account too. Servers and channels always get a plain name.', words: 'abbreviate short initial' }),
        ],
      },
      {
        id: 'banners', title: 'Banners', rows: [
          check('Show banners', () => now.banners.enabled, (enabled) => change.banners({ enabled }),
            { hint: 'The colored lines across the window. What a hidden one would say is in the status bar instead.', words: 'message notification notice' }),
          banner('update', 'A new version is available', 'Only as long as the app checks for updates (Startup and updates).'),
          banner('streamer', 'Streamer mode is on'),
          banner('rejoin', 'Rejoining your call after a restart', 'Without it there is no Rejoin button.'),
          banner('muted', 'A moderator muted or deafened you'),
          banner('follow', 'The person you follow could not be followed'),
          banner('missing', 'A program the app needs is missing'),
          banner('answers', 'Answers to what you did', 'Settings exported or imported, and the problem report copied, for example.'),
          choice('Place', [['top', 'Below the menu bar'], ['bottom', 'At the bottom']], () => now.banners.place, (place) => change.banners({ place }), { enabled: bannersOn, words: 'position' }),
          choice('Hide by themselves', [[0, 'Never'], [5, 'After 5 s'], [15, 'After 15 s'], [30, 'After 30 s'], [60, 'After a minute'], [300, 'After 5 minutes']],
            () => now.banners.hideAfterSec, (hideAfterSec) => change.banners({ hideAfterSec }),
            { enabled: bannersOn, hint: 'Being muted and a missing program stay until that is over, or you dismiss them.', words: 'time seconds dismiss' }),
          button('Examples', 'Show them', () => ui.banners.showExamples(now.banners), { enabled: bannersOn, hint: 'Each one ticked above, in the main window for a few seconds.', words: 'test preview' }),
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
