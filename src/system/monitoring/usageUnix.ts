import { readdir, readFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { IS_MAC, run } from '../../shared';

/** CPU time used so far per process, ms, and each process's parent. */
interface Snapshot {
  parent: Map<number, number>;
  cpuMs: Map<number, number>;
}

/** "1:02.50", "01:02:03" or "2-01:02:03" (ps) as ms. */
export function psTime(t: string): number {
  const [days, rest] = t.includes('-') ? t.split('-') : ['0', t];
  return (rest.split(':').reduce((n, p) => n * 60 + Number(p), 0) + Number(days) * 86400) * 1000;
}

/** Process tree and CPU times from ps (macOS). */
async function viaPs(): Promise<Snapshot> {
  const snap: Snapshot = { parent: new Map(), cpuMs: new Map() };
  for (const line of (await run('ps', ['-axo', 'pid=,ppid=,time='])).out.split('\n')) {
    const [pid, ppid, time] = line.trim().split(/\s+/);
    if (!time) continue;
    snap.parent.set(+pid, +ppid);
    snap.cpuMs.set(+pid, psTime(time));
  }
  return snap;
}

/** The same from /proc (Linux). Clock ticks are 100 a second on every Linux that Node runs on. */
async function viaProc(pids: Iterable<number>): Promise<Snapshot> {
  const snap: Snapshot = { parent: new Map(), cpuMs: new Map() };
  for (const pid of pids) {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    if (!stat) continue;
    // The name (field 2, in brackets) may hold anything; count fields after it.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    snap.parent.set(pid, +f[1]);
    snap.cpuMs.set(pid, (+f[11] + +f[12]) * 10);
  }
  return snap;
}

/**
 * Busy time per GPU engine, ns, from the kernel's per-client counters (Intel, AMD and other open
 * drivers; NVIDIA's has none). A context open in several descriptors is counted once.
 */
async function gpuEngines(pids: Iterable<number>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const seen = new Set<string>();
  for (const pid of pids) {
    for (const fd of await readdir(`/proc/${pid}/fdinfo`).catch(() => [] as string[])) {
      const text = await readFile(`/proc/${pid}/fdinfo/${fd}`, 'utf8').catch(() => '');
      const client = /^drm-client-id:\s*(\d+)/m.exec(text)?.[1];
      if (!client) continue;
      const dev = /^drm-pdev:\s*(\S+)/m.exec(text)?.[1] ?? '';
      if (seen.has(`${dev}/${client}`)) continue;
      seen.add(`${dev}/${client}`);
      for (const m of text.matchAll(/^drm-engine-(\S+):\s*(\d+) ns/gm)) {
        const key = `${dev}/${client}/${m[1]}`;
        out.set(key, Number(m[2]));
      }
    }
  }
  return out;
}

const EVERY_MS = 2000;
const LIST_EVERY = 5; // looks for new child processes every 5th time

/**
 * CPU (and on Linux, where the driver tells, GPU) use of this process and everything it started,
 * as a share of the whole machine. Calls back every 2 s; gpu is undefined when unknown.
 * Returns stop.
 */
export function watchUsageUnix(onUsage: (cpu: number, gpu: number | undefined) => void): () => void {
  const cores = Math.max(1, cpus().length);
  let stopped = false;
  let round = 0;
  let pids = new Set<number>([process.pid]);
  let prevCpu = new Map<number, number>();
  let prevGpu = new Map<string, number>();
  let prevAt = 0;
  let timer: NodeJS.Timeout | undefined;

  const sample = async () => {
    const list = round++ % LIST_EVERY === 0;
    const all = IS_MAC ? await viaPs()
      : await viaProc(list ? (await readdir('/proc')).filter((n) => /^\d+$/.test(n)).map(Number) : pids);
    if (list) {
      const mine = new Set([process.pid]);
      for (let grew = true; grew;) {
        grew = false;
        for (const [pid, parent] of all.parent) {
          if (mine.has(parent) && !mine.has(pid)) grew = !!mine.add(pid);
        }
      }
      pids = mine;
    }
    const gpuNow = IS_MAC ? new Map<string, number>() : await gpuEngines(pids);
    const now = performance.now();
    const cpuNow = new Map([...pids].filter((p) => all.cpuMs.has(p)).map((p) => [p, all.cpuMs.get(p)!]));
    if (prevAt && !stopped) {
      const ms = now - prevAt;
      let cpu = 0;
      for (const [pid, t] of cpuNow) if (prevCpu.has(pid)) cpu += t - prevCpu.get(pid)!;
      // The busiest engine counts, as on Windows.
      const engines = new Map<string, number>();
      for (const [key, t] of gpuNow) {
        const engine = key.slice(key.lastIndexOf('/') + 1);
        if (prevGpu.has(key)) engines.set(engine, (engines.get(engine) ?? 0) + t - prevGpu.get(key)!);
      }
      onUsage(Math.max(0, (cpu / ms / cores) * 100), gpuNow.size ? Math.min(100, Math.max(0, ...engines.values()) / 1e6 / ms * 100) : undefined);
    }
    prevCpu = cpuNow;
    prevGpu = gpuNow;
    prevAt = now;
  };
  const loop = async () => {
    await sample().catch(() => {});
    if (!stopped) timer = setTimeout(loop, EVERY_MS);
  };
  void loop();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
