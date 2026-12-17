import type { AppWindow } from '../../windows/appWindow';
import type { PreferencePage } from '../preferenceTypes';
import { appearance } from './appearance';
import { audio } from './audio';
import { calls } from './calls';
import { general } from './general';
import { lightShow } from './lightShow';
import { meters } from './meters';
import { nowPlaying } from './nowPlaying';
import { video } from './video';
import type { SettingsDraft } from './rowMakers';

export { effectChoice } from './lightShow';
export type { SettingsDraft };

/**
 * Everything in the Preferences window: the categories, and for each setting its words, its choices,
 * and how to read and change it. All of it reads and changes the draft; only the buttons act at once.
 */
export function preferencePages(ui: AppWindow, draft: SettingsDraft): PreferencePage[] {
  return [
    general(ui, draft), appearance(ui, draft), audio(draft), calls(ui, draft), meters(draft), lightShow(ui, draft), video(ui, draft), nowPlaying(draft),
  ];
}
