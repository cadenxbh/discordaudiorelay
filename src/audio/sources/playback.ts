import { audioName, audioParts, IS_LINUX, log, run } from '../../shared';
import { OWN_NAME, ProcessFeed, TapFeed, type FeedEvents, type SourceState } from './feeds';

/** Plays 48 kHz stereo float32 on an output, until it is stopped. */
export interface Playback {
  write(sound: Buffer): void;
  stop(): void;
}

/** More than this waiting for the player: it has stopped reading, and later is too late. About 100 ms. */
const MOST_BYTES = 48000 * 8 / 10;

/** `device`: an output's id (see shared/audioSource.ts). */
export function openPlayback(device: string, onState: (s: SourceState) => void): Playback {
  const { key } = audioParts(device);
  const name = `on ${audioName(device)}`;
  const on: FeedEvents = { sound: () => {}, state: (_, s) => onState(s) };
  return IS_LINUX ? new PacatPlayback(key, name, on) : new TapPlayback(['play', key], name, on);
}

class TapPlayback extends TapFeed implements Playback {
  protected doing = 'monitoring';

  write(sound: Buffer): void {
    const to = this.proc?.stdin;
    if (to?.writable && to.writableLength < MOST_BYTES) to.write(sound);
  }
  protected why(lastLine: string, code: number | null): string {
    // It says what it does, unless it was compiled before it could play: then it just ends.
    if (!lastLine && code === 1) return 'The audio helper is from an older version of the app. Run: npm run build:native';
    return /^\{.*"state":"error"/.test(lastLine) ? super.why(lastLine, code) : `playing stopped (${code}), starting again`;
  }
}

class PacatPlayback extends ProcessFeed implements Playback {
  protected doing = 'monitoring';
  private opened = false;

  constructor(private readonly sink: string, name: string, on: FeedEvents) {
    super(name, on);
  }
  write(sound: Buffer): void {
    const to = this.proc?.stdin;
    if (!to?.writable || !this.proc!.pid || to.writableLength >= MOST_BYTES) return;
    to.write(sound);
    if (!this.opened) this.on.state(0, { state: 'open', message: '' });
    this.opened = true;
  }
  protected command(): [string, string[]] {
    return ['pacat', ['--playback', '--raw', '--format=float32le', '--rate=48000', '--channels=2', '--latency-msec=30',
      `--client-name=${OWN_NAME}`, ...(this.sink === 'default' ? [] : [`--device=${this.sink}`])]];
  }
  protected reset(): void {
    this.opened = false;
  }
  protected data(): void {}
  protected line(text: string): void {
    log('audio', `${this.name}: ${text}`);
  }
  protected missing(): string {
    return 'pacat is needed to monitor (sudo apt install pulseaudio-utils)';
  }
}

/** Linux: the output that is the default now. */
export async function defaultSink(): Promise<string | undefined> {
  const r = await run('pactl', ['get-default-sink']);
  return (r.code === 0 && r.out.trim()) || undefined;
}
