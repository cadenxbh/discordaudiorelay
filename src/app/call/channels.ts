import { fetchImage, type ChannelGroup, type RailEntry, type Server, type VoiceTarget } from '../../discord';
import type { AppContext } from '../context';
import type { StreamerMode } from '../settings/streamerMode';

/** The server rail and channel list: what is shown, what is picked, and joining a channel. */
export class Channels {
  private server: string;
  private byId = new Map<string, VoiceTarget>();
  private selected?: VoiceTarget;
  private renderSeq = 0;

  constructor(private readonly ctx: AppContext, private readonly streamer: StreamerMode) {
    const { ui, directory, relay } = ctx;
    this.server = ctx.cfg.serverId ?? '@me';
    const render = () => {
      this.renderServers();
      void this.renderChannels();
    };
    directory.on('changed', render);
    streamer.onChange(() => directory.me() && render());
    // The UI asks for avatars and icons by URL; the discord package downloads them once and hands the bytes back.
    ui.browser.images.onNeed = (url) => {
      void fetchImage(url).then((data) => data && ui.browser.setImage(url, data));
    };
    ui.browser.servers.onSelected = (id) => {
      this.server = id;
      ctx.save({ serverId: id });
      void this.renderChannels();
    };
    ui.browser.onChannelSelected = (id) => {
      if (id) this.selected = this.byId.get(id);
    };
    // One click joins a channel, or moves there when already in another one.
    ui.browser.onChannelActivated = (id) => {
      const target = this.byId.get(id);
      if (!target) return;
      this.selected = target;
      if (relay.active?.id === id) return; // already here (or joining)
      this.join(target);
    };
  }

  /** Names of the channels listed (the problem report takes them out). */
  get names(): string[] {
    return [...this.byId.values()].map((c) => c.name);
  }

  join(target: VoiceTarget): void {
    const { cfg, ui, relay } = this.ctx;
    this.selected = target;
    if (!cfg.device) return ui.stream.setPhase('error', 'Choose an input device first.');
    relay.start(target);
  }

  /** Goes to the server (or the DMs) a call is in. */
  showServer({ guildId }: VoiceTarget): void {
    const id = guildId ?? '@me';
    if (id === this.server) return;
    this.server = id;
    this.ctx.save({ serverId: id });
    this.renderServers();
    void this.renderChannels();
  }

  clearSelection(): void {
    this.selected = undefined;
  }

  private renderServers(): void {
    const { ui, directory } = this.ctx;
    if (!directory.servers().some((s) => s.id === this.server)) this.server = '@me';
    ui.browser.servers.setServers(this.maskRail(directory.rail()), this.server);
  }

  private async renderChannels(): Promise<void> {
    const { ui, directory } = this.ctx;
    const seq = ++this.renderSeq;
    const server = directory.servers().find((s) => s.id === this.server);
    const groups = await directory.channels(this.server);
    if (seq !== this.renderSeq) return; // a newer render started meanwhile
    this.byId = new Map(groups.flatMap((g) => g.channels.map((c) => [c.id, c] as const)));
    const title = this.server !== '@me' && this.streamer.hides('places') ? 'Server' : server?.name ?? '';
    ui.browser.setChannels(title, groups.map((g, i) => this.maskGroup(g, i)), this.selected?.id);
  }

  // ---------- streamer mode: the same lists, without the names and pictures it hides ----------

  private maskRail(rail: RailEntry[]): RailEntry[] {
    if (!this.streamer.hides('places')) return rail;
    let n = 0;
    const server = (s: Server): Server => (s.id === '@me' ? s : { id: s.id, name: `Server ${++n}` });
    return rail.map((e) => ('servers' in e ? { id: e.id, name: 'Folder', color: e.color, servers: e.servers.map(server) } : server(e)));
  }

  private maskGroup(g: ChannelGroup, i: number): ChannelGroup {
    const { streamer } = this;
    const places = streamer.hides('places');
    if (!places && !streamer.hides('people')) return g;
    const named = (c: VoiceTarget, j: number): Partial<VoiceTarget> => {
      if (c.guildId) return places ? { name: `Channel ${j + 1}` } : {};
      // A DM is named after the person, and shows their picture.
      return { name: (c.kind === 'dm' && streamer.initial(c.name)) || `${c.kind === 'dm' ? 'Direct message' : 'Group'} ${j + 1}`, iconUrl: undefined };
    };
    return {
      name: places && g.name && this.server !== '@me' ? `Category ${i + 1}` : g.name,
      channels: g.channels.map((c, j) => ({
        ...c, ...named(c, j),
        members: c.members.map((m, k) => ({ ...m, name: streamer.person(m.name, k), avatarUrl: streamer.avatar(m.avatarUrl) })),
      })),
    };
  }
}
