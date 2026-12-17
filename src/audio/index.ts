/** Sound in and out: devices, capture and encoding, levelling, meter analysis, and the effect sounds. */
export { Analyzer, type AnalysisFrame, type SpectrogramSpec } from './analysis/analysis';
export type { ChromaFrame, ChromaResponse } from './analysis/chroma';
export { Capture, type BufferSettings } from './capture';
export { onChildProcess, trackChild } from './children';
export { listAudioSources, listPlayed, monitorAsOutput, sortSources, type AudioChoice } from './sources/choices';
export { defaultDevice, listAudioDevices, parseAvfoundation } from './sources/devices';
export { hasTap, TAP, type SourceState } from './sources/feeds';
export type { MixLevels, MonitorReport } from './mixing/mixer';
export type { LevellerStrength } from './mixing/leveller';
export { Sounds } from './sounds';
export type { TempoFrame, TempoRange } from './analysis/tempo';
