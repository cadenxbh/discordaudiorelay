/** The window. Knows nothing about Discord or audio: the app package connects them. */
import './quietWidgets'; // first: before any widget is made
export { AppWindow, type ColorSettings } from './appWindow';
export type { FollowPerson } from './followMenu';
export type { LyricsSource } from './lyricsPanel';
export type { GoLiveLimits, GoLiveState, VideoPreviewRequest } from './types';
