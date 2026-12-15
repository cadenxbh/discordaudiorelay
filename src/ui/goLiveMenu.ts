import { QMenu, QAction } from '@nodegui/nodegui';
import type { GoLiveLimits, GoLiveSettings, GoLiveState, GoLiveTransition } from './types';

/** Heights offered (16:9), with what unlocks the ones above the free limit. */
const HEIGHTS: [number, string][] = [
  [480, '480p'],
  [720, '720p'],
  [1080, '1080p (Nitro, or a server at boost level 2)'],
  [1440, '1440p (Nitro)'],
];
const FPS: [number, string][] = [
  [15, '15 fps'],
  [30, '30 fps'],
  [60, '60 fps (Nitro, or a server at boost level 2)'],
];
const KBPS: [number, string][] = [
  [0, 'Auto (picked for the resolution)'],
  [1500, '1.5 Mbps'],
  [2500, '2.5 Mbps'],
  [4000, '4 Mbps'],
  [6000, '6 Mbps'],
  [8000, '8 Mbps'],
];
const STYLES: [GoLiveTransition, string][] = [
  ['cut', 'Cut'],
  ['fade', 'Crossfade'],
  ['dip', 'Fade through black'],
];
const LENGTHS: [number, string][] = [
  [250, '0.25 s'],
  [500, '0.5 s'],
  [1000, '1 s'],
  [2000, '2 s'],
  [3000, '3 s'],
];

const OPACITIES: [number, string][] = [0, 0.25, 0.5, 0.75, 1].map((v) => [v, `${v * 100}%`]);
const SCALES: [number, string][] = [
  [0.5, '50%'],
  [0.75, '75%'],
  [1, '100%'],
  [1.25, '125%'],
  [1.5, '150%'],
  [2, '200%'],
];

export const GO_LIVE_DEFAULTS: GoLiveSettings = {
  height: 720, fps: 30, kbps: 0, source: '', transition: 'fade', transitionMs: 1000, onJoin: false,
  overlay: false, overlayScale: 1, overlayOpacity: 0.75, adaptive: true, flashWarning: true,
};

/**
 * The Go Live menu: start / stop the stream, what it shows (the visuals or a camera), how it
 * changes between them, and its resolution, frame rate and bitrate. Choices above what Discord
 * allows this account here are greyed out; the picked values are kept and clamped when streaming.
 */
export class GoLiveMenu {
  readonly menu = new QMenu();
  onToggle: (live: boolean) => void = () => {};
  onChanged: (s: GoLiveSettings) => void = () => {};
  /** The camera list was asked to be looked at again. */
  onRefreshCameras: () => void = () => {};
  /** "Show lyrics" in the song overlay menu (the same setting as in Now Playing > Lyrics). */
  onLyricsOnStream: (on: boolean) => void = () => {};

  private settings: GoLiveSettings = { ...GO_LIVE_DEFAULTS };
  private limits: GoLiveLimits = { maxHeight: 720, maxFps: 30, note: '' };
  private toggle = new QAction();
  private onJoin = new QAction();
  private flashWarning = new QAction();
  private note = new QAction();
  private status = new QAction();
  private heights = new Map<number, QAction>();
  private rates = new Map<number, QAction>();
  private bitrates = new Map<number, QAction>();
  private styles = new Map<GoLiveTransition, QAction>();
  private lengths = new Map<number, QAction>();
  private overlay = new QAction();
  private scales = new Map<number, QAction>();
  private opacities = new Map<number, QAction>();
  private lyricsOnStream = new QAction();
  private adaptive = new QAction();
  private sourceHolder = new QAction();
  private sources = new Map<string, QAction>();
  /** Every source submenu made (kept: a submenu dropped while Qt still holds it crashes). */
  private sourceMenus: QMenu[] = [];
  private sourceActions: QAction[] = [];
  private cameras: string[] = [];
  private inCall = false;
  private state: GoLiveState = 'off';
  private message = '';

  constructor(private readonly visualsAvailable: boolean, private readonly visualsProblem?: string) {
    this.menu.setTitle('&Screenshare');
    this.toggle.setText('Screenshare');
    this.toggle.setCheckable(true);
    this.toggle.setEnabled(false);
    this.toggle.addEventListener('triggered', () => this.onToggle(this.toggle.isChecked()));
    this.menu.addAction(this.toggle);
    this.status.setEnabled(false);
    this.menu.addAction(this.status);
    this.onJoin.setText('Screenshare when joining a call');
    this.onJoin.setCheckable(true);
    this.onJoin.addEventListener('triggered', () => this.emit({ onJoin: this.onJoin.isChecked() }));
    this.menu.addAction(this.onJoin);
    this.flashWarning.setText('Flashing lights warning on the stream preview');
    this.flashWarning.setCheckable(true);
    this.flashWarning.addEventListener('triggered', () => this.emit({ flashWarning: this.flashWarning.isChecked() }));
    this.menu.addAction(this.flashWarning);
    this.menu.addSeparator();
    this.sourceHolder.setText('Source');
    this.menu.addAction(this.sourceHolder);
    this.buildSources();
    const transition = this.submenu('Transition');
    this.options(transition, STYLES, this.styles, (v) => this.emit({ transition: v }));
    transition.addSeparator();
    this.options(transition, LENGTHS, this.lengths, (v) => this.emit({ transitionMs: v }));
    const song = this.submenu('Song overlay');
    this.overlay.setText('Show the current song (bottom left)');
    this.overlay.setCheckable(true);
    this.overlay.addEventListener('triggered', () => this.emit({ overlay: this.overlay.isChecked() }));
    song.addAction(this.overlay);
    this.lyricsOnStream.setText('Show synced lyrics (more in the Lyrics menu)');
    this.lyricsOnStream.setCheckable(true);
    this.lyricsOnStream.addEventListener('triggered', () => this.onLyricsOnStream(this.lyricsOnStream.isChecked()));
    song.addAction(this.lyricsOnStream);
    song.addSeparator();
    section(song, 'Size');
    this.options(song, SCALES, this.scales, (v) => this.emit({ overlayScale: v }));
    song.addSeparator();
    section(song, 'Background opacity');
    this.options(song, OPACITIES, this.opacities, (v) => this.emit({ overlayOpacity: v }));
    this.menu.addSeparator();
    this.note.setEnabled(false);
    this.menu.addAction(this.note);
    this.options(this.submenu('Resolution'), HEIGHTS, this.heights, (v) => this.emit({ height: v }));
    this.options(this.submenu('Frame rate'), FPS, this.rates, (v) => this.emit({ fps: v }));
    const bitrate = this.submenu('Bitrate');
    this.adaptive.setText('Adapt to the connection (lower when it struggles)');
    this.adaptive.setCheckable(true);
    this.adaptive.addEventListener('triggered', () => this.emit({ adaptive: this.adaptive.isChecked() }));
    bitrate.addAction(this.adaptive);
    bitrate.addSeparator();
    this.options(bitrate, KBPS, this.bitrates, (v) => this.emit({ kbps: v }));
    this.render();
  }

  /** Shows saved settings. */
  show(s: GoLiveSettings): void {
    const sourceChanged = s.source !== this.settings.source;
    this.settings = { ...s };
    if (sourceChanged) this.buildSources();
    this.render();
  }

  setLyricsOnStream(on: boolean): void {
    this.lyricsOnStream.setChecked(on);
  }

  /** The cameras found. */
  setCameras(names: string[]): void {
    this.cameras = names;
    this.buildSources();
    this.render();
  }

  /** What Discord allows here (changes with the call and the account's Nitro). */
  setLimits(l: GoLiveLimits): void {
    this.limits = l;
    this.render();
  }

  /** In a call (going live needs one). */
  setInCall(on: boolean): void {
    this.inCall = on;
    this.render();
  }

  setState(state: GoLiveState, message: string): void {
    this.state = state;
    this.message = message;
    this.render();
  }

  /** A submenu under the Go Live menu (QMenu.addMenu is broken here: attached through an action). */
  private submenu(title: string): QMenu {
    const sub = new QMenu();
    sub.setTitle(title);
    const holder = new QAction();
    holder.setText(title);
    holder.setMenu(sub);
    this.menu.addAction(holder);
    this.sourceMenus.push(sub);
    this.sourceActions.push(holder);
    return sub;
  }

  private options<T>(sub: QMenu, options: [T, string][], into: Map<T, QAction>, pick: (v: T) => void): void {
    for (const [v, label] of options) {
      const a = new QAction();
      a.setText(label);
      a.setCheckable(true);
      a.addEventListener('triggered', () => pick(v));
      sub.addAction(a);
      into.set(v, a);
    }
  }

  /** (Re)makes the Source submenu: the visuals, each camera, and a refresh. */
  private buildSources(): void {
    const sub = new QMenu();
    sub.setTitle('Source');
    this.sources = new Map();
    const names = [...this.cameras];
    const saved = this.settings.source;
    const list: [string, string][] = [
      ['', this.visualsAvailable ? 'The visuals' : `The visuals (unavailable: ${this.visualsProblem ?? 'no GPU renderer'})`],
      ...names.map((n): [string, string] => [n, n]),
    ];
    if (saved && !names.includes(saved)) list.push([saved, `${saved} (not found)`]);
    this.options(sub, list, this.sources, (v) => this.emit({ source: v }));
    if (!this.visualsAvailable) this.sources.get('')?.setEnabled(false);
    sub.addSeparator();
    const refresh = new QAction();
    refresh.setText(names.length ? 'Look for cameras again' : 'No cameras found: look again');
    refresh.addEventListener('triggered', () => this.onRefreshCameras());
    sub.addAction(refresh);
    this.sourceActions.push(refresh, ...this.sources.values());
    this.sourceMenus.push(sub);
    this.sourceHolder.setMenu(sub);
  }

  private emit(change: Partial<GoLiveSettings>): void {
    this.settings = { ...this.settings, ...change };
    this.render();
    this.onChanged({ ...this.settings });
  }

  private render(): void {
    const s = this.settings;
    const l = this.limits;
    const on = this.state === 'live' || this.state === 'starting';
    const canStream = s.source !== '' || this.visualsAvailable;
    this.toggle.setChecked(on);
    this.toggle.setEnabled(canStream && (this.inCall || on));
    this.status.setText(this.state === 'off' ? (this.inCall ? 'Not screensharing' : 'Join a call to screenshare') : this.message);
    this.onJoin.setChecked(s.onJoin);
    this.flashWarning.setChecked(s.flashWarning);
    this.note.setText(l.note);
    const h = Math.min(s.height, l.maxHeight);
    const f = Math.min(s.fps, l.maxFps);
    for (const [v, a] of this.sources) a.setChecked(v === s.source);
    for (const [v, a] of this.styles) a.setChecked(v === s.transition);
    this.overlay.setChecked(s.overlay);
    this.adaptive.setChecked(s.adaptive);
    for (const [v, a] of this.scales) {
      a.setChecked(v === s.overlayScale);
    }
    for (const [v, a] of this.opacities) {
      a.setChecked(v === s.overlayOpacity);
    }
    for (const [v, a] of this.lengths) {
      a.setChecked(v === s.transitionMs);
      a.setEnabled(s.transition !== 'cut');
    }
    for (const [v, a] of this.heights) {
      a.setEnabled(v <= l.maxHeight);
      a.setChecked(v === h);
    }
    for (const [v, a] of this.rates) {
      a.setEnabled(v <= l.maxFps);
      a.setChecked(v === f);
    }
    for (const [v, a] of this.bitrates) a.setChecked(v === s.kbps);
  }
}

/** A greyed-out heading inside a menu. */
function section(menu: QMenu, title: string): void {
  const a = new QAction();
  a.setText(title);
  a.setEnabled(false);
  menu.addAction(a);
  held.push(a);
}
/** Heading actions, kept alive (a dropped action Qt still shows crashes). */
const held: QAction[] = [];
