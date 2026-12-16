import { UsageMonitor } from '../system';
import type { AppContext } from './context';

/** The health panel's and status bar's numbers: the relay's own, how late the app runs, CPU and GPU use. */
export class Health {
  private readonly usage = new UsageMonitor();
  /**
   * App lag: how late a 20 ms timer on the main thread fires (worst per second). The screenshare's
   * packets go out from this thread, so when it runs late they bunch up.
   */
  private lagWorst = 0;
  private lagLast = performance.now();
  /** The newest numbers (for the problem report). */
  last?: object;

  constructor({ ui, relay }: AppContext) {
    setInterval(() => {
      const now = performance.now();
      this.lagWorst = Math.max(this.lagWorst, now - this.lagLast - 20);
      this.lagLast = now;
    }, 20);
    relay.on('health', (h) => {
      this.last = h;
      h.appLagMs = Math.max(0, Math.round(this.lagWorst));
      this.lagWorst = 0;
      ui.stream.setHealth(h);
      const ping = h.udpPing ?? h.wsPing;
      ui.setStats([`${h.sendKbps} kbps`, `${h.packetsPerSec} pkt/s`, ping !== undefined ? `${Math.round(ping)} ms` : '', h.e2ee ?? '']
        .filter(Boolean).join('  |  '));
    });
    this.usage.on('usage', (cpu: number, gpu?: number) => ui.setUsage(cpu, gpu));
  }

  start(): void {
    this.usage.start();
  }

  stop(): void {
    this.usage.stop();
  }
}
