import { EventEmitter } from 'node:events';
import { api, ApiError } from './client';
import type { Gateway } from './gateway';
import { log } from '../../shared';

/** '@me' is the Direct Messages entry. */
export interface Server {
  id: string;
  name: string;
  iconUrl?: string;
}

/** A server folder from your Discord settings. color is 0xRRGGBB, or undefined for the default. */
export interface ServerFolder {
  id: string;
  name?: string;
  color?: number;
  servers: Server[];
}

/** One entry of the server rail: a server, or a folder of servers. */
export type RailEntry = Server | ServerFolder;

/** Folder layout as stored in Discord settings: ids only, in rail order. */
interface FolderSetting {
  id?: string;
  name?: string;
  color?: number;
  guildIds: string[];
}

/** Someone connected to a voice channel or DM call. */
export interface Participant {
  id: string;
  name: string;
  avatarUrl: string;
  muted: boolean;
  deafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  /** Streaming with Go Live. */
  streaming: boolean;
}

export interface VoiceTarget {
  id: string;
  name: string;
  kind: 'voice' | 'dm' | 'group';
  /** Guild id, or null for DMs and group DMs. */
  guildId: string | null;
  /** DMs: the other person's avatar, or the group's icon. */
  iconUrl?: string;
  /** DMs: someone is in a call right now. */
  callActive?: boolean;
  /** Who is connected right now. */
  members: Participant[];
}

/** A voice channel's limits: its bitrate setting, the most the server's boost level allows, its user limit. */
export interface ChannelLimits {
  bitrateKbps?: number;
  maxBitrateKbps?: number;
  userLimit?: number;
}

/** Highest voice bitrate per server boost level (kbps). */
const BOOST_MAX_KBPS = [96, 128, 256, 384];

export interface ChannelGroup {
  /** Category name, or null for channels without a category. */
  name: string | null;
  channels: VoiceTarget[];
}

const VIEW_CHANNEL = 1n << 10n;
const CONNECT = 1n << 20n;
const SPEAK = 1n << 21n;
const ADMINISTRATOR = 1n << 3n;
/** Lets an account into a channel that is full. */
const MOVE_MEMBERS = 1n << 24n;
const NEEDED = VIEW_CHANNEL | CONNECT | SPEAK;
/** "Video": needed to go live in a server voice channel. */
const STREAM = 1n << 9n;
const CDN = 'https://cdn.discordapp.com';

interface VoiceState {
  channelId: string;
  muted: boolean;
  deafened: boolean;
  /** Muted / deafened by a moderator (or suppressed in a stage), not by themselves. */
  serverMuted: boolean;
  serverDeafened: boolean;
  streaming: boolean;
}

interface Member {
  nick?: string | null;
  avatar?: string | null; // per-server avatar
}

interface Guild {
  id: string;
  name: string;
  icon?: string | null;
  ownerId?: string;
  premiumTier: number;
  /** Where idle people are moved to; nobody can speak there. */
  afkChannelId?: string | null;
  roles: Map<string, bigint>;
  channels: Map<string, any>;
  myRoles?: string[];
  voice: Map<string, VoiceState>; // by user id
  members: Map<string, Member>; // by user id, only those we have seen
  requested: Set<string>; // user ids already asked for via op 8
}

/** Full user avatar URL, or Discord's default avatar for users without one. */
export function avatarUrl(user: any, guildId?: string, member?: Member): string {
  if (member?.avatar && guildId) return `${CDN}/guilds/${guildId}/users/${user.id}/avatars/${member.avatar}.png?size=64`;
  if (user?.avatar) return `${CDN}/avatars/${user.id}/${user.avatar}.png?size=64`;
  const index = user?.discriminator && user.discriminator !== '0'
    ? Number(user.discriminator) % 5
    : Number((BigInt(user?.id ?? '0') >> 22n) % 6n);
  return `${CDN}/embed/avatars/${index}.png`;
}

const voiceState = (d: any): VoiceState => ({
  channelId: d.channel_id,
  muted: !!(d.mute || d.self_mute),
  deafened: !!(d.deaf || d.self_deaf),
  serverMuted: !!(d.mute || d.suppress),
  serverDeafened: !!d.deaf,
  streaming: !!d.self_stream,
});

/**
 * Keeps servers, voice channels, DMs, and who is in which call from gateway events, and works out
 * which voice channels this account may view, connect to and speak in. Emits 'changed' when it changes.
 */
export class Directory extends EventEmitter {
  private guilds = new Map<string, Guild>();
  private folders: FolderSetting[] = [];
  private privateChannels = new Map<string, any>();
  private users = new Map<string, any>();
  private friendIds = new Set<string>();
  private calls = new Map<string, Map<string, VoiceState>>(); // DM channel id -> participants
  private token = '';
  private selfStreaming = false;
  private changeTimer?: NodeJS.Timeout;

  constructor(private readonly gateway: Gateway) {
    super();
    gateway.on('dispatch', (t: string, d: any) => this.onDispatch(t, d));
  }

  setToken(token: string): void {
    this.token = token;
  }

  servers(): Server[] {
    const list: Server[] = [{ id: '@me', name: 'Direct Messages' }];
    for (const g of this.guilds.values()) {
      list.push({ id: g.id, name: g.name, iconUrl: g.icon ? `${CDN}/icons/${g.id}/${g.icon}.png?size=64` : undefined });
    }
    return list;
  }

  /**
   * The server rail in your Discord order: DMs, then servers and folders as arranged in your
   * settings. Servers not in the settings yet (just joined) come first, as Discord shows them.
   * A settings entry without a folder id is a lone server.
   */
  rail(): RailEntry[] {
    const all = new Map(this.servers().filter((s) => s.id !== '@me').map((s) => [s.id, s] as const));
    const placed = new Set<string>();
    const entries: RailEntry[] = [];
    for (const f of this.folders) {
      const servers = f.guildIds.map((id) => all.get(id)).filter((s): s is Server => !!s);
      for (const s of servers) placed.add(s.id);
      if (!servers.length) continue;
      if (f.id) entries.push({ id: `folder:${f.id}`, name: f.name || undefined, color: f.color, servers });
      else entries.push(...servers);
    }
    const unplaced = [...all.values()].filter((s) => !placed.has(s.id));
    return [{ id: '@me', name: 'Direct Messages' }, ...unplaced, ...entries];
  }

  /** Voice channels you can join in a server, grouped by category, or your DMs for '@me'. */
  async channels(serverId: string): Promise<ChannelGroup[]> {
    if (serverId === '@me') return [{ name: 'Direct Messages', channels: this.dms() }];
    const g = this.guilds.get(serverId);
    if (!g) return [];
    if (!g.myRoles) await this.fetchMyRoles(g);
    this.requestMissingMembers(g);

    const categories = [...g.channels.values()].filter((c) => c.type === 4).sort(byPosition);
    const voice = [...g.channels.values()]
      .filter((c) => c.type === 2 && (this.permissions(g, c) & NEEDED) === NEEDED)
      .sort(byPosition);
    const toTarget = (c: any): VoiceTarget => ({
      id: c.id,
      name: c.name,
      kind: 'voice',
      guildId: g.id,
      members: this.participants(g.voice, c.id, g),
    });

    const groups: ChannelGroup[] = [];
    const loose = voice.filter((c) => !c.parent_id || !g.channels.has(c.parent_id));
    if (loose.length) groups.push({ name: null, channels: loose.map(toTarget) });
    for (const cat of categories) {
      const inCat = voice.filter((c) => c.parent_id === cat.id);
      if (inCat.length) groups.push({ name: cat.name, channels: inCat.map(toTarget) });
    }
    return groups;
  }

  /** The voice target with this channel id (server voice channel or DM), with who is in it now. */
  findTarget(channelId: string): VoiceTarget | undefined {
    for (const g of this.guilds.values()) {
      const c = g.channels.get(channelId);
      if (c) return { id: c.id, name: c.name, kind: 'voice', guildId: g.id, members: this.participants(g.voice, c.id, g) };
    }
    return this.dms().find((t) => t.id === channelId);
  }

  /** The call someone is in, as far as this account can see. */
  whereIs(userId: string): VoiceTarget | undefined {
    for (const g of this.guilds.values()) {
      const s = g.voice.get(userId);
      if (s) return this.findTarget(s.channelId);
    }
    for (const [channelId, states] of this.calls) if (states.has(userId)) return this.findTarget(channelId);
    return undefined;
  }

  /** Everyone in a call this account can see, by server. */
  peopleInCalls(): { id: string; name: string; call: { id: string; name: string; guildId: string | null } }[] {
    const out: ReturnType<Directory['peopleInCalls']> = [];
    for (const g of this.guilds.values()) {
      for (const [id, s] of g.voice) {
        const c = g.channels.get(s.channelId);
        if (c && this.users.has(id)) out.push({ id, name: this.displayName(id, g.id), call: { id: c.id, name: c.name, guildId: g.id } });
      }
    }
    if (this.calls.size) {
      for (const t of this.dms()) for (const m of t.members) out.push({ id: m.id, name: m.name, call: { id: t.id, name: t.name, guildId: null } });
    }
    return out;
  }

  /** Whether this account can join a channel now: not when it is full or not allowed in. */
  async canJoin(target: VoiceTarget): Promise<'yes' | 'full' | 'noAccess'> {
    const g = target.guildId ? this.guilds.get(target.guildId) : undefined;
    const c = g?.channels.get(target.id);
    if (!g || !c) return 'yes'; // DMs and groups
    if (!g.myRoles) await this.fetchMyRoles(g);
    const perms = this.permissions(g, c);
    if (c.type !== 2 || (perms & NEEDED) !== NEEDED) return 'noAccess'; // (stages have an audience: nothing to relay)
    const here = g.voice.get(this.gateway.userId)?.channelId === target.id;
    if (!here && c.user_limit && !(perms & MOVE_MEMBERS) && this.othersIn(target) >= c.user_limit) return 'full';
    return 'yes';
  }

  /** It is its server's AFK channel. */
  isAfk(target: VoiceTarget): boolean {
    return !!target.guildId && this.guilds.get(target.guildId)?.afkChannelId === target.id;
  }

  /** This account's voice state is in that channel, by Discord's word. */
  amIn(target: VoiceTarget): boolean {
    const states = target.guildId ? this.guilds.get(target.guildId)?.voice : this.calls.get(target.id);
    return states?.get(this.gateway.userId)?.channelId === target.id;
  }

  /** Someone this account knows of. */
  knows(userId: string): boolean {
    return this.users.has(userId);
  }

  /** The account's friends. */
  friends(): string[] {
    return [...this.friendIds].filter((id) => this.users.has(id));
  }

  isFriend(userId: string): boolean {
    return this.friendIds.has(userId);
  }

  /** Someone's picture. */
  avatar(userId: string): string {
    return avatarUrl(this.users.get(userId) ?? { id: userId });
  }

  /**
   * Finds anyone by user ID, from then on known here. False: there is no such user. Throws when
   * Discord could not be asked.
   */
  async lookUp(userId: string): Promise<boolean> {
    if (this.users.has(userId)) return true;
    try {
      this.addUser(await api('GET', `/users/${userId}`, undefined, { Authorization: this.token }));
      return this.users.has(userId);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return false;
      throw e;
    }
  }

  /** This account's moderator mute / deafen in the target's call (false when not there). */
  myServerState(target: VoiceTarget): { muted: boolean; deafened: boolean } {
    const states = target.guildId ? this.guilds.get(target.guildId)?.voice : this.calls.get(target.id);
    const s = states?.get(this.gateway.userId);
    return { muted: !!s?.serverMuted, deafened: !!s?.serverDeafened };
  }

  /** People in the target's call other than this account. */
  othersIn(target: VoiceTarget): number {
    const states = target.guildId ? this.guilds.get(target.guildId)?.voice : this.calls.get(target.id);
    if (!states) return 0;
    const me = this.gateway.userId;
    let n = 0;
    for (const [userId, s] of states) if (userId !== me && s.channelId === target.id) n++;
    return n;
  }

  /** Bitrate setting and user limit of a server voice channel (nothing for DMs). */
  limits(target: VoiceTarget): ChannelLimits {
    const g = target.guildId ? this.guilds.get(target.guildId) : undefined;
    const c = g?.channels.get(target.id);
    if (!g || !c) return {};
    return {
      bitrateKbps: c.bitrate ? Math.round(c.bitrate / 1000) : undefined,
      maxBitrateKbps: BOOST_MAX_KBPS[Math.min(3, g.premiumTier)] ?? 96,
      userLimit: c.user_limit || undefined,
    };
  }

  /**
   * Go Live in this target: allowed (servers need the Video permission; DMs and groups always),
   * and the server's boost level (0 for DMs), which raises stream quality for everyone.
   */
  streamAccess(target: VoiceTarget): { allowed: boolean; boostTier: number } {
    if (!target.guildId) return { allowed: true, boostTier: 0 };
    const g = this.guilds.get(target.guildId);
    const c = g?.channels.get(target.id);
    if (!g || !c) return { allowed: true, boostTier: 0 };
    return { allowed: (this.permissions(g, c) & STREAM) !== 0n, boostTier: g.premiumTier };
  }

  hasActiveCall(channelId: string): boolean {
    return (this.calls.get(channelId)?.size ?? 0) > 0;
  }

  /** Marks this account as streaming (shown at once; Discord's voice state follows). */
  setSelfStreaming(on: boolean): void {
    if (this.selfStreaming === on) return;
    this.selfStreaming = on;
    this.emit('changed');
  }

  /** A user's name as shown in a server (nickname first), or their global name. */
  displayName(userId: string, guildId?: string | null): string {
    const user = this.users.get(userId);
    const member = guildId ? this.guilds.get(guildId)?.members.get(userId) : undefined;
    return member?.nick || user?.global_name || user?.username || 'Unknown user';
  }

  /** The signed-in user (after READY). */
  me(): { name: string; avatarUrl: string } | undefined {
    const u = this.users.get(this.gateway.userId);
    return u ? { name: u.global_name || u.username, avatarUrl: avatarUrl(u) } : undefined;
  }

  private participants(states: Map<string, VoiceState>, channelId: string, g?: Guild): Participant[] {
    const out: Participant[] = [];
    for (const [userId, s] of states) {
      if (s.channelId !== channelId) continue;
      const user = this.users.get(userId) ?? { id: userId };
      const member = g?.members.get(userId);
      out.push({
        id: userId,
        name: member?.nick || user.global_name || user.username || 'Loading…',
        avatarUrl: avatarUrl(user, g?.id, member),
        muted: s.muted,
        deafened: s.deafened,
        serverMuted: s.serverMuted,
        serverDeafened: s.serverDeafened,
        // Our own stream shows as soon as it is live, before Discord's voice state says so.
        streaming: s.streaming || (userId === this.gateway.userId && this.selfStreaming),
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  private dms(): VoiceTarget[] {
    return [...this.privateChannels.values()]
      .filter((c) => c.type === 1 || c.type === 3)
      .sort((a, b) => snowflake(b.last_message_id ?? b.id) - snowflake(a.last_message_id ?? a.id))
      .map((c) => {
        const ids: string[] = c.recipient_ids ?? (c.recipients ?? []).map((u: any) => u.id);
        const recipients = ids.map((id) => this.users.get(id) ?? c.recipients?.find((r: any) => r.id === id) ?? { id });
        const names = recipients.map((u) => u.global_name || u.username || 'Unknown user');
        const call = this.calls.get(c.id);
        return {
          id: c.id,
          name: c.name || names.join(', ') || 'Unnamed group',
          kind: c.type === 1 ? 'dm' : 'group',
          guildId: null,
          iconUrl:
            c.type === 1
              ? avatarUrl(recipients[0])
              : c.icon
                ? `${CDN}/channel-icons/${c.id}/${c.icon}.png?size=64`
                : undefined,
          callActive: !!call?.size,
          members: call ? this.participants(call, c.id) : [],
        } satisfies VoiceTarget;
      });
  }

  /** Standard Discord permission resolution: base role permissions, then channel overwrites. */
  private permissions(g: Guild, channel: any): bigint {
    const me = this.gateway.userId;
    if (g.ownerId === me) return ~0n;
    const roles = g.myRoles ?? [];
    let perms = g.roles.get(g.id) ?? 0n; // @everyone
    for (const r of roles) perms |= g.roles.get(r) ?? 0n;
    if (perms & ADMINISTRATOR) return ~0n;

    const overwrites: any[] = channel.permission_overwrites ?? [];
    const everyone = overwrites.find((o) => o.id === g.id);
    if (everyone) perms = (perms & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
    let allow = 0n;
    let deny = 0n;
    for (const o of overwrites) {
      if (o.type === 0 && roles.includes(o.id)) {
        allow |= BigInt(o.allow);
        deny |= BigInt(o.deny);
      }
    }
    perms = (perms & ~deny) | allow;
    const member = overwrites.find((o) => o.type === 1 && o.id === me);
    if (member) perms = (perms & ~BigInt(member.deny)) | BigInt(member.allow);
    return perms;
  }

  private async fetchMyRoles(g: Guild): Promise<void> {
    try {
      const m = await api('GET', `/users/@me/guilds/${g.id}/member`, undefined, { Authorization: this.token });
      g.myRoles = m.roles ?? [];
    } catch {
      g.myRoles = []; // fall back to @everyone permissions
    }
  }

  /** Asks the gateway for members in voice we have no name/avatar for yet (answered by GUILD_MEMBERS_CHUNK). */
  private requestMissingMembers(g: Guild): void {
    const missing = [...g.voice.keys()].filter((id) => !this.users.has(id) && !g.requested.has(id)).slice(0, 100);
    if (!missing.length) return;
    for (const id of missing) g.requested.add(id);
    log('directory', `requesting ${missing.length} members in voice for guild ${g.id}`);
    this.gateway.send(8, { guild_id: g.id, user_ids: missing, presences: false, limit: 0 });
  }

  private addUser(u: any): void {
    if (u?.id) this.users.set(u.id, { ...this.users.get(u.id), ...u });
  }

  /** Someone became a friend (type 1), or something else: blocked, a request. */
  private setRelationship(r: any): void {
    const id = r.user?.id ?? r.id;
    if (r.user) this.addUser(r.user);
    if (r.type === 1) this.friendIds.add(id);
    else this.friendIds.delete(id);
  }

  private addMember(g: Guild, m: any): void {
    const id = m.user?.id ?? m.user_id;
    if (!id) return;
    if (m.user) this.addUser(m.user);
    g.members.set(id, { nick: m.nick, avatar: m.avatar });
  }

  private addGuild(raw: any, member?: any): void {
    if (raw.unavailable) return;
    const props = raw.properties ?? raw;
    const me = this.gateway.userId;
    member ??= raw.members?.find((m: any) => (m.user?.id ?? m.user_id) === me);
    const g: Guild = {
      id: raw.id,
      name: props.name,
      icon: props.icon,
      ownerId: props.owner_id,
      premiumTier: props.premium_tier ?? 0,
      afkChannelId: props.afk_channel_id,
      roles: new Map((raw.roles ?? []).map((r: any) => [r.id, BigInt(r.permissions)])),
      channels: new Map((raw.channels ?? []).map((c: any) => [c.id, c])),
      myRoles: member?.roles,
      voice: new Map(),
      members: new Map(),
      requested: new Set(),
    };
    for (const m of raw.members ?? []) this.addMember(g, m);
    for (const vs of raw.voice_states ?? []) {
      if (vs.member) this.addMember(g, vs.member);
      if (vs.channel_id) g.voice.set(vs.user_id, voiceState(vs));
    }
    this.guilds.set(raw.id, g);
  }

  private onDispatch(t: string, d: any): void {
    const me = this.gateway.userId;
    switch (t) {
      case 'READY': {
        this.guilds.clear();
        this.privateChannels.clear();
        this.users.clear();
        this.calls.clear();
        this.friendIds.clear();
        this.addUser(d.user);
        for (const u of d.users ?? []) this.addUser(u);
        for (const c of d.private_channels ?? []) {
          this.privateChannels.set(c.id, c);
          for (const u of c.recipients ?? []) this.addUser(u);
        }
        for (const r of d.relationships ?? []) this.setRelationship(r);
        (d.guilds ?? []).forEach((g: any, i: number) =>
          this.addGuild(g, d.merged_members?.[i]?.find((m: any) => m.user_id === me)),
        );
        this.folders = foldersFromJson(d.user_settings?.guild_folders) ?? foldersFromProto(d.user_settings_proto) ?? [];
        log('directory', `server folders: ${this.folders.filter((f) => f.id).length} (${
          d.user_settings?.guild_folders ? 'settings' : d.user_settings_proto ? 'settings proto' : 'none sent'})`);
        break;
      }
      case 'USER_SETTINGS_UPDATE': {
        const f = foldersFromJson(d.guild_folders);
        if (f) this.folders = f;
        break;
      }
      case 'USER_SETTINGS_PROTO_UPDATE': {
        const f = d.settings?.type === 1 ? foldersFromProto(d.settings.proto) : undefined;
        if (f) this.folders = f;
        break;
      }
      case 'GUILD_CREATE':
        this.addGuild(d);
        break;
      case 'GUILD_UPDATE': {
        const g = this.guilds.get(d.id);
        if (g) {
          g.name = d.name ?? g.name;
          g.icon = d.icon;
          g.premiumTier = d.premium_tier ?? g.premiumTier;
          if (d.afk_channel_id !== undefined) g.afkChannelId = d.afk_channel_id;
        }
        break;
      }
      case 'GUILD_DELETE':
        this.guilds.delete(d.id);
        break;
      case 'GUILD_MEMBERS_CHUNK': {
        const g = this.guilds.get(d.guild_id);
        if (!g) return;
        for (const m of d.members ?? []) this.addMember(g, m);
        break;
      }
      case 'CHANNEL_CREATE':
      case 'CHANNEL_UPDATE':
        if (d.guild_id) this.guilds.get(d.guild_id)?.channels.set(d.id, d);
        else {
          this.privateChannels.set(d.id, d);
          for (const u of d.recipients ?? []) this.addUser(u);
        }
        break;
      case 'CHANNEL_DELETE':
        if (d.guild_id) this.guilds.get(d.guild_id)?.channels.delete(d.id);
        else this.privateChannels.delete(d.id);
        break;
      case 'GUILD_ROLE_CREATE':
      case 'GUILD_ROLE_UPDATE':
        this.guilds.get(d.guild_id)?.roles.set(d.role.id, BigInt(d.role.permissions));
        break;
      case 'GUILD_ROLE_DELETE':
        this.guilds.get(d.guild_id)?.roles.delete(d.role_id);
        break;
      case 'GUILD_MEMBER_UPDATE': {
        const g = this.guilds.get(d.guild_id);
        if (!g) return;
        this.addMember(g, d);
        if (d.user?.id === me) g.myRoles = d.roles;
        break;
      }
      case 'VOICE_STATE_UPDATE': {
        if (d.guild_id) {
          const g = this.guilds.get(d.guild_id);
          if (!g) return;
          if (d.member) this.addMember(g, d.member);
          if (d.channel_id) g.voice.set(d.user_id, voiceState(d));
          else g.voice.delete(d.user_id);
        } else {
          // DM / group call: leave every call first, then join the new one.
          for (const call of this.calls.values()) call.delete(d.user_id);
          if (d.channel_id) {
            if (!this.calls.has(d.channel_id)) this.calls.set(d.channel_id, new Map());
            this.calls.get(d.channel_id)!.set(d.user_id, voiceState(d));
          }
        }
        break;
      }
      case 'CALL_CREATE':
      case 'CALL_UPDATE': {
        const call = this.calls.get(d.channel_id) ?? new Map<string, VoiceState>();
        for (const vs of d.voice_states ?? []) if (vs.channel_id) call.set(vs.user_id, voiceState(vs));
        this.calls.set(d.channel_id, call);
        break;
      }
      case 'CALL_DELETE':
        this.calls.delete(d.channel_id);
        break;
      case 'RELATIONSHIP_ADD':
        this.setRelationship(d);
        break;
      case 'RELATIONSHIP_REMOVE':
        this.friendIds.delete(d.id);
        break;
      case 'USER_UPDATE':
        this.addUser(d);
        break;
      case 'MESSAGE_CREATE': {
        const c = this.privateChannels.get(d.channel_id);
        if (!c) return;
        c.last_message_id = d.id; // keeps DMs sorted by recent activity
        break;
      }
      default:
        return;
    }
    // Coalesce bursts (READY is followed by many GUILD_CREATEs) into one update.
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => this.emit('changed'), 150);
  }
}

const byPosition = (a: any, b: any) => (a.position ?? 0) - (b.position ?? 0) || snowflake(a.id) - snowflake(b.id);
const snowflake = (id: string) => Number(BigInt(id) >> 22n);

/** Folders from the JSON settings (guild_folders: [{ id, name, color, guild_ids }]). */
function foldersFromJson(list: any): FolderSetting[] | undefined {
  if (!Array.isArray(list)) return undefined;
  return list.map((f) => ({
    id: f.id != null ? String(f.id) : undefined,
    name: f.name ?? undefined,
    color: typeof f.color === 'number' ? f.color : undefined,
    guildIds: (f.guild_ids ?? []).map(String),
  }));
}

/**
 * Folders from the protobuf settings (base64 PreloadedUserSettings), for accounts that only
 * send those. Only the parts needed are read:
 *   field 14 guild_folders { field 1 repeated GuildFolder }
 *   GuildFolder { 1 packed fixed64 guild_ids, 2 Int64Value id, 3 StringValue name, 4 UInt64Value color }
 * (each *Value wrapper holds its value in field 1).
 */
function foldersFromProto(b64: any): FolderSetting[] | undefined {
  if (typeof b64 !== 'string') return undefined;
  try {
    const top = fields(Buffer.from(b64, 'base64'));
    const gf = top.find((f) => f.no === 14 && f.bytes);
    if (!gf) return undefined;
    return fields(gf.bytes!).filter((f) => f.no === 1 && f.bytes).map((folder) => {
      const out: FolderSetting = { guildIds: [] };
      for (const f of fields(folder.bytes!)) {
        if (f.no === 1 && f.bytes) {
          for (let i = 0; i + 8 <= f.bytes.length; i += 8) out.guildIds.push(f.bytes.readBigUInt64LE(i).toString());
        } else if (f.no === 1 && f.fixed64 !== undefined) {
          out.guildIds.push(f.fixed64.toString());
        } else if (f.bytes) {
          const inner = fields(f.bytes).find((x) => x.no === 1);
          if (f.no === 2 && inner?.varint !== undefined) out.id = inner.varint.toString();
          if (f.no === 3 && inner?.bytes) out.name = inner.bytes.toString('utf8');
          if (f.no === 4 && inner?.varint !== undefined) out.color = Number(inner.varint);
        }
      }
      return out;
    });
  } catch (e) {
    log('directory', `could not read folders from settings proto: ${(e as Error).message}`);
    return undefined;
  }
}

type ProtoField = { no: number; varint?: bigint; fixed64?: bigint; bytes?: Buffer };

/** Splits one protobuf message into its fields (wire types 0, 1, 2 and 5). */
function fields(buf: Buffer): ProtoField[] {
  const out: ProtoField[] = [];
  let i = 0;
  const varint = (): bigint => {
    let v = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const b = buf[i++];
      if (b === undefined) throw new Error('truncated varint');
      v |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return v;
    }
  };
  while (i < buf.length) {
    const key = Number(varint());
    const no = key >> 3;
    switch (key & 7) {
      case 0: out.push({ no, varint: varint() }); break;
      case 1: out.push({ no, fixed64: buf.readBigUInt64LE(i) }); i += 8; break;
      case 2: { const len = Number(varint()); out.push({ no, bytes: buf.subarray(i, i + len) }); i += len; break; }
      case 5: i += 4; break;
      default: throw new Error(`unsupported wire type ${key & 7}`);
    }
  }
  return out;
}
