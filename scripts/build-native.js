// npm run build:native: compiles the Light Show's renderer and the audio helper for the Node version of the app.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TARGET = '24.12.0';

for (const part of ['visuals', 'audio']) {
  const dir = path.join(__dirname, '..', 'src', part, 'native');
  const built = path.join(dir, 'build', 'Release');
  // Windows does not let a file be replaced while the app uses it, but it can be moved out of the way.
  if (process.platform === 'win32' && fs.existsSync(built)) {
    for (const f of fs.readdirSync(built).filter((name) => /\.(exe|node)$/.test(name))) {
      try {
        fs.renameSync(path.join(built, f), path.join(os.tmpdir(), `relay-old-${process.pid}-${f}`));
      } catch {
        // Another drive, for example. The build says so if the file is in use.
      }
    }
  }
  const r = spawnSync(`npx node-gyp rebuild --directory "${dir}" --target=${TARGET}`, { stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
console.log('Built. Restart the app if it is running.');
