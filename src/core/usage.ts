import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { log } from './log';
import { IS_WIN } from './platform';
import { watchUsageUnix } from './usageUnix';

/**
 * CPU and GPU use of this app: this process and everything it started (ffmpeg, helpers), as
 * percentages of the whole machine, the way Task Manager counts them. Every 2 s a PowerShell loop
 * sums processor time per process and reads the per-process "GPU Engine" counters (the busiest
 * engine counts, as in Task Manager). It exits by itself if this process is gone. (Other systems: usageUnix.ts.)
 */
const HELPER = (root: number) => String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$root = ${root}
$cores = [Environment]::ProcessorCount
$cat = New-Object Diagnostics.PerformanceCounterCategory 'GPU Engine'
$prevCpu = @{}
$prevAt = [DateTime]::UtcNow
$pids = @($root)
$counters = @{}
$listedAt = [DateTime]::MinValue
while ($true) {
  if (-not (Get-Process -Id $root)) { break }
  $now = [DateTime]::UtcNow
  if (($now - $listedAt).TotalSeconds -ge 10) {
    # Descendants of the app (they come and go: encoders restart, streams start).
    $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
    $set = @{ $root = $true }
    do {
      $grew = $false
      foreach ($p in $all) {
        if ($set.ContainsKey([int]$p.ParentProcessId) -and -not $set.ContainsKey([int]$p.ProcessId)) { $set[[int]$p.ProcessId] = $true; $grew = $true }
      }
    } while ($grew)
    $pids = @($set.Keys)
    $want = @{}
    foreach ($n in $cat.GetInstanceNames()) {
      if ($n -match '^pid_(\d+)_' -and $set.ContainsKey([int]$Matches[1])) { $want[$n] = $true }
    }
    foreach ($n in @($counters.Keys)) { if (-not $want.ContainsKey($n)) { $counters[$n].Dispose(); $counters.Remove($n) } }
    foreach ($n in $want.Keys) {
      if (-not $counters.ContainsKey($n)) {
        $c = New-Object Diagnostics.PerformanceCounter 'GPU Engine', 'Utilization Percentage', $n, $true
        $null = $c.NextValue()
        $counters[$n] = $c
      }
    }
    $listedAt = $now
  }
  $cpu = 0.0
  $next = @{}
  foreach ($id in $pids) {
    $p = Get-Process -Id $id
    if ($p) {
      $t = $p.TotalProcessorTime.TotalMilliseconds
      if ($prevCpu.ContainsKey($id)) { $cpu += $t - $prevCpu[$id] }
      $next[$id] = $t
    }
  }
  $prevCpu = $next
  $ms = ($now - $prevAt).TotalMilliseconds
  $prevAt = $now
  $engines = @{}
  foreach ($n in @($counters.Keys)) {
    try { $v = $counters[$n].NextValue() } catch { $counters.Remove($n); continue }
    $type = ($n -split 'engtype_')[1]
    $engines[$type] = $engines[$type] + $v
  }
  $gpu = 0.0
  foreach ($v in $engines.Values) { if ($v -gt $gpu) { $gpu = $v } }
  # Invariant culture: always a decimal point, whatever the Windows region settings.
  if ($ms -gt 0) { [Console]::Out.WriteLine([string]::Format([Globalization.CultureInfo]::InvariantCulture, 'U {0:0.0} {1:0.0}', ($cpu / $ms / $cores * 100), [math]::Min(100, $gpu))) }
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 2000
}
`;

/** Events: 'usage' (cpuPercent, gpuPercent or undefined where the system doesn't tell). */
export class UsageMonitor extends EventEmitter {
  private proc?: ChildProcess;
  private stopUnix?: () => void;

  start(): void {
    if (this.proc || this.stopUnix) return;
    if (!IS_WIN) {
      this.stopUnix = watchUsageUnix((cpu, gpu) => this.emit('usage', cpu, gpu));
      return;
    }
    const encoded = Buffer.from(HELPER(process.pid), 'utf16le').toString('base64');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    this.proc = p;
    let buf = '';
    p.stdout!.setEncoding('utf8');
    p.stdout!.on('data', (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = /^U ([\d.]+) ([\d.]+)/.exec(buf.slice(0, i).trim());
        buf = buf.slice(i + 1);
        if (m) this.emit('usage', Number(m[1]), Number(m[2]));
      }
    });
    p.on('error', (e) => log('usage', `helper failed: ${e.message}`));
    p.on('exit', (code) => {
      if (this.proc === p) this.proc = undefined;
      if (code) log('usage', `helper exited (${code})`);
    });
  }

  stop(): void {
    this.stopUnix?.();
    this.stopUnix = undefined;
    const p = this.proc;
    this.proc = undefined;
    p?.kill();
  }
}
