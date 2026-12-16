import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { FFMPEG, IS_LINUX, IS_MAC, IS_WIN, log, run } from '../shared';

/** A program or library the app uses but does not include. Also described in docs/dependencies.md. */
export interface Dependency {
  name: string;
  /** Without it the app can't do its job; the others each turn on one feature. */
  required: boolean;
  /** What the app uses it for. */
  use: string;
  found: boolean;
  /** Found only now: it was installed after the PATH this app was started with. */
  late?: boolean;
  /** Its version, or what is wrong with it. */
  detail?: string;
  /** The command that installs it. */
  install: string;
}

/** Looks for everything the app uses on this system, the required ones first. */
export async function checkDependencies(): Promise<Dependency[]> {
  let ffmpeg = await checkFfmpeg();
  if (!ffmpeg.found && IS_WIN && await refreshPath()) {
    ffmpeg = await checkFfmpeg();
    ffmpeg.late = ffmpeg.found;
  }
  return [ffmpeg, ...(IS_WIN ? windows() : IS_MAC ? mac() : linux())];
}

// ---------- ffmpeg ----------

async function checkFfmpeg(): Promise<Dependency> {
  const d: Dependency = {
    name: 'ffmpeg', required: true, found: false,
    use: 'Captures and encodes the sound, and the video of the screenshare and camera.',
    install: IS_WIN ? 'winget install ffmpeg' : IS_MAC ? 'brew install ffmpeg' : 'sudo apt install ffmpeg',
  };
  const ask = (what: string) => run(FFMPEG, ['-hide_banner', what], { timeoutMs: 15_000 });
  const version = await ask('-version');
  if (version.code !== 0) {
    const set = process.env.FFMPEG_PATH;
    return { ...d, detail: set ? `FFMPEG_PATH is set to ${set}, which could not be run.` : undefined };
  }
  // Some builds leave parts out, and would fail later with an error that is hard to place.
  const [encoders, devices] = await Promise.all([ask('-encoders'), ask('-devices')]);
  const input = IS_WIN ? 'dshow' : IS_MAC ? 'avfoundation' : 'pulse';
  const lacks = [
    !/\slibopus\s/.test(encoders.out) && 'the Opus encoder (libopus)',
    !new RegExp(`^\\s*D\\S*\\s+\\S*\\b${input}\\b`, 'm').test(devices.out) && `audio input (${input})`,
  ].filter(Boolean);
  if (lacks.length) return { ...d, detail: `The installed ffmpeg was built without ${lacks.join(' and ')}. Another build is needed.` };
  return { ...d, found: true, detail: /^ffmpeg version (\S+)/.exec(version.out)?.[1] };
}

/**
 * A program gets the PATH of the moment it was started, so one installed since is not on it. Adds
 * the folders Windows has on record now (the audio thread shares this environment). False if there
 * were no new ones.
 */
async function refreshPath(): Promise<boolean> {
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; 'Machine', 'User' | % { [Environment]::GetEnvironmentVariable('Path', $_) }"],
  { timeoutMs: 15_000 });
  const key = (dir: string) => dir.replace(/[\\/]+$/, '').toLowerCase();
  const known = new Set((process.env.PATH ?? '').split(delimiter).map(key));
  const fresh = r.out.split(/[;\r\n]+/).map((dir) => dir.trim()).filter((dir) => dir && !known.has(key(dir)));
  if (!fresh.length) return false;
  process.env.PATH = [process.env.PATH, ...fresh].join(delimiter);
  return true;
}

// ---------- the optional ones ----------

const onPath = (name: string) => (process.env.PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, name)));

function windows(): Dependency[] {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter((r) => r !== undefined);
  return [{
    name: 'VoiceMeeter or VB-CABLE', required: false,
    use: 'Relays what the computer plays. Not needed for a microphone or another input.',
    found: roots.some((r) => ['Voicemeeter', 'CABLE'].some((d) => existsSync(join(r, 'VB', d)))),
    install: 'winget install VB-Audio.Voicemeeter.Banana',
  }];
}

function mac(): Dependency[] {
  let drivers: string[] = [];
  try {
    drivers = readdirSync('/Library/Audio/Plug-Ins/HAL');
  } catch {
    // none were ever installed
  }
  return [{
    name: 'BlackHole', required: false,
    use: 'Relays what the Mac plays. Not needed for a microphone or another input.',
    found: drivers.some((f) => /blackhole|loopback|soundflower/i.test(f)),
    install: 'brew install blackhole-2ch',
  }];
}

function linux(): Dependency[] {
  return [{
    name: 'libxcb-cursor0', required: true, use: 'Opens the window (on X11).',
    found: hasCursorLibrary(), install: 'sudo apt install libxcb-cursor0',
  }, {
    name: 'secret-tool', required: false, use: 'Keeps the key of your saved login in the desktop keyring instead of a file.',
    found: onPath('secret-tool'), install: 'sudo apt install libsecret-tools',
  }, {
    name: 'busctl', required: false, use: 'Now Playing and lyrics. It is part of systemd.',
    found: onPath('busctl'), install: 'sudo apt install systemd',
  }, {
    name: 'xdg-open', required: false, use: 'Opens pages in your browser, such as a new version to download.',
    found: onPath('xdg-open'), install: 'sudo apt install xdg-utils',
  }];
}

// ---------- before there is a window (Linux) ----------

/** Whether Qt will find libxcb-cursor. Also true when that can't be told. */
function hasCursorLibrary(): boolean {
  const file = 'libxcb-cursor.so.0';
  if ((process.env.LD_LIBRARY_PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, file)))) return true;
  for (const cmd of ['ldconfig', '/sbin/ldconfig']) {
    const r = spawnSync(cmd, ['-p'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout) return r.stdout.includes(file);
  }
  return true;
}

/**
 * Without libxcb-cursor, Qt ends the program before the app can show anything, so this has to be
 * said another way and first: in the terminal, and with a message box from the desktop if the app
 * was not started from a terminal. On Wayland the app may open all the same.
 */
export function warnMissingLibraries(): void {
  if (!IS_LINUX || hasCursorLibrary()) return;
  const text = 'Discord Audio Relay needs libxcb-cursor0 to open its window. Install it with: sudo apt install libxcb-cursor0';
  log('app', text);
  if (process.stderr.isTTY) return void process.stderr.write(`${text}\n`);
  const boxes: [string, string[]][] = [
    ['zenity', ['--error', '--no-markup', `--text=${text}`]], ['kdialog', ['--error', text]],
    ['xmessage', [text]], ['notify-send', ['Discord Audio Relay', text]],
  ];
  const box = boxes.find(([cmd]) => onPath(cmd));
  if (box) spawn(box[0], box[1], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}
