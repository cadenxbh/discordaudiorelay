import { EventEmitter } from 'node:events';
import { CLIENT_PROPERTIES } from './client';
import { dump, log, mask } from '../../shared';

const OPS: Record<number, string> = {
  0: 'DISPATCH', 1: 'HEARTBEAT', 2: 'IDENTIFY', 3: 'PRESENCE_UPDATE', 4: 'VOICE_STATE_UPDATE', 6: 'RESUME',
  7: 'RECONNECT', 9: 'INVALID_SESSION', 10: 'HELLO', 11: 'HEARTBEAT_ACK',
};
const CLOSE_CODES: Record<number, string> = {
  1000: 'normal', 1001: 'going away', 1006: 'abnormal (no close frame)', 4000: 'unknown error / reconnect',
  4001: 'unknown opcode', 4002: 'decode error', 4003: 'not authenticated', 4004: 'authentication failed',
  4005: 'already authenticated', 4007: 'invalid seq', 4008: 'rate limited', 4009: 'session timed out',
  4010: 'invalid shard', 4011: 'sharding required', 4012: 'invalid API version', 4013: 'invalid intents',
  4014: 'disallowed intents',
};
/** Dispatches too frequent to be useful in a log. */
const QUIET = new Set([
  'PRESENCE_UPDATE', 'TYPING_START', 'MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_DELETE', 'MESSAGE_ACK',
  'MESSAGE_REACTION_ADD', 'MESSAGE_REACTION_REMOVE', 'CHANNEL_UNREAD_UPDATE', 'CONVERSATION_SUMMARY_UPDATE',
  'GUILD_MEMBER_LIST_UPDATE', 'PASSIVE_UPDATE_V1', 'PASSIVE_UPDATE_V2', 'SESSIONS_REPLACE',
]);
/** Dispatches worth logging with their (redacted) payload. */
const DETAILED = new Set(['VOICE_STATE_UPDATE', 'VOICE_SERVER_UPDATE', 'CALL_CREATE', 'CALL_UPDATE', 'CALL_DELETE', 'RESUMED']);

const GATEWAY = 'wss://gateway.discord.gg/?v=9&encoding=json';
const FATAL_CLOSE = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

/**
 * Discord main gateway for a user account, on Node's built-in WebSocket.
 * Events:
 *  - 'ready' (data): READY payload (after every fresh identify, not after a resume)
 *  - 'resumed': the session was resumed after a disconnect
 *  - 'dispatch' (type, data): every dispatch event, READY included
 *  - 'authFailed': the token was rejected
 *  - 'status' (text)
 */
export class Gateway extends EventEmitter {
  userId = '';
  /** The account's Nitro: 0 none, 1 Classic, 2 Nitro, 3 Basic (sets the Go Live quality allowed). */
  premiumType = 0;
  private ws?: WebSocket;
  /** Activities shown on the profile (e.g. "Listening to ..."); sent again on every new session. */
  private activities: unknown[] = [];
  private status: 'online' | 'idle' | 'dnd' | 'invisible' = 'online';
  private customStatus = '';
  private token = '';
  private seq: number | null = null;
  private sessionId?: string;
  private resumeUrl?: string;
  private heartbeat?: NodeJS.Timeout;
  private acked = true;
  private heartbeatSentAt = 0;
  private quietCount = 0;
  private closed = true;
  private reconnectTimer?: NodeJS.Timeout;
  private helloTimer?: NodeJS.Timeout;
  private attempt = 0; // consecutive failed connection attempts, for backoff
  private resumeFailures = 0;

  connect(token: string): void {
    this.token = token;
    this.closed = false;
    this.sessionId = undefined;
    this.attempt = 0;
    this.open(GATEWAY);
  }

  /**
   * Closes the session with a normal close (1000), so Discord ends it right away instead of
   * waiting for a timeout. Resolves once the socket has closed (or after 2 s at most).
   */
  destroy(): Promise<void> {
    if (this.ws) log('gateway', 'closing (1000)');
    this.closed = true;
    this.sessionId = undefined;
    clearInterval(this.heartbeat);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.helloTimer);
    const ws = this.ws;
    this.ws = undefined;
    if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      ws.addEventListener('close', () => resolve());
      setTimeout(resolve, 2000);
      ws.close(1000);
    });
  }

  /** Sends a gateway payload. Returns false when not connected. */
  send(op: number, d: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      log('gateway', `-> ${OPS[op] ?? op} not sent: socket not open`);
      return false;
    }
    if (op === 1) this.heartbeatSentAt = Date.now();
    log('gateway', `-> ${OPS[op] ?? `op ${op}`}${op === 1 ? ` seq=${d}` : ` ${dump(d, 600)}`}`);
    this.ws.send(JSON.stringify({ op, d }));
    return true;
  }

  /** Replaces the profile activities (an empty list clears them). Sent now if connected, else on connect. */
  setActivities(activities: unknown[]): void {
    this.activities = activities;
    if (this.ws?.readyState === WebSocket.OPEN && this.sessionId) this.send(3, this.presence());
  }

  /** Online / Idle / Do Not Disturb / Invisible, and the custom status text ('' for none). */
  setStatus(status: 'online' | 'idle' | 'dnd' | 'invisible', customText: string): void {
    this.status = status;
    this.customStatus = customText;
    if (this.ws?.readyState === WebSocket.OPEN && this.sessionId) this.send(3, this.presence());
  }

  private presence() {
    const custom = this.customStatus ? [{ type: 4, name: 'Custom Status', state: this.customStatus.slice(0, 128) }] : [];
    return { status: this.status, since: 0, activities: [...custom, ...this.activities], afk: false };
  }

  private open(url: string): void {
    log('gateway', `connecting to ${url.split('?')[0]} (${this.sessionId ? `resume session ${mask(this.sessionId)} at seq ${this.seq}` : 'new session'})`);
    const ws = new WebSocket(url);
    this.ws = ws;
    const openedAt = Date.now();
    // A connect that hangs (captive portal, half-dead network) never errors on its own: give up after 15 s.
    clearTimeout(this.helloTimer);
    this.helloTimer = setTimeout(() => this.ws === ws && this.drop('no HELLO within 15 s'), 15000);
    ws.onopen = () => log('gateway', `socket open in ${Date.now() - openedAt} ms`);
    ws.onerror = (ev: any) => log('gateway', 'socket error:', ev?.message ?? ev?.error?.message ?? 'unknown');
    ws.onmessage = (ev) => {
      let payload;
      try {
        payload = JSON.parse(String(ev.data));
      } catch (e) {
        return log('gateway', `<- unparseable message (${String(ev.data).length} chars):`, (e as Error).message);
      }
      this.onPayload(payload);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      log('gateway', `closed code=${ev.code} (${CLOSE_CODES[ev.code] ?? 'unknown'}) reason=${ev.reason || '-'} clean=${ev.wasClean}${this.closed ? ' [by us]' : ''}`);
      this.detach();
      if (this.closed) return;
      if (FATAL_CLOSE.has(ev.code)) {
        this.closed = true;
        if (ev.code === 4004) this.emit('authFailed');
        else this.emit('status', `Discord closed the connection (${ev.code} ${ev.reason})`);
        return;
      }
      if (ev.code === 4007 || ev.code === 4009) this.sessionId = undefined; // bad seq / timed out: can't resume
      this.scheduleReconnect();
    };
  }

  /**
   * Abandons the current socket right away and reconnects. Used when the connection is known to be
   * dead or must be replaced: waiting for a close handshake over a dead network could take minutes.
   */
  private drop(why: string): void {
    const ws = this.ws;
    if (!ws) return;
    log('gateway', `dropping connection: ${why}`);
    this.detach();
    try {
      ws.close(4000); // non-1000 so the session stays resumable
    } catch {
      // already closing
    }
    if (!this.closed) this.scheduleReconnect();
  }

  private detach(): void {
    clearInterval(this.heartbeat);
    clearTimeout(this.helloTimer);
    this.ws = undefined;
  }

  /** Reconnects with exponential backoff and jitter: ~1 s, 2 s, 4 s … capped at 30 s. */
  private scheduleReconnect(): void {
    clearTimeout(this.reconnectTimer);
    if (this.sessionId && this.resumeFailures >= 3) {
      log('gateway', 'resume failed 3 times, starting a new session');
      this.sessionId = undefined;
      this.resumeFailures = 0;
    }
    if (this.sessionId) this.resumeFailures++;
    const base = Math.min(30000, 1000 * 2 ** this.attempt++);
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    log('gateway', `reconnect attempt ${this.attempt} in ${delay} ms (${this.sessionId ? 'resume' : 'new session'})`);
    this.emit('status', this.attempt > 1
      ? `Connection lost, retrying in ${Math.ceil(delay / 1000)} s (attempt ${this.attempt})…`
      : 'Reconnecting to Discord…');
    this.reconnectTimer = setTimeout(() => {
      if (!this.closed) this.open(this.sessionId ? this.resumeUrl ?? GATEWAY : GATEWAY);
    }, delay);
  }

  /** Connection is healthy again: reset backoff. */
  private connected(): void {
    this.attempt = 0;
    this.resumeFailures = 0;
  }

  private onPayload({ op, d, s, t }: { op: number; d: any; s: number | null; t: string | null }): void {
    if (s != null) this.seq = s;
    if (op === 0) this.logDispatch(t!, s, d);
    else if (op === 11) log('gateway', `<- HEARTBEAT_ACK (${this.heartbeatSentAt ? Date.now() - this.heartbeatSentAt : '?'} ms)`);
    else log('gateway', `<- ${OPS[op] ?? `op ${op}`} ${dump(d, 300)}`);
    switch (op) {
      case 10: // Hello
        clearTimeout(this.helloTimer);
        this.startHeartbeat(d.heartbeat_interval);
        if (this.sessionId) this.send(6, { token: this.token, session_id: this.sessionId, seq: this.seq });
        else this.identify();
        break;
      case 11: // Heartbeat ACK
        this.acked = true;
        break;
      case 1: // Heartbeat request
        this.send(1, this.seq);
        break;
      case 7: // Reconnect
        this.attempt = 0; // planned by Discord: reconnect promptly
        this.drop('server asked to reconnect');
        break;
      case 9: { // Invalid session
        log('gateway', `invalid session (resumable=${!!d})`);
        if (!d) this.sessionId = undefined;
        const ws = this.ws;
        setTimeout(() => {
          if (this.ws !== ws || this.closed) return;
          if (this.sessionId) this.drop('resuming after invalid session');
          else this.identify();
        }, 1000 + Math.random() * 4000);
        break;
      }
      case 0: // Dispatch
        if (t === 'READY') {
          this.sessionId = d.session_id;
          this.resumeUrl = d.resume_gateway_url ? `${d.resume_gateway_url}/?v=9&encoding=json` : undefined;
          this.userId = d.user.id;
          this.premiumType = d.user.premium_type ?? 0;
          log('gateway', `<- DISPATCH READY s=${s} as ${d.user.username} (${d.user.id}), ${d.guilds?.length ?? 0} guilds, ` +
            `${d.private_channels?.length ?? 0} DMs, session ${mask(d.session_id)}, resume url ${d.resume_gateway_url ?? '-'}, ` +
            `merged_members=${!!d.merged_members}`);
          this.connected();
          this.emit('status', 'Connected');
          this.emit('ready', d);
        }
        if (t === 'RESUMED') {
          log('gateway', 'resumed');
          this.connected();
          this.emit('status', 'Connected');
          this.emit('resumed');
        }
        if (t === 'USER_UPDATE' && d?.id === this.userId && d.premium_type !== undefined) this.premiumType = d.premium_type;
        this.emit('dispatch', t, d);
        break;
    }
  }

  private logDispatch(t: string, s: number | null, d: any): void {
    if (t === 'READY') return; // summarised in onPayload
    if (QUIET.has(t)) {
      if (++this.quietCount % 200 === 0) log('gateway', `<- (${this.quietCount} routine events so far: presence, typing, messages…)`);
      return;
    }
    log('gateway', `<- DISPATCH ${t} s=${s}${DETAILED.has(t) ? ` ${dump(d, 800)}` : ''}`);
  }

  private identify(): void {
    this.seq = null;
    this.send(2, {
      token: this.token,
      capabilities: 0,
      properties: CLIENT_PROPERTIES,
      presence: this.presence(),
      compress: false,
      client_state: { guild_versions: {} },
    });
  }

  private startHeartbeat(interval: number): void {
    log('gateway', `heartbeat every ${interval} ms`);
    clearInterval(this.heartbeat);
    this.acked = true;
    this.heartbeat = setInterval(() => {
      if (!this.acked) return this.drop('no heartbeat ACK (connection is dead)');
      this.acked = false;
      this.send(1, this.seq);
    }, interval);
  }
}
