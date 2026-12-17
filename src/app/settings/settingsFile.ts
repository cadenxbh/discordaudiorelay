import { readFile, stat, writeFile } from 'node:fs/promises';
import { exportSettings, importSettings } from '../../settings';
import { log } from '../../shared';
import { errorText, type AppContext } from '../context';

/** Far above any real settings file. */
const MAX_BYTES = 5_000_000;

/** File > Export settings and Import settings. Accounts and tokens are never in the file. */
export class SettingsFile {
  /** Settings from a file are in the config now, and need applying. */
  onImported: () => void = () => {};

  constructor(private readonly ctx: AppContext) {
    const { ui } = ctx;
    ui.onExportSettings = (file) => void this.write(file);
    ui.onImportSettings = (file) => void this.read(file);
  }

  private async write(file: string): Promise<void> {
    const { cfg, ui } = this.ctx;
    try {
      await writeFile(file, exportSettings(cfg));
      log('app', 'settings exported');
      ui.banners.setInfo('Settings and presets exported. Accounts and login details are not in the file.');
    } catch (e) {
      log('app', 'settings export failed:', errorText(e));
      ui.banners.setInfo(`The settings could not be exported: ${errorText(e)}`);
    }
  }

  private async read(file: string): Promise<void> {
    const { cfg, ui } = this.ctx;
    try {
      if ((await stat(file)).size > MAX_BYTES) throw new Error('that file is too big to be a settings file.');
      const settings = importSettings(await readFile(file, 'utf8'), cfg);
      // Apps seen here stay listed, next to the ones from the file.
      if (settings.nowPlaying) settings.nowPlaying.seen = { ...cfg.nowPlaying.seen, ...settings.nowPlaying.seen };
      this.ctx.save(settings);
      this.onImported();
      log('app', `settings imported (${Object.keys(settings).length})`);
      ui.banners.setInfo('Settings imported. The ones you had are in settings-before-import.json in the settings folder: import that to go back.');
    } catch (e) {
      log('app', 'settings import failed:', errorText(e));
      ui.banners.setInfo(`The settings were not imported: ${errorText(e)}`);
    }
  }
}
