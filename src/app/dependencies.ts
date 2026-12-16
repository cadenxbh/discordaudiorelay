import { checkDependencies, DEPENDENCIES_PAGE, openPage, type Dependency } from '../system';
import { log, PACKAGED } from '../shared';
import { errorText, type AppContext } from './context';

/** While a required one is missing, how often to look again, so installing it is all it takes. */
const RECHECK_MS = 10_000;

function describe(missing: Dependency[]): string {
  const [d] = missing;
  if (missing.length > 1) return `${missing.map((m) => m.name).join(' and ')} are required, but not installed.`;
  return d.detail ? `${d.name} can't be used. ${d.detail}` : `${d.name} is required, but not installed. To install it: ${d.install}`;
}

/** Checks that the programs the app needs are installed, and tells the user about the ones that are not. */
export class Dependencies {
  private timer?: NodeJS.Timeout;
  /** What the banner says; '' while nothing required is missing. */
  private message = '';
  private checking?: Promise<void>;

  /** What was missing when the app started is there now. */
  onInstalled: () => void = () => {};

  constructor(private readonly ctx: AppContext) {
    const { ui } = ctx;
    ui.onDependencies = () => {
      ui.showDependencies();
      void this.check();
    };
    ui.onCheckDependencies = () => void this.check();
    ui.onReadDependencies = () => {
      openPage(DEPENDENCIES_PAGE).catch((e) => ui.setStatus(`Could not open the page: ${errorText(e)}`));
    };
  }

  start(): void {
    void this.check();
  }

  /** One check at a time: asking again during one gets its answer. */
  private check(): Promise<void> {
    return this.checking ??= this.run().finally(() => { this.checking = undefined; });
  }

  private async run(): Promise<void> {
    const { ui } = this.ctx;
    clearTimeout(this.timer);
    ui.setCheckingDependencies(true);
    const list = [...await checkDependencies(), ...this.lightShow()];
    ui.setDependencies(list);
    ui.setCheckingDependencies(false);

    const missing = list.filter((d) => d.required && !d.found);
    const message = missing.length ? describe(missing) : '';
    const installed = !message && (!!this.message || list.some((d) => d.late));
    if (message !== this.message) {
      log('app', message || 'everything required is installed now');
      this.message = message;
      ui.banners.setMissing(message);
    }
    if (installed) this.onInstalled();
    if (message) this.timer = setTimeout(() => void this.check(), RECHECK_MS);
  }

  /** Run from source, the Light Show's renderer has to be compiled first. A download has it built in. */
  private lightShow(): Dependency[] {
    if (PACKAGED) return [];
    return [{
      name: 'Light Show renderer', required: false, use: 'The Light Show, and streaming it. Compiling it needs a C++ compiler and Python.',
      found: this.ctx.ui.background.available, install: 'npm run build:native',
    }];
  }
}
