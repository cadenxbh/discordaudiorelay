import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log';
import { FFMPEG, IS_MAC, IS_WIN, run } from './platform';

export type SoundName = 'join' | 'leave' | 'mute' | 'unmute' | 'streamStart' | 'streamEnd';
const NAMES: SoundName[] = ['join', 'leave', 'mute', 'unmute', 'streamStart', 'streamEnd'];

/**
 * Windows: a small PowerShell loop that keeps one System.Media.SoundPlayer per sound loaded, so a
 * cue plays at once instead of after a process start. Commands arrive on stdin, one per line.
 */
const HELPER = `
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$players = @{}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $cmd, $arg = $line.Split(' ', 2)
  try {
    if ($cmd -eq 'load') {
      $name, $file = $arg.Split('|', 2)
      $p = New-Object System.Media.SoundPlayer $file
      $p.Load()
      $players[$name] = $p
    } elseif ($cmd -eq 'play' -and $players.ContainsKey($arg)) {
      $players[$arg].Play()
    }
  } catch { [Console]::Error.WriteLine($_.Exception.Message) }
}
`;

/** Elsewhere a small player runs per cue: the first of these that is installed (they start in a few ms). */
const PLAYERS: [string, (wav: string) => string[]][] = IS_MAC
  ? [['afplay', (f) => [f]]]
  : [['pw-play', (f) => [f]], ['paplay', (f) => [f]], ['aplay', (f) => ['-q', f]],
    [FFMPEG, (f) => ['-v', 'error', '-nostdin', '-i', f, '-f', 'pulse', 'Discord Audio Relay']]];

/**
 * UI sound effects (assets/sounds/<name>.ogg). The systems' own players can only be counted on
 * for WAV, so each clip is converted once with ffmpeg (at the chosen volume) into a cache.
 * Everything is best effort: a missing file or ffmpeg just means no sound.
 */
export class Sounds {
  private helper: ChildProcess | undefined;
  private enabled = true;
  private volume = 100;
  private loadSeq = 0;
  /** The clips ready to play, and the player in use (not Windows, whose helper holds them). */
  private ready = new Map<SoundName, string>();
  private player = 0;

  constructor(private srcDir: string, private cacheDir: string) {}

  configure(enabled: boolean, volume: number): void {
    const reload = volume !== this.volume || (enabled && (IS_WIN ? !this.helper : !this.ready.size));
    this.enabled = enabled;
    this.volume = volume;
    if (!enabled) return this.stop();
    if (reload) void this.load();
  }

  play(name: SoundName): void {
    if (!IS_WIN) {
      const wav = this.enabled && this.ready.get(name);
      if (wav) void this.playFile(wav);
      return;
    }
    if (this.enabled && this.helper?.stdin?.writable) this.helper.stdin.write(`play ${name}\n`);
  }

  /** Plays a file, moving on to the next player if one is missing or has no sound system to talk to. */
  private async playFile(wav: string): Promise<void> {
    while (this.player < PLAYERS.length) {
      const at = this.player;
      const [cmd, args] = PLAYERS[at];
      const r = await run(cmd, args(wav), { timeoutMs: 10000 });
      if (r.code === 0) return;
      if (this.player !== at) continue; // another cue already moved on
      this.player++;
      log('sound', `${cmd} could not play: ${r.err.trim().split('\n')[0] || 'not installed'}`);
    }
  }

  stop(): void {
    this.ready.clear();
    this.helper?.stdin?.end();
    this.helper?.kill();
    this.helper = undefined;
  }

  private ensureHelper(): ChildProcess {
    if (this.helper) return this.helper;
    // The script goes in -EncodedCommand so stdin stays free for the play/load commands.
    const encoded = Buffer.from(HELPER, 'utf16le').toString('base64');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    p.stderr!.on('data', (d: Buffer) => {
      const text = d.toString().trim();
      if (text && !text.startsWith('#< CLIXML')) log('sound', `helper: ${text}`); // skip PowerShell progress noise
    });
    p.on('error', (e) => log('sound', `helper failed: ${e.message}`));
    p.on('exit', () => {
      if (this.helper === p) this.helper = undefined;
    });
    this.helper = p;
    return p;
  }

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    mkdirSync(this.cacheDir, { recursive: true });
    for (const name of NAMES) {
      const src = join(this.srcDir, `${name}.ogg`);
      if (!existsSync(src)) continue;
      const wav = join(this.cacheDir, `${name}-${this.volume}.wav`);
      try {
        if (!existsSync(wav) || statSync(wav).mtimeMs < statSync(src).mtimeMs) await this.convert(src, wav);
      } catch (e) {
        log('sound', `could not prepare ${name}: ${(e as Error).message}`);
        continue;
      }
      if (seq !== this.loadSeq || !this.enabled) return; // settings changed meanwhile
      if (!IS_WIN) this.ready.set(name, wav);
      else this.ensureHelper().stdin!.write(`load ${name}|${wav}\n`);
    }
    log('sound', `loaded at ${this.volume}%`);
  }

  private convert(src: string, wav: string): Promise<void> {
    return new Promise((resolve, reject) => {
      execFile(FFMPEG, ['-y', '-v', 'error', '-i', src, '-af', `volume=${this.volume / 100}`, '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', wav],
        { windowsHide: true }, (err, _out, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve()));
    });
  }
}
