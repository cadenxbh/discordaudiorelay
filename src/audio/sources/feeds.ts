import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { APP_DIR, audioLogName, audioKind, audioParts, FFMPEG, FFMPEG_MISSING, IS_LINUX, IS_WIN, log, run } from '../../shared';
import { trackChild } from '../children';
import { audioInputArgs } from './devices';

/** What is going on with a source. `open`: capturing. `waiting`: not there now, taken as soon as it is. */
export interface SourceState {
  state: 'starting' | 'open' | 'waiting' | 'error';
  message: string;
  /** The inputs of an ASIO driver, by name. */
  channels?: string[];
  /** The id of the output that is captured or played on. */
  output?: string;
}

export interface FeedEvents {
  /** Stereo samples. A source can send several at once (two copies of a program), told apart by `stream`. */
  sound(stream: number, samples: Float32Array, rate: number): void;
  /** `stream` -1: nothing comes from the source at all now. */
  state(stream: number, s: SourceState): void;
}

export interface Feed {
  stop(): void;
}

const RETRY_MS = 2000;
/** What this app calls itself to the sound server (Linux). */
export const OWN_NAME = 'Discord Audio Relay';

/** The program that captures outputs, programs and ASIO (src/audio/native); not needed on Linux. */
export const TAP = join(APP_DIR, 'src', 'audio', 'native', 'build', 'Release', IS_WIN ? 'audiotap.exe' : 'audiotap');
export const hasTap = () => !IS_LINUX && existsSync(TAP);

/** Starts capturing a source other than ASIO. */
export function openFeed(source: string, bufferMs: number, on: FeedEvents): Feed {
  const { key } = audioParts(source);
  const name = audioLogName(source);
  switch (audioKind(source)) {
    case 'output':
      if (IS_LINUX) return new FfmpegFeed(key === 'default' ? '@DEFAULT_MONITOR@' : `${key}.monitor`, name, bufferMs, on);
      return new TapFeed(['output', key], name, on);
    case 'app':
      return IS_LINUX ? new PulseAppFeed(key, bufferMs, on) : new TapFeed(['app', key], name, on);
    default:
      return new FfmpegFeed(source, name, bufferMs, on);
  }
}

/** Several pairs of channels of one ASIO driver, each a stream: most drivers can be opened only once. */
export const openAsio = (driver: string, pairs: [number, number][], on: FeedEvents): Feed =>
  new TapFeed(['asio', driver, ...pairs.map((p) => p.join(','))], `asio ${driver}`, on);

const floats = (b: Buffer, from: number, bytes: number) => new Float32Array(b.buffer.slice(b.byteOffset + from, b.byteOffset + from + bytes) as ArrayBuffer);

/** Helpers still ending, by what they captured. */
const closing = new Map<string, Promise<void>>();

/** Runs a program that captures (or plays), and starts it again when it ends. */
export abstract class ProcessFeed implements Feed {
  protected proc?: ChildProcess;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private problem = '';

  protected constructor(protected readonly name: string, protected readonly on: FeedEvents) {
    setImmediate(() => void this.start());
  }

  protected abstract command(): [string, string[]];
  protected abstract data(chunk: Buffer): void;
  protected abstract line(text: string): void;
  protected reset(): void {}
  /** The code it ends with to be started again at once. */
  protected again?: number;

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    const { proc } = this;
    if (!proc || proc.exitCode !== null) return;
    // Asked to end by closing its input, if it knows that: an ASIO driver wants to be closed properly.
    if (!this.polite) return void proc.kill();
    const late = setTimeout(() => proc.kill(), 2000);
    closing.set(this.name, new Promise((resolve) => proc.once('close', () => {
      clearTimeout(late);
      closing.delete(this.name);
      resolve();
    })));
    proc.stdin!.end();
  }
  protected polite = false;
  protected doing = 'capturing';

  private async start(): Promise<void> {
    await closing.get(this.name); // the same driver, with other channels
    if (this.stopped) return;
    const [cmd, args] = this.command();
    this.reset();
    let lastLine = '';
    let rest = '';
    let ended = false;
    const proc = this.proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    trackChild(proc);
    log('audio', `${this.doing} ${this.name}`);
    proc.stdin!.on('error', () => {});
    proc.stdout!.on('data', (c: Buffer) => !this.stopped && this.data(c));
    proc.stderr!.on('data', (c: Buffer) => {
      const lines = (rest + c).split(/\r?\n/);
      rest = lines.pop()!.slice(-2000);
      for (const l of lines) if (l.trim() && !this.stopped) this.line(lastLine = l.trim());
    });
    const end = (why: string, soon: boolean) => {
      if (ended || this.stopped) return;
      ended = true;
      if (!soon && why !== this.problem) log('audio', `${this.name}: ${this.problem = why}`);
      if (!soon) this.failed(why);
      this.timer = setTimeout(() => void this.start(), soon ? 200 : RETRY_MS);
    };
    proc.on('error', (e: NodeJS.ErrnoException) => end(e.code === 'ENOENT' ? this.missing() : e.message, false));
    proc.on('close', (code) => end(this.why(lastLine || rest.trim(), code), code === this.again));
  }

  protected missing(): string {
    return FFMPEG_MISSING;
  }
  protected why(lastLine: string, code: number | null): string {
    return lastLine || `it ended (${code})`;
  }
  protected failed(message: string): void {
    this.on.state(-1, { state: 'error', message });
  }
}

/** An input device (or on Linux what an output plays), through ffmpeg. */
class FfmpegFeed extends ProcessFeed {
  private carry: Buffer = Buffer.alloc(0);
  private opened = false;

  constructor(private readonly device: string, name: string, private readonly bufferMs: number, on: FeedEvents) {
    super(name, on);
  }
  protected command(): [string, string[]] {
    return [FFMPEG, ['-hide_banner', '-loglevel', 'error', ...audioInputArgs(this.device, this.bufferMs),
      '-ac', '2', '-ar', '48000', '-f', 'f32le', '-flush_packets', '1', 'pipe:1']];
  }
  protected reset(): void {
    this.carry = Buffer.alloc(0);
    this.opened = false;
  }
  protected data(chunk: Buffer): void {
    if (!this.opened) this.on.state(0, { state: 'open', message: '' });
    this.opened = true;
    const b = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk;
    const whole = b.length - (b.length % 8);
    if (whole) this.on.sound(0, floats(b, 0, whole), 48000);
    this.carry = Buffer.from(b.subarray(whole));
  }
  protected line(): void {}
}

/** An output, a program or an ASIO driver, through the helper. Its output is described in native/src/output.h. */
export class TapFeed extends ProcessFeed {
  private carry: Buffer = Buffer.alloc(0);
  private rates: number[] = [];
  private said = '';
  protected again = 3;
  protected polite = true;

  constructor(protected readonly args: string[], name: string, on: FeedEvents) {
    super(name, on);
  }
  protected command(): [string, string[]] {
    return [TAP, this.args];
  }
  protected reset(): void {
    this.carry = Buffer.alloc(0);
    this.rates = [];
  }
  protected data(chunk: Buffer): void {
    const b = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk;
    let at = 0;
    while (b.length - at >= 8) {
      const stream = b.readUInt32LE(at);
      const bytes = b.readUInt32LE(at + 4) * 8;
      if (b.length - at - 8 < bytes) break;
      this.on.sound(stream, floats(b, at + 8, bytes), this.rates[stream] ?? this.rates[0] ?? 48000);
      at += 8 + bytes;
    }
    this.carry = Buffer.from(b.subarray(at));
  }
  protected line(text: string): void {
    let m: { stream: number; rate: number; output?: string } & SourceState;
    try {
      m = JSON.parse(text);
    } catch {
      return log('audio', `${this.name}: ${text}`);
    }
    if (m.state === 'open') this.rates[m.stream] = m.rate;
    const said = `${m.state}${m.state === 'open' ? ` at ${m.rate} Hz` : `: ${m.message}`}`;
    if (said !== this.said) log('audio', `${this.name} ${this.said = said}`);
    this.on.state(m.stream, { state: m.state, message: m.message, channels: m.channels, output: m.output });
  }
  protected missing(): string {
    return 'The part that captures this is missing (run npm run build:native)';
  }
  protected why(lastLine: string, code: number | null): string {
    try {
      const m = JSON.parse(lastLine);
      if (m.state === 'error') return m.message;
    } catch {
      // it crashed
    }
    return this.args[0] === 'asio' ? `the ASIO driver stopped working (${code}), starting it again` : `capturing stopped (${code}), starting again`;
  }
}

// ---------- Linux: one program ----------

interface PulseStream {
  index: number;
  program: string;
  name: string;
  playing: boolean;
}

/** What plays now, and which program it is. */
export async function pulseStreams(): Promise<PulseStream[]> {
  const r = await run('pactl', ['-f', 'json', 'list', 'sink-inputs']);
  if (r.code !== 0) return [];
  try {
    return (JSON.parse(r.out) as { index: number; corked?: boolean; properties?: Record<string, string> }[]).flatMap((s) => {
      const p = s.properties ?? {};
      if (p['application.name'] === OWN_NAME) return []; // what is being monitored
      const program = p['application.process.binary'] || p['application.name'] || p['node.name'];
      return program ? [{ index: s.index, program, name: p['application.name'] || program, playing: !s.corked }] : [];
    });
  } catch {
    return [];
  }
}

/** Each stream a program plays is recorded on its own, and they come and go with every song or tab. */
class PulseAppFeed implements Feed {
  private readonly streams = new Map<number, { feed: ParecFeed; slot: number }>();
  private watcher?: ChildProcess;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private looking = false;
  private lookAgain = false;

  constructor(private readonly program: string, private readonly bufferMs: number, private readonly on: FeedEvents) {
    setImmediate(() => {
      this.watch();
      void this.look();
    });
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.watcher?.kill();
    for (const s of this.streams.values()) s.feed.stop();
    this.streams.clear();
  }

  private watch(): void {
    if (this.stopped) return;
    const w = this.watcher = spawn('pactl', ['subscribe'], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C' } });
    trackChild(w);
    let ended = false;
    const end = (missing: boolean) => {
      if (ended || this.stopped) return;
      ended = true;
      if (missing) this.on.state(-1, { state: 'error', message: 'pactl and parec are needed to capture one app (sudo apt install pulseaudio-utils)' });
      this.timer = setTimeout(() => this.watch(), missing ? 10_000 : RETRY_MS);
    };
    w.stdout!.on('data', (c: Buffer) => /'(?:new|remove)' on sink-input/.test(String(c)) && void this.look());
    w.on('error', () => end(true));
    w.on('close', () => end(false));
  }

  private async look(): Promise<void> {
    this.lookAgain = true;
    if (this.looking) return;
    this.looking = true;
    while (this.lookAgain && !this.stopped) {
      this.lookAgain = false;
      const now = (await pulseStreams()).filter((s) => s.program === this.program);
      if (this.stopped) return;
      for (const [index, s] of this.streams) {
        if (now.some((x) => x.index === index)) continue;
        s.feed.stop();
        this.streams.delete(index);
      }
      for (const { index } of now) {
        if (this.streams.has(index)) continue;
        const used = [...this.streams.values()].map((s) => s.slot);
        let slot = 0;
        while (used.includes(slot)) slot++;
        this.streams.set(index, { slot, feed: new ParecFeed(index, slot, this.bufferMs, this.on) });
      }
      if (!this.streams.size) this.on.state(0, { state: 'waiting', message: 'Not playing' });
    }
    this.looking = false;
  }
}

class ParecFeed extends ProcessFeed {
  private carry: Buffer = Buffer.alloc(0);
  private opened = false;

  constructor(private readonly index: number, private readonly slot: number, private readonly bufferMs: number, on: FeedEvents) {
    super('one app', on);
  }
  protected command(): [string, string[]] {
    return ['parec', [`--monitor-stream=${this.index}`, '--raw', '--format=float32le', '--rate=48000', '--channels=2',
      `--latency-msec=${this.bufferMs}`, `--client-name=${OWN_NAME}`]];
  }
  protected reset(): void {
    this.carry = Buffer.alloc(0);
    this.opened = false;
  }
  protected data(chunk: Buffer): void {
    if (!this.opened) this.on.state(0, { state: 'open', message: '' });
    this.opened = true;
    const b = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk;
    const whole = b.length - (b.length % 8);
    if (whole) this.on.sound(this.slot, floats(b, 0, whole), 48000);
    this.carry = Buffer.from(b.subarray(whole));
  }
  protected line(): void {}
  protected failed(): void {} // its sound ended
  protected missing(): string {
    return 'parec is needed to capture one app (sudo apt install pulseaudio-utils)';
  }
}
