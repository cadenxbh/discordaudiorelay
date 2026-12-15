import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { log } from './log';
import { IS_MAC, IS_WIN, PACKAGED, run, userDataRoot } from './platform';

/**
 * Launching the app when the user signs in to the computer. Nothing about it is kept in the app's own
 * settings: the system's entry is what counts, so switching it off in Task Manager (or the desktop's
 * startup settings) shows here too.
 *   Windows: a value in the user's Run key, which Task Manager lists under Startup apps
 *   macOS:   a launch agent, listed under Login Items
 *   Linux:   a .desktop file in the autostart folder (XDG)
 * Packaged copies only: from source there is no single program that can be started by itself.
 */
export const canAutostart = PACKAGED;

const NAME = 'Discord Audio Relay';
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
/** Where Task Manager keeps its on/off switch: the first byte is odd when the entry is switched off. */
const APPROVED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const AGENT = 'io.github.cadenxbh.discordaudiorelay';
const entryFile = IS_MAC ? join(homedir(), 'Library', 'LaunchAgents', `${AGENT}.plist`)
  : join(userDataRoot, 'autostart', 'discord-audio-relay.desktop');
/** What to start: the program, or on Linux the script in the top folder that starts it. */
const program = IS_WIN || IS_MAC ? process.execPath : join(__dirname, '..', '..', '..', 'discord-audio-relay');

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** A quoted program for a .desktop Exec line: escaped for the quotes, then for the file, and % doubled. */
const execLine = (s: string) => `"${s.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`;
const unexecLine = (s: string) => s.replace(/^"|"$/g, '').replace(/%%/g, '%').replace(/\\\\/g, '\\').replace(/\\(["`$\\])/g, '$1');

async function regValue(key: string): Promise<string | undefined> {
  const r = await run('reg.exe', ['query', key, '/v', NAME]);
  return r.code === 0 ? /REG_\w+\s+(.*\S)/.exec(r.out)?.[1] : undefined;
}

/** The entry: the program it starts, and whether the system will start it. */
async function read(): Promise<{ program: string; on: boolean } | undefined> {
  if (IS_WIN) {
    const command = await regValue(RUN);
    if (!command) return undefined;
    const approved = await regValue(APPROVED);
    return { program: command.replace(/"/g, ''), on: !approved || parseInt(approved.slice(0, 2), 16) % 2 === 0 };
  }
  if (!existsSync(entryFile)) return undefined;
  const text = readFileSync(entryFile, 'utf8');
  if (IS_MAC) return { program: unxml(/<array>\s*<string>(.*?)<\/string>/.exec(text)?.[1] ?? ''), on: true };
  return {
    program: unexecLine(/^Exec=(.*)$/m.exec(text)?.[1] ?? ''),
    on: !/^(Hidden=true|X-GNOME-Autostart-enabled=false)\s*$/m.test(text),
  };
}

async function write(): Promise<void> {
  if (IS_WIN) {
    const r = await run('reg.exe', ['add', RUN, '/v', NAME, '/t', 'REG_SZ', '/d', `"${program}"`, '/f']);
    if (r.code !== 0) throw new Error(r.err.trim() || `reg.exe exit ${r.code}`);
    return;
  }
  // macOS runs a freshly downloaded app from a temporary copy until it is moved; that path is gone after a restart.
  if (IS_MAC && program.includes('/AppTranslocation/')) throw new Error('move the app to your Applications folder and open it from there first');
  mkdirSync(dirname(entryFile), { recursive: true });
  writeFileSync(entryFile, IS_MAC ? `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${AGENT}</string>
  <key>AssociatedBundleIdentifiers</key><string>${AGENT}</string>
  <key>ProgramArguments</key><array><string>${xml(program)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
` : `[Desktop Entry]
Type=Application
Name=${NAME}
Exec=${execLine(program)}
Terminal=false
`);
}

export async function autostartOn(): Promise<boolean> {
  return canAutostart && ((await read())?.on ?? false);
}

/** Throws with a reason the user can read when it could not be changed. */
export async function setAutostart(on: boolean): Promise<void> {
  if (!canAutostart) return;
  if (on) await write();
  else if (!IS_WIN) rmSync(entryFile, { force: true });
  else if (await regValue(RUN)) {
    const r = await run('reg.exe', ['delete', RUN, '/v', NAME, '/f']);
    if (r.code !== 0) throw new Error(r.err.trim() || `reg.exe exit ${r.code}`);
  }
  // Clears Task Manager's "Disabled", which would otherwise win over switching it on here.
  if (IS_WIN && await regValue(APPROVED)) await run('reg.exe', ['delete', APPROVED, '/v', NAME, '/f']);
  log('app', `launch on startup ${on ? 'on' : 'off'}`);
}

/** After the app's folder was moved or replaced: points an existing entry at this copy, leaving on/off alone. */
export async function repairAutostart(): Promise<void> {
  if (!canAutostart) return;
  try {
    const entry = await read();
    if (!entry?.on || existsSync(entry.program)) return;
    await write();
    log('app', 'launch on startup now starts this copy of the app');
  } catch (e) {
    log('app', 'launch on startup not updated:', e);
  }
}
