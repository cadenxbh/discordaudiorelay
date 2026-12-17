import { spawn, type ChildProcess } from 'node:child_process';
import { trackChild } from './children';
import { EventEmitter } from 'node:events';
import { OggDemuxer } from './ogg';
import { Fader } from './mixing/fader';
import { audioKind, audioLogName, FFMPEG, FFMPEG_MISSING, log, MIXER, type MixerStrip, type MonitorSettings } from '../shared';
import { Mixer } from './mixing/mixer';
import { audioInputArgs } from './sources/devices';

const OPUS_FRAME = 960; // 20 ms at 48 kHz; Discord's voice timing assumes 20 ms frames

export interface BufferSettings {
  /** Capture buffer (Windows and Linux; macOS picks its own). Smaller = lower latency, too small = dropouts. */
  captureMs: number;
  /** How much PCM the encoder reads at a time (10 or 20 ms). */
  encoderBlockMs: number;
}

interface Encoder {
  proc: ChildProcess;
  /**
   * When to start feeding it. A replacement encoder is fed only once ffmpeg is up: PCM queued
   * during its startup would stay queued in its pipeline for good, adding a frame of latency.
   */
  feedFrom: number;
  /** Input frame index (per channel) at which this encoder started receiving audio. */
  startFrame: number;
  packets: number;
  label: string;
  /** Channel format this encoder was started with (it reads mono or stereo PCM accordingly). */
  mono: boolean;
}

/**
 * The audio pipeline, as two ffmpeg processes with Node in between:
 *
 *   device --[ffmpeg: capture]--> 48 kHz stereo s16 PCM --[Fader, mono]--> --[ffmpeg: libopus]--> Ogg --> Opus packets
 *
 * An output, a program, an ASIO driver and the mixer come through the Mixer instead of the first ffmpeg.
 *
 * Encoder settings (bitrate, mono, block size) change without a gap: a new encoder starts next to
 * the old one, and output switches over once the new one has caught up to the same audio position.
 *
 * Events:
 *  - 'packet' (Buffer): 20 ms, 48 kHz Opus packets ready to send
 *  - 'pcm' (Buffer): the processed PCM, i.e. what gets encoded, for the meters
 *  - 'states' (Record<strip id, SourceState>, MonitorReport): what the mixer's sources are doing
 *  - 'silent': a mute fade-out has finished
 *  - 'error' (string): the capture or encoder process stopped unexpectedly
 */
export class Capture extends EventEmitter {
  readonly fader = new Fader();
  readonly mixer = new Mixer();
  private strips: MixerStrip[] = [];
  private input?: ChildProcess;
  private encoder?: Encoder; // the one whose packets are sent
  private next?: Encoder; // warming up after a settings change
  private carry: Buffer = Buffer.alloc(0);
  private device = '';
  private mono = false;
  private bitrate = 510;
  private buffers: BufferSettings = { captureMs: 20, encoderBlockMs: 20 };
  /**
   * While live, encoder changes hot-swap (no gap, but the replacement settles ~17 ms slower than a
   * fresh start). While idle, the whole pipeline restarts instead, which gives the lowest latency.
   */
  seamless = false;

  // Frame accounting for the hot swap and the latency measurement.
  private framesIn = 0;
  private sentUntil = 0; // input frame index up to which audio has been sent
  private queued: { end: number; packet: Buffer }[] = []; // replacement encoder output, waiting
  private arrivals: [frameEnd: number, time: number][] = [];
  private latency = { sum: 0, n: 0, max: 0 };

  constructor() {
    super();
    this.fader.onSilent = () => this.emit('silent');
    this.mixer.on('pcm', (c: Buffer) => this.onPcm(c));
    this.mixer.on('states', (s, monitor) => this.emit('states', s, monitor));
  }

  get running(): boolean {
    return !!this.input || this.mixer.running;
  }

  /** The strips to mix when the mixer is the input: gains and the rest apply at once, without a gap. */
  setStrips(strips: MixerStrip[]): void {
    this.strips = strips;
    if (this.mixer.running && this.device === MIXER) this.mixer.run(strips, this.buffers.captureMs);
  }

  /** Where the mixer's strips can be listened to. */
  setMonitor(monitor: MonitorSettings): void {
    this.mixer.setMonitor(monitor);
  }

  /** Encode latency since the last call: time from a 20 ms block entering the encoder to its packet leaving. */
  takeLatency(): { avgMs?: number; maxMs?: number } {
    const { sum, n, max } = this.latency;
    this.latency = { sum: 0, n: 0, max: 0 };
    return n ? { avgMs: sum / n, maxMs: max } : {};
  }

  start(device: string, bitrateKbps: number): void {
    const mixed = audioKind(device) !== 'input';
    this.stopProcesses();
    if (!mixed) this.mixer.stop();
    this.device = device;
    this.bitrate = bitrateKbps;
    this.carry = Buffer.alloc(0);
    this.framesIn = this.sentUntil = 0;
    this.arrivals = [];
    // A device takes longer to open than ffmpeg to start. The mixer's sound is there at once.
    this.encoder = this.spawnEncoder(mixed ? 500 : 0);
    if (mixed) {
      log('capture', `capture start ${audioLogName(device)} buffer=${this.buffers.captureMs}ms`);
      this.mixer.run(device === MIXER ? this.strips : [single(device)], this.buffers.captureMs);
      return;
    }
    const input = this.spawn('capture', [
      '-hide_banner', '-loglevel', 'error',
      ...audioInputArgs(device, this.buffers.captureMs),
      '-ac', '2', '-ar', '48000', '-f', 's16le', '-flush_packets', '1', 'pipe:1',
    ], () => this.input);
    log('capture', `capture start device="${device}" buffer=${this.buffers.captureMs}ms`);
    this.input = input;
    input.stdout!.on('data', (chunk: Buffer) => this.onPcm(chunk));
  }

  stop(): void {
    this.mixer.stop();
    this.stopProcesses();
  }

  private stopProcesses(): void {
    const { input, encoder, next } = this;
    this.input = this.encoder = this.next = undefined;
    input?.kill();
    encoder?.proc.kill();
    next?.proc.kill();
  }

  setBitrate(bitrateKbps: number): void {
    if (bitrateKbps === this.bitrate) return;
    this.bitrate = bitrateKbps;
    this.swapEncoder();
  }

  /** Mono: sends (L+R)/2 as a single-channel Opus stream. */
  setMono(mono: boolean): void {
    if (mono === this.mono) return;
    this.mono = mono;
    log('capture', `channel mode ${mono ? 'mono' : 'stereo'}`);
    this.swapEncoder();
  }

  /** Encoder block changes are seamless; a capture buffer change briefly reopens the device. */
  setBuffers(b: BufferSettings): void {
    const old = this.buffers;
    this.buffers = { ...b };
    if (!this.running) return;
    if (b.captureMs !== old.captureMs) this.start(this.device, this.bitrate);
    else if (b.encoderBlockMs !== old.encoderBlockMs) this.swapEncoder();
  }

  private swapEncoder(): void {
    if (!this.running) return;
    if (!this.seamless && this.input) return this.start(this.device, this.bitrate);
    this.next?.proc.kill();
    this.queued = [];
    const next = this.spawnEncoder(500);
    this.next = next;
    // If it never catches up (it should within a few hundred ms), give up and keep the old one.
    setTimeout(() => {
      if (this.next !== next) return;
      log('capture', `${next.label} did not catch up, keeping the current encoder`);
      this.next = undefined;
      next.proc.kill();
    }, 5000);
  }

  private spawnEncoder(warmupMs: number): Encoder {
    // libopus allows up to 256 kbps per channel: 510 for stereo, 256 for mono.
    const kbps = this.mono ? Math.min(this.bitrate, 256) : this.bitrate;
    // ffmpeg's PCM demuxer reads a tenth of the declared sample rate per packet. Declaring the
    // input at 480 x block ms makes each read exactly one block of the real 48 kHz audio, and
    // asetrate puts the rate back to 48 kHz without touching the samples (no resampling).
    const declaredRate = 480 * this.buffers.encoderBlockMs;
    const label = `encoder(${kbps}k ${this.mono ? 'mono' : 'stereo'} block=${this.buffers.encoderBlockMs}ms)`;
    const enc: Encoder = {
      proc: undefined!, feedFrom: performance.now() + warmupMs, startFrame: -1, packets: 0, label, mono: this.mono,
    };
    enc.proc = this.spawn('encoder', [
      '-hide_banner', '-loglevel', 'error',
      '-probesize', '32', '-analyzeduration', '0', '-fflags', 'nobuffer',
      '-f', 's16le', '-ar', String(declaredRate), '-ac', this.mono ? '1' : '2', '-i', 'pipe:0',
      '-af', 'asetrate=48000', '-ar', '48000',
      // 20 ms frames, one Ogg page per frame so nothing waits in the muxer.
      '-c:a', 'libopus', '-b:a', `${kbps}k`, '-vbr', 'on', '-application', 'audio', '-frame_duration', '20',
      '-f', 'ogg', '-page_duration', '20000', '-flush_packets', '1', 'pipe:1',
    ], () => (this.encoder === enc || this.next === enc ? enc.proc : undefined));
    log('capture', `${label} start${kbps !== this.bitrate ? ` (capped from ${this.bitrate}k)` : ''}`);
    const demux = new OggDemuxer((p) => this.onPacket(enc, p));
    enc.proc.stdout!.on('data', (c: Buffer) => demux.push(c));
    enc.proc.stdin!.on('error', () => {}); // EPIPE when it is killed mid-write
    return enc;
  }

  private onPacket(enc: Encoder, packet: Buffer): void {
    if (enc.startFrame < 0) return;
    const end = enc.startFrame + ++enc.packets * OPUS_FRAME; // input frame where this packet's audio ends
    if (enc === this.next) {
      // Hold the replacement's packets until the current encoder has sent everything before them.
      if (end > this.sentUntil) this.queued.push({ end, packet });
      this.trySwitch();
      return;
    }
    if (enc !== this.encoder) return;
    this.sendPacket(end, packet);
    this.trySwitch();
  }

  /** Switches to the replacement once its queued audio continues exactly where the current one is. */
  private trySwitch(): void {
    const next = this.next;
    if (!next) return;
    this.queued = this.queued.filter((q) => q.end > this.sentUntil);
    const first = this.queued[0];
    if (!first || first.end - OPUS_FRAME > this.sentUntil) return; // not contiguous yet
    log('capture', `switched to ${next.label} (${this.queued.length} queued packets)`);
    this.encoder?.proc.kill();
    this.encoder = next;
    this.next = undefined;
    const queued = this.queued;
    this.queued = [];
    for (const q of queued) this.sendPacket(q.end, q.packet);
  }

  private sendPacket(end: number, packet: Buffer): void {
    this.sentUntil = end;
    this.measureLatency(end);
    this.emit('packet', packet);
  }

  private measureLatency(frameEnd: number): void {
    const a = this.arrivals;
    while (a.length > 1 && a[0][0] < frameEnd) a.shift();
    if (!a.length || a[0][0] < frameEnd) return;
    const ms = performance.now() - a[0][1];
    this.latency.sum += ms;
    this.latency.n++;
    this.latency.max = Math.max(this.latency.max, ms);
  }

  private onPcm(chunk: Buffer): void {
    // Keep whole stereo frames (4 bytes) so nothing splits a sample.
    let buf = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk;
    const usable = buf.length - (buf.length % 4);
    this.carry = usable < buf.length ? Buffer.from(buf.subarray(usable)) : Buffer.alloc(0);
    if (!usable) return;
    if (buf.byteOffset & 1) buf = Buffer.from(buf); // Int16Array needs 2-byte alignment
    const frames = buf.subarray(0, usable);
    const samples = new Int16Array(frames.buffer, frames.byteOffset, usable >> 1);
    this.fader.process(samples);

    // Mono downmix (L+R)/2, made when any encoder needs it. During a stereo<->mono swap the old
    // and new encoder read different formats, so each gets its own.
    let monoBuf: Buffer | undefined;
    if (this.mono || this.encoder?.mono || this.next?.mono) {
      const mono = new Int16Array(samples.length >> 1);
      for (let i = 0, o = 0; i < samples.length; i += 2, o++) mono[o] = (samples[i] + samples[i + 1]) >> 1;
      monoBuf = Buffer.from(mono.buffer);
      if (this.mono) {
        // The meters show what is sent: the downmix on both channels.
        for (let i = 0, o = 0; i < samples.length; i += 2, o++) samples[i] = samples[i + 1] = mono[o];
      }
    }
    this.emit('pcm', frames);

    const now = performance.now();
    for (const enc of [this.encoder, this.next]) {
      if (!enc || now < enc.feedFrom) continue;
      const stdin = enc.proc.stdin;
      if (!stdin?.writable) continue;
      if (enc.startFrame < 0) enc.startFrame = this.framesIn;
      stdin.write(enc.mono ? monoBuf! : frames);
    }
    this.framesIn += usable >> 2;
    this.arrivals.push([this.framesIn, now]);
    if (this.arrivals.length > 400) this.arrivals.splice(0, 200);
  }

  /** Spawns ffmpeg; failures are reported only while it is still a current process of its role. */
  private spawn(role: string, args: string[], current: () => ChildProcess | undefined): ChildProcess {
    const proc = spawn(FFMPEG, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    trackChild(proc);
    let stderr = '';
    proc.stderr!.on('data', (c: Buffer) => (stderr = (stderr + c).slice(-2000)));
    proc.on('error', (e: NodeJS.ErrnoException) => {
      if (current() !== proc) return;
      this.stop();
      this.emit('error', e.code === 'ENOENT' ? FFMPEG_MISSING : e.message);
    });
    proc.on('exit', (code) => {
      const unexpected = current() === proc;
      log('capture', `${role} exited code=${code}${unexpected ? ' (unexpected)' : ''}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
      if (!unexpected) return;
      if (this.next?.proc === proc) {
        this.next = undefined; // a failed swap keeps the current encoder
        return;
      }
      this.stop();
      this.emit('error', `${role}: ${stderr.trim().split('\n').pop() || `ffmpeg exited (${code})`}`);
    });
    return proc;
  }
}

/** One source picked as the input, as the only strip of the mixer. */
const single = (source: string): MixerStrip => ({ id: source, source, name: '', gainDb: 0, pan: 0, mono: false, mute: false, solo: false, listen: false });
