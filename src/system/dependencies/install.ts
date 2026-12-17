import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { IS_MAC, IS_WIN, log, run } from '../../shared';

/** A program that installs something. */
export interface Installer {
  cmd: string;
  args: string[];
  cwd?: string;
  /** Run by the system's shell (npm is a script on Windows). */
  shell?: boolean;
  /** It is the package manager that gets these. */
  packages?: string[];
  /** Only starts something the user has to finish in a window of its own. */
  elsewhere?: boolean;
}

const onPath = (name: string) => (process.env.PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, name)));

// ---------- the package managers ----------

export const winget = (id: string, ...more: string[]): Installer => ({
  cmd: 'winget', packages: [id],
  args: ['install', '--id', id, '--exact', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity', ...more],
});

/** `how` 'terminal': in a terminal, as it will ask for the password. */
export const brew = (name: string, how: 'install' | 'reinstall' | 'terminal' = 'install', ...more: string[]): Installer => {
  if (how !== 'terminal') return { cmd: 'brew', args: [how, ...more, name], packages: [name] };
  return { cmd: 'open', args: [], packages: [name], elsewhere: true };
};

/** As administrator, with the desktop's own password prompt. */
export const apt = (...packages: string[]): Installer => ({ cmd: 'pkexec', args: ['apt-get', 'install', '--reinstall', '-y', ...packages], packages });

let winGetHere: Promise<boolean> | undefined;

/** Whether the package manager can be run from here: winget, Homebrew, or apt with a password prompt. */
export async function canInstallPackages(): Promise<boolean> {
  if (IS_MAC) return onPath('brew');
  if (!IS_WIN) return onPath('apt-get') && onPath('pkexec');
  const here = await (winGetHere ??= run('winget', ['--version'], { timeoutMs: 15_000 }).then((r) => r.code === 0));
  if (!here) winGetHere = undefined; // it can still be installed
  return here;
}

/** The same with fewer steps: packages for apt in one go (one password prompt), and nothing twice. */
export function together(list: Installer[]): Installer[] {
  const fromApt = list.filter((i) => i.args[0] === 'apt-get').flatMap((i) => i.packages ?? []);
  const rest = list.filter((i) => i.args[0] !== 'apt-get');
  const steps = fromApt.length ? [apt(...new Set(fromApt)), ...rest] : rest;
  return [...new Map(steps.map((i) => [JSON.stringify(i), i])).values()];
}

// ---------- running one ----------

/** What a line of an installer's output says, without its progress bars and spinners. */
function words(line: string): string {
  return line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u2580-\u259f]+/g, ' ').replace(/^\s*[-\\|/]\s*$/, '').replace(/\s+/g, ' ').trim();
}

/**
 * Runs an installer to the end; `onLine` gets what it says meanwhile. Resolves to what went wrong, or
 * ''. Whether the thing is there now is for the next check to find out.
 */
export function install(how: Installer, onLine: (text: string) => void): Promise<string> {
  let { cmd, args } = how;
  if (how.elsewhere && cmd === 'open') {
    const script = join(mkdtempSync(join(tmpdir(), 'relay-install-')), 'install.command');
    writeFileSync(script, `#!/bin/sh\nexport PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"\nbrew install ${how.packages!.join(' ')}\n`, { mode: 0o700 });
    args = [script];
  }
  log('setup', `installing: ${cmd} ${args.join(' ')}`);
  return new Promise((resolve) => {
    let last = '', problem = '';
    const done = (error: string) => {
      log('setup', error ? `not installed: ${error}` : 'the installer is done');
      resolve(error);
    };
    const p = spawn(cmd, args, { cwd: how.cwd, shell: how.shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [p.stdout, p.stderr]) {
      let rest = '';
      stream.setEncoding('utf8').on('data', (text: string) => {
        const lines = (rest + text).split(/[\r\n]+/);
        rest = lines.pop()!;
        for (const line of lines.map(words).filter(Boolean)) {
          last = line;
          if (/\b(error|failed|fatal|cannot|unable)\b/i.test(line)) problem = line;
          onLine(line);
        }
      });
    }
    p.on('error', (e) => done(e.message));
    p.on('close', (code) => {
      if (code === 0) return done('');
      // winget: it is installed already, and there is nothing newer.
      if (cmd === 'winget' && [0x8a15002b, 0x8a150061].includes((code ?? 0) >>> 0)) return done('');
      if (cmd === 'pkexec' && code === 126) return done('The password prompt was closed.');
      if (cmd === 'pkexec' && code === 127) return done('This desktop could not ask for your password. Run the command in a terminal instead.');
      done((problem || last || `${cmd} ended with code ${code}`).slice(0, 300));
    });
  });
}
