import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IS_MAC, IS_WIN, log, PACKAGED, run } from '../shared';

const REPO = 'cadenxbh/discordaudiorelay';

export const VERSION: string = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')).version;

export interface Update {
  version: string;
  /** The download for this system, or the release's page. */
  url: string;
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
  const r = await res.json() as { tag_name: string; html_url: string; assets?: { name: string; browser_download_url: string }[] };
  if (!isNewer(r.tag_name, VERSION)) return undefined;
  // The names are made by scripts/package.js. From source there is nothing to unpack: show the page.
  const system = `-${IS_WIN ? 'windows' : IS_MAC ? 'macos' : 'linux'}-${process.arch}.`;
  const file = PACKAGED ? r.assets?.find((a) => a.name.includes(system)) : undefined;
  return { version: r.tag_name.replace(/^v/, ''), url: file?.browser_download_url ?? r.html_url };
}

/** What the app needs installed, and how to get it. */
export const DEPENDENCIES_PAGE = `https://github.com/${REPO}/blob/main/docs/dependencies.md`;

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
