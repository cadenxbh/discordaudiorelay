import { EventEmitter } from 'node:events';
import type { GoLiveState, StreamVideo, VoiceTarget } from '../discord';
import type { ShareCall, ShareEvent } from './relayProtocol';

/**
 * The screenshare (GoLive), which runs on the relay's thread: its face on the main thread.
 *
 * Events: 'state' (GoLiveState, message), 'viewers' (user ids), 'feedback' (bandwidth estimate kbps, loss 0..1),
 * 'keyframe' (someone watching needs one), 'second' (SentVideo).
 */
export class ShareHost extends EventEmitter {
  private _state: GoLiveState = 'off';
  private _key = '';
  private run = 0;

  constructor(private readonly post: (c: ShareCall) => void) {
    super();
  }

  get state(): GoLiveState {
    return this._state;
  }

  /** The live stream's key (for its preview image), or '' when not streaming. */
  get key(): string {
    return this._key;
  }

  /** Starts streaming into the call in `target` (this account must already be in it). */
  start(target: VoiceTarget, video: StreamVideo): void {
    this._state = 'starting';
    this.post({ do: 'start', run: ++this.run, target, video });
  }

  /** Changes the announced resolution / frame rate. */
  setVideo({ width, height, fps }: StreamVideo): void {
    if (this._state === 'starting' || this._state === 'live') this.post({ do: 'video', run: this.run, video: { width, height, fps } });
  }

  /** Ends the stream. */
  stop(announce = true): void {
    const was = this._state === 'starting' || this._state === 'live';
    this._state = 'off';
    this._key = '';
    this.post({ do: 'stop', run: ++this.run });
    if (announce && was) this.emit('state', 'off', 'Not screensharing');
  }

  /** From the relay's thread. */
  onEvent(run: number, e: ShareEvent): void {
    if (run !== this.run) return; // from before it was stopped
    switch (e.e) {
      case 'state':
        this._state = e.state;
        this._key = e.key;
        this.emit('state', e.state, e.message);
        return;
      case 'viewers':
        this.emit('viewers', e.ids);
        return;
      case 'feedback':
        this.emit('feedback', e.estimate, e.loss);
        return;
      case 'keyframe':
        this.emit('keyframe');
        return;
      case 'second':
        this.emit('second', e.sent);
    }
  }
}
