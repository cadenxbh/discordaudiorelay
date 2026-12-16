/** Finding synced lyrics, and how they move. Drawing them is up to the ui and visuals packages. */
export { lineAt, LyricsFinder, type LyricLine, type Lyrics } from './lyrics';
export {
  LYRICS_DEFAULTS, LyricScroll, migrateLyrics, placeLines, SCROLL_MS, splitBacking, type LyricParts,
  type LyricsSettings,
} from './lyricsMotion';
