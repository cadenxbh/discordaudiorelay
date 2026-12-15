import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { log } from './log';
import { IS_MAC, IS_WIN } from './platform';
import { MprisMedia } from './mediaMpris';
import { MacMedia } from './mediaMac';

/** One app's media session: from the media flyout's source on Windows, MPRIS on Linux, Spotify and Music on macOS. */
export interface MediaSession {
  /** App id, e.g. "Spotify.exe", "MSEdge" or a packaged app id; "spotify" (Linux), "Spotify" (macOS). */
  app: string;
  title: string;
  artist: string;
  album: string;
  status: 'playing' | 'paused' | 'stopped' | 'other';
  /** Position and length in ms, as of `updatedAt` (epoch ms). */
  positionMs: number;
  durationMs: number;
  updatedAt: number;
  canPlayPause: boolean;
  canNext: boolean;
  canPrevious: boolean;
  canSeek: boolean;
  canShuffle: boolean;
  canRepeat: boolean;
  shuffle: boolean;
  /** 0 off, 1 track, 2 list. */
  repeat: number;
  /** Key of the track's cover (see the 'cover' event). */
  coverKey: string;
}

export type MediaCommand = 'toggle' | 'next' | 'previous' | 'seek' | 'shuffle' | 'repeat';

/** What a system's way of watching media reports. */
export interface MediaEvents {
  sessions(list: MediaSession[]): void;
  cover(key: string, data: Buffer): void;
  /** It stopped by itself and won't report any more. */
  ended(why: string): void;
}

export interface MediaBackend {
  start(): void;
  stop(): void;
  command(cmd: MediaCommand, app: string, arg?: number | boolean): Promise<void>;
}

/**
 * Windows: PowerShell loop over Windows' GlobalSystemMediaTransportControlsSessionManager (WinRT). Every
 * second it prints the sessions as JSON when they change ("S [...]"), and each new cover once
 * ("T key|base64"). Commands arrive on stdin: "<command> <app>[ <arg>]".
 */
const HELPER = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1' } | Select-Object -First 1
function Await($op, [Type]$type) {
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $t.Wait(3000)) { throw 'timed out' }
  $t.Result
}
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$asStream = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@([Windows.Storage.Streams.IInputStream]))
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$covers = @{}
$last = ''
# Console.In.ReadLineAsync blocks in Windows PowerShell; a StreamReader on the raw stream does not.
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$read = $stdin.ReadLineAsync()
function Find($app) { $mgr.GetSessions() | Where-Object { $_.SourceAppUserModelId -eq $app } | Select-Object -First 1 }
while ($true) {
  if ($read.Wait(0) -or $read.Wait(1000)) {
    $line = $read.Result
    if ($null -eq $line) { break }
    $read = $stdin.ReadLineAsync()
    try {
      $cmd, $app, $arg = $line.Split(' ', 3)
      $s = Find $app
      if ($s) {
        switch ($cmd) {
          'toggle' { $null = Await ($s.TryTogglePlayPauseAsync()) ([bool]) }
          'next' { $null = Await ($s.TrySkipNextAsync()) ([bool]) }
          'previous' { $null = Await ($s.TrySkipPreviousAsync()) ([bool]) }
          'seek' { $null = Await ($s.TryChangePlaybackPositionAsync([long]$arg * 10000)) ([bool]) }
          'shuffle' { $null = Await ($s.TryChangeShuffleActiveAsync($arg -eq '1')) ([bool]) }
          'repeat' { $null = Await ($s.TryChangeAutoRepeatModeAsync([int]$arg)) ([bool]) }
        }
      }
    } catch { [Console]::Error.WriteLine("command: $($_.Exception.Message)") }
    $last = '' # report the result right away
  }
  try {
    $out = @()
    foreach ($s in $mgr.GetSessions()) {
      try {
        $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $info = $s.GetPlaybackInfo()
        $tl = $s.GetTimelineProperties()
        $c = $info.Controls
        $key = "$($s.SourceAppUserModelId)|$($p.Title)|$($p.Artist)|$($p.AlbumTitle)"
        if ($p.Thumbnail -and -not $covers.ContainsKey($key)) {
          $covers[$key] = $true
          try {
            $stream = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
            # PowerShell cannot see the stream's WinRT interfaces; reflection can (it asks COM for them).
            $net = $asStream.Invoke($null, @($stream))
            $ms = New-Object System.IO.MemoryStream
            $net.CopyTo($ms)
            $net.Dispose()
            $bytes = $ms.ToArray()
            [Console]::Out.WriteLine("T $key|" + [Convert]::ToBase64String($bytes))
          } catch { [Console]::Error.WriteLine("cover: $($_.Exception.Message)") }
        }
        $out += [ordered]@{
          app = $s.SourceAppUserModelId; title = "$($p.Title)"; artist = "$($p.Artist)"; album = "$($p.AlbumTitle)"
          status = [int]$info.PlaybackStatus
          pos = [long]$tl.Position.TotalMilliseconds; dur = [long]($tl.EndTime - $tl.StartTime).TotalMilliseconds
          at = $tl.LastUpdatedTime.ToUnixTimeMilliseconds()
          pp = $c.IsPlayPauseToggleEnabled; nx = $c.IsNextEnabled; pv = $c.IsPreviousEnabled; sk = $c.IsPlaybackPositionEnabled
          cs = $c.IsShuffleEnabled; cr = $c.IsRepeatEnabled
          sh = [bool]$info.IsShuffleActive; rp = [int]$info.AutoRepeatMode; cover = $key
        }
      } catch { }
    }
    $json = ConvertTo-Json -InputObject @($out) -Compress -Depth 3
    if ($json -ne $last) { $last = $json; [Console]::Out.WriteLine("S $json") }
  } catch { [Console]::Error.WriteLine("poll: $($_.Exception.Message)") }
}
`;

const STATUS: Record<number, MediaSession['status']> = { 4: 'playing', 5: 'paused', 3: 'stopped' };

/** Watches what the system says is playing. Events: 'sessions' (MediaSession[]), 'cover' (key, Buffer). */
export class MediaWatcher extends EventEmitter {
  private helper?: ChildProcess; // Windows
  private backend?: MediaBackend; // elsewhere
  private buffer = '';

  get running(): boolean {
    return !!(this.helper ?? this.backend);
  }

  start(): void {
    if (this.running) return;
    if (!IS_WIN) {
      const b: MediaBackend = new (IS_MAC ? MacMedia : MprisMedia)({
        sessions: (list) => this.emit('sessions', list),
        cover: (key, data) => this.emit('cover', key, data),
        ended: (why) => {
          log('media', `stopped watching: ${why}`);
          if (this.backend === b) this.emit('sessions', []); // not tried again until switched off and on
        },
      });
      this.backend = b;
      log('media', 'watching media sessions');
      b.start();
      return;
    }
    const encoded = Buffer.from(HELPER, 'utf16le').toString('base64');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    p.stdout!.setEncoding('utf8');
    p.stdout!.on('data', (d: string) => this.onData(d));
    p.stderr!.on('data', (d: Buffer) => {
      const text = d.toString().trim();
      if (text && !text.startsWith('#< CLIXML')) log('media', `helper: ${text.slice(0, 300)}`);
    });
    p.on('error', (e) => log('media', `helper failed: ${e.message}`));
    p.on('exit', (code) => {
      if (this.helper !== p) return;
      this.helper = undefined;
      log('media', `helper exited (${code})`);
      this.emit('sessions', []);
    });
    this.helper = p;
    log('media', 'watching media sessions');
  }

  stop(): void {
    const p = this.helper;
    const b = this.backend;
    this.helper = this.backend = undefined;
    if (b) {
      b.stop();
      this.emit('sessions', []);
    }
    if (!p) return;
    p.stdin?.end();
    p.kill();
    this.emit('sessions', []);
  }

  command(cmd: MediaCommand, app: string, arg?: number | boolean): void {
    if (this.backend) {
      this.backend.command(cmd, app, arg).catch((e) => log('media', `${cmd}: ${(e as Error).message}`));
      return;
    }
    const a = arg === undefined ? '' : ` ${typeof arg === 'boolean' ? (arg ? 1 : 0) : Math.round(arg)}`;
    if (this.helper?.stdin?.writable) this.helper.stdin.write(`${cmd} ${app}${a}\n`);
  }

  private onData(d: string): void {
    this.buffer += d;
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line.startsWith('S ')) this.onSessions(line.slice(2));
      else if (line.startsWith('T ')) {
        const bar = line.lastIndexOf('|');
        this.emit('cover', line.slice(2, bar), Buffer.from(line.slice(bar + 1), 'base64'));
      }
    }
  }

  private onSessions(json: string): void {
    let raw: any[];
    try {
      const parsed = JSON.parse(json || '[]');
      raw = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    } catch {
      return;
    }
    this.emit('sessions', raw.map((r): MediaSession => ({
      app: r.app,
      title: r.title,
      artist: r.artist,
      album: r.album,
      status: STATUS[r.status] ?? 'other',
      positionMs: r.pos,
      durationMs: r.dur,
      updatedAt: r.at,
      canPlayPause: !!r.pp,
      canNext: !!r.nx,
      canPrevious: !!r.pv,
      canSeek: !!r.sk,
      canShuffle: !!r.cs,
      canRepeat: !!r.cr,
      shuffle: !!r.sh,
      repeat: r.rp,
      coverKey: r.cover,
    })));
  }
}

/** A readable name for an app id ("Spotify.exe" -> "Spotify", "MSEdge" -> "Edge"). */
export function appName(app: string): string {
  const known: Record<string, string> = {
    msedge: 'Edge', chrome: 'Chrome', chromium: 'Chromium', firefox: 'Firefox', '308046b0af4a39cb': 'Firefox', 'f0dc299d809b9700': 'Zen',
    spotify: 'Spotify', vlc: 'VLC', foobar2000: 'foobar2000', 'microsoft.zunemusic': 'Media Player',
    'microsoft.zunevideo': 'Movies & TV', discord: 'Discord', brave: 'Brave', opera: 'Opera',
  };
  let base = app.includes('!') ? app.split('!')[0] : app;
  base = base.replace(/_[a-z0-9]{13}$/i, '').replace(/\.exe$/i, '');
  const lower = base.toLowerCase();
  for (const [k, v] of Object.entries(known)) if (lower === k || lower.endsWith(`.${k}`) || lower.includes(k)) return v;
  const parts = base.split('.');
  return parts[parts.length - 1] || app;
}
