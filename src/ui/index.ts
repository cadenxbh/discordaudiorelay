/** The window. Knows nothing about Discord or audio: the app package connects them. */
import './common/quietWidgets'; // first: before any widget is made
export type { ColorSettings } from './preferences/shownSettings';
export { AppWindow } from './windows/appWindow';
export type { FollowPerson } from './channels/followMenu';
export type { DependencyItem } from './guide/dependencyList';
export { GuideWindow } from './guide/guideWindow';
export { appIcon } from './common/icons';
export type { LyricsSource } from './panels/lyricsPanel';
export { AUDIO_KINDS } from './common/types';
export type { GoLiveLimits, GoLiveState, VideoPreviewRequest } from './common/types';
export type { Sources } from './menus/videoMenu';
