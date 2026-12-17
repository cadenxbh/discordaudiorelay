import { canInstall, findUpdate, finishUpdate, openPage, prepareUpdate, releaseNotes, RELEASES_PAGE, VERSION, type Update } from '../../system';
import { log } from '../../shared';
import { errorText, type AppContext } from '../context';
import { ownTaskbarButton } from './setup';

/** Looks for a newer version now and then, and offers it in a banner. A packaged copy can put it in its own place. */
export class Updates {
  private update?: Update;
  /** It is being downloaded and put in place. */
  private installing = false;
  /** The banner was dismissed meanwhile: how far it is shows in the status bar only. */
  private quiet = false;

  constructor(private readonly ctx: AppContext) {
    const { ui } = ctx;
    ui.banners.onDismissUpdate = () => {
      if (this.installing) this.quiet = true;
      else if (this.update) ctx.save({ dismissedUpdate: this.update.version });
    };
    ui.onCheckUpdates = () => void this.check(true);
    ui.onShowNotes = () => void (this.update ? this.showNotes(VERSION, this.update) : this.showNotes());
    ui.onAutoUpdateCheckChanged = (on) => {
      ctx.save({ checkUpdates: on });
      if (on) void this.check();
      else if (!this.installing) ui.banners.setUpdate();
    };
  }

  start(): void {
    const { ui, cfg } = this.ctx;
    ui.showAutoUpdateCheck(cfg.checkUpdates);
    const done = finishUpdate();
    if (done?.problem) ui.banners.setInfo(`The update could not be put in place: ${done.problem}. This is still version ${done.version}.`);
    else if (done) {
      ui.banners.setInfo(`Updated to version ${done.version}.`, ["What's new", () => void this.showNotes(done.from)]);
      void this.showNotes(done.from, undefined, false);
    }
    setTimeout(() => void this.check(), 5000); // not while the app is busy starting
    setInterval(() => void this.check(), 6 * 3600_000);
  }

  /** `asked`: from the menu, so the answer is always shown, also for a version dismissed before. */
  private async check(asked = false): Promise<void> {
    const { cfg, ui } = this.ctx;
    if (this.installing || (!asked && !cfg.checkUpdates)) return;
    try {
      const update = await findUpdate();
      if (this.installing) return;
      this.update = update;
      log('app', update ? `version ${update.version} is available (this is ${VERSION})` : `version ${VERSION} is the newest`);
      if (update && (asked || update.version !== cfg.dismissedUpdate)) this.offer(update, asked);
      else ui.banners.setUpdate();
      if (asked && !update) ui.status.setText(`You have the newest version (${VERSION})`);
    } catch (e) {
      log('app', 'update check failed:', errorText(e));
      if (asked) ui.status.setText(`Could not check for updates: ${errorText(e)}`);
    }
  }

  private offer(update: Update, asked: boolean): void {
    this.ctx.ui.banners.setUpdate(`Version ${update.version} is available. You have ${VERSION}.`, this.step(update),
      { asked, more: ["What's new", () => void this.showNotes(VERSION, update)] });
  }

  /** The button that gets this version. */
  private step(update: Update): [string, () => void] {
    return canInstall(update) ? ['Update', () => void this.install(update)] : ['Download', () => this.download(update)];
  }

  /**
   * Opens what changed after a version (or in the last ones), up to the one there is to update to or
   * else this one, as written on GitHub. If that can't be reached, its page opens instead, unless
   * nobody asked for it.
   */
  private async showNotes(from?: string, update?: Update, asked = true): Promise<void> {
    const { ui } = this.ctx;
    const open = (url: string) => void openPage(url).catch((e) => ui.status.setText(`Could not open the page: ${errorText(e)}`));
    try {
      const notes = await releaseNotes(from, update?.version);
      if (!notes) throw new Error('there are none');
      ui.openNotes(notes, open, update && !this.installing ? this.step(update) : undefined);
      ownTaskbarButton(ui.notes!.widget);
    } catch (e) {
      log('app', 'the release notes could not be loaded:', errorText(e));
      if (asked) open(RELEASES_PAGE);
    }
  }

  private download(update: Update): void {
    openPage(update.url).catch((e) => this.ctx.ui.status.setText(`Could not open the download: ${errorText(e)}`));
  }

  /** Downloads it and restarts into it. Until it is complete, nothing about this copy changes. */
  private async install(update: Update): Promise<void> {
    if (this.installing) return;
    this.installing = true;
    this.quiet = false;
    const { ui } = this.ctx;
    const say = (text: string) => {
      if (this.quiet) ui.status.setText(text);
      else ui.banners.setUpdate(text);
    };
    log('app', `updating to version ${update.version}`);
    try {
      let shown = -1;
      const putInPlace = await prepareUpdate(update, (percent) => {
        if (percent === shown) return;
        shown = percent;
        say(percent < 100 ? `Downloading version ${update.version}: ${percent}%. The app restarts when it is done.`
          : `Unpacking version ${update.version}. The app restarts when it is done.`);
      });
      await putInPlace();
      ui.onQuit();
    } catch (e) {
      this.installing = false;
      log('app', 'update failed:', errorText(e));
      ui.banners.setUpdate(`Version ${update.version} could not be installed: ${errorText(e)}.`, ['Download', () => this.download(update)], { asked: true });
    }
  }
}
