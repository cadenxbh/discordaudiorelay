import type { FollowPerson } from '../../ui';
import { fetchImage, type VoiceTarget } from '../../discord';
import { log } from '../../shared';
import type { Accounts } from './accounts';
import type { Channels } from './channels';
import type { AppContext } from '../context';
import type { StreamerMode } from '../settings/streamerMode';

/** Moving between servers shows as a leave and then a join: a leave counts once it has lasted this long. */
const LEFT_MS = 1500;
/** After signing in, the list of who is in which call takes a moment to fill: nobody has "left" before. */
const SETTLE_MS = 6000;
/** A join Discord has not answered by then was refused (it does not say so, or why). */
const JOIN_MS = 10_000;
const USER_ID = /^\d{15,21}$/;

/**
 * Follow: joins the voice channel someone is in, moves when they move and leaves when they leave.
 * It acts only when they change channel, so leaving (or going elsewhere) yourself holds until they
 * move again. When their channel can't be joined (full, or not allowed in) it says so in a banner,
 * and leaves the old one or stays there, as set. It can keep out of AFK channels.
 */
export class Follow {
  /** The call they were in when last acted on ('' for none, undefined: not looked yet). */
  private last?: string;
  /** The call it went into after them: the one to leave when they have left. */
  private followed?: string;
  /** The call it goes back to as theirs did not let it in: the banner stays. */
  private backIn?: string;
  private leftTimer?: NodeJS.Timeout;
  private joinTimer?: NodeJS.Timeout;
  private readySince = 0;
  /** Counts decisions: an older one still waiting for an answer gives up. */
  private turn = 0;
  /** The banner's message, made again when streamer mode changes. */
  private problem?: () => string;
  /** Looked up once already, to show them. */
  private asked = '';

  /** About to move from one call to another. keepVideo: the screenshare and the camera stay as they are. */
  onMove: (to: VoiceTarget, keepVideo: boolean) => void = () => {};

  constructor(
    private readonly ctx: AppContext,
    private readonly accounts: Accounts,
    private readonly channels: Channels,
    private readonly streamer: StreamerMode,
  ) {
    const { ui, directory, gateway, relay } = ctx;
    ui.follow.onEnabled = (enabled) => this.set({ enabled });
    ui.follow.onOptions = (options) => this.set(options);
    ui.follow.onPick = (id) => this.pick(id);
    ui.follow.people = () => this.people();
    ui.follow.lookUp = (id) => this.lookUp(id);
    ui.follow.onNeedImage = (url) => void fetchImage(url).then((data) => data && ui.follow.setImage(url, data));
    ui.browser.onFollow = (id) => this.pick(id);
    directory.on('changed', () => {
      this.look();
      this.show(); // their name, picture or call may be new
    });
    gateway.on('ready', () => {
      this.readySince = Date.now();
      // Someone who left meanwhile is noticed once the lists are in.
      setTimeout(() => this.look(), SETTLE_MS + 100);
    });
    relay.on('phase', (phase) => {
      if (phase !== 'streaming') return;
      clearTimeout(this.joinTimer);
      const back = this.backIn === relay.active?.id;
      this.backIn = undefined;
      if (!back) this.say(); // in a call again: the banner is out of date
    });
    streamer.onChange(() => {
      this.show();
      if (this.problem) this.say(this.problem);
    });
  }

  show(): void {
    const { cfg: { follow }, directory, ui } = this.ctx;
    const id = follow.userId;
    ui.follow.show({ enabled: follow.enabled, leave: follow.leave, skipAfk: follow.skipAfk, leaveStuck: follow.leaveStuck, showServer: follow.showServer, keepVideo: follow.keepVideo, person: id ? { ...this.person(id), name: this.name() } : undefined });
    // Someone picked by ID, from an earlier run: fetch their picture (and their name, if it changed).
    if (id && this.readySince && !directory.knows(id) && this.asked !== id) {
      this.asked = id;
      void directory.lookUp(id).then((found) => found && this.show(), () => {});
    }
  }

  /** Another account takes over, which sees other calls: start over. */
  reset(): void {
    this.readySince = 0;
    this.forgetPlace();
    this.say();
  }

  // ---------- who ----------

  private set(change: Partial<AppContext['cfg']['follow']>): void {
    const { cfg: { follow }, directory } = this.ctx;
    const who = (f: typeof follow) => (f.enabled ? f.userId : '');
    const now = { ...follow, ...change };
    this.ctx.save({ follow: now });
    const options = [!now.leave && 'stays when they leave', !now.skipAfk && 'into AFK channels too', !now.leaveStuck && 'stays when it can\'t join', !now.keepVideo && 'video ends when moving'];
    log('follow', now.enabled ? [`on, user ${now.userId}`, ...options.filter(Boolean)].join(', ') : 'off');
    if (who(now) !== who(follow)) {
      this.forgetPlace();
      this.say();
    }
    const at = directory.whereIs(now.userId);
    if (now.skipAfk !== follow.skipAfk && at && directory.isAfk(at)) this.last = undefined; // decide again
    this.show();
    this.look();
  }

  private pick(id: string): void {
    const { ui, directory } = this.ctx;
    if (!USER_ID.test(id)) {
      this.show();
      return ui.banners.setInfo('That is not a Discord user ID: those are numbers of 17 to 20 digits.');
    }
    if (id === this.accounts.current?.id) {
      this.show();
      return ui.banners.setInfo('That is the account this app is signed in with. Pick another one to follow.');
    }
    ui.banners.setInfo();
    this.forgetPlace(); // picked again: go to them, also after leaving by hand
    this.set({ enabled: true, userId: id, name: directory.knows(id) ? directory.displayName(id) : '' });
    ui.status.setText(`Following ${this.name()}${directory.whereIs(id) ? '' : ': joins when they are in a call'}`);
  }

  private name(): string {
    const { userId, name } = this.ctx.cfg.follow;
    const { directory } = this.ctx;
    return this.streamer.person((directory.knows(userId) ? directory.displayName(userId) : name) || `user ${userId}`);
  }

  /**
   * Who can be picked from a list: people in a call now (those in this account's call first, then
   * friends), and then the other friends.
   */
  private people(): FollowPerson[] {
    const { directory, relay, gateway } = this.ctx;
    const here = relay.active?.id;
    const calls = new Map(directory.peopleInCalls().map((p) => [p.id, p]));
    const rank = (id: string) => (calls.get(id)?.call.id === here && here ? 0 : calls.has(id) ? (directory.isFriend(id) ? 1 : 2) : 3);
    return [...new Set([...calls.keys(), ...directory.friends()])]
      .filter((id) => id !== gateway.userId)
      .map((id) => ({ id, rank: rank(id), name: calls.get(id)?.name ?? directory.displayName(id) }))
      .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
      .map((p, i) => this.person(p.id, p.name, i));
  }

  /** Someone as the window may show them (`n` tells them apart in a list while names are hidden). */
  private person(id: string, name = this.ctx.directory.displayName(id), n?: number): FollowPerson {
    const { directory } = this.ctx;
    const call = directory.whereIs(id);
    return {
      id, name: this.streamer.person(name, n), idText: this.streamer.hides('people') ? '' : id,
      avatarUrl: this.streamer.avatar(directory.avatar(id)), friend: directory.isFriend(id),
      where: call && this.streamer.call(call),
    };
  }

  /** Finds someone by their user ID, or says why not. */
  private async lookUp(id: string): Promise<FollowPerson | string> {
    const { directory } = this.ctx;
    if (!USER_ID.test(id)) return 'A user ID is a number of 17 to 20 digits.';
    if (id === this.accounts.current?.id) return 'That is the account this app is signed in with.';
    try {
      return (await directory.lookUp(id)) ? this.person(id) : 'Discord has no user with this ID.';
    } catch (e) {
      return `Could not look them up: ${(e as Error).message}`;
    }
  }

  // ---------- where ----------

  private forgetPlace(): void {
    this.turn++;
    this.last = undefined;
    this.followed = undefined;
    clearTimeout(this.leftTimer);
    clearTimeout(this.joinTimer);
    this.leftTimer = undefined;
  }

  /** Looks where they are now, and acts if that changed. */
  private look(): void {
    const { cfg, directory } = this.ctx;
    if (!cfg.follow.enabled || !cfg.follow.userId || !this.readySince) return;
    const target = directory.whereIs(cfg.follow.userId);
    if (target) {
      clearTimeout(this.leftTimer);
      this.leftTimer = undefined;
      if (target.id === this.last) return;
      this.last = target.id;
      void this.goTo(target);
      return;
    }
    if (!this.last || this.leftTimer || Date.now() - this.readySince < SETTLE_MS) return;
    this.leftTimer = setTimeout(() => this.left(), LEFT_MS);
  }

  private left(): void {
    const { cfg, directory, relay, ui } = this.ctx;
    this.leftTimer = undefined;
    if (directory.whereIs(cfg.follow.userId)) return this.look();
    const from = this.followed;
    this.turn++;
    this.last = '';
    this.followed = undefined;
    this.say();
    // Only out of the call they were in: not out of one you went to yourself.
    if (!cfg.follow.leave || relay.active?.id !== from) return;
    log('follow', 'they left the call: leaving too');
    relay.stop();
    ui.status.setText(`${this.name()} left the call`);
  }

  private async goTo(target: VoiceTarget): Promise<void> {
    const { ui, relay, directory } = this.ctx;
    const turn = ++this.turn;
    clearTimeout(this.joinTimer);
    if (relay.active?.id === target.id) { // together already
      this.followed = target.id;
      return this.say();
    }
    if (this.ctx.cfg.follow.skipAfk && directory.isAfk(target)) {
      log('follow', `not into the AFK channel "${target.name}"`);
      this.say();
      return ui.status.setText(`${this.name()} is in an AFK channel: not followed there`);
    }
    const can = await directory.canJoin(target);
    if (turn !== this.turn) return; // they moved on, or following was turned off
    if (can === 'full') {
      const limit = directory.limits(target).userLimit;
      return this.stuck(target, (where) => `${where} is full (limit ${limit})`);
    }
    if (can === 'noAccess') return this.stuck(target, (where) => `this account may not join and speak in ${where}`);
    log('follow', `following into "${target.name}" (${target.id})`);
    this.say();
    const from = relay.active;
    this.join(target);
    if (relay.active?.id !== target.id) return; // no input picked yet (the window says so)
    const followed = this.followed;
    this.followed = target.id;
    this.showServer(target);
    ui.status.setText(`Following ${this.name()}`);
    this.joinTimer = setTimeout(() => {
      // Someone may have taken the last place meanwhile: Discord just does not answer then.
      if (relay.active?.id !== target.id || directory.amIn(target)) return;
      this.followed = followed;
      this.stuck(target, (where) => `Discord did not let this account into ${where} (it may be full)`, from);
    }, JOIN_MS);
  }

  /**
   * Their channel can't be joined: a banner says why, and it leaves the call or stays, as set.
   * `back`: the call it was in before it tried, when it has left that already.
   */
  private stuck(target: VoiceTarget, why: (where: string) => string, back?: VoiceTarget): void {
    const { relay, cfg } = this.ctx;
    log('follow', `could not follow: ${why(`"${target.name}"`)}`);
    const stay = cfg.follow.leaveStuck ? undefined : relay.active?.id === target.id ? back : relay.active;
    if (!stay) {
      if (relay.active) relay.stop();
    } else if (relay.active?.id !== stay.id) {
      this.backIn = stay.id;
      this.join(stay);
      this.showServer(stay);
    }
    this.say(() => `Could not follow ${this.name()}: ${why(this.streamer.call(target))}. `
      + (stay ? `Still in ${this.streamer.call(stay)}.` : 'Not in a call.'));
  }

  private join(target: VoiceTarget): void {
    const { relay, cfg } = this.ctx;
    if (relay.active && cfg.device) this.onMove(target, cfg.follow.keepVideo);
    this.channels.join(target);
  }

  /** The channel list goes where the relay goes, if set. */
  private showServer(target: VoiceTarget): void {
    if (this.ctx.cfg.follow.showServer) this.channels.showServer(target);
  }

  /** The banner; no message hides it. */
  private say(message?: () => string): void {
    this.problem = message;
    this.ctx.ui.banners.setFollow(message?.(), ['Try again', () => {
      this.forgetPlace();
      this.say();
      this.look();
    }]);
  }
}
