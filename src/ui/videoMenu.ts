import { QMenu, QAction } from '@nodegui/nodegui';
import type { CameraSettings, GoLiveLimits, GoLiveSettings, GoLiveState, PictureSettings } from './types';

/** What differs between the screenshare and the camera. */
interface Kind<S> {
  name: string;
  off: string;
  needsCall: string;
  /** Heights (16:9) and frame rates offered, with what unlocks the ones above the free limit. */
  heights: [number, string][];
  fps: [number, string][];
  kbps: [number, string][];
  defaults: S;
}

const AUTO_KBPS: [number, string] = [0, 'Auto (picked for the resolution)'];

const PICTURE: PictureSettings = {
  height: 720, fps: 30, kbps: 0, source: '', transition: 'fade', transitionMs: 1000, onJoin: false,
  overlay: false, overlayScale: 1, overlayOpacity: 0.75,
  overlayCorner: 'bottom-left', overlayMarginX: 16, overlayMarginY: 16, overlayVisualsOnly: false, adaptive: true,
};

export const SCREENSHARE: Kind<GoLiveSettings> = {
  name: 'Screenshare',
  off: 'Not screensharing',
  needsCall: 'Join a call to screenshare',
  heights: [
    [480, '480p'],
    [720, '720p'],
    [1080, '1080p (Nitro, or a server at boost level 2)'],
    [1440, '1440p (Nitro)'],
  ],
  fps: [
    [15, '15 fps'],
    [30, '30 fps'],
    [60, '60 fps (Nitro, or a server at boost level 2)'],
  ],
  kbps: [AUTO_KBPS, [1500, '1.5 Mbps'], [2500, '2.5 Mbps'], [4000, '4 Mbps'], [6000, '6 Mbps'], [8000, '8 Mbps']],
  defaults: { ...PICTURE, flashWarning: true },
};

export const CAMERA: Kind<CameraSettings> = {
  name: 'Camera',
  off: 'Camera off',
  needsCall: 'Join a call to turn the camera on',
  heights: [[360, '360p'], [480, '480p'], [720, '720p']],
  fps: [[15, '15 fps'], [30, '30 fps']],
  kbps: [AUTO_KBPS, [500, '0.5 Mbps'], [1000, '1 Mbps'], [1500, '1.5 Mbps'], [2500, '2.5 Mbps']],
  defaults: { ...PICTURE, lyrics: false, same: false },
};

/** What the items need from the window around them. */
interface Around {
  /** Why the visuals can't be shown, if they can't. */
  visualsProblem?: string;
  /** The synced lyrics are over this picture; switching that. */
  lyrics: () => boolean;
  setLyrics: (on: boolean) => void;
  /** Another picture's settings used instead of its own, and the words that say so. */
  borrowed?: () => PictureSettings | undefined;
  borrowedText?: string;
}

/**
 * The screenshare's part of the Video menu, or the camera's: on / off, what it shows (the visuals or
 * a camera), and what is drawn over it. It keeps the settings, also the ones only the Preferences
 * window shows.
 */
export class VideoItems<S extends PictureSettings> {
  onToggle: (on: boolean) => void = () => {};
  onChanged: (s: S) => void = () => {};
  /** The camera list was asked to be looked at again. */
  onRefreshCameras: () => void = () => {};
  /** Something shown here changed (for the Preferences window). */
  onShown: () => void = () => {};

  private settings: S;
  private limits: GoLiveLimits = { maxHeight: 720, maxFps: 30, note: '' };
  private readonly toggle = new QAction();
  private readonly status = new QAction();
  private readonly sourceHolder = new QAction();
  private readonly overlays = new QMenu();
  private readonly overlaysHolder = new QAction();
  private readonly song = new QAction();
  private readonly lyrics = new QAction();
  private sources = new Map<string, QAction>();
  /** Every source submenu made (kept: a submenu dropped while Qt still holds it crashes). */
  private readonly menus: QMenu[] = [];
  private readonly kept: QAction[] = [];
  private cameras: string[] = [];
  private listed = '';
  private inCall = false;
  private state: GoLiveState = 'off';
  private message = '';

  constructor(menu: QMenu, readonly kind: Kind<S>, private readonly around: Around) {
    this.settings = { ...kind.defaults };
    this.toggle.setText(kind.name);
    this.toggle.setCheckable(true);
    this.toggle.addEventListener('triggered', () => this.onToggle(this.toggle.isChecked()));
    menu.addAction(this.toggle);
    this.status.setEnabled(false);
    menu.addAction(this.status);
    menu.addAction(this.sourceHolder);
    const over = `On the ${kind.name.toLowerCase()}`;
    this.overlays.setTitle(over);
    this.overlaysHolder.setText(over);
    this.overlaysHolder.setMenu(this.overlays);
    menu.addAction(this.overlaysHolder);
    this.song.setText('Current song');
    this.song.setCheckable(true);
    this.song.addEventListener('triggered', () => this.change({ overlay: this.song.isChecked() } as Partial<S>));
    this.overlays.addAction(this.song);
    this.lyrics.setText('Synced lyrics');
    this.lyrics.setCheckable(true);
    this.lyrics.addEventListener('triggered', () => around.setLyrics(this.lyrics.isChecked()));
    this.overlays.addAction(this.lyrics);
    this.render();
  }

  /** The settings as they are now. */
  get current(): Readonly<S> {
    return this.settings;
  }

  /** What Discord allows here, in words. */
  get limitNote(): string {
    return this.limits.note;
  }

  /** Changes settings as the user: shown here, and passed on. */
  change(change: Partial<S>): void {
    this.settings = { ...this.settings, ...change };
    this.render();
    this.onChanged({ ...this.settings });
  }

  /** Shows saved settings. */
  show(s: S): void {
    this.settings = { ...s };
    this.render();
  }

  /** The cameras found. */
  setCameras(names: string[]): void {
    this.cameras = names;
    this.render();
  }

  /** What Discord allows here (changes with the call and the account's Nitro). */
  setLimits(l: GoLiveLimits): void {
    if (l.note === this.limits.note) return;
    this.limits = l;
    this.onShown();
  }

  /** In a call (going on needs one). */
  setInCall(on: boolean): void {
    this.inCall = on;
    this.render();
  }

  setState(state: GoLiveState, message: string): void {
    this.state = state;
    this.message = message;
    this.render();
  }

  /** What it can show: the visuals, and each camera. `saved` is listed too when it was not found. */
  sourceList(saved: string): [string, string][] {
    const { visualsProblem } = this.around;
    const names = this.cameras;
    const list: [string, string][] = [
      ['', visualsProblem ? `The visuals (unavailable: ${visualsProblem})` : 'The visuals'],
      ...names.map((n): [string, string] => [n, n]),
    ];
    if (saved && !names.includes(saved)) list.push([saved, `${saved} (not found)`]);
    return list;
  }

  /** (Re)makes the Source submenu: the visuals, each camera, and a refresh. */
  private buildSources(list: [string, string][]): void {
    const sub = new QMenu();
    sub.setTitle('Source');
    this.sources = new Map();
    for (const [v, label] of list) {
      const a = new QAction();
      a.setText(label.replace(/&/g, '&&'));
      a.setCheckable(true);
      a.addEventListener('triggered', () => this.change({ source: v } as Partial<S>));
      sub.addAction(a);
      this.sources.set(v, a);
    }
    if (this.around.visualsProblem) this.sources.get('')?.setEnabled(false);
    sub.addSeparator();
    const refresh = new QAction();
    refresh.setText(this.cameras.length ? 'Look for cameras again' : 'No cameras found: look again');
    refresh.addEventListener('triggered', () => this.onRefreshCameras());
    sub.addAction(refresh);
    this.kept.push(refresh, ...this.sources.values());
    this.menus.push(sub);
    this.sourceHolder.setMenu(sub);
  }

  /** Brings the items in line with the settings (also when ones from elsewhere changed). */
  render(): void {
    const borrowed = this.around.borrowed?.();
    const s = borrowed ?? this.settings;
    const list = this.sourceList(s.source);
    const key = JSON.stringify(list);
    if (key !== this.listed) {
      this.listed = key;
      this.buildSources(list);
    }
    const on = this.state === 'live' || this.state === 'starting';
    const canStream = s.source !== '' || !this.around.visualsProblem;
    this.toggle.setChecked(on);
    this.toggle.setEnabled(canStream && (this.inCall || on));
    this.status.setText(this.state === 'off' ? (this.inCall ? this.kind.off : this.kind.needsCall) : this.message);
    this.sourceHolder.setText(`${this.kind.name} source${borrowed ? ` (${this.around.borrowedText})` : ''}`);
    this.sourceHolder.setEnabled(!borrowed);
    this.overlaysHolder.setEnabled(!borrowed);
    for (const [v, a] of this.sources) a.setChecked(v === s.source);
    this.song.setChecked(s.overlay);
    this.lyrics.setChecked(this.around.lyrics());
    this.onShown();
  }
}
