import { log } from '../shared';

/** One timed line: shown from `atMs` into the song. */
export interface LyricLine {
  atMs: number;
  text: string;
}

export interface Lyrics {
  /** Timed lines (LRC), oldest first; empty when only plain lyrics exist. */
  lines: LyricLine[];
  /** The song is an instrumental (nothing to show). */
  instrumental: boolean;
}

export interface LyricsQuery {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
}

/**
 * LRCLIB (lrclib.net): a free, open database of synced lyrics, no key needed. Only the song's
 * title, artist, album and length are sent. It asks clients to name themselves.
 */
const API = 'https://lrclib.net/api';
const AGENT = 'DiscordAudioRelay/1.0 (lyrics for the now-playing panel)';
const CACHE = 100;

/**
 * Finds synced lyrics for songs, and keeps the answers (including "none") for the session so a
 * song is looked up once. Looks up the exact title first, then a cleaned-up one (no "- Remastered",
 * "(feat. ...)" and similar) and a search.
 */
export class LyricsFinder {
  private cache = new Map<string, Promise<Lyrics | undefined>>();

  find(q: LyricsQuery): Promise<Lyrics | undefined> {
    const key = [q.title, q.artist, Math.round(q.durationMs / 1000)].join('\u0001').toLowerCase();
    let p = this.cache.get(key);
    if (!p) {
      p = this.lookUp(q).catch((e) => {
        log('lyrics', `lookup failed: ${(e as Error).message}`);
        this.cache.delete(key); // a network error: try again next time
        return undefined;
      });
      this.cache.set(key, p);
      if (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value!);
    }
    return p;
  }

  private async lookUp(q: LyricsQuery): Promise<Lyrics | undefined> {
    const artist = mainArtist(q.artist);
    const tries: [string, string][] = [[q.title, q.artist]];
    const clean = cleanTitle(q.title);
    if (clean !== q.title || artist !== q.artist) tries.push([clean, artist]);
    for (const [title, who] of tries) {
      const params = new URLSearchParams({ track_name: title, artist_name: who });
      if (q.album) params.set('album_name', q.album);
      if (q.durationMs > 0) params.set('duration', String(Math.round(q.durationMs / 1000)));
      const hit = await get(`${API}/get?${params}`);
      if (hit && (hit.syncedLyrics || hit.instrumental)) return toLyrics(hit);
    }
    // Search: the closest length with synced lyrics.
    const params = new URLSearchParams({ track_name: clean, artist_name: artist });
    const list = await get(`${API}/search?${params}`);
    if (Array.isArray(list)) {
      const want = q.durationMs / 1000;
      const best = list
        .filter((r) => r.syncedLyrics && (!want || Math.abs((r.duration ?? 0) - want) <= 4))
        .sort((a, b) => Math.abs((a.duration ?? 0) - want) - Math.abs((b.duration ?? 0) - want))[0];
      if (best) return toLyrics(best);
    }
    log('lyrics', 'no synced lyrics found');
    return undefined;
  }
}

async function get(url: string): Promise<any> {
  const res = await fetch(url, { headers: { 'User-Agent': AGENT, 'Lrclib-Client': AGENT } });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function toLyrics(r: any): Lyrics {
  return { lines: parseLrc(r.syncedLyrics ?? ''), instrumental: !!r.instrumental };
}

/** "[mm:ss.xx] text" lines (several stamps per line allowed), sorted by time. */
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const s of stamps) out.push({ atMs: Math.round((Number(s[1]) * 60 + Number(s[2])) * 1000), text });
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

/** Index of the line showing at `ms` (-1 before the first). */
export function lineAt(lines: LyricLine[], ms: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].atMs <= ms) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Drops version tags that lyrics databases don't use: "- Remastered 2011", "(feat. X)", "[Live]". */
function cleanTitle(t: string): string {
  return t
    .replace(/\s*[([][^)\]]*(feat\.?|ft\.|with |remaster|version|edit|live|mono|stereo|bonus)[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+.*(remaster|version|edit|live|mono|stereo|mix|from ).*$/i, '')
    .trim() || t;
}

/** The first artist of "A, B & C feat. D". */
function mainArtist(a: string): string {
  return a.split(/\s*(?:,|&| feat\.? | ft\. | x | and )\s*/i)[0]?.trim() || a;
}
