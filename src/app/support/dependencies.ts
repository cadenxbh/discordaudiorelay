import { log } from '../../shared';
import type { Dependency } from '../../system';
import type { AppContext } from '../context';
import type { Setup } from './setup';

function describe(missing: Dependency[]): string {
  const [d] = missing;
  if (missing.length > 1) return `${missing.map((m) => m.name).join(' and ')} are required, but not installed.`;
  return d.detail ? `${d.name} can't be used. ${d.detail}` : `${d.name} is required, but not installed. To install it: ${d.install}`;
}

/** Says so at the top of the window while something required is not installed (Setup looks for it). */
export class Dependencies {
  /** What the banner says; '' while nothing required is missing. */
  private message = '';

  /** What was missing when the app started is there now. */
  onInstalled: () => void = () => {};

  constructor(private readonly ctx: AppContext, private readonly setup: Setup) {
    ctx.ui.guide = setup.window;
    setup.onChecked = (list) => this.show(list);
  }

  start(): void {
    void this.setup.check();
  }

  private show(list: Dependency[]): void {
    const missing = list.filter((d) => d.required && !d.found);
    const message = missing.length ? describe(missing) : '';
    const installed = !message && (!!this.message || list.some((d) => d.late));
    if (message !== this.message) {
      log('app', message || 'everything required is installed now');
      this.message = message;
      this.ctx.ui.banners.setMissing(message);
    }
    if (installed) this.onInstalled();
  }
}
