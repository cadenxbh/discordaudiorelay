import { autostartOn, canAutostart, repairAutostart, setAutostart } from '../../system';
import { log } from '../../shared';
import { errorText, type AppContext } from '../context';

/** The "launch on startup" option. The system holds the setting, so it is read again each time Preferences opens. */
export class Autostart {
  constructor(private readonly ctx: AppContext) {
    const { ui } = ctx;
    ui.onPreferences = () => void this.show();
    ui.onAutostartChanged = async (on) => {
      try {
        await setAutostart(on);
      } catch (e) {
        log('app', 'launch on startup not changed:', errorText(e));
        ui.status.setText(`Launch on startup was not changed: ${errorText(e)}`);
      }
      void this.show();
    };
  }

  start(): void {
    void repairAutostart().then(() => this.show());
  }

  private async show(): Promise<void> {
    this.ctx.ui.showAutostart(canAutostart ? await autostartOn() : undefined);
  }
}
