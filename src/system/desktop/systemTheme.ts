import { execFileSync } from 'node:child_process';
import { IS_MAC, IS_WIN, run } from '../../shared';

/**
 * How to ask each system whether apps should be light: the command, and how to read its answer
 * (undefined: it didn't say, so the next one is asked).
 */
interface Probe {
  cmd: string;
  args: string[];
  light(ok: boolean, out: string): boolean | undefined;
}

const PROBES: Probe[] = IS_WIN ? [{
  cmd: 'reg',
  args: ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme'],
  light: (ok, out) => ok && /AppsUseLightTheme\s+REG_DWORD\s+0x1\b/.test(out),
}] : IS_MAC ? [{
  // Set to "Dark" in dark mode, and missing (an error) in light mode.
  cmd: 'defaults', args: ['read', '-g', 'AppleInterfaceStyle'], light: (_ok, out) => !/dark/i.test(out),
}] : [{
  // The desktop portal (GNOME, KDE and others): 1 dark, 2 light, 0 no preference.
  cmd: 'gdbus',
  args: ['call', '--session', '--timeout', '2', '--dest', 'org.freedesktop.portal.Desktop', '--object-path', '/org/freedesktop/portal/desktop',
    '--method', 'org.freedesktop.portal.Settings.Read', 'org.freedesktop.appearance', 'color-scheme'],
  light: (ok, out) => {
    const m = ok && /uint32 (\d)/.exec(out);
    return m ? m[1] !== '1' : undefined;
  },
}, {
  cmd: 'gsettings', args: ['get', 'org.gnome.desktop.interface', 'color-scheme'],
  light: (ok, out) => (ok && /'/.test(out) ? !/dark/.test(out) : undefined),
}];

/** Whether the system is set to light mode. Dark if unknown. */
export async function systemPrefersLight(): Promise<boolean> {
  for (const p of PROBES) {
    const r = await run(p.cmd, p.args, { timeoutMs: 3000 });
    const light = p.light(r.code === 0, r.out);
    if (light !== undefined) return light;
  }
  return false;
}

/** Same as systemPrefersLight, answered at once (used at startup, before the window shows). */
export function systemPrefersLightNow(): boolean {
  for (const p of PROBES) {
    let ok = true;
    let out = '';
    try {
      out = execFileSync(p.cmd, p.args, { windowsHide: true, encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      ok = false;
    }
    const light = p.light(ok, out);
    if (light !== undefined) return light;
  }
  return false;
}

/** Calls back with the system's mode now and whenever it changes (checked every 5 s). Returns stop. */
export function watchSystemTheme(onChange: (light: boolean) => void): () => void {
  let last: boolean | undefined;
  let stopped = false;
  const check = async () => {
    const light = await systemPrefersLight();
    if (light !== last && !stopped) {
      last = light;
      onChange(light);
    }
  };
  void check();
  const timer = setInterval(check, 5000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
