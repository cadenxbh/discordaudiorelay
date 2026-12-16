import { avatarUrl } from '../discord';
import { log } from '../shared';
import type { AppContext } from './context';

/** A call, as far as naming it goes. */
type NamedCall = { name: string; guildId: string | null };

/**
 * Streamer mode: names and pictures that give away who and where you are are replaced before they
 * reach the window. Logs and what Discord gets are not touched. Everything that shows a name asks
 * here, and shows it again when the mode changes.
 */
export class StreamerMode {
  private readonly listeners: (() => void)[] = [];

  constructor(private readonly ctx: AppContext) {
    ctx.ui.onStreamerModeChanged = (s) => {
      ctx.save({ streamerMode: s });
      const hidden = (['account', 'people', 'places', 'code'] as const).filter((k) => s[k]).join(', ');
      log('ui', `streamer mode ${s.enabled ? `on, hides ${hidden || 'nothing'}` : 'off'}`);
      this.apply();
    };
  }

  /** Runs when what is hidden changes. */
  onChange(run: () => void): void {
    this.listeners.push(run);
  }

  /** Shows the saved settings, and has every part show its names again. */
  apply(): void {
    this.ctx.ui.showStreamerMode(this.ctx.cfg.streamerMode);
    for (const run of this.listeners) run();
  }

  hides(what: 'account' | 'people' | 'places'): boolean {
    const s = this.ctx.cfg.streamerMode;
    return s.enabled && s[what];
  }

  /** This account's (or a saved one's) name; `n` tells accounts in a list apart. */
  account(name: string, n?: number): string {
    return this.hides('account') ? `Account${n === undefined ? '' : ` ${n + 1}`}` : name;
  }

  /** Someone's name; `n` tells people in a list apart. */
  person(name: string, n?: number): string {
    return this.hides('people') ? (n === undefined ? 'Someone' : `Person ${n + 1}`) : name;
  }

  /** A call's name: a server's channel, or a DM or group (often named after the people in it). */
  call(call: NamedCall): string {
    if (call.guildId) return this.hides('places') ? 'Voice channel' : call.name;
    return this.hides('places') || this.hides('people') ? 'Private call' : call.name;
  }

  /** A message that may name the call it is about. */
  about(message: string, call: NamedCall | undefined): string {
    return call?.name ? message.replaceAll(call.name, () => this.call(call)) : message;
  }

  /** Someone's picture: Discord's plain one while hidden. */
  avatar(url: string, what: 'account' | 'people' = 'people'): string {
    return this.hides(what) ? avatarUrl({ id: '0' }) : url;
  }
}
