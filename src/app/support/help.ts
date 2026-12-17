import { QApplication, QClipboardMode } from '@nodegui/nodegui';
import { issueUrl, openPage, problemReport } from '../../system';
import { listAccounts } from '../../settings';
import { log } from '../../shared';
import type { Camera } from '../video/camera';
import type { Channels } from '../call/channels';
import { errorText, type AppContext } from '../context';
import type { Health } from './health';
import type { Screenshare } from '../video/screenshare';

/** The Help menu: problem reports and feature suggestions. */
export class Help {
  constructor(
    private readonly ctx: AppContext,
    private readonly channels: Channels,
    private readonly health: Health,
    private readonly screenshare: Screenshare,
    private readonly camera: Camera,
  ) {
    const { ui } = ctx;
    ui.onCopyReport = () => void this.copyReport();
    ui.onOpenIssue = (kind) => {
      openPage(issueUrl(kind)).catch((e) => ui.status.setText(`Could not open the page: ${errorText(e)}`));
    };
  }

  /** Copies a problem report. Nothing is sent: the user reads it and posts it themselves. */
  private async copyReport(): Promise<void> {
    const { cfg, ui, relay, directory } = this.ctx;
    try {
      const call = relay.active;
      const text = await problemReport({
        cfg, health: this.health.last,
        gpu: ui.background.renderer || ui.background.problem || 'light show not started',
        state: `${call ? 'in a call' : 'not in a call'}, ${this.screenshare.summary}, ${this.camera.summary}`,
        names: [...listAccounts().map((a) => a.name), ...directory.servers().filter((s) => s.id !== '@me').map((s) => s.name),
          ...this.channels.names, ...(call ? [call.name] : [])],
      });
      QApplication.clipboard()!.setText(text, QClipboardMode.Clipboard);
      log('app', `problem report copied (${text.length} chars)`);
      ui.banners.setInfo('Problem report copied. Login details, ids and the names the app knows were taken out, but read it through before you post it.',
        ['Report on GitHub', () => ui.onOpenIssue('problem')]);
    } catch (e) {
      log('app', 'problem report failed:', errorText(e));
      ui.banners.setInfo(`The problem report could not be made: ${errorText(e)}`);
    }
  }
}
