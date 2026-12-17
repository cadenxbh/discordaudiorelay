import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { AppWindow } from '../ui';
import { loadConfig, saveConfig, type Config } from '../settings';
import { Directory, Gateway } from '../discord';
import { Sounds } from '../audio';
import { APP_DIR, dataDir } from '../shared';
import { RelayHost } from '../relay';
import { Studio } from '../visuals';

/** The app's pictures, icons and sounds (dist/app -> project root). */
export const ASSETS = join(APP_DIR, 'assets');

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What every part of the app works with: the settings, the window, and the services. One of each. */
export class AppContext {
  readonly cfg = loadConfig();
  readonly sounds = new Sounds(join(ASSETS, 'sounds'), join(dataDir, 'sounds'));
  /** The Light Show, the cameras and the video encoders run on their own thread: see Studio. */
  readonly studio = new Studio();
  readonly ui = new AppWindow(this.studio);
  readonly gateway = new Gateway();
  readonly directory = new Directory(this.gateway);
  /** The audio relay runs on its own thread (capture, encoder, voice and screenshare connections): see RelayHost. */
  readonly relay: RelayHost;

  constructor(getToken: () => string) {
    this.relay = new RelayHost(this.gateway, this.directory, getToken);
    for (const [output, as] of [['camera', 'camera'], ['golive', 'share']] as const) {
      const { port1, port2 } = new MessageChannel();
      this.studio.sendFramesTo(output, port1);
      this.relay.takeFramesFrom(as, port2);
    }
  }

  /** Changes settings and writes them to disk. */
  save(change: Partial<Config> = {}): void {
    Object.assign(this.cfg, change);
    saveConfig(this.cfg);
  }
}
