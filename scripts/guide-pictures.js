// Makes the pictures of the guide (docs/guide/images) and the README (docs) from the real app: its own copy, with invented
// people and devices, streamer mode on, and a song whose license allows showing it. Nothing is played,
// no window opens, and neither your settings nor a running app are touched. What shows what, and when
// to make one again: docs/maintaining-docs.md.
//
// Usage: node scripts/guide-pictures.js --song <file> [name ...]      No names: all of them.
// The song: "Discipline" by Nine Inch Nails, https://archive.org/details/nine_inch_nails_the_slip
// (04_discipline.flac, which has the cover in it). Needs ffmpeg, a compiled renderer and Windows or Linux.
if (process.env.PICS_WORK) inside();
else outside();

/** Compiles a copy of the app elsewhere, and runs it with this file once for the stills and once for the moving ones. */
function outside() {
  const { execFileSync, spawnSync } = require('node:child_process');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const MOVING = ['join', 'meters', 'bpm', 'panels', 'mixer', 'search', 'lyrics', 'light-show', 'layers', 'overlay', 'stream-lyrics'];
  /** These go to docs, for the README. */
  const README = ['dark', 'light', 'light-show-panels', 'spectrum', 'preferences', 'stream-lyrics'];
  const root = path.join(__dirname, '..'), images = path.join(root, 'docs', 'guide', 'images');
  const args = process.argv.slice(2), at = args.indexOf('--song');
  const song = at >= 0 && path.resolve(args.splice(at, 2)[1] ?? '');
  if (!song || !fs.existsSync(song)) throw new Error('Name the song with --song <file>; see the top of this script.');
  const work = path.join(os.tmpdir(), 'relay-guide-pictures'), app = path.join(work, 'app'), out = path.join(work, 'pictures');
  for (const d of [app, out]) fs.mkdirSync(d, { recursive: true });
  for (const f of fs.readdirSync(out)) fs.rmSync(path.join(out, f));
  execFileSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--outDir', path.join(app, 'dist')], { cwd: root, stdio: 'inherit' });
  for (const f of ['assets', 'package.json', path.join('docs', 'guide')]) fs.cpSync(path.join(root, f), path.join(app, f), { recursive: true });
  const renderer = path.join('src', 'visuals', 'native', 'build', 'Release', 'glviz.node');
  fs.cpSync(path.join(root, renderer), path.join(app, renderer));
  if (!fs.existsSync(path.join(app, 'node_modules'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(app, 'node_modules'), 'junction');
  const ffmpeg = (...a) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...a]);
  ffmpeg('-i', song, '-t', '170', '-f', 's16le', '-ac', '2', '-ar', '48000', path.join(work, 'song.pcm'));
  ffmpeg('-i', song, '-map', '0:v', '-vf', 'scale=400:-2', '-update', '1', path.join(work, 'cover.png'));
  // What the app's own encoder makes of the song, second by second: the send rate in the health graph.
  const bits = execFileSync('ffmpeg', ['-v', 'error', '-f', 's16le', '-ac', '2', '-ar', '48000', '-i', path.join(work, 'song.pcm'), '-c:a', 'libopus', '-b:a', '510k', '-vbr', 'on', '-application', 'audio', '-frame_duration', '20', '-f', 'framecrc', '-'], { maxBuffer: 1 << 26 });
  const sizes = bits.toString().split('\n').filter((l) => /^0,/.test(l)).map((l) => Number(l.split(',')[4]));
  fs.writeFileSync(path.join(work, 'packets.json'), JSON.stringify(sizes));
  const { qtHome } = require(path.join(root, 'node_modules', '@nodegui', 'nodegui', 'config', 'qtConfig.js'));
  const { qodePath } = require(path.join(root, 'node_modules', '@nodegui', 'qode'));
  for (const [part, scale, names] of [['still', '2', args.filter((n) => !MOVING.includes(n))], ['moving', '1', args.filter((n) => MOVING.includes(n))]]) {
    if (args.length && !names.length) continue;
    const home = fs.mkdtempSync(path.join(work, 'home-'));
    fs.mkdirSync(path.join(home, 'DiscordAudioRelay'));
    fs.writeFileSync(path.join(home, 'DiscordAudioRelay', 'config.json'), JSON.stringify({ checkUpdates: false, soundEffects: false, gainDb: -5.5, spectrumColors: true }));
    const env = {
      ...process.env, PICS_WORK: work, PICS_PART: part, PICS_ONLY: names.join(','), APPDATA: home, XDG_CONFIG_HOME: home,
      QT_QPA_PLATFORM: 'offscreen', QT_SCALE_FACTOR: scale, QT_PLUGIN_PATH: path.join(qtHome, 'plugins'),
      PATH: [path.join(qtHome, 'bin'), process.env.PATH].join(path.delimiter), ...(process.platform === 'win32' ? { QT_QPA_FONTDIR: 'C:/Windows/Fonts' } : {}),
    };
    delete env.DISCORD_TOKEN;
    const r = spawnSync(qodePath, [__filename], { cwd: home, env, stdio: 'inherit', timeout: 300_000 });
    fs.rmSync(home, { recursive: true, force: true });
    if (r.status !== 0) throw new Error(`the app ended with ${r.status ?? r.error?.message}`);
  }
  fs.mkdirSync(images, { recursive: true });
  const made = fs.readdirSync(out);
  for (const f of made) fs.copyFileSync(path.join(out, f), path.join(README.includes(path.parse(f).name) ? path.join(root, 'docs') : images, f));
  const missing = args.filter((n) => !made.some((f) => path.parse(f).name === n));
  console.log(`${made.length} pictures are in docs/guide/images and docs.${missing.length ? ` Unknown: ${missing.join(', ')}` : ''}`);
}

/** In the app. Reaches into its parts, so a renamed field there is the first thing to look for when this fails. */
function inside() {
const path = require('node:path'), fs = require('node:fs'), { execFileSync } = require('node:child_process');
const WORK = process.env.PICS_WORK, D = path.join(WORK, 'app', 'dist'), OUT = path.join(WORK, 'pictures'), TMP = path.join(WORK, 'frames');
const STILL = process.env.PICS_PART === 'still', only = process.env.PICS_ONLY ? process.env.PICS_ONLY.split(',') : undefined;
require(path.join(D, 'audio/sources/devices.js')).listAudioDevices = async () => ['Microphone (USB)', 'Line In'];
require(path.join(D, 'system/monitoring/recorder.js')).findRecorder = async () => undefined;
{ const M = require(path.join(D, 'media')).MediaWatcher.prototype; M.start = () => {}; M.stop = () => {}; }
const gw = require(path.join(D, 'discord/client/gateway.js')).Gateway.prototype; gw.connect = function () {}; gw.send = function () {};
const N = require(D + '/../node_modules/@nodegui/nodegui');
{ const st = N.QMenu.prototype.setTitle; N.QMenu.prototype.setTitle = function (t) { (global.MENUS ??= []).push([this, t]); return st.call(this, t); }; }
const { App, Setup } = require(path.join(D, 'app')); const setup = new Setup(); const app = new App(setup); const { ctx } = app; const { relay, gateway, directory, ui, cfg } = ctx; global.keep = [app, setup];
relay.setInput = () => {}; relay.onMessage = () => {}; app.audio.look = async () => {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const vs = (u, g, c, more) => gateway.emit('dispatch', 'VOICE_STATE_UPDATE', { user_id: u, guild_id: g, channel_id: c, self_video: u === '1' && ui.camera.state === 'live', ...more });
relay.start = (t) => { relay._active = t; relay.emit('phase', 'connecting', `Joining ${t.name}…`); setTimeout(() => { vs('1', t.guildId, t.id); relay.emit('phase', 'streaming', `Connected to ${t.name}`); }, 350); };
relay.stop = () => { if (!relay._active) return; vs('1', relay._active.guildId, null); relay._active = undefined; relay.emit('phase', 'idle', 'Not connected'); };
relay.setCamera = (v) => setTimeout(() => gateway.emit('dispatch', 'VOICE_STATE_UPDATE', { user_id: '1', guild_id: '900', channel_id: '901', self_video: !!v }), 30);
Object.defineProperty(gateway, 'userId', { get: () => '1', set() {}, configurable: true });

// ---------- the sound ----------
const { Analyzer } = require(path.join(D, 'audio')); let playing = true, sample = 0;
const an = new Analyzer((f) => relay.emit('frame', f)); an.setSpectrumEnabled(true); an.setTempo({ min: 70, max: 180 }); an.setChroma('normal'); an.setSpectrograms({ card: cfg.spectrograms.card, expanded: cfg.spectrograms.expanded });
const GAIN = 10 ** (cfg.gainDb / 20), PCM = fs.readFileSync(path.join(WORK, 'song.pcm')); function synth(n) { if (!playing) return Buffer.alloc(n * 4); if ((sample + n) * 4 > PCM.length) sample = 0; const b = Buffer.from(PCM.subarray(sample * 4, (sample + n) * 4)); sample += n; for (let i = 0; i < b.length; i += 2) b.writeInt16LE(Math.round(b.readInt16LE(i) * GAIN), i); return b; }
let at0 = 0; let due = 0; const startSound = () => { due = performance.now(); const go = () => { const now = performance.now(); if (now - due > 150) { sample += Math.round((now - due) * 48); due = now; } if (now >= due) { due += 1600 / 48; an.push(synth(1600)); } setTimeout(go, 6); }; go(); };

// ---------- things drawn on top ----------
const on = (w, x, y, ww, hh, css) => { const o = new N.QLabel(); o.setParent(w); o.setObjectName('mark'); o.setStyleSheet(css); o.setGeometry(x, y, ww, hh); o.show(); o.raise(); (global.ov ??= []).push(o); return o; };
const clear = () => { for (const o of global.ov ?? []) o.hide(); };
const place = (win, w) => { const p = w.mapTo(win, new N.QPoint(0, 0)); return { x: p.x(), y: p.y(), w: w.width(), h: w.height() }; };
const box = (win, r, pad = 2) => on(win, r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2, '#mark { border: 2px solid #e8a33d; border-radius: 4px; background: transparent; }');
const badge = (win, x, y, n) => { const o = on(win, x, y, 22, 22, '#mark { background: #e8a33d; color: #1a1a1a; border-radius: 11px; font-weight: 700; font-size: 10pt; }'); o.setAlignment(N.AlignmentFlag.AlignCenter); o.setText(String(n)); return o; };
const CUR = path.join(WORK, 'cursor.svg'); fs.writeFileSync(CUR, '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="28" viewBox="0 0 22 28"><path d="M2 2v19l5-4.5 3.4 8 3.4-1.5-3.4-7.6 6.8-.5z" fill="#fff" stroke="#111" stroke-width="1.6"/></svg>');
const cursor = (win) => { const o = on(win, 0, 0, 22, 28, '#mark { background: transparent; }'); o.setPixmap(new N.QPixmap(CUR)); let x = 0, y = 0; return { o, to: (a, b) => { x = a; y = b; o.move(Math.round(a - 2), Math.round(b - 2)); o.raise(); }, get x() { return x; }, get y() { return y; } }; };
const crop = (w, r) => w.grab(r && new N.QRect(Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h)));
let tn = 0; const grab = (w) => { const f = path.join(WORK, 'tmp' + tn++ + '.png'); w.grab().save(f, 'PNG'); return new N.QPixmap(f); };
const save = (name, w, r) => { crop(w, r).save(path.join(OUT, name + '.png'), 'PNG'); console.log('  ', name); };
const want = (n) => !only || only.includes(n);
const grow = (r, l, t = l, rr = l, b = t) => ({ x: r.x - l, y: r.y - t, w: r.w + l + rr, h: r.h + t + b });
const union = (...rs) => { const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y)); return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y }; };
/** Records while `act` runs: grabs at `fps`. */
async function gif(name, fps, grab, act, o = {}) { if (!want(name)) return; fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP); let n = 0, over = false; const run = act().then(() => { over = true; }); const t0 = performance.now(); while (!over) { const due = t0 + n * 1000 / fps - performance.now(); if (due > 0) await wait(due); grab().save(path.join(TMP, `${String(n++).padStart(4, '0')}.png`), 'PNG'); await wait(0); } await run; encode(name, n / (performance.now() - t0) * 1000, o); }
function encode(name, fps, { scale = '', dither = 'none', colors = 128 } = {}) { const f = path.join(OUT, name + '.gif'); execFileSync('ffmpeg', ['-y', '-v', 'error', '-framerate', fps.toFixed(2), '-i', path.join(TMP, '%04d.png'), '-filter_complex', `${scale ? `scale=${scale}:flags=lanczos,` : ''}split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=${dither}:diff_mode=rectangle`, f]); console.log('  ', name, Math.round(fs.statSync(f).size / 1024) + ' kB', fps.toFixed(1) + ' fps'); }
const ease = (t) => t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
const glide = async (c, x, y, ms = 700) => { const a = c.x, b = c.y, t0 = performance.now(); for (;;) { const t = Math.min(1, (performance.now() - t0) / ms); c.to(a + (x - a) * ease(t), b + (y - b) * ease(t)); if (t === 1) return; await wait(16); } };
const click = async (win, c, run) => { const r = on(win, c.x - 12, c.y - 12, 24, 24, '#mark { border: 3px solid #e8a33d; border-radius: 12px; background: transparent; }'); c.o.raise(); await wait(140); run?.(); await wait(160); r.hide(); };
/** Menus next to each other on a plain ground: [menu, rows down]. */
async function menus(name, list, pad = 12) { if (!want(name)) return; const host = new N.QWidget(); host.setObjectName('main'); host.setAttribute(N.WidgetAttribute.WA_StyledBackground, true); host.setStyleSheet('#main { background: #1f1f1f; }'); let x = pad, h = 0; const shots = []; for (const [m, y = 0] of list) { m.setStyleSheet(STYLE()); m.popup(new N.QPoint(0, 0)); await wait(120); shots.push([grab(m), m.width(), m.height(), y]); m.close(); } for (const [pm, w, hh, y] of shots) { const l = new N.QLabel(); l.setParent(host); l.setScaledContents(true); l.setPixmap(pm); l.setGeometry(x, pad + y, w, hh); l.show(); (global.ov ??= []).push(l); x += w + 2; h = Math.max(h, y + hh); } host.resize(x - 2 + pad, h + pad * 2); host.show(); await wait(150); save(name, host); host.hide(); global.keep.push(host); }
const STYLE = () => require(path.join(D, 'ui/common/theme.js')).style();

// ---------- people ----------
const P = 512n + 1024n + (1n << 20n) + (1n << 21n); const U = (id, name) => ({ id, username: name.toLowerCase(), global_name: name });
const ch = (id, name, extra = {}) => ({ id, name, type: 2, position: Number(id) % 100, permission_overwrites: [], ...extra });
const who = [U('2', 'Alex'), U('3', 'Sam'), U('4', 'Kim'), U('5', 'Robin'), U('6', 'Jules'), U('7', 'Max')];
const ready = () => { const g = (id, name, channels) => ({ id, properties: { name, owner_id: '99' }, roles: [{ id, permissions: String(P) }], members: [{ user: U('1', 'Relay'), roles: [] }, ...who.map((user) => ({ user, roles: [] }))], channels, voice_states: [] });
  gateway.emit('ready', { user: U('1', 'Relay') });
  gateway.emit('dispatch', 'READY', { user: U('1', 'Relay'), users: who, relationships: who.slice(0, 5).map((u) => ({ id: u.id, type: 1, user: u, user_id: u.id })), private_channels: [], guilds: [
    g('900', 'night shift', [{ id: '890', name: 'voice', type: 4, position: 0, permission_overwrites: [] }, ch('901', 'general', { parent_id: '890' }), ch('902', 'music', { parent_id: '890' }), { id: '891', name: 'games', type: 4, position: 1, permission_overwrites: [] }, ch('903', 'duos', { parent_id: '891', user_limit: 2 }), ch('904', 'squad', { parent_id: '891' })]),
    g('800', 'Rocket League', [ch('801', '3s')]), g('700', 'movie night', [ch('701', 'theater')])] }); };

// ---------- the song ----------
const cover = () => fs.readFileSync(path.join(WORK, 'cover.png'));
const song = (positionMs) => { sample = Math.round(positionMs * 48); const at = Date.now(); app.songs.media.emit('sessions', [{ app: 'Spotify.exe', title: 'Discipline', artist: 'Nine Inch Nails', album: 'The Slip', status: 'playing', positionMs, durationMs: 259000, updatedAt: at, canPlayPause: true, canNext: true, canPrevious: true, canSeek: true, canShuffle: true, canRepeat: true, shuffle: false, repeat: 0, coverKey: 'c1' }]); };
// Measured in a real call (numbers only): the gateway's ping at each heartbeat, the input's jitter and the encoder's delay.
const PING = [48, 15, 12, 30, 89, 52, 38, 29, 37, 20, 24, 61, 30, 44, 42, 20, 27, 31, 23, 15, 22, 38, 41, 53, 15, 31, 76, 30, 35, 21, 66, 18, 31, 17, 72, 38, 22, 46, 55, 21, 49, 73, 35, 25];
const JITTER = [11, 13, 20, 12, 20, 11, 12, 11, 20, 11, 11, 12, 11, 13, 11, 12, 11, 12, 11, 10, 12, 11, 14, 16, 12, 13, 11, 11, 12, 20, 12, 20, 11, 12, 10, 20, 20, 11, 12, 12, 10, 14, 11, 11, 13, 15, 12, 19, 11, 20, 13, 10, 13, 14, 24, 14, 11, 22, 13];
const ENCODE = [[25.6, 36], [26.8, 35], [25.1, 37], [25.3, 44], [26, 36], [24.5, 37], [25.6, 38], [25.8, 39], [26.3, 33], [27, 38]];
const PACKETS = JSON.parse(fs.readFileSync(path.join(WORK, 'packets.json'), 'utf8'));
let jitter = 0; /** Until the health panel has nothing to remark (from 15 ms of jitter it does). */ const calm = async () => { while (jitter >= 15) await wait(50); await wait(60); };
let second = 0, packetAt = 0, seed = 4711; const health = () => { const i = second++; const n = i % 11 === 4 ? 49 : i % 11 === 7 ? 51 : 50; let bytes = 0; for (let k = 0; k < n; k++) bytes += PACKETS[packetAt++ % PACKETS.length]; const [avg, max] = ENCODE[i % ENCODE.length];
  relay.emit('health', { connection: 'ready', wsPing: PING[Math.floor(i / 41.25) % PING.length], encryption: 'aead_aes256_gcm_rtpsize', e2ee: 'DAVE v1', privacyCode: '48213 90574 11862 70335 26418 95027', peers: 3, encodeLatencyMs: avg, encodeLatencyMaxMs: max, sendKbps: Math.round(bytes * 8 / 1000), packetsPerSec: n, jitterMs: jitter = JITTER[(seed = (seed * 16807) % 2147483647) % JITTER.length], gaps: 0, dropped: 0, encoderRestarts: 0, reconnects: 0, uptimeSec: 1580 + i, sending: 'live', others: 3, channelKbps: 64, maxChannelKbps: 96 }); };
const S = (id, source, o = {}) => ({ id, source, name: '', gainDb: 0, pan: 0, mono: false, mute: false, solo: false, listen: false, ...o });
const STRIPS = [S('a', 'Microphone (USB)', { name: 'Microphone', mono: true, gainDb: 3 }), S('b', 'app:Spotify.exe|Spotify', { name: 'Music', gainDb: -6, listen: true }), S('c', 'app:game.exe|Game', { name: 'Game', gainDb: -12, listen: true }), S('d', 'output:|Default output', { name: 'Everything else', gainDb: -20 })];
const SOURCES = [['Microphone (USB)', 'Microphone (USB)'], ['Line In', 'Line In'], ['output:default|Default', 'Default output'], ['output:x|Speakers', 'Speakers (USB Audio)'], ['output:y|Headphones', 'Headphones'], ['app:Spotify.exe|Spotify', 'Spotify'], ['app:firefox.exe|Firefox', 'Firefox'], ['app:game.exe|Game', 'Game']];

async function main() {
  const { audioKind, DEFAULT_OUTPUT } = require(path.join(D, 'shared')); STRIPS[3].source = DEFAULT_OUTPUT;
  app.accounts._current = { id: '1', name: 'Relay' }; app.accounts._token = 'x'; app.sources.find = () => {}; app.sources.findScreens = async () => {};
   app.start(); ui.showMain(); ui.window.resize(1000, 700); ui.setTheme('dark'); await wait(500); ready(); await wait(200); app.health.stop();
  app.audio.setSources(SOURCES.map(([id, name], i) => ({ id: i === 2 ? DEFAULT_OUTPUT : id, kind: audioKind(i === 2 ? DEFAULT_OUTPUT : id), name, active: i === 5 || i === 2 }))); ui.stream.onDeviceChanged('app:Spotify.exe|Spotify'); await wait(50);
  ui.change.streamerMode({ enabled: true, account: true, people: true, places: false, code: true, names: 'initial' }); ui.showBanners({ ...cfg.banners, streamer: false }); cfg.banners.streamer = false;
  for (const menu of [ui.goLive, ui.camera]) menu.setSources({ cameras: [['Webcam', 'HD Webcam'], ['OBS', 'OBS Virtual Camera']], screens: [['screen:1', 'Screen 1 (2560x1440)'], ['screen:2', 'Screen 2 (1920x1080)']], windows: [['window:a|1|Slides', 'Slides'], ['window:b|2|Photo album', 'Photo album'], ['window:c|3|Chess', 'Chess']] });
  vs('2', '900', '902'); vs('3', '900', '902'); vs('4', '900', '902', { self_mute: true }); vs('5', '900', '904'); vs('6', '900', '904', { self_mute: true, self_deaf: true }); await wait(100);
  const railItem = ui.browser; ui.browser.servers.selected = '900'; ui.browser.servers.onSelected('900'); ui.browser.selectServer?.('900'); await wait(200);
  const panels = (ids, layout) => { ui.setVisualizers(ids); ui.onVisualizersChanged(ids); if (layout) ui.stream.setLayout({ rows: layout, locked: false }); };
  const usual = () => panels(['loudness', 'spectrum', 'goniometer', 'spectrogram'], [{ h: 84, cells: [{ id: 'loudness' }] }, { h: 190, cells: [{ id: 'spectrum' }] }, { cells: [{ id: 'spectrogram' }, { id: 'goniometer', w: 220 }] }]);
  usual();
  app.songs.media.emit('cover', 'c1', cover()); song(61000); startSound(); ui.status.setUsage(3.6, 1.4); const hp = setInterval(health, 1000); await wait(1200);
  const win = ui.window, side = ui.browser.side;
  const join = async (id) => { const t = directory.findTarget(id); relay.start(t); await wait(600); for (let i = 0; i < 400; i++) health(); };
  if (STILL) await stills({ win, side, panels, usual, join }); else await gifs({ win, side, panels, usual, join });
  process.exit(0);
}

async function prefs(name, page, o = {}) { if (!want(name)) return; ui.openPreferences(page); const w = ui.preferences.widget; w.resize(o.w ?? 870, o.h ?? 420); await wait(o.wait ?? 400); o.before?.(); await wait(200); save(name, w, o.crop ?? { x: 220, y: 0, w: w.width() - 220, h: o.ch ?? w.height() }); ui.preferences.close(); await wait(60); }

async function stills({ win, side, panels, usual, join }) {
  win.resize(1082, 1110);
  panels(['rms', 'loudness', 'spectrum', 'scope', 'xy', 'waveform', 'spectrogram', 'goniometer', 'vu', 'bpm', 'waterfall', 'circle', 'chroma'], [
    { h: 83, cells: [{ id: 'loudness' }, { id: 'rms' }] }, { h: 107, cells: [{ id: 'spectrum' }, { id: 'waveform' }] }, { h: 255, cells: [{ id: 'spectrogram' }] },
    { h: 119, cells: [{ id: 'xy' }, { id: 'goniometer' }, { id: 'scope' }, { id: 'bpm' }] }, { h: 150, cells: [{ id: 'circle' }, { id: 'waterfall' }] }, { cells: [{ id: 'chroma' }, { id: 'vu' }] }]);
  await join('902'); await wait(21000);
  if (want('overview')) { await calm(); save('overview', win); await wait(2500); } // (Saving holds the app up, which the next reading shows.)
  if (want('dark')) { await calm(); save('dark', win); await wait(2500); }
  if (want('light')) { ui.setTheme('light'); await wait(1500); await calm(); save('light', win); ui.setTheme('dark'); await wait(2500); }
  if (want('light-show-panels')) { ui.change.background({ enabled: true, effect: 'Nebula', opacity: 0.45, brightness: 0.8, flashing: 0.2, cover: 'off' }); await wait(5000); await calm(); save('light-show-panels', win); ui.change.background({ enabled: false }); await wait(1500); }
  if (want('spectrum')) { ui.stream.expand('spectrum'); win.resize(1082, 760); await wait(2500); save('spectrum', win); ui.stream.collapse(); await wait(800); win.resize(1082, 1110); await wait(500); }
  if (want('window')) { const b = ui.browser, at = (w) => place(win, w), tree = at(b.tree), rail = at(b.servers.widget), vp = at(b.voice.widget), st = ui.stream; const input = at(st.devices), grid = at(st.grid.widget); const r = [rail, tree]; box(win, grow(rail, -3)); badge(win, rail.x + rail.w - 20, rail.y + 160, 1); badge(win, tree.x + tree.w - 34, tree.y + 136, 2); box(win, { x: side.width() ? at(side).x + 2 : 0, y: vp.y, w: at(side).w - 6, h: at(side).y + at(side).h - vp.y - 2 }); badge(win, at(side).x + at(side).w - 34, vp.y + 62, 3); const head = { x: grid.x - 2, y: input.y - 3, w: grid.w + 4, h: at(st.gain).y + at(st.gain).h - input.y + 6 }; box(win, head); badge(win, grid.x + grid.w - 28, head.y - 26, 4); badge(win, grid.x + grid.w - 40, grid.y + 262, 5); badge(win, win.width() / 2, win.height() - 23, 6); await calm(); save('window', win); clear(); }
  win.resize(1000, 700); usual(); await wait(1500);
  if (want('voice-panel')) { const b = ui.browser, v = place(win, b.voice.widget), s = place(win, side); box(win, union(place(win, b.voice.muteButton), place(win, b.voice.disconnectButton)), 1); await wait(50); save('voice-panel', win, { x: s.x, y: v.y - 6, w: s.w + 4, h: v.h + 12 }); clear(); }
  if (want('now-playing')) { const m = place(win, ui.browser.media.widget), s = place(win, side); save('now-playing', win, { x: s.x, y: m.y, w: s.w, h: s.y + s.h - m.y }); }
  if (want('inputs')) { const d = ui.stream.devices, r = place(win, d); const text = []; for (let i = 0; i < d.count(); i++) text.push(d.itemText(i)); const host = new N.QListWidget(); host.setStyleSheet(STYLE() + 'QListWidget { background: #181818; border: 1px solid #383838; } QListWidget::item { padding: 3px 6px; } QListWidget::item:selected { background: #2f4a63; }'); const its = []; for (const t of text) { const i = new N.QListWidgetItem(t); its.push(i); host.addItem(i); } host.setParent(win); host.setGeometry(r.x, r.y + r.h, r.w, text.length * 23 + 6); host.setCurrentRow(d.currentIndex()); host.show(); host.raise(); await wait(150); const g = place(win, ui.stream.grid.widget); save('inputs', win, { x: g.x - 4, y: r.y - 3, w: r.x + r.w - g.x + 136, h: r.h + text.length * 23 + 17 }); host.hide(); global.keep.push(host, its); }
  if (want('gain')) { const g = place(win, ui.stream.grid.widget), q = place(win, ui.stream.gain), c = place(win, ui.stream.cards.loudness); save('gain', win, { x: g.x - 4, y: q.y - 3, w: Math.min(590, g.w + 8), h: c.y + c.h - q.y + 14 }); }
  if (want('right-click')) { const c = place(win, ui.stream.cards.spectrum); let m; const pp = N.QMenu.prototype.popup; N.QMenu.prototype.popup = function () { m = this; }; ui.stream.cards.spectrum.emitter.emit('customContextMenuRequested', { x: 5, y: 5 }); N.QMenu.prototype.popup = pp; m.setStyleSheet(STYLE()); m.popup(new N.QPoint(0, 0)); await wait(150); const pm = grab(m), mw = m.width(), mh = m.height(); m.close(); const l = on(win, c.x + 190, c.y + 60, mw, mh, ''); l.setScaledContents(true); l.setPixmap(pm); const cu = cursor(win); cu.to(c.x + 188, c.y + 58); await wait(80); save('right-click', win, { x: c.x - 4, y: c.y - 4, w: 460, h: 170 }); clear(); }
  if (want('banners')) { ui.showBanners({ ...cfg.banners, update: true, follow: true, muted: true }); const b = ui.banners; b.lines.muted.example('Muted by a moderator. Nobody in the call can hear you.', '', 9000); b.lines.update.example('Version 1.7.0 is available. You have 1.6.0.', 'Update', 9000); { const m = b.lines.update.moreButton; m.setText("What's new"); m.setVisible(true); } for (const k of ['muted', 'update']) for (const x of [b.lines[k].nextButton, b.lines[k].dismissButton]) x.setEnabled(true); await wait(300); await calm(); const c = place(win, ui.stream.devices); save('banners', win, { x: 0, y: 0, w: 1000, h: c.y - 4 }); for (const l of Object.values(b.lines)) l.widget.setVisible(false); }
  if (want('health')) { panels(['loudness']); ui.change.healthPanel(true); win.resize(1060, 620); await wait(9000); const h = place(win, ui.stream.health.widget); await calm(); save('health', win, grow(h, 4)); win.resize(1000, 700); ui.change.healthPanel(false); await wait(200); }
  else ui.change.healthPanel(false);
  await menus('status', [[ui.browser.account.statusMenu]]);
  await menus('follow-menu', [[(ui.follow.menu.emitter.emit('aboutToShow'), ui.follow.menu)]]);
  ui.goLive.render(); ui.camera.render();
  const vm = findMenu('Vi&deo'); await menus('video-menu', [[vm]]);
  const sc = ui.goLive.sourceMenu; if (want('sources')) { const sub = ui.goLive.menus.slice(-3); await menus('sources', [[sub[2]], [sub[0], 62], [sub[1], 84]]); }
  app.presets.onLoaded = () => {}; for (const [n, k] of [['Evening radio', 'mixer'], ['Voice only', 'mixer'], ['Small', 'layout']]) ui.presets.onSave(n, k); await menus('presets', [[ui.presets.menu], [ui.presets.kinds.mixer.menu]]);
  if (want('monitor')) { ui.mixer.onChanged(STRIPS); ui.stream.onDeviceChanged('mixer:'); ui.onMixer(); await wait(500); ui.mixer.showMonitor({ device: 'output:y|Headphones', volume: 80 }); const w = ui.mixer.widget; w.resize(760, 480); ui.mixer.setStates(Object.fromEntries(STRIPS.map((s) => [s.id, { state: 'open', message: '' }])), { state: { state: 'open', message: '' }, blocked: [], twice: false }); ui.mixer.setLevels({ strips: { a: [0.1, 0.1], b: [0.4, 0.35], c: [0.12, 0.2], d: [0.05, 0.05] }, mix: [0.5, 0.45] }); await wait(250); const o = place(w, ui.mixer.outputs); const f = { x: 0, y: o.y - 70, w: w.width(), h: w.height() - o.y + 70 }; box(w, union(o, place(w, ui.mixer.volume)), 4); await wait(60); save('monitor', w, f); clear(); ui.mixer.close(); ui.stream.onDeviceChanged('app:Spotify.exe|Spotify'); }
  await prefs('levelling', 'leveller', { ch: 200 }); await prefs('buffers', 'buffers', { ch: 130 }); await prefs('follow-options', 'follow', { h: 560, ch: 322 });
  await prefs('camera-same', 'camera', { h: 620, ch: 402, wait: 2500 }); await prefs('video-quality', 'screenshareQuality', { h: 620, ch: 450, wait: 2500 });
  if (want('preferences')) { ui.openPreferences('lightshow'); const w = ui.preferences.widget; w.resize(900, 560); await wait(3500); save('preferences', w); ui.preferences.close(); await wait(60); }
  await prefs('light-show-preview', 'effect', { h: 620, ch: 480, wait: 3500 }); ui.change.background({ cover: 'melt' }); await prefs('cover-art', 'cover', { h: 620, ch: 420, wait: 4000 }); ui.change.background({ cover: 'off' });
  cfg.nowPlaying.seen = { 'Spotify.exe': 'Spotify', firefox: 'Firefox', vlc: 'VLC', chrome: 'Chrome' }; ui.change.nowPlaying({ whitelist: true, apps: ['Spotify.exe', 'vlc'] }); app.songs.showSaved(); await prefs('allowed-apps', 'apps', { ch: 170 });
  await prefs('streamer-options', 'streamer', { ch: 290 });
  if (want('login')) { ui.showLogin(false); await wait(300); save('login', win, { x: 1000 / 2 - 190, y: 200, w: 380, h: 330 }); ui.showMain(); await wait(200); }
  if (want('streamer-mode')) { ui.showBanners({ ...cfg.banners, streamer: true }); ui.change.streamerMode({ enabled: true, account: true, people: true, places: true, code: true, names: 'initial' }); ui.banners.setStreamer(true, undefined, () => {}); await wait(600); save('streamer-mode', win, { x: 0, y: 0, w: 720, h: 300 }); }
  if (want('dependencies')) { const w = setup.window; w.open('dependencies'); await wait(2500); w.showItems([
    { name: 'ffmpeg', required: true, use: 'Captures and encodes the sound, and the video of the screenshare and camera.', found: false, lacks: true, detail: 'The installed ffmpeg was built without the Opus encoder (libopus). Another build is needed.', install: 'winget install ffmpeg --force', canInstall: true },
    { name: 'Chrome, Edge, Brave or Chromium', required: false, use: 'Only for "Log in with your browser", for when Discord asks for a captcha.', found: true, install: '', canInstall: false },
    { name: 'Light Show renderer and audio helper', required: false, use: 'The Light Show, and capturing outputs, apps and ASIO devices. Compiled on this computer, with the tools above.', found: false, install: 'npm run build:native', canInstall: true }]); w.widget.resize(920, 480); await wait(200); save('dependencies', w.widget); }
}
const findMenu = (title) => (global.MENUS ?? []).find(([, t]) => t === title)?.[0];

async function gifs({ win, side, panels, usual, join }) {
  const s = place(win, side), b = ui.browser; const tree = place(win, b.tree);
  if (want('join')) { win.resize(1000, 560); panels(['loudness', 'spectrum'], [{ h: 84, cells: [{ id: 'loudness' }] }, { cells: [{ id: 'spectrum' }] }]); playing = false; await wait(2500); const c = cursor(win); c.to(430, 250); const t2 = place(win, b.tree);
    await gif('join', 12, () => crop(win, { x: 0, y: 24, w: 640, h: 536 }), async () => { await wait(700); await glide(c, t2.x + 70, t2.y + 47, 900); await wait(150); await click(win, c, () => { relay.start(directory.findTarget('902')); playing = true; }); await wait(300); await glide(c, 330, 330, 700); await wait(2600); }); clear(); playing = true; relay.stop(); win.resize(1000, 700); await wait(300); }
  await join('902'); await wait(4000);
  if (want('meters')) { win.resize(900, 520); panels(['loudness', 'spectrum', 'goniometer'], [{ h: 70, cells: [{ id: 'loudness' }] }, { cells: [{ id: 'spectrum' }, { id: 'goniometer', w: 190 }] }]); ui.change.spectrumColors?.(true); await wait(1800); const g = place(win, ui.stream.grid.widget); await gif('meters', 15, () => crop(win, g), () => wait(3500), { scale: '600:-2' }); }
  if (want('bpm')) { win.resize(800, 480); panels(['bpm', 'loudness'], [{ h: 130, cells: [{ id: 'bpm' }] }, { cells: [{ id: 'loudness' }] }]); await wait(6000); const g = place(win, ui.stream.cards.bpm); await gif('bpm', 15, () => crop(win, g), () => wait(2000)); win.resize(1000, 700); }
  if (want('panels')) { win.resize(920, 600); panels(['loudness', 'spectrum', 'goniometer'], [{ h: 80, cells: [{ id: 'loudness' }] }, { h: 150, cells: [{ id: 'spectrum' }] }, { cells: [{ id: 'goniometer' }] }]); await wait(1200); const g = place(win, ui.stream.grid.widget), grid = ui.stream.grid; const h = place(win, ui.stream.cards.goniometer), sp = place(win, ui.stream.cards.spectrum); const c = cursor(win); c.to(h.x + 260, h.y + 70);
    await gif('panels', 12, () => crop(win, { x: g.x - 4, y: g.y - 4, w: g.w + 8, h: g.h + 8 }), async () => { await wait(500); await glide(c, h.x + 60, h.y + 12, 600); await wait(250); const moving = glide(c, sp.x + sp.w - 60, sp.y + 70, 1300); for (let i = 0; i < 30; i++) { await wait(43); const gx = c.x, gy = c.y, o = win.mapToGlobal(new N.QPoint(0, 0)); grid.showMark(grid.dropAt(gx + o.x(), gy + o.y(), 'goniometer')); } await moving; grid.showMark({ id: 'spectrum', zone: 'right' }); c.o.raise(); await wait(500); grid.mark.setVisible(false); grid.move('goniometer', { id: 'spectrum', zone: 'right' }); await wait(1800); }); clear(); win.resize(1000, 700); }
  if (want('mixer')) { ui.mixer.onChanged(STRIPS); ui.stream.onDeviceChanged('mixer:'); ui.onMixer(); await wait(500); ui.mixer.showMonitor({ device: 'output:y|Headphones', volume: 80 }); const w = ui.mixer.widget; w.resize(640, 500); const open = { state: 'open', message: '' }; ui.mixer.setStates(Object.fromEntries(STRIPS.map((x) => [x.id, open])), { state: open, blocked: [], twice: false }); const lv = setInterval(() => { const t = performance.now() / 1000, p = (t * 2) % 1, k = Math.exp(-p * 4); const mu = ui.mixer.strips?.find?.((x) => x.id === 'b')?.mute ?? cfg.mixer.strips.find((x) => x.id === 'b')?.mute; const v = { a: [0.08 + 0.25 * Math.max(0, Math.sin(t * 2.3) * Math.sin(t * 9)), 0], b: mu ? [0, 0] : [0.2 + 0.4 * k, 0.18 + 0.36 * k], c: [0.06 + 0.15 * Math.abs(Math.sin(t * 5)), 0.05 + 0.12 * Math.abs(Math.sin(t * 4.3))], d: [0.03, 0.03] }; v.a[1] = v.a[0]; ui.mixer.setLevels({ strips: v, mix: [Math.min(1, v.a[0] + v.b[0] * 0.8), Math.min(1, v.a[1] + v.b[1] * 0.8)] }); }, 33); await wait(900);
    const m = place(w, ui.mixer.views[1].mute); const c = cursor(w); c.to(400, 250); await gif('mixer', 12, () => crop(w, { x: 0, y: 0, w: 640, h: 500 }), async () => { await wait(900); await glide(c, m.x + 14, m.y + 10, 800); await click(w, c, () => ui.mixer.views[1].mute.click()); await wait(1500); await click(w, c, () => ui.mixer.views[1].mute.click()); await wait(1200); }); clear(); clearInterval(lv); ui.mixer.close(); ui.stream.onDeviceChanged('app:Spotify.exe|Spotify'); }
  if (want('search')) { ui.openPreferences(); const p = ui.preferences, w = p.widget; w.resize(870, 430); await wait(300); const c = cursor(w); c.to(400, 200); await gif('search', 8, () => crop(w), async () => { await wait(500); await glide(c, 90, 19, 700); await click(w, c); for (const t of ['b', 'bi', 'bit', 'bitr', 'bitra', 'bitrate']) { p.search.setText(t); await wait(180); } await wait(2300); }, { colors: 64 }); clear(); p.close(); }
  if (want('lyrics')) { ui.change.lyrics({ app: true }); song(64200); await wait(1200); const l = place(win, b.lyrics.widget), ss = place(win, side), v = place(win, b.media.widget); await gif('lyrics', 15, () => crop(win, { x: ss.x, y: l.y, w: ss.w, h: v.y + v.h - l.y }), () => wait(8000)); ui.change.lyrics({ app: false }); }
  ui.change.streamerMode({ enabled: true }); panels(['loudness']);
  const show = async (name, bg, secs = 4) => { if (!want(name)) return; ui.change.background({ enabled: false, reactivity: 1.2, flashing: 0.3, ...bg }); ui.showLightShowWindow({ width: 560, height: 316, onTop: false }); cfg.lightShowWindow = { width: 560, height: 316, onTop: false }; ui.setPopout(true); await wait(300); ui.popout.widget.resize(560, 316); await wait(3500); await gif(name, 12, () => crop(ui.popout.widget), () => wait(secs * 1000), { dither: 'bayer:bayer_scale=4', colors: 128 }); ui.setPopout(false); };
  await show('light-show', { effect: 'Synthwave' }); await show('layers', { effect: 'Aurora', layers: true, effect2: 'Fireflies', blend: 'screen' });
  if (want('overlay') || want('stream-lyrics')) { ui.change.background({ layers: false, effect: 'Nebula', flashing: 0.2 }); ui.change.camera({ overlay: true, lyrics: true, source: '', height: 720, fps: 30, overlayScale: 1.5 }); ui.change.lyrics({ streamPlace: 'card', streamSize: 1.1 }); const mc = new (require('node:worker_threads').MessageChannel)(); ctx.studio.sendFramesTo('camera', mc.port1); let aus = []; mc.port2.on('message', (m) => aus.push(Buffer.from(m.au))); ui.camera.onToggle(true); await wait(2500); song(66500); await wait(1500); ui.camera.onToggle(false); await wait(800); aus = []; song(64500); ui.camera.onToggle(true); await wait(9000); console.log('   aus', aus.length); const f = path.join(OUT, 'overlay.h264'); fs.writeFileSync(f, Buffer.concat(aus)); fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP); if (want('stream-lyrics')) { execFileSync('ffmpeg', ['-y', '-v', 'error', '-framerate', '30', '-i', f, '-vf', 'trim=start=6.2,setpts=PTS-STARTPTS', '-frames:v', '1', '-q:v', '2', path.join(OUT, 'stream-lyrics.jpg')]); console.log('   stream-lyrics'); } if (want('overlay')) { execFileSync('ffmpeg', ['-y', '-v', 'error', '-framerate', '30', '-i', f, '-vf', 'fps=10,trim=start=1.5:end=7.5,setpts=PTS-STARTPTS,scale=600:-2:flags=lanczos', path.join(TMP, '%04d.png')]); encode('overlay', 10, { dither: 'bayer:bayer_scale=4', colors: 128 }); } fs.rmSync(f); }
}
main().catch((e) => { console.log('FAIL', e.stack); process.exit(1); });
}
