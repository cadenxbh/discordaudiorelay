// Makes a ready-to-run copy of the app for this system in release/, and its archive:
//   Windows: a folder with "Discord Audio Relay.exe" (zip)
//   Linux:   a folder with ./discord-audio-relay (tar.gz)
//   macOS:   Discord Audio Relay.app, signed ad hoc (zip)
// Run after `npm ci`, `npm run build` and `npm run build:native`. ffmpeg is not included.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const NAME = 'Discord Audio Relay';
const root = path.join(__dirname, '..');
const { version } = require('../package.json');
const nodegui = path.join(root, 'node_modules', '@nodegui', 'nodegui');
const { qtHome, miniQt } = require(path.join(nodegui, 'config', 'qtConfig.js'));
const { qodePath } = require('@nodegui/qode');
const { fixQode } = require('./fix-qode');

const out = path.join(root, 'release');
fs.rmSync(out, { recursive: true, force: true });
const top = path.join(out, MAC ? `${NAME}.app` : `${NAME}`);
/** The program, and the app's own files. */
const binDir = MAC ? path.join(top, 'Contents', 'MacOS') : top;
const app = MAC ? path.join(top, 'Contents', 'Resources', 'app') : path.join(top, 'app');
const exe = WIN ? path.join(top, `${NAME}.exe`) : MAC ? path.join(binDir, 'DiscordAudioRelay') : path.join(app, 'qode');

const copy = (from, to, filter) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter });
};
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });

// ---------- the app ----------

/** What is compiled for this system: the Light Show, and the program that captures outputs, apps and ASIO (Linux needs none). */
const native = ['src/visuals/native/build/Release/glviz.node',
  ...(WIN || MAC ? [`src/audio/native/build/Release/audiotap${WIN ? '.exe' : ''}`] : [])];
for (const f of ['dist/main.js', ...native]) {
  if (!fs.existsSync(path.join(root, f))) throw new Error(`${f} is missing: run npm run build and npm run build:native first`);
}
copy(path.join(root, 'dist'), path.join(app, 'dist'), (f) => !f.endsWith('.map'));
copy(path.join(root, 'assets'), path.join(app, 'assets'));
copy(path.join(root, 'docs', 'guide'), path.join(app, 'docs', 'guide')); // shown in the app too
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'discordaudiorelay', version, type: 'commonjs' })); // system/update.ts reads the version
for (const f of native) copy(path.join(root, f), path.join(app, f));

// ---------- packages it loads (the toolkit's own build tools stay behind) ----------

const licenses = path.join(MAC ? path.join(top, 'Contents', 'Resources') : top, 'licenses');
const done = new Set();
function addPackage(name, from, optional) {
  let dir = from;
  while (!fs.existsSync(path.join(dir, 'node_modules', name, 'package.json'))) {
    if (dir === path.dirname(dir)) {
      if (optional) return;
      throw new Error(`package ${name} is not installed`);
    }
    dir = path.dirname(dir);
  }
  const src = path.join(dir, 'node_modules', name);
  if (done.has(src) || name.startsWith('@types/')) return;
  done.add(src);
  const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  const to = path.join(app, path.relative(root, src));
  let deps = Object.keys(pkg.dependencies ?? {});
  if (name === '@nodegui/nodegui') {
    deps = ['@paralleldrive/cuid2', 'memoize-one', 'postcss', 'postcss-nodegui-autoprefixer'];
    copy(path.join(src, 'package.json'), path.join(to, 'package.json'));
    copy(path.join(src, 'dist'), path.join(to, 'dist'), (f) => !/\.(d\.ts|map)$/.test(f) && path.basename(f) !== 'examples');
    copy(path.join(src, 'build', 'Release', 'nodegui_core.node'), path.join(to, 'build', 'Release', 'nodegui_core.node'));
  } else {
    copy(src, to, (f) => !/\.(d\.[cm]?ts|map|md)$/.test(f) && path.relative(src, f).split(path.sep)[0] !== 'node_modules');
  }
  const license = fs.readdirSync(src).find((f) => /^licen[cs]e/i.test(f));
  if (license) copy(path.join(src, license), path.join(licenses, `${name.replace('/', '-')}.txt`));
  for (const d of deps) addPackage(d, src, false);
  for (const d of Object.keys(pkg.optionalDependencies ?? {})) addPackage(d, src, true);
}
addPackage('@discordjs/voice', root, false);
addPackage('@snazzah/davey', root, false);
addPackage('@nodegui/nodegui', root, false);

// ---------- Qt: the libraries the toolkit needs, and the plugins for windows and images ----------

const coreOut = path.join(app, 'node_modules', '@nodegui', 'nodegui');
// Windows looks for the DLLs of nodegui_core.node next to it; elsewhere it has the path to miniqt built in.
const qtOut = WIN ? path.join(coreOut, 'build', 'Release') : path.join(coreOut, 'miniqt', path.relative(miniQt.setupDir, qtHome));
const libFrom = path.join(qtHome, WIN ? 'bin' : 'lib');
const libTo = WIN ? qtOut : path.join(qtOut, 'lib');
const REFS = WIN ? /\bQt6\w+\.dll/g : MAC ? /\bQt\w+(?=\.framework)/g : /\blib(?:Qt6|icu)\w+\.so\.\d+/g;
const seen = new Set();
/** Copies every Qt library a binary names, and those they name in turn. */
function addLibs(file) {
  for (const [ref] of fs.readFileSync(file).toString('latin1').matchAll(REFS)) {
    if (seen.has(ref)) continue;
    seen.add(ref);
    const from = path.join(libFrom, MAC ? `${ref}.framework` : ref);
    if (!fs.existsSync(from)) continue; // only mentioned
    if (MAC) {
      copy(from, path.join(libTo, `${ref}.framework`), (f) => !/\.(prl|dSYM)$/.test(f) && path.basename(f) !== 'Headers');
      addLibs(fs.realpathSync(path.join(from, ref)));
    } else {
      fs.mkdirSync(libTo, { recursive: true });
      fs.copyFileSync(fs.realpathSync(from), path.join(libTo, ref)); // the real file, under the name asked for
      addLibs(from);
    }
  }
}
addLibs(path.join(nodegui, 'build', 'Release', 'nodegui_core.node'));
const KEEP = /^(platforms|platformthemes|platforminputcontexts|imageformats|iconengines|styles|xcbglintegrations|wayland-.*)$/;
const SKIP = /eglfs|linuxfb|minimal|vnc|vkkhr|webgl|direct2d|brcm|\.(debug|pdb|prl)$|\.dSYM/;
for (const kind of fs.readdirSync(path.join(qtHome, 'plugins')).filter((d) => KEEP.test(d))) {
  for (const f of fs.readdirSync(path.join(qtHome, 'plugins', kind))) {
    const from = path.join(qtHome, 'plugins', kind, f);
    // A debug build sits next to each Windows plugin as <name>d.dll.
    const debug = WIN && /d\.dll$/.test(f) && fs.existsSync(from.replace(/d\.dll$/, '.dll'));
    if (debug || SKIP.test(f)) continue;
    copy(from, path.join(qtOut, 'plugins', kind, f));
    addLibs(from);
  }
}

// ---------- the program: qode ----------

fs.mkdirSync(binDir, { recursive: true });
fs.copyFileSync(qodePath, exe);
fs.chmodSync(exe, 0o755);
// qode loads the file named in its qode.json into every thread, so this one starts the app only once.
// (shared/platform.ts also takes this file as the sign of a packaged copy.)
fs.writeFileSync(path.join(app, 'boot.js'), "if (require('node:worker_threads').isMainThread) require('./dist/main.js');\n");
const config = JSON.stringify({ distPath: `${path.relative(binDir, app).split(path.sep).join('/')}/boot.js` });
if (WIN) fs.writeFileSync(path.join(top, 'qode.json'), config);
else if (MAC) {
  // Only code may sit in Contents/MacOS of a signed app; a link to the real file is fine.
  fs.writeFileSync(path.join(top, 'Contents', 'Resources', 'qode.json'), config);
  fs.symlinkSync('../Resources/qode.json', path.join(binDir, 'qode.json'));
} else {
  // With qode.json, starting it in a terminal would also open a Node.js prompt there.
  fs.writeFileSync(path.join(top, 'discord-audio-relay'),
    '#!/bin/sh\napp="$(dirname "$(readlink -f "$0")")/app"\nexec "$app/qode" "$app/boot.js"\n', { mode: 0o755 });
}

if (WIN) {
  fs.writeFileSync(path.join(top, 'qt.conf'), `[Paths]\nPrefix=${path.relative(top, qtOut).split(path.sep).join('/')}\nPlugins=plugins\n`);
  // A windowed program (subsystem 2), so no console opens with it. Before rcedit: once that is done,
  // a virus scanner may hold the new file for a moment.
  const b = fs.readFileSync(qodePath);
  fixQode(b);
  b.writeUInt16LE(2, b.readUInt32LE(0x3c) + 24 + 68);
  fs.writeFileSync(exe, b);
  run(path.join(root, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe'), exe, '--set-icon', path.join(root, 'assets', 'app.ico'),
    '--set-version-string', 'FileDescription', NAME, '--set-version-string', 'ProductName', NAME,
    '--application-manifest', path.join(__dirname, 'windows.manifest'), '--set-file-version', version, '--set-product-version', version);
  addMsvcRuntime();
}

/** The Visual C++ runtime next to Qt, which needs it, for computers without it. */
function addMsvcRuntime() {
  const vswhere = path.join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const vs = execFileSync(vswhere, ['-latest', '-products', '*', '-property', 'installationPath'], { encoding: 'utf8' }).trim();
  const redist = path.join(vs, 'VC', 'Redist', 'MSVC');
  const dirs = fs.readdirSync(redist).filter((v) => /^\d/.test(v)).sort().reverse()
    .flatMap((v) => (fs.existsSync(path.join(redist, v, 'x64')) ? fs.readdirSync(path.join(redist, v, 'x64')).map((d) => path.join(redist, v, 'x64', d)) : []));
  const crt = dirs.find((d) => /\.CRT$/.test(d));
  if (!crt) throw new Error(`no Visual C++ runtime in ${redist}`);
  for (const f of fs.readdirSync(crt).filter((n) => /^(msvcp140|vcruntime140)\w*\.dll$/.test(n))) fs.copyFileSync(path.join(crt, f), path.join(qtOut, f));
}

// ---------- licences and notes ----------

copy(path.join(__dirname, 'licenses'), licenses);
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(licenses, 'Discord Audio Relay.txt'));
fs.writeFileSync(path.join(licenses, 'README.txt'), `Discord Audio Relay includes these, each under its own licence (texts in this folder):

Qt ${miniQt.version}, used unmodified under the LGPL version 3. Source: https://download.qt.io/archive/qt/
  Qt's files are separate libraries, so you can replace them with your own build:
  ${path.relative(top, libTo).split(path.sep).join('/')}
Node.js ${require('@nodegui/qode/package.json').version.split('-')[0]}, as part of qode (https://github.com/nodegui/qodejs), on Windows with one correction (scripts/fix-qode.js in the app's source)
NodeGui and the JavaScript packages in the app's node_modules folder
Material icons by Google (https://fonts.google.com/icons), recolored, under the Apache License 2.0
Sounds by Kenney (https://kenney.nl), public domain (CC0 1.0)
${WIN ? 'ASIO is a trademark and software of Steinberg Media Technologies GmbH. No Steinberg code is included.\n' : ''}`);

// ---------- archive ----------

const arch = `${WIN ? 'windows' : MAC ? 'macos' : 'linux'}-${process.arch}`;
const archive = path.join(out, `DiscordAudioRelay-${version}-${arch}.${WIN || MAC ? 'zip' : 'tar.gz'}`);
if (MAC) {
  const usage = 'Discord Audio Relay sends the input you pick to Discord.';
  fs.writeFileSync(path.join(top, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>DiscordAudioRelay</string>
  <key>CFBundleIdentifier</key><string>io.github.cadenxbh.discordaudiorelay</string>
  <key>CFBundleName</key><string>${NAME}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>app</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>${usage}</string>
  <key>NSAudioCaptureUsageDescription</key><string>${usage}</string>
  <key>NSCameraUsageDescription</key><string>${usage}</string>
  <key>NSAppleEventsUsageDescription</key><string>Shows what Spotify or Music is playing.</string>
</dict></plist>
`);
  try {
    run('sips', '-s', 'format', 'icns', path.join(root, 'assets', 'app.ico'), '--out', path.join(top, 'Contents', 'Resources', 'app.icns'));
  } catch {
    console.warn('no app icon: sips could not convert app.ico');
  }
  // Inside out: every library, then the frameworks, then the app. "-" signs ad hoc (no Apple account).
  const all = fs.readdirSync(top, { recursive: true }).map((f) => path.join(top, f));
  for (const f of all.filter((x) => /\.(node|dylib)$|[\\/]audiotap$/.test(x))) run('codesign', '--force', '--sign', '-', f);
  for (const f of all.filter((x) => /\.framework$/.test(x))) run('codesign', '--force', '--sign', '-', f);
  run('codesign', '--force', '--sign', '-', top);
  run('codesign', '--verify', '--deep', '--strict', top);
  run('ditto', '-c', '-k', '--keepParent', top, archive);
} else if (WIN) {
  run(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), '-a', '-c', '-f', archive, '-C', out, NAME);
} else run('tar', 'czf', archive, '-C', out, NAME);
console.log(`${path.relative(root, archive)}  ${(fs.statSync(archive).size / 1e6).toFixed(0)} MB`);
