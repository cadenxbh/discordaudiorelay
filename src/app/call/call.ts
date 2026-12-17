import { log } from '../../shared';
import type { Accounts } from './accounts';
import type { Channels } from './channels';
import type { AppContext } from '../context';
import { Rejoin } from './rejoin';
import type { StreamerMode } from '../settings/streamerMode';

type Phase = Parameters<AppContext['ui']['status']['setVoice']>[0];

/** The call and the connection to Discord, as the window shows them: state, mute, join and leave sounds. */
export class Call {
  readonly rejoin: Rejoin;
  private inCall = false;
  private leaveTimer?: NodeJS.Timeout;
  private lastShown?: [Phase, string];

  constructor(private readonly ctx: AppContext, accounts: Accounts, channels: Channels, private readonly streamer: StreamerMode) {
    const { ui, relay, gateway, sounds, directory } = ctx;
    this.rejoin = new Rejoin(ctx, accounts, channels, streamer);
    relay.on('phase', (phase, message) => {
      log('relay', `${phase}: ${message}`);
      this.playSound(phase);
      this.show(phase, message);
    });
    ui.browser.voice.onDisconnect = () => {
      this.rejoin.forget(); // left on purpose: do not rejoin after a restart
      relay.stop();
    };

    const toggleMute = (muted: boolean) => relay.setMuted(muted);
    ui.onMuteToggled = toggleMute;
    ui.browser.voice.onMuteToggled = toggleMute;
    relay.on('muted', (muted: boolean) => {
      sounds.play(muted ? 'mute' : 'unmute');
      ui.setMuted(muted);
      ui.status.setText(muted ? 'Muted' : relay.active ? `Connected to ${streamer.call(relay.active)}` : 'Unmuted');
    });
    relay.on('serverMute', (muted: boolean, deafened: boolean) => {
      ui.banners.setServerMuted(muted, deafened);
      ui.browser.voice.setServerMuted(muted, deafened);
    });

    gateway.on('status', (text: string) => {
      ui.browser.account.setLive(text);
      ui.status.setText(text);
    });
    gateway.on('resumed', () => ui.browser.account.setLive(''));
    gateway.on('ready', (d: any) => {
      this.rejoin.offer();
      ui.browser.account.setLive('');
      ui.status.setText(`Signed in as ${streamer.account(d.user.username)}`);
      this.accountShown = '';
      this.showAccount();
    });
    // Right after signing in the account is not in the directory yet, and its name or picture can change.
    directory.on('changed', () => this.showAccount());
    streamer.onChange(() => {
      if (!directory.me()) return;
      this.showAccount();
      // The status bar may name the account or the call.
      if (relay.active && this.lastShown) this.show(...this.lastShown);
      else ui.status.setText('Signed in');
    });
  }

  /**
   * Join / leave sounds. Moving channels reports idle then connecting at once, so the leave
   * sound waits a tick and is dropped when a new join follows; a move plays only the join sound.
   */
  private playSound(phase: Phase): void {
    const { sounds } = this.ctx;
    if (phase === 'streaming' && !this.inCall) {
      this.inCall = true;
      sounds.play('join');
    } else if (phase === 'connecting') {
      clearTimeout(this.leaveTimer);
    } else if (phase === 'idle') {
      if (this.inCall) this.leaveTimer = setTimeout(() => sounds.play('leave'), 0);
      this.inCall = false;
    }
  }

  /** The name and picture last shown. */
  private accountShown = '';

  private showAccount(): void {
    const { ui, directory } = this.ctx;
    const me = directory.me();
    if (!me) return;
    const [name, avatar] = [this.streamer.account(me.name), this.streamer.avatar(me.avatarUrl, 'account')];
    const key = `${name}\n${avatar}`;
    if (key === this.accountShown) return;
    this.accountShown = key;
    ui.browser.account.setAccount(name, avatar);
  }

  private show(phase: Phase, text: string): void {
    const { ui, relay } = this.ctx;
    this.lastShown = [phase, text];
    const message = this.streamer.about(text, relay.active);
    ui.stream.setPhase(phase, message);
    ui.status.setText(message);
    if (phase === 'idle') ui.status.setStats('');
    const call = relay.active;
    ui.browser.voice.setVoice(phase !== 'idle' && call ? { phase, message, channel: this.streamer.call(call), id: call.id } : null);
    ui.stream.setTarget(phase !== 'idle' && call ? this.streamer.call(call) : null);
    if (phase === 'idle') ui.stream.setHealth(undefined);
    ui.status.setVoice(phase);
  }
}
