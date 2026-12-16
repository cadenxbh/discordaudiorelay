/** What every package may use: the log, and what differs between systems. Imports no other package. */
export { dump, initLog, log, mask, recentLog, setLogSink, writeLogLine } from './log';
export { dataDir, FFMPEG, FFMPEG_MISSING, IS_LINUX, IS_MAC, IS_WIN, PACKAGED, run, userDataRoot } from './platform';
