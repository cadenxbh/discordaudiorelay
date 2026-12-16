/** Everything drawn for the Light Show and the stream: the GPU renderer, its effects, and the overlays. */
export { BACKGROUND_DEFAULTS, VisualBackground, type BackgroundSettings, type BlendMode, type CoverStyle } from './background';
export { disposeFlashWarning, flashWarning } from './flashWarning';
export { freeImage } from './freeImage';
export { FONT_FAMILY, scalePoints, uiFont } from './fonts';
export { layoutLine, litWidths, lyricFont, paintLine, type LyricLayout } from './lyricsLayout';
export { LyricsOverlay } from './lyricsOverlay';
export { EFFECT_GROUPS, EFFECT_NAMES } from './presets';
export { SongOverlay, type CardLook, type Corner, type OverlayImage, type OverlaySong } from './songOverlay';
