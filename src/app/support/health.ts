import { UsageMonitor } from '../../system';
import type { AppContext } from '../context';

/** The health panel's and status bar's numbers: the relay's own, how late the app runs, CPU and GPU use. */
export class Health {
  private readonly usage = new UsageMonitor();
  /**
   * App lag: how late a 20 ms timer on the main thread fires (worst per second), which is how long the
   * window was busy drawing. Windows rounds timers up (20 ms to 31), so late is counted from the
   * shortest wait of that second. Nothing sent waits for this thread.
   */
  private lagWorst = 0;
  private lagLeast = Infinity;
  private lagLast = performance.now();
  /** The newest numbers (for the problem report). */
  last?: object;

  constructor({ ui, relay }: AppContext) {
    setInterval(() => {
      const now = performance.now();
      const wait = now - this.lagLast;
      // (After a late one the next can come early: not what a wait takes.)
      if (wait >= 20) this.lagLeast = Math.min(this.lagLeast, wait, 32);
      this.lagWorst = Math.max(this.lagWorst, wait);
      this.lagLast = now;
    }, 20);
    relay.on('health', (h) => {
      this.last = h;
      h.appLagMs = Math.max(0, Math.round(this.lagWorst - Math.min(32, this.lagLeast)));
      this.lagWorst = 0;
      this.lagLeast = Infinity;
      ui.stream.setHealth(h);
      const ping = h.udpPing ?? h.wsPing;
      ui.status.setStats([`${h.sendKbps} kbps`, `${h.packetsPerSec} pkt/s`, ping !== undefined ? `${Math.round(ping)} ms` : '', h.e2ee ?? '']
        .filter(Boolean).join('  |  '));
    });
    this.usage.on('usage', (cpu: number, gpu?: number) => ui.status.setUsage(cpu, gpu));
  }

  start(): void {
    this.usage.start();
  }

  stop(): void {
    this.usage.stop();
  }
}
