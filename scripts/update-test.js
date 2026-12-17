// Updates the packaged app from release/ to itself, for real: an older-looking copy of it downloads the
// archive (GitHub is played by this script), puts it in its own place and restarts. Then once more
// with a damaged download, which it has to refuse. Run after `npm run package`.
// Usage: node scripts/update-test.js      Needs a screen (xvfb-run on a Linux server). On a Mac only on
// a build server, as the app keeps its settings in the real home folder there.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NAME = 'Discord Audio Relay';
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';

if (process.env.RELAY_UPDATE_OUT) {
  if (require('node:worker_threads').isMainThread) inside();
} else outside().catch((e) => {
  console.error(`UPDATE TEST FAILED: ${e.stack}`);
  process.exit(1);
});

async function outside() {
  const { execFileSync, spawn } = require('node:child_process');
  if (MAC && !process.env.CI) throw new Error('only on a build server: it would use your own settings');
  const release = path.join(__dirname, '..', 'release');
  const { version } = require('../package.json');
  const archive = fs.readdirSync(release).find((f) => f.startsWith(`DiscordAudioRelay-${version}-`));
  if (!archive) throw new Error('nothing in release: run npm run package first');
  const file = path.join(release, archive);
  const sha = require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-update-'));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  for (const mode of ['good', 'damaged']) {
    // A folder whose name a shell could stumble over, as long as makes qode crash without scripts/fix-qode.js.
    let place = path.join(work, mode, "it's & here");
    while (WIN && path.join(place, NAME, `${NAME}.exe`).length % 16 !== 8) place += '-';
    const home = path.join(work, mode, 'home');
    fs.mkdirSync(place, { recursive: true });
    if (MAC) execFileSync('ditto', ['-x', '-k', file, place]);
    else execFileSync(WIN ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', file, '-C', place]);
    const top = path.join(place, MAC ? `${NAME}.app` : NAME);
    const about = path.join(top, ...(MAC ? ['Contents', 'Resources'] : []), 'app', 'package.json');
    const versionNow = () => { try { return JSON.parse(fs.readFileSync(about, 'utf8')).version; } catch { return 'none'; } }; // (while it is swapped)
    fs.writeFileSync(about, JSON.stringify({ ...JSON.parse(fs.readFileSync(about, 'utf8')), version: '0.0.1' }));
    if (MAC) execFileSync('codesign', ['--force', '--sign', '-', top]);
    else fs.writeFileSync(path.join(top, 'mine.txt'), 'mine');
    const data = path.join(MAC ? path.join(os.homedir(), 'Library', 'Application Support') : home, 'DiscordAudioRelay');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ soundEffects: false })); // with settings there, it is not the first run
    const out = path.join(work, `${mode}.txt`);
    fs.writeFileSync(out, '');
    const env = { ...process.env, RELAY_UPDATE_OUT: out, RELAY_UPDATE_FILE: file, RELAY_UPDATE_VERSION: version, RELAY_UPDATE_SHA: mode === 'good' ? sha : '0'.repeat(64),
      APPDATA: home, XDG_CONFIG_HOME: home, NODE_OPTIONS: `--require "${__filename.replaceAll('\\', '/')}"` };
    delete env.DISCORD_TOKEN;
    const exe = path.join(top, ...(MAC ? ['Contents', 'MacOS', 'DiscordAudioRelay'] : [WIN ? `${NAME}.exe` : 'discord-audio-relay']));
    const app = spawn(exe, [], { cwd: top, env, stdio: 'inherit' });
    app.on('error', (e) => fs.appendFileSync(out, `FAIL ${e.message}\n`));
    let ended = '';
    app.on('exit', (code, signal) => { ended = `the old one ended with ${code ?? signal}`; });

    const said = () => fs.readFileSync(out, 'utf8');
    const log = () => { try { return fs.readFileSync(path.join(data, 'latest.log'), 'utf8'); } catch { return ''; } };
    // On a Mac the new one is started by the system, without this script in it: its log tells.
    const done = () => /^(DONE|FAIL)/m.test(said()) || (MAC && mode === 'good' && log().includes(`updated to ${version}`));
    for (let i = 0; i < 600 && !done(); i++) await wait(200);
    await wait(3000);
    if (MAC) try { execFileSync('pkill', ['-f', exe]); } catch { /* closed already */ }
    console.log(`--- ${mode}\n${said()}`);

    const expected = mode === 'good' ? version : '0.0.1';
    const left = fs.readdirSync(place).filter((f) => f !== path.basename(top));
    const wrong = [
      !done() && `it did not finish (${ended || 'the old one still runs'})`,
      /^FAIL/m.test(said()) && 'the app reported a failure',
      versionNow() !== expected && `version ${versionNow()} is there instead of ${expected}`,
      !MAC && !fs.existsSync(path.join(top, 'mine.txt')) && 'the file next to the program is gone',
      left.length && `left behind: ${left.join(', ')}`,
      mode === 'good' && !log().includes(`updated to ${version}`) && 'the new one does not know that it was updated',
      mode === 'damaged' && !said().includes('damaged') && 'the damaged download was not noticed',
    ].filter(Boolean);
    if (wrong.length) throw new Error(`${mode}: ${wrong.join('; ')}\n${log()}`);
    if (MAC) execFileSync('codesign', ['--verify', '--deep', '--strict', top]);
  }
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch { /* something still has a file open: it is in the temporary folder */ }
  console.log('update test passed');
}

/** In the app, before its own code: the old one updates, the new one says so and closes. */
function inside() {
  const { RELAY_UPDATE_OUT: out, RELAY_UPDATE_FILE: file, RELAY_UPDATE_VERSION: version, RELAY_UPDATE_SHA: sha } = process.env;
  const say = (line) => fs.appendFileSync(out, `${line}\n`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const page = 'https://github.com/cadenxbh/discordaudiorelay/releases';
  const release = {
    tag_name: `v${version}`, html_url: `${page}/tag/v${version}`, draft: false, prerelease: false, body: '### New\n- **Notes of the test**',
    assets: [{ name: path.basename(file), size: fs.statSync(file).size, digest: `sha256:${sha}`, browser_download_url: `${page}/download/v${version}/${path.basename(file)}` }],
  };
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/releases/latest')) return new Response(JSON.stringify(release));
    if (String(url).includes('/releases?')) return new Response(JSON.stringify([release]));
    if (url === release.assets[0].browser_download_url) return new Response(require('node:stream').Readable.toWeb(fs.createReadStream(file)));
    throw new Error('offline');
  };
  const until = async (what, get) => {
    for (let i = 0; i < 300; i++) {
      const v = get();
      if (v) return v;
      await wait(100);
    }
    throw new Error(`waited too long for ${what}`);
  };
  (async () => {
    const ui = await until('the app', () => global.ui);
    const { lines } = ui.banners;
    const own = await until('its banner', () => lines.answers.message || lines.update.next && lines.update.message);
    say(own);
    if (lines.answers.message) {
      await until('the notes', () => ui.notes?.widget.isVisible() && ui.notes.source.includes('Notes of the test'));
      say('its notes are shown');
    } else {
      lines.update.more[1](); // What's new, before updating
      await until('the notes', () => ui.notes?.widget.isVisible() && ui.notes.next.text() === 'Update');
      say('the notes are shown first');
      ui.notes.next.click();
      say(await until('the end of the update', () => /could not/.test(lines.update.message) && lines.update.message)); // a good one closes the app before this
    }
    say('DONE');
    ui.onClose();
  })().catch((e) => {
    say(`FAIL ${e.stack}`);
    process.exit(1);
  });
}
