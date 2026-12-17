/** What every package may use: the log, and what differs between systems. Imports no other package. */
export { dump, initLog, log, mask, recentLog, setLogSink, writeLogLine } from './log';
export { APP_DIR, dataDir, FFMPEG, FFMPEG_MISSING, IS_LINUX, IS_MAC, IS_WIN, PACKAGED, run, userDataRoot } from './platform';
export { findSource, sourceKind, sourceName, windowId, windowParts, withoutWindows, type SourceKind } from './source';
export {
  appId, asioChannels, asioId, audioKind, audioLogName, audioName, audioParts, cleanStrips, DEFAULT_OUTPUT, MIXER, MOST_STRIPS, outputId, sameAudio, STRIP_GAIN,
  type AudioKind, type MixerStrip, type MonitorSettings,
} from './audioSource';
