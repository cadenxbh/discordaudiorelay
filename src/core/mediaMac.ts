import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { log } from './log';
import { run } from './platform';
import type { MediaBackend, MediaCommand, MediaEvents, MediaSession } from './media';

/**
 * macOS lets no ordinary app read what is playing system-wide, so this asks the two players that
 * can be scripted, Spotify and Music, once a second (only while they are open; asking never opens
 * them). macOS shows a one-time "wants to control" question for each.
 *
 * One osascript keeps running and prints "S [...]" lines; it ends by itself when the app is gone.
 */
const HELPER = String.raw`
ObjC.import('Foundation');
ObjC.bindFunction('getppid', ['int', []]);
const print = (s) => $.NSFileHandle.fileHandleWithStandardOutput.writeData($(s + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
const apps = {};
const get = (f, d) => { try { const v = f(); return v === undefined || v === null ? d : v; } catch (e) { return d; } };
function open(name) {
  try {
    const a = apps[name] = apps[name] || Application(name);
    return a.running() ? a : undefined;
  } catch (e) { return undefined; }
}
function read(name) {
  const a = open(name);
  if (!a) return undefined;
  const spotify = name === 'Spotify';
  const state = String(get(() => a.playerState(), 'stopped'));
  if (state === 'stopped') return undefined;
  const t = a.currentTrack;
  return {
    app: name, state, at: Date.now(),
    title: get(() => t.name(), ''), artist: get(() => t.artist(), ''), album: get(() => t.album(), ''),
    pos: get(() => a.playerPosition(), 0) * 1000, dur: get(() => t.duration(), 0) * (spotify ? 1 : 1000),
    art: spotify ? get(() => t.artworkUrl(), '') : '',
    shuffle: get(() => (spotify ? a.shuffling() : a.shuffleEnabled()), false),
    repeat: spotify ? (get(() => a.repeating(), false) ? 2 : 0) : ({ one: 1, all: 2 })[String(get(() => a.songRepeat(), 'off'))] || 0,
  };
}
while ($.getppid() !== 1) {
  print('S ' + JSON.stringify(['Spotify', 'Music'].map(read).filter(Boolean)));
  delay(1);
}
`;

/** What each button does, as JavaScript for Automation. */
function script(cmd: MediaCommand, app: string, arg: number): string | undefined {
  const a = `Application(${JSON.stringify(app)})`;
  const spotify = app === 'Spotify';
  switch (cmd) {
    case 'toggle': return `${a}.playpause()`;
    case 'next': return `${a}.nextTrack()`;
    case 'previous': return `${a}.previousTrack()`;
    case 'seek': return `${a}.playerPosition = ${arg / 1000}`;
    case 'shuffle': return `${a}.${spotify ? 'shuffling' : 'shuffleEnabled'} = ${arg === 1}`;
    case 'repeat': return spotify ? `${a}.repeating = ${arg > 0}` : `${a}.songRepeat = ${JSON.stringify(['off', 'one', 'all'][arg] ?? 'off')}`;
  }
}

export class MacMedia implements MediaBackend {
  private helper?: ChildProcess;
  private stopped = false;
  private last = '';
  private covers = new Set<string>();

  constructor(private readonly on: MediaEvents) {}

  start(): void {
    const p = spawn('osascript', ['-l', 'JavaScript', '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.helper = p;
    let buf = '';
    p.stdout!.setEncoding('utf8');
    p.stdout!.on('data', (d: string) => {
      buf += d;
      for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) {
        if (buf.startsWith('S ')) this.onLine(buf.slice(2, nl));
      }
    });
    p.stderr!.on('data', (d: Buffer) => log('media', `helper: ${d.toString().trim().slice(0, 300)}`));
    p.stdin!.on('error', () => {});
    p.on('error', (e) => this.end(e.message));
    p.on('exit', (code) => this.end(`exited (${code})`));
    p.stdin!.end(HELPER);
  }

  stop(): void {
    this.stopped = true;
    this.helper?.kill();
  }

  async command(cmd: MediaCommand, app: string, arg?: number | boolean): Promise<void> {
    if (app !== 'Spotify' && app !== 'Music') return;
    const s = script(cmd, app, Number(arg ?? 0));
    const r = s && (await run('osascript', ['-l', 'JavaScript', '-e', s]));
    if (r && r.code !== 0) log('media', `${cmd}: ${r.err.trim()}`);
  }

  private end(why: string): void {
    if (this.stopped) return;
    this.stopped = true;
    this.on.ended(why);
  }

  private onLine(json: string): void {
    let raw: any[];
    try {
      raw = JSON.parse(json);
    } catch {
      return;
    }
    if (this.stopped) return;
    // Every second while something plays (its position moves), and once when that changes to nothing.
    const key = JSON.stringify(raw.map((r) => ({ ...r, at: 0 })));
    if (key === this.last) return;
    this.last = key;
    this.on.sessions(raw.map((r): MediaSession => {
      const coverKey = `${r.app}|${r.title}|${r.artist}|${r.album}`;
      void this.cover(coverKey, r.app, String(r.art ?? ''));
      return {
        app: r.app, title: r.title, artist: r.artist, album: r.album,
        status: /playing/i.test(r.state) ? 'playing' : 'paused',
        positionMs: r.pos, durationMs: r.dur, updatedAt: r.at,
        canPlayPause: true, canNext: true, canPrevious: true, canSeek: true, canShuffle: true, canRepeat: true,
        shuffle: !!r.shuffle, repeat: r.repeat, coverKey,
      };
    }));
  }

  /** A track's cover, once: Spotify gives a link, Music the image itself (through a scratch file). */
  private async cover(key: string, app: string, url: string): Promise<void> {
    if (this.covers.has(key)) return;
    this.covers.add(key);
    try {
      let data: Buffer | undefined;
      if (app === 'Music') {
        const file = join(tmpdir(), `relay-cover-${process.pid}`);
        const r = await run('osascript', ['-e', 'tell application "Music" to set d to raw data of artwork 1 of current track',
          '-e', `set f to open for access POSIX file ${JSON.stringify(file)} with write permission`,
          '-e', 'set eof f to 0', '-e', 'write d to f', '-e', 'close access f']);
        if (r.code === 0) data = await readFile(file);
        await unlink(file).catch(() => {});
      } else if (url.startsWith('https:')) {
        const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (r.ok) data = Buffer.from(await r.arrayBuffer());
      }
      if (data?.length && !this.stopped) this.on.cover(key, data);
    } catch (e) {
      log('media', `cover: ${(e as Error).message}`);
    }
  }
}
