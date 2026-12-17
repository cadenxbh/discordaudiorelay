import { METER_PRESETS, SCOPE_PRESETS, SPECTROGRAM_PRESETS } from '../../views';
import type { AppWindow } from '../../windows/appWindow';
import type { PreferencePage } from '../preferenceTypes';
import { check, choice, named, percent, slider, type SettingsDraft } from './rowMakers';

export function appearance(ui: AppWindow, { now, change }: SettingsDraft): PreferencePage {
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
