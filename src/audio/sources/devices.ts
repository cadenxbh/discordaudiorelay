import { execFile } from 'node:child_process';
import { FFMPEG, FFMPEG_MISSING, IS_MAC, IS_WIN } from '../../shared';

/**
 * Audio inputs, through ffmpeg: DirectShow on Windows, AVFoundation on macOS, PulseAudio on Linux
 * (PipeWire answers it too). A device is one string, shown in the UI and saved in the config.
 * On Linux that is "Description [source name]": descriptions can repeat, source names can't.
 */
export function listAudioDevices(): Promise<string[]> {
  const args = IS_WIN ? ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']
    : IS_MAC ? ['-f', 'avfoundation', '-list_devices', 'true', '-i', '']
      : ['-sources', 'pulse'];
  return new Promise((resolve, reject) => {
    execFile(FFMPEG, ['-hide_banner', ...args], { windowsHide: true }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error(FFMPEG_MISSING));
      if (IS_WIN) return resolve([...stderr.matchAll(/"([^"]+)" \(audio\)/g)].map((m) => m[1]));
      if (IS_MAC) return resolve(parseAvfoundation(stderr).audio);
      const list = parsePulse(stdout);
      if (!list.length && /unknown input format|not found|cannot|failed|refused/i.test(stdout + stderr)) {
        return reject(new Error('No PulseAudio or PipeWire sources found (this ffmpeg may lack PulseAudio support).'));
      }
      resolve(list);
    });
  });
}

/** ffmpeg's "-list_devices" output on macOS: "[AVFoundation indev @ 0x…] [0] BlackHole 2ch" under two headings.
 * Newer versions add "  [uid:…]" (and "[serial:…]"), which must go: devices are opened by the name alone. */
export function parseAvfoundation(text: string): { video: string[]; audio: string[] } {
  const out = { video: [] as string[], audio: [] as string[] };
  let section: 'video' | 'audio' | undefined;
  for (const line of text.split(/\r?\n/)) {
    const head = /AVFoundation (video|audio) devices/i.exec(line);
    if (head) section = head[1].toLowerCase() as 'video' | 'audio';
    const m = /^\[[^\]]*\]\s+\[\d+\]\s+(.+?)(?:\s+\[uid:.*\])?\s*$/.exec(line);
    if (m && section) out[section].push(m[1]);
  }
  return out;
}

/** "ffmpeg -sources pulse" lines: "* source.name [Description] (audio)". */
export function parsePulse(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^[* ]\s+(\S+) \[(.*)\](?: \([^)]*\))?\s*$/.exec(line);
    if (m) out.push(`${m[2] || m[1]} [${m[1]}]`);
  }
  return out;
}

/** The virtual device people route a relay through, picked when nothing was chosen yet. Never a microphone. */
export function defaultDevice(list: string[]): string | undefined {
  const wanted = IS_WIN ? [/voicemeeter out b3/i, /voicemeeter out/i]
    : IS_MAC ? [/blackhole/i, /loopback audio/i, /soundflower/i]
      : [/relay.*\.monitor\]$/i, /null.*\.monitor\]$/i];
  for (const re of wanted) {
    const d = list.find((x) => re.test(x));
    if (d) return d;
  }
  return undefined;
}

/** ffmpeg's input arguments to capture a device, with a capture buffer of `bufferMs` where the system has one. */
export function audioInputArgs(device: string, bufferMs: number): string[] {
  if (IS_WIN) return ['-f', 'dshow', '-audio_buffer_size', String(bufferMs), '-i', `audio=${device}`];
  if (IS_MAC) return ['-fflags', 'nobuffer', '-f', 'avfoundation', '-i', `:${device}`];
  const source = /\[([^\[\]]+)\]$/.exec(device)?.[1] ?? device;
  // 48 kHz stereo s16 is 192 bytes per ms.
  return ['-fflags', 'nobuffer', '-f', 'pulse', '-name', 'Discord Audio Relay', '-sample_rate', '48000', '-channels', '2',
    '-fragment_size', String(bufferMs * 192), '-i', source];
}
