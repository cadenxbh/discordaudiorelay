import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { QApplication } from '@nodegui/nodegui';
import { TAP } from '../../audio';
import { findBrowser } from '../../discord';
import { loadConfig, setSetupDone, setupDone } from '../../settings';
import { APP_DIR, IS_LINUX, log, PACKAGED } from '../../shared';
import {
  checkDependencies, DEPENDENCIES_PAGE, GUIDE_PAGE, install, openPage, setTaskbarIdentity, systemPrefersLightNow, together, type Dependency,
  type Surroundings,
} from '../../system';
import { appIcon, GuideWindow, type DependencyItem } from '../../ui';
import { NATIVE_RENDERER, rendererProblem } from '../../visuals';

/** While something required is missing, or is being installed in another window, how often to look again. */
const RECHECK_MS = 10_000;

/** Gives a window the app's own taskbar button and icon instead of qode's. */
export function ownTaskbarButton(window: { winId(): number }): void {
  setTaskbarIdentity(window.winId(), 'DiscordAudioRelay', join(APP_DIR, 'assets', 'app.ico'), 'Discord Audio Relay',
    PACKAGED ? `"${process.execPath}"` : `"${process.execPath}" "${process.argv[1]}"`);
}

/**
 * What the app needs installed, and its guide. It is there before the rest of the app: the first
 * time, its window opens instead of the main one, which follows when it is closed.
 */
export class Setup {
  readonly window = new GuideWindow(join(APP_DIR, 'docs', 'guide'), appIcon());
  /** What is there and what is not was looked up (again). */
  onChecked: (list: Dependency[]) => void = () => {};

  private list: Dependency[] = [];
  private checking?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private installing = false;
  /** By name: what its installer says, that it waits for its turn, and how it ended. */
  private readonly progress = new Map<string, Pick<DependencyItem, 'installing' | 'queued' | 'error'>>();
  /** Being installed in a window of its own. */
  private readonly elsewhere = new Set<string>();

  constructor() {
    const { window } = this;
    const { dependencies, tutorials } = window;
    dependencies.onCheck = () => {
      this.progress.clear();
      this.elsewhere.clear();
      void this.check();
    };
    dependencies.onInstall = (name) => void this.install(this.list.filter((d) => d.name === name));
    dependencies.onInstallAll = () => void this.install(this.list);
    dependencies.onReadMore = () => this.openPage(DEPENDENCIES_PAGE);
    tutorials.onLink = (url) => this.openPage(new URL(url, GUIDE_PAGE).href);
  }

  /** The first time: shows the window, and waits until it is closed. */
  async firstRun(): Promise<void> {
    if (setupDone()) return;
    QApplication.instance().setQuitOnLastWindowClosed(false);
    const { theme } = loadConfig();
    this.window.setTheme(theme === 'system' ? (systemPrefersLightNow() ? 'light' : 'dark') : theme);
    log('setup', 'first run');
    await new Promise<void>((resolve) => {
      this.window.onClosed = (finished) => {
        setSetupDone(finished); // closed early: the app opens, and this comes back the next time
        log('setup', finished ? 'finished' : 'closed before the end');
        resolve();
      };
      this.window.showItems([]);
      this.window.open('dependencies');
      ownTaskbarButton(this.window.widget);
      void this.check();
    });
    this.window.onClosed = () => {};
  }

  /** One check at a time: asking again during one gets its answer. */
  check(): Promise<void> {
    return this.checking ??= this.look().finally(() => { this.checking = undefined; });
  }

  private async look(): Promise<void> {
    clearTimeout(this.timer);
    this.window.dependencies.setChecking(true);
    this.list = await checkDependencies(this.surroundings());
    for (const d of this.list) {
      if (!d.found) continue;
      this.elsewhere.delete(d.name);
      if (!this.installing) this.progress.delete(d.name);
    }
    this.window.dependencies.setChecking(false);
    this.render();
    this.onChecked(this.list);
    // So installing it, here or by hand, is all it takes.
    if (this.elsewhere.size || this.list.some((d) => d.required && !d.found)) this.timer = setTimeout(() => void this.check(), RECHECK_MS);
  }

  private surroundings(): Surroundings {
    const browser = !!findBrowser();
    if (PACKAGED) return { browser };
    const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : []);
    const native = (part: string) => join(APP_DIR, 'src', part, 'native', 'src');
    return {
      browser,
      source: {
        root: APP_DIR, built: [NATIVE_RENDERER, ...(IS_LINUX ? [] : [TAP])],
        sources: [...files(native('visuals')), ...(IS_LINUX ? [] : files(native('audio')))], problem: rendererProblem(),
      },
    };
  }

  /** Installs the ones of these that are missing and that the app can install, one after the other. */
  private async install(wanted: Dependency[]): Promise<void> {
    const todo = wanted.filter((d) => !d.found && d.how);
    if (this.installing || !todo.length) return;
    this.installing = true;
    for (const d of todo) this.progress.set(d.name, { queued: true });
    for (const how of together(todo.map((d) => d.how!))) {
      const now = todo.filter((d) => d.how === how || (how.packages && d.how!.cmd === how.cmd && d.how!.packages?.every((p) => how.packages!.includes(p))));
      const set = (p: Pick<DependencyItem, 'installing' | 'queued' | 'error'>) => {
        for (const d of now) this.progress.set(d.name, p);
        this.render();
      };
      set({ installing: '' });
      let shown = 0;
      const error = await install(how, (text) => {
        if (Date.now() - shown < 200) return; // progress bars come by the dozen
        shown = Date.now();
        set({ installing: text.slice(0, 160) });
      });
      if (how.elsewhere && !error) {
        for (const d of now) this.elsewhere.add(d.name);
        set({ installing: 'Finish it in the window that opened. This list notices by itself.' });
      } else set(error ? { error } : { installing: 'Checking…' });
    }
    this.installing = false;
    await this.checking; // one that began before the installers were done
    await this.check();
    for (const d of todo) {
      if (d.how!.elsewhere || this.progress.get(d.name)?.error) continue;
      if (this.list.find((x) => x.name === d.name)?.found) this.progress.delete(d.name);
      else this.progress.set(d.name, { error: 'The installer finished, but it was not found afterwards. A restart of the computer may be needed.' });
    }
    this.render();
  }

  private render(): void {
    this.window.showItems(this.list.map((d): DependencyItem => ({
      name: d.name, required: d.required, use: d.use, found: d.found, lacks: d.lacks, detail: d.detail, install: d.install,
      canInstall: !!d.how, ...(d.found ? {} : this.progress.get(d.name)),
    })));
  }

  private openPage(url: string): void {
    openPage(url).catch((e) => log('setup', 'the page could not be opened:', (e as Error).message));
  }
}
