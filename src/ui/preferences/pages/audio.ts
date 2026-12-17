import type { PreferencePage } from '../preferenceTypes';
import { check, choice, seconds, slider, type SettingsDraft } from './rowMakers';

export function audio({ now, change }: SettingsDraft): PreferencePage {
  return {
    id: 'audio', title: 'Audio', rows: [], children: [
      {
        id: 'sending', title: 'Sending', rows: [
          check('Send from the account', () => now.audioTo.call, (call) => change.audioTo({ call }),
            { hint: 'What everybody in the call hears, as if the account was talking.', words: 'microphone voice route' }),
          check('Send through the screenshare', () => now.audioTo.share, (share) => change.audioTo({ share }),
            { hint: "The stream's sound: only people watching hear it, while screensharing is on. With both on, they hear it twice.", words: 'stream audio sound route go live' }),
          check('Mono', () => now.mono, change.mono, { hint: 'Both channels carry the same mix of left and right.' }),
          check("Use the channel's bitrate", () => now.forceBitrate, change.forceBitrate, { hint: 'The bitrate picked in the main window is then the ceiling.', words: 'force kbps' }),
          check('Fade on mute and unmute', () => now.fade.enabled, (enabled) => change.fade({ enabled })),
          slider('Fade time', [50, 3000, 50], seconds, () => now.fade.ms, (ms) => change.fade({ ms }), { enabled: () => now.fade.enabled }),
        ],
      },
      {
        id: 'leveller', title: 'Loudness levelling', rows: [
          check('Loudness levelling', () => now.leveller.enabled, (enabled) => change.leveller({ enabled }),
            { hint: 'Slowly turns quiet songs up and loud ones down.', words: 'normalize lufs agc' }),
          slider('Aim for', [-30, -8, 1], (v) => `${v} LUFS`, () => now.leveller.targetLufs, (targetLufs) => change.leveller({ targetLufs }),
            { hint: 'Higher is louder. Streaming services use about -14.', words: 'target loudness', enabled: () => now.leveller.enabled }),
          choice('Strength', [['gentle', 'Gentle (up to ±6 dB, slow)'], ['normal', 'Normal (up to ±10 dB)'], ['strong', 'Strong (up to ±15 dB, quicker)']],
            () => now.leveller.strength, (strength) => change.leveller({ strength }), { enabled: () => now.leveller.enabled }),
        ],
      },
      {
        id: 'limiter', title: 'Limiter', rows: [
          check('Limiter', () => now.limiter.enabled, (enabled) => change.limiter({ enabled }), { hint: 'Keeps peaks from clipping, after the gain.', words: 'clip peak' }),
          slider('Ceiling', [-12, 0, 0.1], (v) => `${v.toFixed(1)} dBFS`, () => now.limiter.ceilingDb, (ceilingDb) => change.limiter({ ceilingDb }),
            { enabled: () => now.limiter.enabled }),
          slider('Release', [10, 1000, 10], (v) => `${v} ms`, () => now.limiter.releaseMs, (releaseMs) => change.limiter({ releaseMs }),
            { hint: 'How fast it lets go: short is punchy, long is smooth.', enabled: () => now.limiter.enabled }),
        ],
      },
      {
        id: 'gate', title: 'Silence gate', rows: [
          check('Silence gate', () => now.gate.enabled, (enabled) => change.gate({ enabled }), { hint: 'Sends nothing while the input is quiet.' }),
          slider('Stop sending below', [-90, -20, 1], (v) => `${v} dBFS`, () => now.gate.thresholdDb, (thresholdDb) => change.gate({ thresholdDb }),
            { words: 'threshold', enabled: () => now.gate.enabled }),
          slider('After it has been quiet for', [250, 15000, 250], seconds, () => now.gate.holdMs, (holdMs) => change.gate({ holdMs }),
            { words: 'hold', enabled: () => now.gate.enabled }),
        ],
      },
      {
        id: 'buffers', title: 'Buffers', rows: [
          choice('Capture buffer', [[10, '10 ms'], [20, '20 ms (default)'], [40, '40 ms'], [80, '80 ms']], () => now.buffers.captureMs, (captureMs) => change.buffers({ captureMs }),
            { hint: 'Lower is less delay. Raise it if the health panel counts input gaps.', words: 'latency' }),
          choice('Encoder block', [[10, '10 ms'], [20, '20 ms (default)']], () => now.buffers.blockMs, (blockMs) => change.buffers({ blockMs }), { words: 'latency' }),
        ],
      },
    ],
  };
}
