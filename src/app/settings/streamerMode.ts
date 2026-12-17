import { avatarUrl } from '../../discord';
import { log } from '../../shared';
import { findRecorder } from '../../system';
import type { AppContext } from '../context';

/** A call, as far as naming it goes. */
type NamedCall = { name: string; guildId: string | null; kind?: string };

/** How often to look whether OBS was started or closed. */
const LOOK_MS = 8000;

/**
 * Streamer mode: names and pictures that give away who and where you are are replaced before they
 * reach the window. Logs and what Discord gets are not touched. Everything that shows a name asks
 * here, and shows it again when the mode changes.
 */
export class StreamerMode {
  private readonly listeners: (() => void)[] = [];
  /** The streaming program that is running, as far as it is looked for. */
  private program?: string;
  /** Switched off by hand while that runs: it stays off until the program is started again. */
  private declined = false;
  private timer?: NodeJS.Timeout;
  private looking = false;

  constructor(private readonly ctx: AppContext) {
    ctx.ui.onStreamerModeChanged = (s) => {
      const { auto } = this;
      const { enabled } = ctx.cfg.streamerMode;
      this.declined = !s.enabled && !!this.program;
      // Only what was picked by hand is kept: on because of a program, it is off again after it.
      ctx.save({ streamerMode: { ...s, enabled: s.enabled && (enabled || !auto) } });
      const hidden = (['account', 'people', 'places', 'code'] as const).filter((k) => s[k]).join(', ');
      log('ui', `streamer mode ${this.on ? `on, hides ${hidden || 'nothing'}` : 'off'}`);
      this.apply();
    };
  }

  /** Runs when what is hidden changes. */
  onChange(run: () => void): void {
    this.listeners.push(run);
  }

  /** Shows the saved settings, and has every part show its names again. */
  apply(): void {
    const { cfg, ui } = this.ctx;
    ui.showStreamerMode({ ...cfg.streamerMode, enabled: this.on });
    ui.banners.setStreamer(this.on, this.auto ? this.program : undefined, () => ui.change.streamerMode({ enabled: false }));
    for (const run of this.listeners) run();
    this.watch();
  }

  /** On by itself, because of a program. */
  private get auto(): boolean {
    return !!this.program && !this.declined;
  }

  private get on(): boolean {
    return this.ctx.cfg.streamerMode.enabled || this.auto;
  }

  /** Looks for streaming programs now and then, or not at all, as set. */
  private watch(): void {
    if (!this.ctx.cfg.streamerMode.detect) {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (this.program) this.found(undefined);
    } else if (!this.timer && !this.looking) {
      void this.look();
    }
  }

  private async look(): Promise<void> {
    this.looking = true;
    const program = await findRecorder().catch(() => this.program); // (it could not tell: nothing changes)
    this.looking = false;
    if (!this.ctx.cfg.streamerMode.detect) return;
    this.timer = setTimeout(() => void this.look(), LOOK_MS);
    if (program !== this.program) this.found(program);
  }

  private found(program: string | undefined): void {
    const was = this.on;
    this.program = program;
    if (!program) this.declined = false;
    log('ui', program ? `${program} is running` : 'no streaming program is running or looked for');
    if (this.on !== was || program) this.apply();
    else this.ctx.ui.banners.setStreamer(this.on);
  }

  hides(what: 'account' | 'people' | 'places'): boolean {
    return this.on && this.ctx.cfg.streamerMode[what];
  }

  /** This account's (or a saved one's) name; `n` tells accounts in a list apart. */
  account(name: string, n?: number): string {
    return this.hides('account') ? this.initial(name) ?? `Account${n === undefined ? '' : ` ${n + 1}`}` : name;
  }

  /** Someone's name; `n` tells people in a list apart. */
  person(name: string, n?: number): string {
    return this.hides('people') ? this.initial(name) ?? (n === undefined ? 'Someone' : `Person ${n + 1}`) : name;
  }

  /** "C..." for a hidden name, if set so (and if it has a letter to show). */
  initial(name: string): string | undefined {
    if (this.ctx.cfg.streamerMode.names !== 'initial') return undefined;
    // (A whole character: an emoji or an accented letter can be made of several code points.)
    const [first] = new Intl.Segmenter().segment(name.trim());
    return first && `${first.segment.toUpperCase()}...`;
  }

  /** A call's name: a server's channel, or a DM or group (often named after the people in it). */
  call(call: NamedCall): string {
    if (call.guildId) return this.hides('places') ? 'Voice channel' : call.name;
    if (!this.hides('places') && !this.hides('people')) return call.name;
    return (call.kind === 'dm' && this.initial(call.name)) || 'Private call'; // (a DM is named after the person)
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
