import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { dataDir } from '../config';
import { log } from '../log';
import { IS_MAC, IS_WIN } from '../platform';

/**
 * Logging in on Discord's own website, in the browser the user already has: they type their login
 * (and solve a captcha, if Discord asks) on the real page, and the app takes over the login that
 * results. Nothing on the page is filled in, changed or hidden.
 *
 * The browser (any Chromium one) runs with an empty profile of its own, deleted afterwards, so the
 * user's normal tabs and logins are never touched. It is followed through a private pipe, not a
 * debugging port, which other programs could connect to.
 */
const LOGIN_URL = 'https://discord.com/login';
const API = 'https://discord.com/api/';
const profile = join(dataDir, 'browser-login');

function findBrowser(): string | undefined {
  if (IS_WIN) {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter((r) => r !== undefined);
    return ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'Chromium\\Application\\chrome.exe']
      .flatMap((p) => roots.map((r) => join(r, p))).find((f) => existsSync(f));
  }
  if (IS_MAC) {
    return ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']
      .flatMap((n) => ['/Applications', join(homedir(), 'Applications')].map((d) => join(d, `${n}.app`, 'Contents', 'MacOS', n)))
      .find((f) => existsSync(f));
  }
  return ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'chromium', 'chromium-browser']
    .flatMap((n) => (process.env.PATH ?? '').split(delimiter).map((d) => join(d, n))).find((f) => existsSync(f));
}

/** Removes the temporary profile of a login that was cut off (it may still be signed in). */
export function cleanBrowserLogin(): void {
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch (e) {
    log('auth', 'browser login: old profile not removed:', (e as Error).message);
  }
}

export class BrowserLogin {
  private proc?: ChildProcess;
  private nextId = 1;
  private pages = new Set<string>();
  private settle?: (token: string | undefined, error?: Error) => void;

  /** Opens the login page. Resolves to the token, or undefined when the window was closed or cancel() called. */
  async run(): Promise<string | undefined> {
    const browser = findBrowser();
    if (!browser) throw new Error('This needs Chrome, Edge, Brave or Chromium, and none was found. Use a token instead.');
    await this.removeProfile();
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    log('auth', `browser login: opening ${browser}`);
    const proc = this.proc = spawn(browser, [
      `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-sync',
      '--new-window', LOGIN_URL,
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const exited = new Promise<void>((r) => {
      proc.once('exit', () => r());
      proc.once('error', () => r());
    });
    try {
      return await new Promise<string | undefined>((resolve, reject) => {
        this.settle = (token, error) => (error ? reject(error) : resolve(token));
        proc.once('error', (e) => this.settle?.(undefined, new Error(`The browser could not be opened: ${e.message}`)));
        proc.once('exit', () => this.settle?.(undefined));
        this.listen(proc.stdio[4] as Readable);
        (proc.stdio[3] as Writable).on('error', () => {}); // the browser went away
        this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      });
    } finally {
      this.settle = undefined;
      this.send('Browser.close');
      const kill = setTimeout(() => proc.kill(), 5000);
      await exited;
      clearTimeout(kill);
      this.proc = undefined;
      await this.removeProfile();
    }
  }

  cancel(): void {
    this.settle?.(undefined);
  }

  /** At once, for when the app is exiting. */
  kill(): void {
    this.proc?.kill();
  }

  private send(method: string, params: object = {}, sessionId?: string): void {
    const pipe = this.proc?.stdio[3] as Writable | undefined;
    if (pipe?.writable) pipe.write(`${JSON.stringify({ id: this.nextId++, method, params, sessionId })}\0`);
  }

  /** The browser's messages: JSON, each ended by a zero byte. */
  private listen(pipe: Readable): void {
    let rest: Buffer = Buffer.alloc(0);
    pipe.on('error', () => {});
    pipe.on('data', (chunk: Buffer) => {
      rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      for (let end = rest.indexOf(0); end >= 0; end = rest.indexOf(0)) {
        const text = rest.toString('utf8', 0, end);
        rest = rest.subarray(end + 1);
        try {
          this.onMessage(JSON.parse(text));
        } catch {
          // not a message this understands
        }
      }
    });
  }

  private onMessage(m: { method?: string; params?: any; sessionId?: string }): void {
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'page') {
      this.pages.add(m.params.sessionId);
      this.send('Network.enable', {}, m.params.sessionId);
    } else if (m.method === 'Target.detachedFromTarget') {
      // On macOS the browser keeps running without windows.
      if (this.pages.delete(m.params.sessionId) && !this.pages.size) this.settle?.(undefined);
    } else if (m.method === 'Network.requestWillBeSent' && m.params.request.url.startsWith(API)) {
      // Signed in, the page sends its login along with each request to Discord.
      const headers = m.params.request.headers as Record<string, string>;
      const token = Object.entries(headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
      if (!token) return;
      log('auth', `browser login: signed in (token ${token.length} chars)`);
      this.settle?.(token);
    }
  }

  private async removeProfile(): Promise<void> {
    try {
      await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); // its files can stay locked for a moment
    } catch (e) {
      log('auth', 'browser login: profile not removed (tried again at the next start):', (e as Error).message);
    }
  }
}
