import { QColor, QWidget, QPainter, QImage, QImageFormat, RenderHint, WidgetEventTypes } from '@nodegui/nodegui';
import { CoverReader, COVER_SIZE } from './coverArt';
import { freeImage } from '../drawing/freeImage';
import { autoSwitched, BACKGROUND_DEFAULTS, loadNative, LOOK, type BackgroundSettings, type LayerIndex, type Place, type VisualFrame } from './lightShow';
import { EFFECTS } from './presets';
import type { Studio } from '../studio/studio';
import type { ShowEvent } from '../studio/studioProtocol';

const BLACK = new QColor(0, 0, 0);
/** The place behind the panels. */
const BEHIND = 0;
/** How often it is checked whether the windows can be seen at all. */
const LOOK_MS = 250;
/**
 * A repaint of the whole window that takes longer than this (ms) only happens together with the
 * meters', also at higher frame rates: two would cost twice as much.
 */
const QUICK_MS = 6;

type Frame = Extract<ShowEvent, { e: 'frame' }>;

/** Somewhere the picture is shown. */
interface View {
  id: number;
  /** The window it is in (or is). */
  window: QWidget;
  image?: QImage;
}

/**
 * The Light Show in the app: behind the whole window, and in other widgets (a window of its own, a
 * preview). It is drawn on the studio thread (see LightShow), once for every place and the video
 * going out; this shows the finished frames. In the window it is a child sized to it and lowered
 * below everything else, so every panel is drawn on top of it.
 *
 * The effect in the settings is the one chosen; auto-switching moves on from it without changing it
 * (see `playing`). A preview shows other settings next to the running show (see `setPreview`).
 */
export class VisualBackground {
  readonly available: boolean;
  /** Why it is not available (no native build, no OpenGL 3.3), for the menu and the log. */
  readonly problem?: string;
  /** GPU name and OpenGL version, once started. */
  renderer = '';
  onLog: (msg: string) => void = () => {};
  /** Another effect plays (to tick it in the menu). */
  onEffect: () => void = () => {};
  /** Rendering started or stopped, or what it wants (the tempo, the cover) may have changed. */
  onRunning: () => void = () => {};
  /** It could not start, so it is shown nowhere. */
  onFailed: () => void = () => {};

  private readonly widget: QWidget;
  private readonly behind: View;
  private settings: BackgroundSettings = { ...BACKGROUND_DEFAULTS };
  /** The video going out shows it. */
  private sent = false;
  /** Other widgets showing the picture (its own window, the Preferences preview). */
  private readonly views = new Map<QWidget, View>();
  private readonly hooked = new WeakSet<QWidget>();
  private nextId = BEHIND + 1;
  /** The preview: where it is shown, the settings it shows, and a show of its own for when they differ. */
  private preview?: { widget: QWidget; window: QWidget; settings: BackgroundSettings };
  private trial?: VisualBackground;
  private names: [string, string] = [BACKGROUND_DEFAULTS.effect, BACKGROUND_DEFAULTS.effect2];
  private places = '[]';
  private looking?: NodeJS.Timeout;
  private wasRunning = false;
  /** The newest frame behind the panels, while it waits to be shown together with the meters. */
  private waiting?: Frame;
  private late?: NodeJS.Timeout;
  private lastPush = -Infinity;
  /** What a repaint of the window takes, ms (averaged). */
  private repaintMs = QUICK_MS * 2;
  private timing = false;
  private readonly covers = new CoverReader();
  private coverKey = '';

  /** `id`: the show on the studio thread that this is (0 is the one the video shows too). */
  constructor(private readonly host: QWidget, private readonly studio: Studio, private readonly id = 0) {
    const { error } = loadNative();
    this.available = !error;
    this.problem = error && `the GPU renderer is not built (${error}). Run: npm run build:native`;
    studio.show(id, (e) => this.onStudio(e));
    this.widget = new QWidget(host);
    this.behind = { id: BEHIND, window: host };
    this.widget.setVisible(false);
    this.widget.addEventListener(WidgetEventTypes.Paint, () => {
      this.timeRepaint();
      this.paint(this.widget, this.behind);
    });
    host.addEventListener(WidgetEventTypes.Resize, () => this.look());
  }

  /** Animating (for the window, the video, or both). */
  get running(): boolean {
    return this.available && (this.settings.enabled || this.sent || this.views.size > 0);
  }

  /** Shown behind the window (the panels go see-through). */
  get showing(): boolean {
    return this.running && this.settings.enabled;
  }

  /** Shown in the window or another place (not only sent somewhere). */
  get onScreen(): boolean {
    return this.settings.enabled || this.views.size > 0;
  }

  /** Something here follows the tempo, so frames should carry it. */
  get wantsTempo(): boolean {
    const s = this.settings;
    return !!this.trial?.wantsTempo || (this.running && (s.beatSync || s.beatSpeed || s.cycleBeats > 0));
  }

  /** The song's cover is part of the picture now. */
  get wantsCover(): boolean {
    return !!this.trial?.wantsCover || (this.running && (this.settings.cover !== 'off' || this.settings.coverColors));
  }

  /** The current song's cover (an image file's bytes); none when there is no song or no cover. */
  setCover(key: string, file: Buffer | undefined): void {
    if (this.trial?.wantsCover) this.trial.setCover(key, file);
    if (!file) {
      if (this.coverKey) this.studio.post({ t: 'cover', show: this.id, size: 0 });
      this.coverKey = '';
      return;
    }
    if (key === this.coverKey) return;
    this.coverKey = key;
    void this.covers.read(file).then((bgra) => {
      if (this.coverKey !== key) return; // another song meanwhile
      const data = bgra && new Uint8Array(bgra); // a copy to hand over
      this.studio.post({ t: 'cover', show: this.id, data, size: COVER_SIZE }, data ? [data.buffer] : []);
    });
  }

  /** The effects on screen (one or two). */
  get current(): string[] {
    return this.playing.slice(0, this.settings.layers ? 2 : 1);
  }

  /** The effect playing on each layer, whether or not the second is on. */
  get playing(): [string, string] {
    return [...this.names];
  }

  /** Shows an effect now, also when auto-switching has moved on from it. */
  play(layer: LayerIndex, name: string): void {
    if (!EFFECTS[name]) return;
    this.names[layer] = name;
    this.studio.post({ t: 'play', show: this.id, layer, effect: name });
    this.updatePreview();
  }

  /** Applies settings; starts or stops the animation. False if there is nothing to draw it with. */
  configure(s: BackgroundSettings): boolean {
    const old = this.settings;
    this.settings = { ...s, skip: [...s.skip], skip2: s.skip2 && [...s.skip2] };
    // What the show does with them too: said here at once.
    const auto = autoSwitched(s);
    if (EFFECTS[s.effect] && (s.effect !== old.effect || !auto[0])) this.names[0] = s.effect;
    if (EFFECTS[s.effect2] && (s.effect2 !== old.effect2 || !auto[1])) this.names[1] = s.effect2;
    this.studio.post({ t: 'configure', show: this.id, settings: this.settings });
    this.update();
    this.updatePreview();
    return this.available || !s.enabled;
  }

  /**
   * Previews settings in a widget (none: stops): what is set there, with the chosen effect staying on
   * whatever auto-switching does. While the show itself looks just like that, its frames are used.
   */
  setPreview(p: { widget: QWidget; window: QWidget; settings: BackgroundSettings } | undefined): void {
    if (this.preview && this.preview.widget !== p?.widget) this.removeView(this.preview.widget);
    this.preview = p && { ...p, settings: { ...p.settings } };
    this.updatePreview();
  }

  private updatePreview(): void {
    const p = this.preview;
    if (!p) return this.trial?.setOff();
    const s = p.settings;
    const now: BackgroundSettings = { ...this.settings, effect: this.names[0], effect2: this.names[1] };
    const layered = s.layers || now.layers;
    const same = LOOK.every((k) => s[k] === now[k] || (!layered && (k === 'effect2' || k.startsWith('blend'))) || (k === 'coverAmount' && s.cover === 'off') || (k === 'coverColorAmount' && !s.coverColors));
    if (same) {
      this.trial?.setOff();
      if (!this.views.has(p.widget)) this.addView(p.widget, p.window);
      return;
    }
    const wanted = [this.wantsTempo, this.wantsCover].join();
    this.removeView(p.widget);
    const trial = (this.trial ??= new VisualBackground(this.host, this.studio, this.id + 1));
    trial.onLog = (m) => m.startsWith('visuals failed') && this.onLog(m);
    trial.configure({
      ...s, enabled: false, cycleSec: 0, cycleBeats: 0, switchOnBeat: false, switchOrder: 'together', scale: 1, fps: Math.min(30, s.fps),
    });
    if (!trial.views.has(p.widget)) trial.addView(p.widget, p.window);
    if (wanted !== [this.wantsTempo, this.wantsCover].join()) this.onRunning();
  }

  /** Nothing to show any more. */
  private setOff(): void {
    for (const widget of [...this.views.keys()]) this.removeView(widget);
  }

  /** Shows every frame in this widget too, which is in `window` (or is one). False if there is nothing to draw it with. */
  addView(widget: QWidget, window = widget): boolean {
    if (!this.available) return false;
    if (!this.hooked.has(widget)) {
      this.hooked.add(widget);
      widget.addEventListener(WidgetEventTypes.Paint, () => {
        const v = this.views.get(widget);
        if (v) this.paint(widget, v);
      });
      widget.addEventListener(WidgetEventTypes.Resize, () => this.views.has(widget) && this.look());
    }
    if (!this.views.has(widget)) this.views.set(widget, { id: this.nextId++, window });
    this.update();
    return true;
  }

  removeView(widget: QWidget): void {
    const v = this.views.get(widget);
    if (!v) return;
    this.views.delete(widget);
    freeImage(v.image);
    this.update();
  }

  /** Starts or stops for whatever wants frames now. */
  private update(): void {
    const on = this.settings.enabled && this.available;
    if (on && !this.widget.isVisible()) {
      this.widget.setVisible(true);
      this.widget.lower();
    } else if (!on) {
      this.widget.setVisible(false);
      this.drop();
      freeImage(this.behind.image);
      this.behind.image = undefined;
    }
    this.look();
    const { running } = this;
    if (running === this.wasRunning) return;
    this.wasRunning = running;
    if (running) this.looking = setInterval(() => this.look(), LOOK_MS);
    else clearInterval(this.looking);
    this.onRunning();
  }

  /** Tells the studio where the picture can be seen now, and how big: what is out of sight is not drawn. */
  private look(): void {
    const s = this.settings;
    const { host } = this;
    const places: Place[] = [];
    if (s.enabled && this.available) {
      const [w, h] = [host.width(), host.height()];
      if (this.widget.width() !== w || this.widget.height() !== h) {
        this.widget.setGeometry(0, 0, w, h);
        this.widget.lower();
      }
      if (!host.isMinimized() && !(s.pauseUnfocused && !host.isActiveWindow())) places.push({ id: BEHIND, w, h });
    }
    for (const [widget, v] of this.views) if (!v.window.isMinimized()) places.push({ id: v.id, w: widget.width(), h: widget.height() });
    const seen = places.filter((p) => p.w > 0 && p.h > 0);
    const key = JSON.stringify(seen);
    if (key === this.places) return;
    this.places = key;
    this.studio.post({ t: 'places', show: this.id, places: seen });
  }

  /** Stops for good (on quit). */
  destroy(): void {
    this.trial?.destroy();
    this.views.clear();
    clearInterval(this.looking);
    this.widget.setVisible(false);
    this.drop();
    this.studio.post({ t: 'destroy', show: this.id });
    this.covers.dispose();
  }

  /** Audio for the next frames. Comes right after the meters got theirs. */
  push(f: VisualFrame, dt: number): void {
    this.trial?.push(f, dt);
    if (!this.running) return;
    const { rms, spectrum, wave, tempo } = f;
    this.studio.post({ t: 'audio', show: this.id, frame: { rms, spectrum, wave, tempo }, dt });
    this.lastPush = performance.now();
    this.showWaiting();
  }

  private onStudio(e: ShowEvent): void {
    switch (e.e) {
      case 'started':
        this.renderer = e.renderer;
        return this.onLog(`visuals: ${e.renderer}`);
      case 'sent':
        this.sent = e.on;
        return this.update();
      case 'effects': {
        const changed = e.names.join() !== this.names.join();
        this.names = e.names;
        if (!changed) return;
        this.updatePreview();
        return this.onEffect();
      }
      case 'failed':
        this.onLog(`visuals failed: ${e.why}`);
        this.settings.enabled = false;
        this.sent = false;
        this.places = '[]';
        this.setOff();
        this.update();
        return this.onFailed();
      case 'frame':
        return this.onFrame(e);
    }
  }

  private onFrame(e: Frame): void {
    if (e.place.id !== BEHIND) {
      for (const [widget, v] of this.views) if (v.id === e.place.id) this.take(e, v, widget);
      return;
    }
    if (!this.settings.enabled) return;
    this.waiting = e;
    // A new picture behind the panels repaints everything on top of it, and so do the meters: both
    // at once costs half as much. Without audio there are no meters to wait for.
    const meters = performance.now() - this.lastPush < 100;
    if (!meters || (this.settings.fps > 30 && this.repaintMs < QUICK_MS)) return this.showWaiting();
    this.late ??= setTimeout(() => this.showWaiting(), 60);
  }

  private showWaiting(): void {
    const e = this.waiting;
    this.drop();
    if (e) this.take(e, this.behind, this.widget);
  }

  private drop(): void {
    this.waiting = undefined;
    clearTimeout(this.late);
    this.late = undefined;
  }

  /** Copies a frame out of the shared memory and shows it. */
  private take({ place, pixels, seq }: Frame, v: View, widget: QWidget): void {
    freeImage(v.image);
    v.image = QImage.fromBuffer(Buffer.from(pixels), place.w, place.h, QImageFormat.RGB32);
    this.studio.post({ t: 'taken', show: this.id, place: place.id, seq });
    widget.update();
  }

  /** Measures a repaint of the window: this widget is painted first, and what follows comes after it. */
  private timeRepaint(): void {
    if (this.timing) return;
    this.timing = true;
    const start = performance.now();
    setImmediate(() => {
      this.timing = false;
      this.repaintMs += (performance.now() - start - this.repaintMs) * 0.1;
    });
  }

  private paint(widget: QWidget, { image: img }: View): void {
    if (!img && widget === this.widget) return; // what is behind it shows
    const p = new QPainter(widget);
    try {
      const w = widget.width();
      const h = widget.height();
      if (!img) return p.fillRect(0, 0, w, h, BLACK);
      const iw = img.width();
      const ih = img.height();
      if (iw === w && ih === h) p.drawImage(0, 0, img, 0, 0, w, h);
      else {
        // Made for another size (it is being resized): fill the widget without stretching, cropping the overflow.
        const k = Math.max(w / iw, h / ih);
        const sw = Math.min(iw, Math.ceil(w / k));
        const sh = Math.min(ih, Math.ceil(h / k));
        p.setRenderHint(RenderHint.SmoothPixmapTransform, true);
        p.scale(k, k);
        p.drawImage(0, 0, img, Math.floor((iw - sw) / 2), Math.floor((ih - sh) / 2), sw, sh);
      }
    } finally {
      p.end();
    }
  }
}
