import { execFile } from 'node:child_process';
import { log } from './log';
import { IS_WIN } from './platform';

/**
 * Gives a window its own taskbar identity (app ID, icon and relaunch command). Without it Windows
 * groups the window under qode.exe and shows qode's icon on the taskbar, whatever the window
 * icon is. Windows only (does nothing elsewhere). Node cannot call the shell API itself, so a short PowerShell script sets the window's
 * property store (this works from another process). Best effort: on failure the icon stays generic.
 */
export function setTaskbarIdentity(hwnd: number | bigint, // NodeGui's winId() returns a bigint at runtime
   appId: string, iconPath: string, displayName: string, relaunch: string): void {
  if (!IS_WIN) return;
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const script = `
Add-Type @"
using System; using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential, Pack = 4)] public struct PK { public Guid fmtid; public uint pid; }
[StructLayout(LayoutKind.Explicit)] public struct PV { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }
[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPS { void GetCount(out uint c); void GetAt(uint i, out PK k); void GetValue(ref PK k, out PV v); void SetValue(ref PK k, ref PV v); void Commit(); }
public static class TB {
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPS ps);
  static void Set(IPS ps, uint pid, string val) {
    var k = new PK { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = pid };
    var v = new PV { vt = 31, p = Marshal.StringToCoTaskMemUni(val) }; // VT_LPWSTR
    ps.SetValue(ref k, ref v);
    Marshal.FreeCoTaskMem(v.p);
  }
  // PKEY_AppUserModel_*: 5 ID, 2 RelaunchCommand, 3 RelaunchIconResource, 4 RelaunchDisplayNameResource
  public static int Apply(long h, string id, string icon, string cmd, string name) {
    var iid = new Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"); IPS ps;
    int hr = SHGetPropertyStoreForWindow(new IntPtr(h), ref iid, out ps); if (hr != 0) return hr;
    Set(ps, 5, id); Set(ps, 2, cmd); Set(ps, 3, icon); Set(ps, 4, name); ps.Commit();
    return 0;
  }
}
"@
[TB]::Apply(${hwnd}, ${q(appId)}, ${q(iconPath + ',0')}, ${q(relaunch)}, ${q(displayName)})
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true }, (err, out) => {
    const hr = out.trim();
    if (err || hr !== '0') log('app', `taskbar identity not set: ${err ? `powershell exit ${err.code}` : `hr=${hr}`}`);
    else log('app', 'taskbar identity set');
  });
}
