import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/** What differs between systems lives behind these (and in the helpers that use them). */
export const IS_WIN = process.platform === 'win32';
export const IS_MAC = process.platform === 'darwin';
export const IS_LINUX = !IS_WIN && !IS_MAC;

// Started from PowerShell 7, this points the Windows PowerShell 5.1 helpers at modules they can't load
// (a login could then not be encrypted). Without it they use their own.
if (IS_WIN) delete process.env.PSModulePath;

/** The folder with dist, assets and package.json in it: the project, or that of a packaged copy. */
export const APP_DIR = join(__dirname, '..', '..');
/** Running as a packaged download (scripts/package.js adds boot.js) rather than from the source folder. */
export const PACKAGED = existsSync(join(APP_DIR, 'boot.js'));

// A Mac app not started from a terminal doesn't get Homebrew's folders on its PATH.
if (IS_MAC) {
  const path = (process.env.PATH ?? '').split(delimiter);
  process.env.PATH = [...path, ...['/opt/homebrew/bin', '/usr/local/bin'].filter((dir) => !path.includes(dir))].join(delimiter);
}

/** The ffmpeg to run: FFMPEG_PATH, else the one on PATH (also when it is installed while the app runs). */
export const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';

export const FFMPEG_MISSING = `ffmpeg was not found. Install it (${
  IS_WIN ? 'winget install ffmpeg' : IS_MAC ? 'brew install ffmpeg' : 'e.g. sudo apt install ffmpeg'}) or set FFMPEG_PATH.`;

/** The system's folder for per-user app data: %APPDATA%, ~/Library/Application Support, or ~/.config. */
export const userDataRoot = IS_WIN ? process.env.APPDATA ?? process.cwd()
  : IS_MAC ? join(homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');

/** This app's folder in it: settings, encrypted logins, custom sounds, and the logs of a packaged copy. */
export const dataDir = join(userDataRoot, 'DiscordAudioRelay');

export interface RunResult {
  /** Exit code; -1 when it could not run (not installed) or timed out. */
  code: number;
  out: string;
  err: string;
}

/** Runs a small system tool to the end. Never rejects. `input` goes to its stdin (never shown in process lists). */
export function run(cmd: string, args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const p = execFile(cmd, args, { windowsHide: true, timeout: opts.timeoutMs ?? 5000, maxBuffer: 16 * 1024 * 1024 }, (e, out, err) =>
      resolve({ code: !e ? 0 : typeof e.code === 'number' ? e.code : -1, out, err }));
    p.stdin?.on('error', () => {}); // it may exit without reading
    p.stdin?.end(opts.input ?? '');
  });
}
