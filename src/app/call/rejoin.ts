import type { VoiceTarget } from '../../discord';
import { log } from '../../shared';
import type { Accounts } from './accounts';
import type { Channels } from './channels';
import type { AppContext } from '../context';
import type { StreamerMode } from '../settings/streamerMode';

const WINDOW_MS = 10 * 60 * 1000;

/**
 * Rejoining after a restart. Like Discord after a reload: the call you were in is remembered
 * (refreshed every 30 s while in it), and joined again on the next start if that is within
 * WINDOW_MS. Leaving it yourself, or being disconnected, forgets it.
 */
export class Rejoin {
  private tried = false;
  /** Channel being rejoined, until it is live (or fails). */
  private rejoining?: string;
  private timer?: NodeJS.Timeout;
  private quitting = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly accounts: Accounts,
    private readonly channels: Channels,
    private readonly streamer: StreamerMode,
  ) {
    ctx.relay.on('phase', (phase) => this.onPhase(phase));
    ctx.ui.onRejoinChanged = (on) => ctx.save({ rejoinAfterRestart: on });
  }

  /** The app is quitting: the call stays remembered, for the next start (if that is soon). */
  quit(): void {
    this.quitting = true;
    this.remember();
  }

  forget(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    if (this.ctx.cfg.lastCall) this.ctx.save({ lastCall: undefined });
  }

  /**
   * After signing in, once: offers the remembered call in a yellow banner with a Rejoin button, or
   * (with automatic rejoin on) joins it with a Cancel button. The channel list needs a moment to fill.
   */
  offer(): void {
    const { cfg, ui, relay, directory } = this.ctx;
    if (this.tried) return;
    this.tried = true;
    const last = cfg.lastCall;
    if (!last || last.accountId !== this.accounts.current?.id) return;
    if (Date.now() - last.at > WINDOW_MS || !cfg.device) return this.forget();
    let tries = 0;
    const attempt = () => {
      const target = directory.findTarget(last.channelId);
      if (!target) {
        if (++tries < 10) return void setTimeout(attempt, 500);
        log('relay', 'last call not found after restart');
        return this.forget();
      }
      if (relay.active) return;
      if (cfg.rejoinAfterRestart) return this.join(target);
      ui.banners.setNotice(`You were in ${this.streamer.call(target)} before the app restarted.`, { button: ['Rejoin', () => this.join(target)] });
    };
    setTimeout(attempt, 300);
  }

  private join(target: VoiceTarget): void {
    const { ui, relay } = this.ctx;
    if (relay.active) return ui.banners.setNotice(); // you already joined something yourself
    log('relay', `rejoining ${target.name} after restart`);
    const name = this.rejoining = this.streamer.call(target);
    ui.banners.setNotice(`Rejoining ${name}...`, { button: ['Cancel', () => {
      this.rejoining = undefined;
      this.forget();
      relay.stop();
      ui.banners.setNotice();
    }] });
    this.channels.join(target);
  }

  private remember(): void {
    const live = this.ctx.relay.active;
    const account = this.accounts.current;
    if (!live || !account) return;
    this.ctx.save({ lastCall: { accountId: account.id, channelId: live.id, at: Date.now() } });
  }

  private onPhase(phase: string): void {
    if (this.quitting) return; // keeps the call remembered
    const { banners } = this.ctx.ui;
    const name = this.rejoining;
    if (name && phase === 'streaming') banners.setNotice(`Rejoined ${name}.`, { hideAfterMs: 4000 });
    if (name && phase === 'error') banners.setNotice(`Could not rejoin ${name}.`, { hideAfterMs: 8000 });
    if (phase === 'streaming' && !name) banners.setNotice(); // joined something else: the offer is moot
    if (phase === 'streaming' || phase === 'error') this.rejoining = undefined;
    if (phase === 'streaming') {
      this.remember();
      clearInterval(this.timer);
      this.timer = setInterval(() => this.remember(), 30_000);
    } else if (phase === 'idle') {
      this.forget();
    }
  }
}
