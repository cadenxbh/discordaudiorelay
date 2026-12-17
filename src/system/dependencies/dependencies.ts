import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { FFMPEG, IS_LINUX, IS_MAC, IS_WIN, log, run } from '../../shared';
import { apt, brew, canInstallPackages, winget, type Installer } from './install';

/** A program or library the app uses but does not include. Also described in docs/dependencies.md. */
export interface Dependency {
  name: string;
  /** Without it the app can't do its job; the others each turn on one feature. */
  required: boolean;
  /** What the app uses it for. */
  use: string;
  /** It is there and works for this app. */
  found: boolean;
  /** It is there, but this build of it or its version will not do: it has to be installed again. */
  lacks?: boolean;
  /** Found only now: it was installed after the PATH this app was started with. */
  late?: boolean;
  /** Its version, or what is wrong with it. */
  detail?: string;
  /** The command that installs it, for people to run themselves. */
  install: string;
  /** How the app installs it when asked to. Not there: it can't. */
  how?: Installer;
}

/** What the app itself knows about and passes on (see app/support/dependencies.ts). */
export interface Surroundings {
  /** One of the browsers for "Log in with your browser" is installed. */
  browser: boolean;
  /** Run from source: the project's folder, and the files `npm run build:native` makes. */
  source?: { root: string; built: string[]; sources: string[]; problem?: string };
}

/** Looks for everything the app uses on this system, the required ones first. */
export async function checkDependencies(around: Surroundings): Promise<Dependency[]> {
  let ffmpeg = await checkFfmpeg();
  if (!ffmpeg.found) {
    if (IS_WIN) await refreshPath();
    const other = await findFfmpeg();
    if (other) ffmpeg = { ...other, late: true };
  }
  const list = [ffmpeg, ...(IS_WIN ? [] : IS_MAC ? mac() : linux()), browser(around.browser), ...(around.source ? await fromSource(around.source) : [])];
  const automatic = await canInstallPackages();
  return list.map((d) => (d.found || (d.how?.packages && !automatic) ? { ...d, how: undefined } : d));
}

// ---------- ffmpeg ----------

async function checkFfmpeg(program = FFMPEG): Promise<Dependency> {
  const d: Dependency = {
    name: 'ffmpeg', required: true, found: false,
    use: 'Captures and encodes the sound, and the video of the screenshare and camera.',
    install: IS_WIN ? 'winget install ffmpeg' : IS_MAC ? 'brew install ffmpeg' : 'sudo apt install ffmpeg',
    // Another copy would not be used while FFMPEG_PATH names this one.
    how: process.env.FFMPEG_PATH ? undefined : IS_WIN ? winget('Gyan.FFmpeg') : IS_MAC ? brew('ffmpeg') : apt('ffmpeg'),
  };
  const ask = (what: string) => run(program, ['-hide_banner', what], { timeoutMs: 15_000 });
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
  if (lacks.length) {
    return {
      ...d, lacks: true, detail: `The installed ffmpeg was built without ${lacks.join(' and ')}. Another build is needed.`,
      install: IS_WIN ? 'winget install ffmpeg --force' : IS_MAC ? 'brew reinstall ffmpeg' : 'sudo apt install --reinstall ffmpeg',
      how: d.how && (IS_WIN ? winget('Gyan.FFmpeg', '--force') : IS_MAC ? brew('ffmpeg', 'reinstall') : apt('ffmpeg')),
    };
  }
  return { ...d, found: true, detail: /^ffmpeg version (\S+)/.exec(version.out)?.[1] };
}

/** Another ffmpeg further down the PATH that does work. Its folder then goes first, so that one is used. */
async function findFfmpeg(): Promise<Dependency | undefined> {
  if (process.env.FFMPEG_PATH) return undefined;
  const name = IS_WIN ? 'ffmpeg.exe' : 'ffmpeg';
  for (const dir of new Set((process.env.PATH ?? '').split(delimiter).filter((d) => d && existsSync(join(d, name))))) {
    const d = await checkFfmpeg(join(dir, name));
    if (!d.found) continue;
    process.env.PATH = [dir, process.env.PATH].join(delimiter);
    return d;
  }
  return undefined;
}

/**
 * A program gets the PATH of the moment it was started, so one installed since is not on it. Adds
 * the folders Windows has on record now (the audio thread shares this environment).
 */
async function refreshPath(): Promise<void> {
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; 'Machine', 'User' | % { [Environment]::GetEnvironmentVariable('Path', $_) }"],
  { timeoutMs: 15_000 });
  const key = (dir: string) => dir.replace(/[\\/]+$/, '').toLowerCase();
  const known = new Set((process.env.PATH ?? '').split(delimiter).map(key));
  const fresh = r.out.split(/[;\r\n]+/).map((dir) => dir.trim()).filter((dir) => dir && !known.has(key(dir)));
  if (fresh.length) process.env.PATH = [process.env.PATH, ...fresh].join(delimiter);
}

// ---------- the optional ones ----------

const onPath = (name: string) => (process.env.PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, name)));

function mac(): Dependency[] {
  let drivers: string[] = [];
  try {
    drivers = readdirSync('/Library/Audio/Plug-Ins/HAL');
  } catch {
    // none were ever installed
  }
  return [{
    name: 'BlackHole', required: false,
    use: 'Relays what the Mac plays on macOS before 14.4. Newer ones can capture outputs and apps without it.',
    found: drivers.some((f) => /blackhole|loopback|soundflower/i.test(f)),
    // It is a driver: its installer asks for the password of this Mac, which takes a terminal.
    install: 'brew install blackhole-2ch', how: brew('blackhole-2ch', 'terminal'),
  }];
}

function linux(): Dependency[] {
  return [{
    name: 'libxcb-cursor0', required: true, use: 'Opens the window (on X11).',
    found: hasCursorLibrary(), install: 'sudo apt install libxcb-cursor0', how: apt('libxcb-cursor0'),
  }, {
    name: 'pactl, parec and pacat', required: false, use: 'Captures the sound of one app, and plays the mixer\'s monitor.',
    found: ['pactl', 'parec', 'pacat'].every(onPath), install: 'sudo apt install pulseaudio-utils', how: apt('pulseaudio-utils'),
  }, {
    name: 'secret-tool', required: false, use: 'Keeps the key of your saved login in the desktop keyring instead of a file.',
    found: onPath('secret-tool'), install: 'sudo apt install libsecret-tools', how: apt('libsecret-tools'),
  }, {
    name: 'busctl', required: false, use: 'Now Playing and lyrics. It is part of systemd.',
    found: onPath('busctl'), install: 'sudo apt install systemd', how: apt('systemd'),
  }, {
    name: 'xdg-open', required: false, use: 'Opens pages in your browser, such as a new version to download.',
    found: onPath('xdg-open'), install: 'sudo apt install xdg-utils', how: apt('xdg-utils'),
  }, {
    name: 'xrandr, xprop and xwininfo', required: false, use: 'Screens and windows as a source of the screenshare or camera (X11 only).',
    found: ['xrandr', 'xprop', 'xwininfo'].every(onPath), install: 'sudo apt install x11-xserver-utils x11-utils', how: apt('x11-xserver-utils', 'x11-utils'),
  }];
}

function browser(found: boolean): Dependency {
  const snap = IS_LINUX && onPath('snap');
  return {
    name: 'Chrome, Edge, Brave or Chromium', required: false, found,
    use: 'Only for "Log in with your browser", for when Discord asks for a captcha.',
    install: IS_WIN ? 'winget install Google.Chrome' : IS_MAC ? 'brew install --cask google-chrome' : snap ? 'sudo snap install chromium' : 'sudo apt install chromium',
    how: IS_WIN ? winget('Google.Chrome') : IS_MAC ? brew('google-chrome', 'install', '--cask')
      : snap ? { cmd: 'pkexec', args: ['snap', 'install', 'chromium'] } : apt('chromium'),
  };
}

// ---------- to run from source ----------

/** The parts that have to be compiled (a download has them built in), and what compiles them. */
async function fromSource(s: NonNullable<Surroundings['source']>): Promise<Dependency[]> {
  const age = (f: string) => {
    try {
      return statSync(f).mtimeMs;
    } catch {
      return 0;
    }
  };
  const newest = Math.max(...s.sources.map(age));
  const missing = s.built.some((f) => !existsSync(f));
  const old = !missing && s.built.some((f) => age(f) < newest);
  const parts: Dependency = {
    name: IS_LINUX ? 'Light Show renderer' : 'Light Show renderer and audio helper', required: false,
    use: `The Light Show${IS_LINUX ? '' : ', and capturing outputs, apps and ASIO devices'}. Compiled on this computer, with the tools above.`,
    found: !missing && !old && !s.problem, lacks: old || (!missing && !!s.problem),
    detail: old ? 'It was compiled from an older version of the source.' : missing ? undefined : s.problem,
    install: 'npm run build:native', how: { cmd: 'npm', args: ['run', 'build:native'], cwd: s.root, shell: IS_WIN },
  };
  return [...await compiler(), parts];
}

async function compiler(): Promise<Dependency[]> {
  const use = 'Compiles the Light Show renderer and the audio helper.';
  if (IS_MAC) {
    return [{
      name: 'Command Line Tools', required: false, use, found: (await run('xcode-select', ['-p'])).code === 0,
      install: 'xcode-select --install', how: { cmd: 'xcode-select', args: ['--install'], elsewhere: true },
    }];
  }
  if (IS_LINUX) {
    const packages = ['build-essential', 'python3', 'libegl-dev', 'libopengl-dev'];
    return [{
      name: 'C++ compiler, Python 3 and OpenGL headers', required: false, use,
      found: ['g++', 'make', 'python3'].every(onPath) && ['EGL/egl.h', 'GL/glcorearb.h'].every((f) => existsSync(join('/usr/include', f))),
      install: `sudo apt install ${packages.join(' ')}`, how: apt(...packages),
    }];
  }
  const installer = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer');
  const ask = (...args: string[]) => run(join(installer, 'vswhere.exe'), ['-latest', '-products', '*', ...args, '-property', 'installationPath'], { timeoutMs: 15_000 });
  const [tools, any] = await Promise.all([ask('-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64'), ask()]);
  const found = !!tools.out.trim(), other = any.out.trim().split(/\r?\n/)[0];
  const WORKLOAD = 'Microsoft.VisualStudio.Workload.VCTools';
  const python = (await Promise.all([run('python', ['--version']), run('py', ['-3', '--version'])])).find((r) => r.code === 0);
  return [{
    name: 'Visual Studio Build Tools with C++', required: false, use: `${use} Several GB.`, found, lacks: !found && !!other,
    detail: !found && other ? 'Visual Studio is installed, but without "Desktop development with C++".' : undefined,
    install: 'winget install Microsoft.VisualStudio.2022.BuildTools',
    // One that is there already gets the missing part from its own installer, which needs an administrator.
    how: other ? {
      cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command',
        `$p = Start-Process -Verb RunAs -Wait -PassThru -FilePath '${join(installer, 'setup.exe').replace(/'/g, "''")}' -ArgumentList 'modify --installPath "${other.replace(/'/g, "''")}" --add ${
          WORKLOAD} --includeRecommended --quiet --norestart'; exit $p.ExitCode`],
    } : winget('Microsoft.VisualStudio.2022.BuildTools', '--override', `--quiet --wait --norestart --add ${WORKLOAD} --includeRecommended`),
  }, {
    name: 'Python 3', required: false, use, found: !!python, detail: python && /\d[\d.]*/.exec(python.out)?.[0],
    install: 'winget install Python.Python.3.13', how: winget('Python.Python.3.13'),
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
