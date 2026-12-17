import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_DIR, IS_MAC, IS_WIN, log, PACKAGED, run } from '../../shared';

const REPO = 'cadenxbh/discordaudiorelay';

export const VERSION: string = JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8')).version;

export interface Update {
  version: string;
  /** The download for this system, or the release's page. */
  url: string;
  /** The download's file, for a packaged copy that replaces itself (selfUpdate.ts). */
  file?: { url: string; size: number; sha256?: string };
}

/** True when version a is newer than b ("1.10.0" > "1.9.2"); false for anything that is not a plain version. */
export function isNewer(a: string, b: string): boolean {
  const parts = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/**
 * Asks GitHub for the project's newest published release (drafts and pre-releases don't count).
 * Nothing about the user is sent. Resolves to undefined when this is the newest version; throws
 * when GitHub can't be reached or shows no release (it hides those of a private project).
 */
export async function findUpdate(): Promise<Update | undefined> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'DiscordAudioRelay' },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) throw new Error('no published release was found');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = await res.json() as { tag_name: string; html_url: string; assets?: { name: string; browser_download_url: string; size: number; digest?: string }[] };
  if (!isNewer(r.tag_name, VERSION)) return undefined;
  // The names are made by scripts/package.js. From source there is nothing to unpack: show the page.
  const system = `-${IS_WIN ? 'windows' : IS_MAC ? 'macos' : 'linux'}-${process.arch}.`;
  const file = PACKAGED ? r.assets?.find((a) => a.name.includes(system)) : undefined;
  const own = file?.browser_download_url.startsWith(`https://github.com/${REPO}/releases/download/`);
  return {
    version: r.tag_name.replace(/^v/, ''),
    url: file?.browser_download_url ?? r.html_url,
    file: file && own ? { url: file.browser_download_url, size: file.size, sha256: /^sha256:([0-9a-f]{64})$/.exec(file.digest ?? '')?.[1] } : undefined,
  };
}

/** Every release, with what changed in each. */
export const RELEASES_PAGE = `https://github.com/${REPO}/releases`;

/** The most versions shown at once. */
const MAX_NOTES = 15;

/** The notes of the releases after version `from` (or all), up to `to`, as one Markdown text, newest first. Throws when GitHub can't be reached. */
export async function releaseNotes(from: string | undefined, to = VERSION): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'DiscordAudioRelay' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const all = await res.json() as { tag_name: string; body?: string | null; draft: boolean; prerelease: boolean; published_at?: string }[];
  return all.filter((r) => !r.draft && !r.prerelease && (!from || isNewer(r.tag_name, from)) && !isNewer(r.tag_name, to))
    .sort((a, b) => (isNewer(a.tag_name, b.tag_name) ? -1 : 1))
    .slice(0, MAX_NOTES)
    .map((r) => {
      // How to update is done already, and the list of commits is only an address.
      const notes = (r.body ?? '').replace(/\r/g, '').split('\n').filter((l) => !/^(To update, close the app|\*\*Full Changelog\*\*)/.test(l)).join('\n').trim();
      return `# Version ${r.tag_name.replace(/^v/, '')}\n\n${r.published_at ? `*${r.published_at.slice(0, 10)}*\n\n` : ''}${notes || 'No notes were written for this version.'}`;
    }).join('\n\n');
}

/** What the app needs installed, and how to get it. */
export const DEPENDENCIES_PAGE = `https://github.com/${REPO}/blob/main/docs/dependencies.md`;

/** The guide's folder there, which the links in its files start from. */
export const GUIDE_PAGE = `https://github.com/${REPO}/blob/main/docs/guide/`;

/** The page for a new issue on GitHub, partly filled in. Posting it is up to the user. */
export function issueUrl(kind: 'problem' | 'feature'): string {
  const [title, body] = kind === 'problem'
    ? ['Problem: ', 'What happened, and what did you expect?\n\n\nHow can it be repeated?\n\n\nProblem report (Help > Copy problem report, then paste here):\n```\n\n```\n']
    : ['Feature: ', 'What would you like the app to do?\n\n\nWhat would you use it for?\n\n'];
  return `https://github.com/${REPO}/issues/new?${new URLSearchParams({ title, body })}`;
}

/** Opens a page or download of this project in the user's browser. */
export async function openPage(url: string): Promise<void> {
  if (!url.startsWith(`https://github.com/${REPO}/`)) throw new Error('unexpected address');
  const r = await (IS_WIN ? run('rundll32.exe', ['url.dll,FileProtocolHandler', url]) : run(IS_MAC ? 'open' : 'xdg-open', [url]));
  if (r.code !== 0) throw new Error(r.err.trim() || 'the browser could not be opened');
  log('app', `opened ${url.split('?')[0]}`);
}
