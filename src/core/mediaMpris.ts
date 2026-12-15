import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { log } from './log';
import { run } from './platform';
import type { MediaBackend, MediaCommand, MediaEvents, MediaSession } from './media';

const PREFIX = 'org.mpris.MediaPlayer2.';
const OBJECT = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';
const PROPS = 'org.freedesktop.DBus.Properties';
const EVERY_MS = 1000;
const MAX_COVER = 8 * 1024 * 1024;
const LOOPS = ['None', 'Track', 'Playlist']; // as MediaSession.repeat

/** busctl's JSON wraps every variant as {type, data}; this takes the wrapping off. */
export function unwrap(v: any): any {
  if (Array.isArray(v)) return v.map(unwrap);
  if (!v || typeof v !== 'object') return v;
  if (typeof v.type === 'string' && 'data' in v && Object.keys(v).length === 2) return unwrap(v.data);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unwrap(x)]));
}

/** "org.mpris.MediaPlayer2.firefox.instance_1_42" -> "firefox" */
export const appOf = (bus: string) => bus.slice(PREFIX.length).replace(/\.instance.*$/i, '');

/** A player's properties as a session. `updatedAt` is when they were read. */
export function sessionOf(bus: string, p: any, at: number): MediaSession {
  const m = p.Metadata ?? {};
  const app = appOf(bus);
  const title = String(m['xesam:title'] ?? '');
  const artist = [m['xesam:artist'] ?? []].flat().join(', ');
  const album = String(m['xesam:album'] ?? '');
  const control = p.CanControl !== false;
  return {
    app, title, artist, album,
    status: p.PlaybackStatus === 'Playing' ? 'playing' : p.PlaybackStatus === 'Paused' ? 'paused' : 'stopped',
    positionMs: Math.max(0, Number(p.Position ?? 0) / 1000),
    durationMs: Math.max(0, Number(m['mpris:length'] ?? 0) / 1000),
    updatedAt: at,
    canPlayPause: control && !!(p.CanPlay || p.CanPause),
    canNext: control && !!p.CanGoNext,
    canPrevious: control && !!p.CanGoPrevious,
    canSeek: control && !!p.CanSeek && !!m['mpris:trackid'],
    canShuffle: control && typeof p.Shuffle === 'boolean',
    canRepeat: control && typeof p.LoopStatus === 'string',
    shuffle: !!p.Shuffle,
    repeat: Math.max(0, LOOPS.indexOf(p.LoopStatus)),
    coverKey: `${app}|${title}|${artist}|${album}`,
  };
}

/**
 * Linux: the players on the session bus that speak MPRIS (Spotify, browsers, VLC, most others),
 * read once a second through systemd's busctl.
 */
export class MprisMedia implements MediaBackend {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private busy = false;
  private last: MediaSession[] = [];
  /** The bus name and track behind each app shown, for commands. */
  private players = new Map<string, { bus: string; trackId?: string }>();
  private covers = new Set<string>();

  constructor(private readonly on: MediaEvents) {}

  start(): void {
    this.timer = setInterval(() => void this.poll(), EVERY_MS);
    void this.poll();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  async command(cmd: MediaCommand, app: string, arg?: number | boolean): Promise<void> {
    const p = this.players.get(app);
    if (!p) return;
    const call = (...a: string[]) => this.bus('call', p.bus, OBJECT, PLAYER, ...a);
    const set = (name: string, type: string, value: string) => this.bus('set-property', p.bus, OBJECT, PLAYER, name, type, value);
    if (cmd === 'toggle') await call('PlayPause');
    else if (cmd === 'next') await call('Next');
    else if (cmd === 'previous') await call('Previous');
    else if (cmd === 'seek' && p.trackId) await call('SetPosition', 'ox', p.trackId, String(Math.round(Number(arg) * 1000)));
    else if (cmd === 'shuffle') await set('Shuffle', 'b', arg ? 'true' : 'false');
    else if (cmd === 'repeat') await set('LoopStatus', 's', LOOPS[Number(arg)] ?? 'None');
    void this.poll(); // show the result right away
  }

  private async bus(...args: string[]): Promise<any> {
    const r = await run('busctl', ['--user', '--json=short', '--timeout=2', ...args], { timeoutMs: 4000 });
    if (r.code !== 0) throw new Error(r.code === -1 ? 'busctl (systemd) is not available' : r.err.trim().split('\n')[0]);
    return r.out.trim() ? JSON.parse(r.out) : undefined;
  }

  private async poll(): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      const names: string[] = ((await this.bus('list')) ?? []).map((n: any) => n.name).filter((n: string) => n.startsWith(PREFIX));
      const found = await Promise.all(names.map(async (bus) => {
        const reply = await this.bus('call', bus, OBJECT, PROPS, 'GetAll', 's', PLAYER).catch(() => undefined);
        const p = reply && unwrap(reply)[0];
        return p ? { bus, p, s: sessionOf(bus, p, Date.now()) } : undefined;
      }));
      if (this.stopped) return;
      // One session per app: the one playing, if it has several.
      const rank: Record<MediaSession['status'], number> = { playing: 2, paused: 1, stopped: 0, other: 0 };
      const byApp = new Map<string, NonNullable<(typeof found)[number]>>();
      for (const f of found) {
        const was = f && byApp.get(f.s.app);
        if (f && (!was || rank[f.s.status] > rank[was.s.status])) byApp.set(f.s.app, f);
      }
      this.players = new Map([...byApp].map(([app, f]) => [app, { bus: f.bus, trackId: f.p.Metadata?.['mpris:trackid'] }]));
      for (const f of byApp.values()) void this.cover(f.s.coverKey, f.p.Metadata?.['mpris:artUrl']);
      this.report([...byApp.values()].map((f) => f.s));
    } catch (e) {
      this.stopped = true;
      clearInterval(this.timer);
      this.on.ended(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy = false;
    }
  }

  /** Passes the sessions on when something changed, or a position isn't where it should have got to. */
  private report(list: MediaSession[]): void {
    const same = list.length === this.last.length && list.every((s, i) => {
      const was = this.last[i];
      const expected = was.positionMs + (was.status === 'playing' ? s.updatedAt - was.updatedAt : 0);
      return Math.abs(s.positionMs - expected) < 250
        && JSON.stringify({ ...s, positionMs: 0, updatedAt: 0 }) === JSON.stringify({ ...was, positionMs: 0, updatedAt: 0 });
    });
    if (same) return;
    this.last = list;
    this.on.sessions(list);
  }

  /** A track's cover, once: a local file, or a link the player gives (Spotify). */
  private async cover(key: string, url: unknown): Promise<void> {
    if (typeof url !== 'string' || !url || this.covers.has(key)) return;
    this.covers.add(key);
    try {
      let data: Buffer;
      if (url.startsWith('file:')) {
        const path = fileURLToPath(url);
        const st = await stat(path);
        if (!st.isFile() || st.size > MAX_COVER) return;
        data = await readFile(path);
      } else if (url.startsWith('https:')) {
        const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!r.ok || Number(r.headers.get('content-length') ?? 0) > MAX_COVER) return;
        data = Buffer.from(await r.arrayBuffer());
      } else if (url.startsWith('data:image/')) {
        data = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      } else return;
      if (data.length && !this.stopped) this.on.cover(key, data);
    } catch (e) {
      log('media', `cover: ${(e as Error).message}`);
    }
  }
}
