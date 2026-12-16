import { join } from 'node:path';
import { AppWindow } from '../ui';
import { loadConfig, saveConfig, type Config } from '../settings';
import { Directory, Gateway } from '../discord';
import { Sounds } from '../audio';
import { dataDir } from '../shared';
import { RelayHost } from '../relay';

/** The app's pictures, icons and sounds (dist/app -> project root). */
export const ASSETS = join(__dirname, '..', '..', 'assets');

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What every part of the app works with: the settings, the window, and the services. One of each. */
export class AppContext {
  readonly cfg = loadConfig();
  readonly sounds = new Sounds(join(ASSETS, 'sounds'), join(dataDir, 'sounds'));
  readonly ui = new AppWindow();
  readonly gateway = new Gateway();
  readonly directory = new Directory(this.gateway);
  /** The audio relay runs on its own thread (capture, encoder, voice connection): see RelayHost. */
  readonly relay: RelayHost;

  constructor(getToken: () => string) {
    this.relay = new RelayHost(this.gateway, this.directory, getToken);
  }

  /** Changes settings and writes them to disk. */
  save(change: Partial<Config> = {}): void {
    Object.assign(this.cfg, change);
    saveConfig(this.cfg);
  }
}
