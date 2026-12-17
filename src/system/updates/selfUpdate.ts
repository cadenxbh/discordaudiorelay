import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { APP_DIR, IS_MAC, IS_WIN, log, PACKAGED, run } from '../../shared';
import { VERSION, type Update } from './update';

/**
 * Replacing a packaged copy with a newer one. The download is checked and unpacked next to the app's
 * folder. A program can't replace itself while it runs, so a small script waits until the app has
 * closed, swaps the two folders and starts the new one. If that fails it puts the old one back. The old
 * folder stays until the new app has started (finishUpdate).
 */

/** The folder to replace: with the program in it, or the .app. */
const ROOT = join(APP_DIR, ...(IS_MAC ? ['..', '..', '..'] : ['..']));
const PARENT = dirname(ROOT);
/** A folder next to it, on the same drive, so that swapping is only a change of names. */
const PREFIX = '.relay-update-';
const APP = IS_MAC ? join('Contents', 'Resources', 'app') : 'app';
const PROGRAM = IS_WIN ? basename(process.execPath) : IS_MAC ? join('Contents', 'MacOS', 'DiscordAudioRelay') : 'discord-audio-relay';
/** The version of the copy in a folder, if there is one. */
function versionIn(folder: string): string | undefined {
  try {
    return JSON.parse(readFileSync(join(folder, APP, 'package.json'), 'utf8')).version;
  } catch {
    return undefined;
  }
}

/** The download stops when nothing comes for this long. */
const STALLED_MS = 30_000;

/** Whether this copy can put this version in its own place; otherwise the user downloads it. */
export function canInstall(update: Update): boolean {
  if (!PACKAGED || !update.file?.sha256 || !existsSync(join(ROOT, PROGRAM))) return false;
  try {
    rmSync(mkdtempSync(join(PARENT, PREFIX)), { recursive: true }); // (asking for the rights says too little on Windows)
    return true;
  } catch {
    return false;
  }
}

/** Downloads and unpacks it. Resolves to what puts it in place: call that, then close the app within a minute. */
export async function prepareUpdate(update: Update, onProgress: (percent: number) => void): Promise<() => Promise<void>> {
  const file = update.file!;
  const dir = mkdtempSync(join(PARENT, PREFIX));
  try {
    const archive = join(dir, IS_WIN || IS_MAC ? 'new.zip' : 'new.tar.gz');
    await download(file, archive, onProgress);
    const unpacked = IS_MAC ? await run('ditto', ['-x', '-k', archive, dir], { timeoutMs: 300_000 })
      : await run(IS_WIN ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', archive, '-C', dir], { timeoutMs: 300_000 });
    if (unpacked.code !== 0) throw new Error(`could not be unpacked: ${unpacked.err.trim().split('\n')[0] || `exit ${unpacked.code}`}`);
    rmSync(archive);
    const [name] = readdirSync(dir);
    const next = join(dir, 'new');
    renameSync(join(dir, name), next);
    const version = versionIn(next);
    if (version !== update.version || !existsSync(join(next, PROGRAM))) throw new Error('the download is not the app it should be');
    log('app', `version ${version} is ready to be put in place`);
    return () => swap(dir);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

async function download(file: NonNullable<Update['file']>, to: string, onProgress: (percent: number) => void): Promise<void> {
  const stop = new AbortController();
  const stalled = () => setTimeout(() => stop.abort(new Error('the download stopped')), STALLED_MS);
  let timer = stalled();
  try {
    const res = await fetch(file.url, { headers: { 'User-Agent': 'DiscordAudioRelay' }, signal: stop.signal });
    if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}`);
    const hash = createHash('sha256');
    let size = 0;
    await pipeline(Readable.fromWeb(res.body as any), new Transform({
      transform(chunk: Buffer, _encoding, done) {
        clearTimeout(timer);
        timer = stalled();
        hash.update(chunk);
        size += chunk.length;
        onProgress(Math.floor(Math.min(1, size / file.size) * 100));
        done(size > file.size ? new Error('the download is bigger than it should be') : null, chunk);
      },
    }), createWriteStream(to), { signal: stop.signal });
    if (size !== file.size || hash.digest('hex') !== file.sha256) throw new Error('the download is damaged');
  } catch (e) {
    throw stop.signal.aborted ? stop.signal.reason : e;
  } finally {
    clearTimeout(timer);
  }
}

// The scripts get their paths from the environment, so nothing in a folder's name can be taken for code.
// Files the user put next to the program (a .env) move along; a Mac app has no such place.
const WINDOWS = `
$ErrorActionPreference = 'Stop'
$root = $env:RELAY_ROOT; $dir = $env:RELAY_DIR; $program = $env:RELAY_PROGRAM; $app = [int]$env:RELAY_PID
'RELAY_ROOT', 'RELAY_DIR', 'RELAY_PROGRAM', 'RELAY_PID' | ForEach-Object { Remove-Item "env:$_" }
$new = Join-Path $dir 'new'; $old = Join-Path $dir 'old'; $problem = ''
try { Wait-Process -Id $app -Timeout 60 } catch { if (Get-Process -Id $app -ErrorAction SilentlyContinue) { exit 1 } }
# Programs it started, or a virus scanner, may hold a file for a moment longer.
function Move-Folder($from, $to) { for ($i = 0; ; $i++) { try { [IO.Directory]::Move($from, $to); return } catch { if ($i -ge 60) { throw }; Start-Sleep -Milliseconds 500 } } }
try {
  Move-Folder $root $old
  try { Move-Folder $new $root } catch { Move-Folder $old $root; throw }
  Get-ChildItem -LiteralPath $old -Force | Where-Object { -not (Test-Path -LiteralPath (Join-Path $root $_.Name)) } | Copy-Item -Destination $root -Recurse -Force -ErrorAction SilentlyContinue
} catch { $problem = $_.Exception.GetBaseException().Message }
try { [IO.File]::WriteAllText((Join-Path $dir 'result'), $problem) } catch { }
Start-Process -FilePath (Join-Path $root $program) -WorkingDirectory $root
`;
const OTHERS = `
root=$RELAY_ROOT dir=$RELAY_DIR program=$RELAY_PROGRAM app=$RELAY_PID
unset RELAY_ROOT RELAY_DIR RELAY_PROGRAM RELAY_PID
i=0
while kill -0 "$app" 2>/dev/null; do i=$((i + 1)); [ $i -gt 300 ] && exit 1; sleep 0.2; done
problem=
if ! mv "$root" "$dir/old"; then problem='the old folder could not be moved'
elif ! mv "$dir/new" "$root"; then mv "$dir/old" "$root"; problem='the new folder could not be moved'
elif [ "$(uname)" != Darwin ]; then
  for f in "$dir"/old/* "$dir"/old/.[!.]*; do [ -e "$f" ] && [ ! -e "$root/\${f##*/}" ] && cp -R "$f" "$root/"; done
fi
printf %s "$problem" > "$dir/result"
cd "$root" || exit 1
if [ "$(uname)" = Darwin ]; then exec open -n "$root"; else exec "./$program"; fi
`;

/** Starts the script that waits for this app to close. Rejects if it could not be started. */
function swap(dir: string): Promise<void> {
  // Windows PowerShell does nothing without a console, which a detached program doesn't get, and Node
  // ends what isn't detached together with the app. So one starts another, which is on its own.
  const [cmd, args] = IS_WIN
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', '${Buffer.from(WINDOWS, 'utf16le').toString('base64')}'`]] as const
    : ['/bin/sh', ['-c', OTHERS]] as const;
  return new Promise((resolve, reject) => {
    // Started outside of the folder, which can't be moved while a program works in it.
    const p = spawn(cmd, args, {
      cwd: PARENT, detached: !IS_WIN, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, RELAY_ROOT: ROOT, RELAY_DIR: dir, RELAY_PROGRAM: PROGRAM, RELAY_PID: String(process.pid) },
    });
    p.on('error', reject);
    if (IS_WIN) p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`PowerShell could not be started (${code})`))));
    else p.on('spawn', resolve);
    p.unref();
  });
}

/** `from`: the version before it. */
export interface FinishedUpdate { version: string; from?: string; problem?: string }

/** At start: how an update that was just put in place went, if there was one. Removes what it left behind. */
export function finishUpdate(): FinishedUpdate | undefined {
  if (!PACKAGED) return undefined;
  let done: FinishedUpdate | undefined;
  try {
    for (const name of readdirSync(PARENT).filter((n) => n.startsWith(PREFIX))) {
      const dir = join(PARENT, name), result = join(dir, 'result');
      const finished = existsSync(result);
      // Without a result, another copy may be downloading; an old one was given up.
      if (!finished && Date.now() - statSync(dir).mtimeMs < 24 * 3600_000) continue;
      if (finished) done = { version: VERSION, from: versionIn(join(dir, 'old')), problem: readFileSync(result, 'utf8').trim().replace(/\.$/, '') || undefined };
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  } catch (e) {
    log('app', 'could not clean up after an update:', (e as Error).message);
  }
  if (done) log('app', done.problem ? `the update was not put in place: ${done.problem}` : `updated to ${done.version}`);
  return done;
}
