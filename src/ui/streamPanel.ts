import { QWidget, QLabel, QPushButton, QComboBox, QBoxLayout, QScrollArea, QSlider, Direction, Orientation, ScrollBarPolicy, WidgetEventTypes, WidgetAttribute } from '@nodegui/nodegui';
import { dragHandle, setPaneSize, type PaneSizes } from './handle';
import { ElidedLabel } from './elide';
import { C } from './theme';
import { LevelMeter, LoudnessMeter, SpectrumAnalyzer, Spectrogram, Goniometer, XYScope, Waveform, Oscilloscope } from './meters';
import { PanelGrid, defaultLayout } from './panelGrid';
import { HealthPanel } from './healthPanel';
import { VISUALIZER_NAMES, type HealthInfo, type StreamStatsInfo, type MeterFrame, type PanelLayout, type Phase, type SpectrogramSettings, type VisualizerId } from './types';

/** Bitrate choices, kbps. 510 is the Opus maximum for stereo; mono is capped at 256. */
const BITRATES = [32, 48, 64, 96, 128, 160, 192, 224, 256, 320, 384, 448, 510];

/** Gain slider range and step: -30..+48 dB in 0.5 dB steps (slider units are half dB). */
const GAIN_MIN_DB = -30;
const GAIN_MAX_DB = 48;

const PHASE_COLORS = (): Record<Phase, string> => ({ idle: C.muted, connecting: C.yellow, streaming: C.green, error: C.red });

function box(dir: Direction, margin = 0, spacing = 6, ...children: (QWidget | [QWidget, number])[]): QWidget {
  const w = new QWidget();
  const l = new QBoxLayout(dir);
  l.setContentsMargins(margin, margin, margin, margin);
  l.setSpacing(spacing);
  for (const c of children) Array.isArray(c) ? l.addWidget(c[0], c[1]) : l.addWidget(c);
  w.setLayout(l);
  return w;
}

function text(t: string, id?: string): QLabel {
  const l = new QLabel();
  l.setText(t);
  if (id) l.setObjectName(id);
  return l;
}

/**
 * A titled card. With onExpand, the title row gets an Expand link and double-click expands too.
 * Returns the card and its title row (the grip for moving it).
 */
function titled(title: string, content: QWidget, onExpand?: () => void): { card: QWidget; head: QWidget } {
  const caption = text(title.toUpperCase(), 'caption');
  let head: QWidget = caption;
  if (onExpand) {
    const expand = new QPushButton();
    expand.setText('Expand');
    expand.setObjectName('cardLink');
    expand.setToolTip('Fill the window with this view (double-click works too, Esc returns)');
    expand.addEventListener('clicked', onExpand);
    head = box(Direction.LeftToRight, 0, 4, [caption, 1], expand);
  }
  const c = box(Direction.TopToBottom, 3, 1, head, [content, 1]);
  c.setObjectName('card');
  if (onExpand) c.addEventListener(WidgetEventTypes.MouseButtonDblClick, onExpand);
  return { card: c, head };
}

function card(title: string, content: QWidget): QWidget {
  return titled(title, content).card;
}

type Meter = { readonly widget: QWidget; push(f: MeterFrame, dt: number): void };

const NEW_METER: Record<VisualizerId, () => Meter> = {
  rms: () => new LevelMeter('rms'),
  loudness: () => new LoudnessMeter(),
  spectrum: () => new SpectrumAnalyzer(),
  scope: () => new Oscilloscope(),
  xy: () => new XYScope(),
  waveform: () => new Waveform(),
  spectrogram: () => new Spectrogram('expanded'),
  goniometer: () => new Goniometer(),
};

const HEALTH_DEFAULT = 168;

/** Right side: target, input settings, meters and stream health. */
export class StreamPanel {
  readonly widget: QWidget;

  onDeviceChanged: (device: string) => void = () => {};
  onDownloadUpdate: () => void = () => {};
  onDismissUpdate: () => void = () => {};
  onRefreshDevices: () => void = () => {};
  onBitrateChanged: (kbps: number) => void = () => {};
  onGainChanged: (db: number) => void = () => {};
  /** A pane was resized by dragging; sizes holds every pane size to save. */
  onSizesChanged: (sizes: PaneSizes) => void = () => {};
  /** Panels were moved or resized by dragging. */
  onLayoutChanged: (layout: PanelLayout) => void = () => {};
  /** A visualizer was expanded to fill the window (true) or returned (false). */
  onFocusChanged: (on: boolean) => void = () => {};

  /** The expanded view: one visualizer filling the window, with a Back button. */
  readonly focusView: QWidget;

  private title = new ElidedLabel();
  private status = text('');
  private devices = new QComboBox();
  private bitrate = new QComboBox();
  private fillingBitrate = false;
  private gain = new QSlider();
  private gainLabel = text('');
  private fillingGain = false;
  private peak = new LevelMeter('peak');
  private meters: Record<VisualizerId, Meter>;
  private cards: Record<VisualizerId, QWidget>;
  private visible = new Set<VisualizerId>();
  private health = new HealthPanel();
  private bitrateNote = new QLabel();
  private banner = new QLabel();
  private notice: QWidget;
  private noticeText = text('');
  private update: QWidget;
  private updateText = text('');
  private noticeButton = new QPushButton();
  private noticeDismiss = new QPushButton();
  private noticeAction?: () => void;
  private noticeTimer?: NodeJS.Timeout;
  private lastPhase: [Phase, string] = ['idle', 'Not connected'];
  private lastFrame = 0;
  private fillingDevices = false;
  private sizes: PaneSizes = {};
  private grid: PanelGrid;
  private hasLayout = false;
  private focusTitle = new ElidedLabel();
  private focusBox!: QBoxLayout;
  private focusMeters = new Map<VisualizerId, Meter>();
  private focused: VisualizerId | undefined;
  private sgExpanded?: SpectrogramSettings;
  private spectrumColored = false;
  private trails = 0;
  private xyTrails = 1;
  private waveMs = 2000;
  private scopeMs = 40;
  private scopeTrails = 1;
  /** Which visualizer fills the window (undefined when none). */
  onExpandedChanged: (id: VisualizerId | undefined) => void = () => {};
  private healthHandle!: QWidget;

  constructor() {
    const refresh = new QPushButton();
    refresh.setText('Rescan');
    refresh.setToolTip('Rescan audio devices');
    this.title.setObjectName('title');
    this.devices.setMinimumWidth(60);
    this.devices.setMinimumContentsLength(6);
    for (const k of BITRATES) this.bitrate.addItem(undefined, k === 510 ? '510 kbps (max)' : `${k} kbps`);
    this.bitrate.setMaxVisibleItems(BITRATES.length);
    this.bitrate.setToolTip('Opus bitrate. 510 kbps is the Opus maximum for stereo; mono is capped at 256.');

    const rms = new LevelMeter('rms');
    const loudness = new LoudnessMeter();
    const spectrum = new SpectrumAnalyzer();
    const spectrogram = new Spectrogram('card');
    const gonio = new Goniometer();
    const xy = new XYScope();
    const waveform = new Waveform();
    const scope = new Oscilloscope();
    this.meters = { rms, loudness, spectrum, scope, xy, waveform, spectrogram, goniometer: gonio };
    const heads = {} as Record<VisualizerId, QWidget>;
    this.cards = {} as Record<VisualizerId, QWidget>;
    for (const id of Object.keys(this.meters) as VisualizerId[]) {
      const t = titled(VISUALIZER_NAMES[id], this.meters[id].widget, () => this.expand(id));
      this.cards[id] = t.card;
      heads[id] = t.head;
    }

    const header = box(Direction.TopToBottom, 0, 0, this.title, this.status);
    this.bitrateNote.setObjectName('small');
    this.bitrateNote.setVisible(false);
    const settings = box(Direction.LeftToRight, 0, 4,
      text('Input'), [this.devices, 1], refresh, text('Bitrate'), this.bitrate, this.bitrateNote);

    // Gain: what the people in the call hear, before the meters (so CLIP shows overdriving).
    this.gain.setOrientation(Orientation.Horizontal);
    this.gain.setRange(GAIN_MIN_DB * 2, GAIN_MAX_DB * 2);
    this.gain.setSingleStep(1);
    this.gain.setPageStep(12);
    this.gain.setToolTip('Volume for the people in the call. The meters show the result.');
    this.gainLabel.setFixedWidth(52);
    const resetGain = new QPushButton();
    resetGain.setText('0 dB');
    resetGain.setObjectName('link');
    resetGain.setToolTip('Reset gain to 0 dB');
    const gainRow = box(Direction.LeftToRight, 0, 4, text('Gain'), [this.gain, 1], this.gainLabel, resetGain);
    this.gain.addEventListener('valueChanged', (v) => {
      this.showGainLabel(v / 2);
      if (!this.fillingGain) this.onGainChanged(v / 2);
    });
    resetGain.addEventListener('clicked', () => this.gain.setValue(0));
    this.setGain(0);

    // Visualizer panels: moved by dragging their titles, resized by the bars between them.
    this.grid = new PanelGrid(this.cards, heads);
    this.grid.onChanged = (layout) => this.onLayoutChanged(layout);
    const visualizers = this.grid.widget;
    const scroll = new QScrollArea();
    scroll.setWidgetResizable(true);
    scroll.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    scroll.setWidget(visualizers);

    this.banner.setObjectName('banner');
    this.banner.setWordWrap(true);
    this.banner.setVisible(false);
    this.noticeText.setWordWrap(true);
    this.noticeButton.addEventListener('clicked', () => this.noticeAction?.());
    this.noticeDismiss.setText('Dismiss');
    this.noticeDismiss.addEventListener('clicked', () => this.setNotice());
    this.notice = box(Direction.LeftToRight, 4, 6, [this.noticeText, 1], this.noticeButton, this.noticeDismiss);
    this.notice.setObjectName('notice');
    this.notice.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    this.notice.setVisible(false);
    const download = new QPushButton();
    download.setText('Download');
    download.addEventListener('clicked', () => this.onDownloadUpdate());
    const later = new QPushButton();
    later.setText('Dismiss');
    later.setToolTip('Hide this until there is another new version');
    later.addEventListener('clicked', () => this.onDismissUpdate());
    this.updateText.setWordWrap(true);
    this.update = box(Direction.LeftToRight, 4, 6, [this.updateText, 1], download, later);
    this.update.setObjectName('update');
    this.update.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    this.update.setVisible(false);
    // Title, warnings and input settings share one backing (see-through over the animated background).
    const top = box(Direction.TopToBottom, 3, 4, header, this.banner, this.notice, this.update, settings, gainRow);
    top.setObjectName('topCard');
    top.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    const left = box(Direction.TopToBottom, 0, 4, top, card('Peak', this.peak.widget), [scroll, 1]);
    left.setMinimumWidth(200);
    const healthHandle = dragHandle({
      axis: 'x', target: this.health.widget, side: -1, min: 110,
      room: () => left.width() - 200,
      onResize: (px, done) => this.sized('health', px, done),
    });
    this.healthHandle = healthHandle;
    setPaneSize(this.health.widget, 'x', HEALTH_DEFAULT);
    this.widget = box(Direction.LeftToRight, 6, 0, [left, 1], healthHandle, this.health.widget);
    this.widget.setObjectName('main');

    // Expanded view: title, Back, and the expanded visualizer (one instance per kind, kept).
    const back = new QPushButton();
    back.setText('Back');
    back.setToolTip('Return (Esc)');
    back.addEventListener('clicked', () => this.collapse());
    this.focusTitle.setObjectName('title');
    const bar = box(Direction.LeftToRight, 0, 6, [this.focusTitle, 1], back);
    this.focusView = new QWidget();
    this.focusView.setObjectName('focus');
    this.focusBox = new QBoxLayout(Direction.TopToBottom);
    this.focusBox.setContentsMargins(8, 6, 8, 8);
    this.focusBox.setSpacing(6);
    this.focusBox.addWidget(bar);
    this.focusView.setLayout(this.focusBox);
    this.focusView.setVisible(false);
    this.focusView.addEventListener(WidgetEventTypes.MouseButtonDblClick, () => this.collapse());

    refresh.addEventListener('clicked', () => this.onRefreshDevices());
    this.devices.addEventListener('currentIndexChanged', (i) => {
      if (!this.fillingDevices && i >= 0) this.onDeviceChanged(this.devices.itemText(i));
    });
    this.bitrate.addEventListener('currentIndexChanged', (i) => {
      if (!this.fillingBitrate && i >= 0) this.onBitrateChanged(BITRATES[i]);
    });

    this.grid.set({ rows: [], locked: false });
    this.setPhase('idle', 'Not connected');
  }

  /** Applies saved pane sizes (missing ones keep their defaults). */
  setSizes(sizes: PaneSizes): void {
    this.sizes = { ...sizes };
    setPaneSize(this.health.widget, 'x', this.sizes.health ?? HEALTH_DEFAULT);
  }

  private sized(key: string, px: number, done: boolean): void {
    this.sizes[key] = px;
    if (done) this.onSizesChanged({ ...this.sizes });
  }

  /** Places the panels (from a saved layout, or a preset). */
  setLayout(layout: PanelLayout): void {
    this.hasLayout = true;
    this.grid.set(layout);
    this.visible = new Set(this.grid.ids());
  }

  layout(): PanelLayout {
    return this.grid.get();
  }

  /** Stops (or allows) moving and resizing the panels. */
  setLocked(on: boolean): void {
    this.grid.setLocked(on);
  }

  /** Fills the window with one visualizer (a second instance, so the card keeps its state). */
  expand(id: VisualizerId): void {
    if (this.focused === id) return;
    let m = this.focusMeters.get(id);
    if (!m) {
      m = NEW_METER[id]();
      if (m instanceof Spectrogram && this.sgExpanded) m.configure(this.sgExpanded);
      if (m instanceof SpectrumAnalyzer) m.setColored(this.spectrumColored);
      if (m instanceof Goniometer) m.setTrails(this.trails);
      if (m instanceof XYScope) m.setTrails(this.xyTrails);
      if (m instanceof Waveform) m.setWindow(this.waveMs);
      if (m instanceof Oscilloscope) {
        m.setWindow(this.scopeMs);
        m.setTrails(this.scopeTrails);
      }
      this.focusBox.addWidget(m.widget, 1);
      this.focusMeters.set(id, m);
    }
    for (const [k, other] of this.focusMeters) other.widget.setVisible(k === id);
    this.focusTitle.setText(VISUALIZER_NAMES[id]);
    this.focused = id;
    this.onFocusChanged(true);
    this.onExpandedChanged(id);
  }

  /** Resolution, speed, history and floor of the card and the expanded spectrograms. */
  setSpectrogramSettings(card: SpectrogramSettings, expanded: SpectrogramSettings): void {
    (this.meters.spectrogram as Spectrogram).configure(card);
    this.sgExpanded = expanded;
    const big = this.focusMeters.get('spectrogram');
    if (big instanceof Spectrogram) big.configure(expanded);
  }

  /** Colors the spectrum analyzer's bars by frequency band. */
  setSpectrumColors(on: boolean): void {
    this.spectrumColored = on;
    (this.meters.spectrum as SpectrumAnalyzer).setColored(on);
    const big = this.focusMeters.get('spectrum');
    if (big instanceof SpectrumAnalyzer) big.setColored(on);
  }

  /** Goniometer persistence: 0 off, 1 short, 2 long. */
  setGoniometerTrails(level: number): void {
    this.trails = level;
    for (const m of [this.meters.goniometer, this.focusMeters.get('goniometer')]) if (m instanceof Goniometer) m.setTrails(level);
  }

  /** X-Y oscilloscope persistence: 0 off, 1 short, 2 long. */
  setXYTrails(level: number): void {
    this.xyTrails = level;
    for (const m of [this.meters.xy, this.focusMeters.get('xy')]) if (m instanceof XYScope) m.setTrails(level);
  }

  /** Time across the waveform view, ms. */
  setWaveformWindow(ms: number): void {
    this.waveMs = ms;
    for (const m of [this.meters.waveform, this.focusMeters.get('waveform')]) if (m instanceof Waveform) m.setWindow(ms);
  }

  /** Redraws with the current theme and meter colors. */
  refreshTheme(): void {
    this.setPhase(...this.lastPhase);
    this.health.refreshTheme();
    this.setGoniometerTrails(this.trails); // restarts the trails on the new background
    this.setXYTrails(this.xyTrails);
    for (const m of [this.meters.scope, this.focusMeters.get('scope')]) if (m instanceof Oscilloscope) m.reset();
    for (const m of [this.peak, ...Object.values(this.meters), ...this.focusMeters.values()]) m.widget.update();
  }

  /** Oscilloscope afterglow: 0 off, 1 short, 2 long. */
  setScopeTrails(level: number): void {
    this.scopeTrails = level;
    for (const m of [this.meters.scope, this.focusMeters.get('scope')]) if (m instanceof Oscilloscope) m.setTrails(level);
  }

  /** Time across the oscilloscope, ms. */
  setScopeWindow(ms: number): void {
    this.scopeMs = ms;
    for (const m of [this.meters.scope, this.focusMeters.get('scope')]) if (m instanceof Oscilloscope) m.setWindow(ms);
  }

  get expandedId(): VisualizerId | undefined {
    return this.focused;
  }

  collapse(): void {
    if (!this.focused) return;
    this.focused = undefined;
    this.onFocusChanged(false);
    this.onExpandedChanged(undefined);
  }

  get isExpanded(): boolean {
    return !!this.focused;
  }

  setTarget(name: string | null): void {
    this.title.setText(name ?? 'Not in a channel');
  }

  setPhase(phase: Phase, message: string): void {
    this.lastPhase = [phase, message];
    this.status.setText(`● ${message}`);
    this.status.setStyleSheet(`color: ${PHASE_COLORS()[phase]};`);
  }

  /** The red warning under the title while a moderator has this account muted or deafened. */
  setServerMuted(muted: boolean, deafened: boolean): void {
    this.banner.setVisible(muted);
    this.banner.setText(deafened
      ? 'Server deafened by a moderator: nobody in the call can hear you.'
      : 'Server muted by a moderator: nobody in the call can hear you.');
  }

  /** The blue-purple line about a newer version; none hides it. */
  setUpdate(message?: string): void {
    this.updateText.setText(message ?? '');
    this.update.setVisible(!!message);
  }

  /**
   * The yellow notice under the title (rejoining after a restart, and how that went). With hideAfterMs
   * it goes away by itself; undefined text hides it.
   */
  setNotice(message?: string, o: { button?: [string, () => void]; hideAfterMs?: number } = {}): void {
    clearTimeout(this.noticeTimer);
    this.notice.setVisible(!!message);
    this.noticeText.setText(message ?? '');
    this.noticeAction = o.button?.[1];
    this.noticeButton.setVisible(!!o.button);
    this.noticeButton.setText(o.button?.[0] ?? '');
    if (message && o.hideAfterMs) this.noticeTimer = setTimeout(() => this.setNotice(), o.hideAfterMs);
  }

  /** Notes when the channel's bitrate holds sending below the picked bitrate (Force channel bitrate). */
  setSendingBitrate(sending: number, picked: number): void {
    const capped = sending < picked;
    this.bitrateNote.setVisible(capped);
    this.bitrateNote.setText(capped ? `sending ${sending}` : '');
    this.bitrateNote.setToolTip(capped
      ? `Force channel bitrate is on: this channel is set to ${sending} kbps, so that is sent. `
        + `Your ${picked} kbps is the most it will use.`
      : '');
  }

  setDevices(list: string[], selected?: string): void {
    this.fillingDevices = true;
    this.devices.clear();
    for (const d of list) this.devices.addItem(undefined, d);
    const i = selected ? list.indexOf(selected) : -1;
    this.devices.setCurrentIndex(i);
    this.fillingDevices = false;
  }

  setGain(db: number): void {
    this.fillingGain = true;
    this.gain.setValue(Math.round(db * 2));
    this.fillingGain = false;
    this.showGainLabel(db);
  }

  private showGainLabel(db: number): void {
    this.gainLabel.setText(`${db > 0 ? '+' : db < 0 ? '−' : ''}${Math.abs(db).toFixed(1)} dB`);
  }

  /** Selects the closest choice and returns it (older configs could hold any value from 32 to 510). */
  setBitrate(kbps: number): number {
    let best = 0;
    BITRATES.forEach((k, i) => {
      if (Math.abs(k - kbps) < Math.abs(BITRATES[best] - kbps)) best = i;
    });
    this.fillingBitrate = true;
    this.bitrate.setCurrentIndex(best);
    this.fillingBitrate = false;
    return BITRATES[best];
  }

  /** Shows these visualizers (new ones get a row at the bottom). An older config without a layout gets the usual one. */
  setVisualizers(ids: VisualizerId[]): void {
    if (!this.hasLayout) {
      this.hasLayout = true;
      this.grid.set(defaultLayout(ids, this.sizes));
    } else {
      this.grid.setVisible(ids);
    }
    this.visible = new Set(this.grid.ids());
  }

  setHealthVisible(on: boolean): void {
    this.health.widget.setVisible(on);
    this.healthHandle.setVisible(on);
  }

  pushFrame(f: MeterFrame): void {
    const now = performance.now();
    const dt = this.lastFrame ? Math.min(0.25, (now - this.lastFrame) / 1000) : 1 / 30;
    this.lastFrame = now;
    this.peak.push(f, dt);
    for (const id of this.visible) this.meters[id].push(f, dt);
    if (this.focused) this.focusMeters.get(this.focused)!.push(f, dt);
  }

  setHealth(h?: HealthInfo): void {
    this.health.update(h);
  }

  /** The screenshare section of the health panel (undefined hides it). */
  setStreamStats(s?: StreamStatsInfo): void {
    this.health.setStream(s);
  }
}
