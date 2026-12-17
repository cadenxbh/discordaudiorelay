// Runs the packaged app from release/ on its own (empty settings, no login), checks the parts that
// differ between systems, saves a picture of the window in release/smoke/ and closes it again.
// With SMOKE_NO_GPU=1 the visuals may fail (Windows has no OpenGL 3.3 without a graphics card).
// Usage: node scripts/smoke.js [folder with the app]      Needs ffmpeg, and a screen (xvfb-run on a Linux server).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');

const NAME = 'Discord Audio Relay';
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';

if (process.env.RELAY_SMOKE_OUT) {
  if (isMainThread) inside();
} else outside();

/** Starts the program with this file loaded into it, and judges the result. */
function outside() {
  const { spawnSync } = require('node:child_process');
  const release = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'release'));
  const exe = path.join(release, ...(MAC ? [`${NAME}.app`, 'Contents', 'MacOS', 'DiscordAudioRelay'] : [NAME, WIN ? `${NAME}.exe` : 'discord-audio-relay']));
  const out = path.join(release, 'smoke');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-smoke-'));
  const env = { ...process.env, RELAY_SMOKE_OUT: out, APPDATA: home, XDG_CONFIG_HOME: home, NODE_OPTIONS: `--require "${__filename.replaceAll('\\', '/')}"` };
  delete env.DISCORD_TOKEN;
  const r = spawnSync(exe, [], { cwd: home, env, encoding: 'utf8', timeout: 90_000, killSignal: 'SIGKILL' });
  console.log(r.stdout, r.stderr);
  const data = MAC ? path.join(os.homedir(), 'Library', 'Application Support', 'DiscordAudioRelay') : path.join(home, 'DiscordAudioRelay');
  const log = path.join(data, 'latest.log');
  const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  if (text) fs.copyFileSync(log, path.join(out, 'app.txt'));
  console.log(text || 'no latest.log');
  const results = path.join(out, 'checks.txt');
  const checks = fs.existsSync(results) ? fs.readFileSync(results, 'utf8') : '';
  console.log(checks);
  const problems = [
    r.error && `did not run: ${r.error.message}`,
    r.status !== 0 && `exit code ${r.status} ${r.signal ?? ''}`,
    !checks.includes('DONE') && 'the checks did not finish',
    /^FAIL/m.test(checks) && 'a check failed',
    /\[crash\]/.test(text) && 'the log has a crash',
    !/audio thread started/.test(text) && 'the audio thread did not start',
  ].filter(Boolean);
  fs.rmSync(home, { recursive: true, force: true });
  if (problems.length) {
    console.error(`SMOKE TEST FAILED: ${problems.join('; ')}`);
    process.exit(1);
  }
  console.log('smoke test passed');
}

/** In the app, before its own code. */
function inside() {
  const out = process.env.RELAY_SMOKE_OUT;
  const main = () => require.cache[Object.keys(require.cache).find((f) => /[\\/]dist[\\/]main\.js$/.test(f))];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const report = (line) => fs.appendFileSync(path.join(out, 'checks.txt'), `${line}\n`);
  const check = async (name, fn) => {
    try {
      report(`PASS  ${name}: ${await fn()}`);
    } catch (e) {
      report(`FAIL  ${name}: ${e?.stack ?? e}`);
    }
  };
  const expect = (ok, what) => { if (!ok) throw new Error(what); };
  const grab = (name, window = global.ui.window) => {
    const file = path.join(out, `${name}.png`);
    window.grab().save(file, 'PNG');
    expect(fs.statSync(file).size > 2000, `${name} picture is empty`);
    return `${fs.statSync(file).size} bytes`;
  };
  setTimeout(async () => {
    const load = (f) => main().require(`./${f}`);
    // The first run shows this window alone, and the app once it is closed.
    await check('setup window', async () => {
      const { window } = global.setup;
      if (window.widget.isVisible()) {
        expect(!global.ui, 'the app opened before it was closed');
        await global.setup.check();
      } else expect(MAC, 'it did not open'); // (a Mac keeps its settings in the real home folder)
      const text = await grab('setup', window.widget);
      window.widget.close();
      for (let i = 0; i < 50 && !global.ui; i++) await wait(100);
      expect(global.ui, 'the app did not open after it');
      await wait(2000);
      return text;
    });
    await check('guide', () => {
      const guide = path.join(path.dirname(main().filename), '..', 'docs', 'guide');
      const index = fs.readFileSync(path.join(guide, 'README.md'), 'utf8');
      const pages = [...index.matchAll(/\]\((\w[\w-]*\.md)\)/g)].map((m) => m[1]);
      const pictures = new Set(pages.flatMap((f) => [...fs.readFileSync(path.join(guide, f), 'utf8').matchAll(/src="([^"]+)"/g)].map((m) => m[1])));
      const missing = [...pictures].filter((f) => !fs.existsSync(path.join(guide, f)));
      expect(pages.length > 20 && !missing.length, `${pages.length} pages, missing: ${missing.join(', ')}`);
      return `${pages.length} pages, ${pictures.size} pictures`;
    });
    await check('login window', () => grab('login'));
    await check('main window', async () => { global.ui.showMain(); await wait(3000); return grab('main'); });
    await check('login encryption', async () => {
      const { protect, unprotect } = load('settings/secret');
      const blob = await protect('tok.en-ü');
      expect((await unprotect(blob)) === 'tok.en-ü' && !blob.includes('tok.en'), 'round trip');
      return blob.split(':')[0].slice(0, 12);
    });
    await check('OpenGL visuals', async () => {
      const app = path.join(path.dirname(main().filename), '..');
      const gl = require(path.join(app, 'src', 'visuals', 'native', 'build', 'Release', 'glviz.node'));
      try {
        gl.create(640, 360).destroy();
      } catch (e) {
        if (process.env.SMOKE_NO_GPU) return `loads; not drawn here (${e.message})`;
        throw e;
      }
      return JSON.stringify(gl.info());
    });
    await check('H.264 encoder', async () => {
      const { H264Encoder } = load('video');
      const e = new H264Encoder();
      let units = 0, keys = 0, error = '';
      e.on('error', (m) => { error = m; });
      e.on('frame', (_au, key) => { units++; if (key) keys++; });
      await e.start({ width: 1280, height: 720, fps: 30, kbps: 3000 });
      for (let i = 0; i < 90; i++) { e.write(Buffer.alloc(1280 * 720 * 4, i), performance.now()); await wait(33); }
      const name = e.encoder;
      await wait(500);
      e.stop();
      expect(!error && units > 30 && keys > 0, `${units} units, ${keys} keys, ${error}`);
      return `${name}, ${units} units`;
    });
    await check('studio thread', async () => {
      const { Studio } = load('visuals');
      const studio = new Studio();
      let frames = 0, error = '';
      const link = studio.output('smoke', false, (e) => {
        if (e.e === 'frame') frames++;
        if (e.e === 'error') error = e.message;
      });
      // Small: the build servers draw without a graphics card, the Macs' at a few frames a second at 720p.
      link.call({ do: 'set', format: { width: 320, height: 180, fps: 30, kbps: 500 }, choice: { source: '', transition: 'cut', transitionMs: 0, overlayVisualsOnly: false, adaptive: false } });
      link.call({ do: 'send' });
      for (let i = 0; i < 200 && frames < 30 && !error; i++) await wait(100);
      link.stop();
      await wait(300);
      studio.killNow();
      if (process.env.SMOKE_NO_GPU && error) return `starts; not drawn here (${error})`;
      expect(!error && frames >= 30, `${frames} frames, ${error}`);
      return `${frames} frames of the Light Show encoded`;
    });
    if (WIN || MAC) await check('audio helper', () => {
      const { TAP } = load('audio/sources/feeds');
      const r = require('node:child_process').spawnSync(TAP, ['list'], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
      expect(!r.error && r.status === 0, `${r.error?.message ?? `exit ${r.status}`} ${r.stderr}`);
      return `${r.stdout.trim().split('\n').length} lines`;
    });
    // A build server may have no sound devices at all, so this only reports what it found.
    try {
      const names = await load('audio').listAudioDevices();
      report(`${MAC && names.some((n) => n.includes('[uid:')) ? 'FAIL' : 'INFO'}  audio devices: ${JSON.stringify(names)}`);
    } catch (e) {
      report(`INFO  audio devices: ${e.message}`);
    }
    report('DONE');
    global.ui.onClose();
  }, 4000);
  setTimeout(() => { report('FAIL  did not close by itself'); process.kill(process.pid, 'SIGKILL'); }, 80_000).unref();
}
