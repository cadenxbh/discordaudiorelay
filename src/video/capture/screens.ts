import { parseAvfoundation } from '../../audio';
import { FFMPEG, findSource, IS_LINUX, IS_MAC, log, run, windowId } from '../../shared';

/** A screen, or a window of another program. */
export interface Shown {
  /** See shared/source.ts. */
  id: string;
  /** For the menu. */
  name: string;
  /** What Windows calls a screen at the moment. */
  handle?: string;
  /** In pixels (0 where the system does not say). */
  width: number;
  height: number;
  x: number;
  y: number;
  /** Nothing of it is on the screen now. */
  minimized?: boolean;
}

export interface Shareable {
  screens: Shown[];
  windows: Shown[];
  /** Why there is no choice of windows (or screens either), if there is none. */
  problem?: string;
}

/** What was found last (looking takes a second or two): see knowScreens. */
let known: Shareable = { screens: [], windows: [] };

/** Another thread has looked. */
export function knowScreens(list: Shareable): void {
  known = list;
}

/** A screen or window as last found, if it was there then. */
export function knownScreen(id: string): Shown | undefined {
  return findScreen(id, known);
}

export function findScreen(id: string, { screens, windows }: Shareable): Shown | undefined {
  const all = [...screens, ...windows];
  const found = findSource(id, all.map((x) => x.id));
  return all.find((x) => x.id === found);
}

/** The screens, and the windows that are open now (of every program, this one included). */
export async function listScreens(): Promise<Shareable> {
  try {
    return await (IS_LINUX ? onLinux() : IS_MAC ? onMac() : onWindows());
  } catch (e) {
    log('video', `screens and windows could not be listed: ${(e as Error).message}`);
    return { screens: [], windows: [], problem: 'They could not be listed' };
  }
}

// ---------- Windows ----------

/**
 * Node can't ask Windows itself, so a short PowerShell script does: one line per screen
 * (handle, device, x, y, w, h, main) and window (handle, program, w, h, minimized, title), with tabs between.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type @"
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text;
public static class Shareable {
  [StructLayout(LayoutKind.Sequential)] struct R { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct MI { public int size; public R m, w; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dev; }
  delegate bool OnMonitor(IntPtr m, IntPtr dc, IntPtr r, IntPtr p);
  delegate bool OnWindow(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, OnMonitor f, IntPtr p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr m, ref MI i);
  [DllImport("user32.dll")] static extern bool EnumWindows(OnWindow f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out R r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  public static string List() {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { } // real pixels
    var o = new StringBuilder();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (m, dc, r, p) => {
      var i = new MI(); i.size = Marshal.SizeOf(typeof(MI));
      if (GetMonitorInfo(m, ref i)) o.Append("S\\t" + m.ToInt64() + "\\t" + i.dev + "\\t" + i.m.l + "\\t" + i.m.t + "\\t" + (i.m.r - i.m.l) + "\\t" + (i.m.b - i.m.t) + "\\t" + (i.flags & 1) + "\\n");
      return true;
    }, IntPtr.Zero);
    EnumWindows((h, p) => {
      int ex = GetWindowLong(h, -20), cloaked = 0; R c;
      if (!IsWindowVisible(h) || h == GetShellWindow() || (ex & 0x80) != 0) return true; // tool windows
      if (GetWindow(h, 4) != IntPtr.Zero && (ex & 0x40000) == 0) return true; // dialogs of another window
      DwmGetWindowAttribute(h, 14, out cloaked, 4); // hidden by Windows: suspended apps, other desktops
      if (cloaked != 0) return true;
      var t = new StringBuilder(512); if (GetWindowText(h, t, 512) == 0) return true;
      bool min = IsIconic(h); GetClientRect(h, out c);
      if (!min && (c.r < 64 || c.b < 64)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid); string name = "";
      try { using (var q = Process.GetProcessById((int)pid)) name = q.ProcessName; } catch (Exception) { }
      o.Append("W\\t" + h.ToInt64() + "\\t" + name + "\\t" + c.r + "\\t" + c.b + "\\t" + (min ? 1 : 0) + "\\t" + t.ToString().Replace('\\t', ' ').Replace('\\n', ' ').Replace('\\r', ' ') + "\\n");
      return true;
    }, IntPtr.Zero);
    return o.ToString();
  }
}
"@
[Console]::Out.Write([Shareable]::List())
`;

async function onWindows(): Promise<Shareable> {
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], { timeoutMs: 20_000 });
  if (r.code !== 0) throw new Error(`powershell exit ${r.code}`);
  const screens: Shown[] = [];
  const windows: Shown[] = [];
  for (const line of r.out.split(/\r?\n/)) {
    const [kind, handle, name, ...rest] = line.split('\t');
    if (kind === 'S') {
      const [x, y, width, height, main] = rest.map(Number);
      const id = `screen:${name}`;
      screens.push({ id, handle, name: screenName(screens.length + 1, width, height, !!main), x, y, width, height });
    } else if (kind === 'W') {
      const [width, height, min] = rest.slice(0, 3).map(Number);
      windows.push({ id: windowId(handle, name, rest[3]), name: rest[3], x: 0, y: 0, width, height, minimized: !!min });
    }
  }
  return { screens, windows };
}

const screenName = (n: number, width: number, height: number, main: boolean) => `Screen ${n} (${width} x ${height}${main ? ', main' : ''})`;

// ---------- Linux (X11) ----------

async function onLinux(): Promise<Shareable> {
  // Under Wayland, programs only see a black screen (or other X11 programs at best).
  if (process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY) return { screens: [], windows: [], problem: 'Not available under Wayland (it needs an X11 session)' };
  if (!process.env.DISPLAY) return { screens: [], windows: [], problem: 'Not available without an X11 session' };
  const [screens, list] = await Promise.all([run('xrandr', ['--query']), run('xprop', ['-root', '_NET_CLIENT_LIST'])]);
  const out: Shareable = { screens: parseXrandr(screens.out), windows: [] };
  if (screens.code !== 0 || list.code !== 0) out.problem = 'Needs xrandr, xprop and xwininfo (packages x11-xserver-utils and x11-utils)';
  const ids = (list.out.match(/0x[0-9a-f]+/gi) ?? []).slice(0, 60);
  out.windows = (await Promise.all(ids.map(async (id) => {
    const [props, info] = await Promise.all([run('xprop', ['-id', id, '-notype', '_NET_WM_NAME', 'WM_NAME', 'WM_CLASS']), run('xwininfo', ['-id', id])]);
    return parseXWindow(id, props.out, info.out);
  }))).filter((w) => w !== undefined);
  return out;
}

/** "HDMI-1 connected primary 1920x1080+0+0 (normal …": the screens in use. */
export function parseXrandr(text: string): Shown[] {
  return [...text.matchAll(/^(\S+) connected (primary )?(\d+)x(\d+)\+(\d+)\+(\d+)/gm)].map((m, i) => ({
    id: `screen:${m[1]}`, name: screenName(i + 1, +m[3], +m[4], !!m[2]), width: +m[3], height: +m[4], x: +m[5], y: +m[6],
  }));
}

/** One window, from what xprop and xwininfo say. */
export function parseXWindow(id: string, props: string, info: string): Shown | undefined {
  const text = (key: string) => new RegExp(`^${key} = "(.*)"$`, 'm').exec(props)?.[1].replace(/\\(["\\])/g, '$1');
  const title = text('_NET_WM_NAME') || text('WM_NAME');
  const width = +(/Width: (\d+)/.exec(info)?.[1] ?? 0);
  const height = +(/Height: (\d+)/.exec(info)?.[1] ?? 0);
  if (!title || width < 64 || height < 64) return undefined;
  const program = /"([^"]*)"$/.exec(text('WM_CLASS') ? /^WM_CLASS = (.*)$/m.exec(props)![1] : '')?.[1] ?? '';
  return { id: windowId(id, program, title), name: title, x: 0, y: 0, width, height, minimized: !/Map State: IsViewable/.test(info) };
}

// ---------- macOS ----------

async function onMac(): Promise<Shareable> {
  const { err } = await run(FFMPEG, ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''], { timeoutMs: 15000 });
  const names = parseAvfoundation(err).video.filter((n) => /^Capture screen \d+$/.test(n));
  return {
    screens: names.map((n, i) => ({ id: `screen:${n}`, name: `Screen ${i + 1}`, x: 0, y: 0, width: 0, height: 0 })),
    windows: [], problem: 'Not available on macOS (pick a screen)',
  };
}
