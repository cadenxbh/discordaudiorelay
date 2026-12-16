import { findUpdate, openPage, VERSION, type Update } from '../system';
import { log } from '../shared';
import { errorText, type AppContext } from './context';

/** Looks for a newer version now and then, and offers it in a banner. */
export class Updates {
  private update?: Update;

  constructor(private readonly ctx: AppContext) {
    const { ui } = ctx;
    ui.banners.onDownloadUpdate = () => {
      if (this.update) openPage(this.update.url).catch((e) => ui.setStatus(`Could not open the download: ${errorText(e)}`));
    };
    ui.banners.onDismissUpdate = () => {
      ui.banners.setUpdate();
      if (this.update) ctx.save({ dismissedUpdate: this.update.version });
    };
    ui.onCheckUpdates = () => void this.check(true);
    ui.onAutoUpdateCheckChanged = (on) => {
      ctx.save({ checkUpdates: on });
      if (on) void this.check();
      else ui.banners.setUpdate();
    };
  }

  start(): void {
    this.ctx.ui.showAutoUpdateCheck(this.ctx.cfg.checkUpdates);
    setTimeout(() => void this.check(), 5000); // not while the app is busy starting
    setInterval(() => void this.check(), 6 * 3600_000);
  }

  /** `asked`: from the menu, so the answer is always shown, also for a version dismissed before. */
  private async check(asked = false): Promise<void> {
    const { cfg, ui } = this.ctx;
    if (!asked && !cfg.checkUpdates) return;
    try {
      const update = this.update = await findUpdate();
      log('app', update ? `version ${update.version} is available (this is ${VERSION})` : `version ${VERSION} is the newest`);
      const show = update && (asked || update.version !== cfg.dismissedUpdate);
      ui.banners.setUpdate(show ? `Version ${update.version} is available. You have ${VERSION}.` : undefined);
      if (asked && !update) ui.setStatus(`You have the newest version (${VERSION})`);
    } catch (e) {
      log('app', 'update check failed:', errorText(e));
      if (asked) ui.setStatus(`Could not check for updates: ${errorText(e)}`);
    }
  }
}
