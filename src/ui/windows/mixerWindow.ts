import {
  AlignmentFlag, Direction, Orientation, QAction, QBoxLayout, QComboBox, QIcon, QLabel, QLineEdit, QMenu, QPainter, QPushButton, QScrollArea, QSlider, QWidget,
  ScrollBarPolicy, WidgetAttribute, WidgetEventTypes,
} from '@nodegui/nodegui';
import { asioChannels, asioId, audioKind, audioName, audioParts, DEFAULT_OUTPUT, MOST_STRIPS, sameAudio, STRIP_GAIN, type AudioKind, type MixerStrip, type MonitorSettings } from '../../shared';
import { ElidedLabel } from '../common/elide';
import { AUDIO_KINDS, type AudioChoice, type MonitorState, type StripLevels, type StripState } from '../common/types';
import { Canvas, SMALL } from '../views/canvas';
import { look } from '../views/colors';
import { FallingLevels, FLOOR } from '../views/falling';

const STRIP_WIDTH = 132;
const STATES: Record<StripState['state'], string> = { starting: 'Starting…', open: 'Capturing', waiting: 'Waiting', error: 'Error' };

function text(id = ''): QLabel {
  const l = new QLabel();
  if (id) l.setObjectName(id);
  return l;
}
function button(name: string, tip: string, onClick: () => void, id = ''): QPushButton {
  const b = new QPushButton();
  b.setText(name);
  b.setToolTip(tip);
  if (id) b.setObjectName(id);
  b.addEventListener('clicked', onClick);
  return b;
}
function box(dir: Direction, spacing: number, margin: number, ...items: (QWidget | [QWidget, number])[]): QWidget {
  const w = new QWidget();
  const l = new QBoxLayout(dir);
  l.setContentsMargins(margin, margin, margin, margin);
  l.setSpacing(spacing);
  for (const i of items) Array.isArray(i) ? l.addWidget(i[0], i[1]) : l.addWidget(i);
  w.setLayout(l);
  return w;
}

/** Two upright level bars with a peak line. */
class StripMeter extends Canvas {
  private readonly falling = new FallingLevels();

  constructor() {
    super(120);
    this.widget.setFixedWidth(40);
  }

  push(): void {}

  set(peaks: [number, number] | undefined, dt: number): void {
    if (this.falling.push(peaks, dt)) this.widget.update(); // (silent strips are not painted)
  }

  protected draw(p: QPainter, _w: number, h: number): void {
    const { level, hold } = this.falling;
    const y = (db: number) => 4 + (Math.min(0, db) / FLOOR) * (h - 8);
    for (const ch of [0, 1]) {
      const x = ch * 9;
      p.fillRect(x, 4, 8, h - 8, look.trough);
      for (const [lo, hi, c] of look.zones) {
        const end = Math.min(level[ch], hi);
        if (end > lo) p.fillRect(x, y(end), 8, y(lo) - y(end), c);
      }
      if (hold[ch] > FLOOR) p.fillRect(x, y(hold[ch]), 8, 1, hold[ch] > -0.1 ? look.zones[2][2] : look.label);
    }
    p.setFont(SMALL);
    p.setPen(look.label);
    for (const db of [0, -12, -24, -36, -48]) p.drawText(20, y(db) + 4, String(db));
  }
}

/** The controls of one strip. Made once and used again for whichever strip is in its place. */
class StripView {
  readonly widget: QWidget;
  readonly meter = new StripMeter();
  strip?: MixerStrip;
  private readonly kind = text();
  private readonly name = new QLineEdit();
  private readonly state = new ElidedLabel();
  private readonly channels = new QComboBox();
  private channelIds: string[] = [];
  private channelNames?: string[];
  private listed = '';
  private readonly fader = new QSlider();
  private readonly gain = button('', 'Back to 0 dB', () => this.change({ gainDb: 0 }), 'link');
  private readonly pan = new QSlider();
  private readonly panText = button('', 'Back to the center', () => this.change({ pan: 0 }), 'link');
  private readonly mute = this.toggle('M', 'Mute', 'stripMute', (mute) => this.change({ mute }));
  private readonly solo = this.toggle('S', 'Solo: only soloed strips are heard', 'stripSolo', (solo) => this.change({ solo }));
  private readonly mono = this.toggle('Mono', 'Both channels in the middle', 'stripMono', (mono) => this.change({ mono }));
  private readonly listen = this.toggle('Monitor', '', 'stripListen', (listen) => this.change({ listen }));
  private filling = false;

  constructor(private readonly onChange: (id: string, change: Partial<MixerStrip>) => void, onRemove: (id: string) => void) {
    this.kind.setAlignment(AlignmentFlag.AlignCenter);
    this.name.setMaxLength(60);
    this.name.addEventListener('textChanged', (name) => this.change({ name: name.trim() }));
    this.state.setObjectName('small');
    this.channels.setToolTip('Channels of the ASIO driver');
    this.channels.setMinimumContentsLength(4);
    this.channels.addEventListener('currentIndexChanged', (i) => {
      const source = this.channelIds[i];
      if (source) this.change({ source });
    });
    this.fader.setOrientation(Orientation.Vertical);
    this.fader.setRange(STRIP_GAIN.min * 2, STRIP_GAIN.max * 2);
    this.fader.setPageStep(6);
    this.fader.setMinimumHeight(120);
    this.fader.addEventListener('valueChanged', (v) => this.change({ gainDb: v / 2 }));
    this.pan.setOrientation(Orientation.Horizontal);
    this.pan.setRange(-20, 20);
    this.pan.setToolTip('Left and right');
    this.pan.addEventListener('valueChanged', (v) => this.change({ pan: v / 20 }));
    this.gain.setFixedWidth(52);
    this.panText.setFixedWidth(38);
    this.widget = box(Direction.TopToBottom, 4, 6, this.kind, this.name, this.state, this.channels,
      [box(Direction.LeftToRight, 4, 0, this.meter.widget, [this.fader, 1]), 1],
      box(Direction.LeftToRight, 4, 0, [text(), 1], this.gain),
      box(Direction.LeftToRight, 4, 0, [this.pan, 1], this.panText),
      box(Direction.LeftToRight, 3, 0, this.mute, this.solo, [this.mono, 1]), this.listen,
      button('Remove', 'Take this strip out of the mixer', () => this.strip && onRemove(this.strip.id)));
    this.widget.setObjectName('card');
    this.widget.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    this.widget.setFixedWidth(STRIP_WIDTH);
  }

  show(s: MixerStrip, state?: StripState, blocked = false): void {
    this.filling = true;
    if (this.strip?.source !== s.source) {
      const kind = AUDIO_KINDS[audioKind(s.source)];
      this.kind.setText(kind.label.toUpperCase());
      this.kind.setStyleSheet(`background: ${kind.color}; color: #ffffff; font-size: 7pt; font-weight: 600; border-radius: 2px; padding: 2px;`);
      this.name.setPlaceholderText(audioKind(s.source) === 'asio' ? audioParts(s.source).key : audioName(s.source));
      this.name.setToolTip(`${kind.label}: ${audioName(s.source)}\nType here to give the strip a name of your own.`);
    }
    // (Setting the text while typing would move the cursor.)
    if (this.name.text().trim() !== s.name || this.strip?.id !== s.id) this.name.setText(s.name);
    this.strip = s;
    this.fader.setValue(Math.round(s.gainDb * 2));
    this.gain.setText(s.gainDb <= STRIP_GAIN.min ? 'Off' : `${s.gainDb > 0 ? '+' : ''}${s.gainDb.toFixed(1)} dB`);
    this.pan.setValue(Math.round(s.pan * 20));
    this.panText.setText(s.pan === 0 ? 'Center' : `${s.pan < 0 ? 'L' : 'R'} ${Math.round(Math.abs(s.pan) * 100)}`);
    this.mute.setChecked(s.mute);
    this.solo.setChecked(s.solo);
    this.mono.setChecked(s.mono);
    this.listen.setChecked(s.listen);
    this.showState(state, blocked);
    this.filling = false;
    this.widget.setVisible(true);
  }

  /** `blocked`: it captures the output that the monitor plays on. */
  showState(state: StripState = { state: 'starting', message: '' }, blocked = false): void {
    const { listen } = this.strip!;
    const app = audioKind(this.strip!.source) === 'app';
    this.state.setText(state.state !== 'open' ? state.message || STATES[state.state]
      : listen && blocked ? 'Not monitored: it captures the monitor output' : listen && app ? 'Monitored: you may hear it twice' : STATES.open);
    this.listen.setEnabled(!blocked || listen); // (can always be switched off)
    this.listen.setToolTip(blocked ? 'This strip captures the output that the monitor plays on, so it would go round in circles'
      : `Hear this strip on the monitor output, also while it is muted.${app ? ' If the app plays on that output too, you hear it twice.' : ''}`);
    const asio = !!this.strip && audioKind(this.strip.source) === 'asio';
    this.channels.setVisible(asio);
    if (asio) this.showChannels(state.channels);
  }

  hide(): void {
    this.strip = undefined;
    this.widget.setVisible(false);
  }

  /** The pairs and the single channels of an ASIO driver. How many it has is known once it was opened. */
  private showChannels(names?: string[]): void {
    const { source } = this.strip!;
    const driver = audioParts(source).key;
    if (!names && this.channelIds.some((id) => audioParts(id).key === driver)) names = this.channelNames;
    const key = JSON.stringify([source, names]);
    if (key === this.listed) return;
    this.listed = key;
    this.channelNames = names;
    const [l, r] = asioChannels(source);
    const count = names?.length ?? 0;
    const label = (i: number) => (names?.[i] ? ` (${names[i]})` : '');
    const list: [string, string][] = [];
    for (let i = 0; i + 1 < count; i += 2) list.push([asioId(driver, i, i + 1), `${i + 1} and ${i + 2}${label(i)}`]);
    for (let i = 0; i < count; i++) list.push([asioId(driver, i, -1), `Only ${i + 1}${label(i)}`]);
    if (!list.some(([id]) => id === source)) list.push([source, r < 0 ? `Only ${l + 1}` : `${l + 1} and ${r + 1}`]);
    const was = this.filling;
    this.filling = true;
    this.channels.clear();
    this.channelIds = list.map(([id]) => id);
    for (const [, name] of list) this.channels.addItem(undefined, name);
    this.channels.setCurrentIndex(this.channelIds.indexOf(source));
    this.filling = was;
  }

  private toggle(name: string, tip: string, id: string, change: (on: boolean) => void): QPushButton {
    const b = button(name, tip, () => change(b.isChecked()), id);
    b.setCheckable(true);
    return b;
  }

  private change(change: Partial<MixerStrip>): void {
    if (!this.filling && this.strip) this.onChange(this.strip.id, change);
  }
}

/** The mixer: a strip for each source, side by side. They are added from a menu that is sorted by kind. */
export class MixerWindow {
  readonly widget = new QWidget();
  onChanged: (strips: MixerStrip[]) => void = () => {};
  onAdd: (source: string) => void = () => {};
  onMonitor: (monitor: MonitorSettings) => void = () => {};
  /** Make the mixer the input. */
  onUse: () => void = () => {};
  /** Opened or closed. */
  onOpen: (open: boolean) => void = () => {};

  private strips: MixerStrip[] = [];
  private states: Record<string, StripState> = {};
  private sources: AudioChoice[] = [];
  private readonly views: StripView[] = [];
  private monitor: MonitorSettings = { device: '', volume: 100 };
  private monitorState: MonitorState = { blocked: [], twice: false };
  private monitorIds: string[] = [];
  private monitorKey = '';
  private readonly outputs = new QComboBox();
  private readonly volume = new QSlider();
  private readonly volumeText = text();
  private readonly monitorText = new ElidedLabel();
  private filling = false;
  private readonly row = new QBoxLayout(Direction.LeftToRight);
  private readonly add = new QPushButton();
  private readonly empty = text('muted');
  private readonly notice = new QWidget();
  private readonly noticeText = text();
  private readonly mix = new StripMeter();
  private readonly mixText = text('small');
  private mixShown = '';
  /** Menus made for the Add button (kept: one dropped while Qt still holds it crashes). */
  private readonly kept: (QMenu | QAction)[] = [];
  private menuKey = '';
  private open = false;
  private last = 0;

  constructor(icon?: QIcon) {
    const w = this.widget;
    w.setObjectName('main');
    w.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    w.setWindowTitle('Mixer');
    if (icon) w.setWindowIcon(icon);
    w.setMinimumSize(420, 400);
    w.resize(760, 460);
    w.addEventListener(WidgetEventTypes.Close, () => this.closed());

    this.notice.setObjectName('notice');
    this.notice.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    const nl = new QBoxLayout(Direction.LeftToRight);
    nl.setContentsMargins(10, 4, 10, 4);
    nl.addWidget(this.noticeText, 1);
    nl.addWidget(button('Use the mixer', 'Makes the mixer the input', () => this.onUse()));
    this.notice.setLayout(nl);
    this.noticeText.setWordWrap(true);

    this.add.setText('Add source');
    this.add.setObjectName('primary');
    const hint = text('muted');
    hint.setText('An app is listed once it has played something. An output also carries what Discord plays there, so people in the call may hear themselves.');
    hint.setWordWrap(true);

    const strips = new QWidget();
    strips.setObjectName('main');
    this.row.setContentsMargins(0, 0, 0, 0);
    this.row.setSpacing(6);
    this.empty.setText('Add a source to begin: an input device, what an output plays, one app, or an ASIO driver.');
    this.row.addWidget(this.empty);
    this.row.addStretch(1);
    strips.setLayout(this.row);
    const scroll = new QScrollArea();
    scroll.setWidgetResizable(true);
    scroll.setVerticalScrollBarPolicy(ScrollBarPolicy.ScrollBarAsNeeded);
    scroll.setWidget(strips);

    const caption = text('caption');
    caption.setText('MIX');
    this.mixText.setFixedWidth(46);
    const mix = box(Direction.TopToBottom, 4, 6, caption, [this.mix.widget, 1], this.mixText);
    mix.setObjectName('card');
    mix.setAttribute(WidgetAttribute.WA_StyledBackground, true);

    const label = text();
    label.setText('Monitor to');
    this.outputs.setToolTip('Where you hear the strips that have Monitor on. This changes nothing about what is sent.');
    this.outputs.setMinimumContentsLength(18);
    this.outputs.addEventListener('currentIndexChanged', (i) => {
      if (!this.filling && i >= 0) this.setMonitor({ device: this.monitorIds[i] });
    });
    this.volume.setOrientation(Orientation.Horizontal);
    this.volume.setRange(0, 100);
    this.volume.setFixedWidth(110);
    this.volume.setToolTip('How loud you hear them');
    this.volume.addEventListener('valueChanged', (volume) => !this.filling && this.setMonitor({ volume }));
    this.volumeText.setFixedWidth(36);
    this.monitorText.setObjectName('muted');
    const monitor = box(Direction.LeftToRight, 8, 0, label, this.outputs, this.volume, this.volumeText, [this.monitorText, 1]);

    const body = box(Direction.TopToBottom, 8, 10, box(Direction.LeftToRight, 10, 0, this.add, [hint, 1]), monitor,
      [box(Direction.LeftToRight, 8, 0, [scroll, 1], mix), 1]);
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(0);
    l.addWidget(this.notice);
    l.addWidget(body, 1);
    w.setLayout(l);
    this.buildMenu();
  }

  /** The strips, and the input in use when that is not the mixer ('': none). */
  show(strips: MixerStrip[], otherInput?: string): void {
    this.strips = strips;
    while (this.views.length < strips.length) {
      const v = new StripView((id, change) => this.change(id, change), (id) => this.onChanged(this.strips.filter((s) => s.id !== id)));
      this.row.insertWidget(this.views.length, v.widget);
      this.views.push(v);
    }
    this.views.forEach((v, i) => (strips[i] ? v.show(strips[i], this.states[strips[i].id], this.monitorState.blocked.includes(strips[i].id)) : v.hide()));
    this.showMonitorState();
    this.empty.setVisible(!strips.length);
    this.notice.setVisible(otherInput !== undefined && strips.length > 0);
    this.noticeText.setText(otherInput ? `Not in use: the input is set to ${otherInput}.` : 'Not in use: no input is picked.');
    this.add.setEnabled(strips.length < MOST_STRIPS);
    this.buildMenu();
  }

  setSources(list: AudioChoice[]): void {
    this.sources = list;
    this.buildMenu();
    this.showMonitor(this.monitor);
  }

  setStates(states: Record<string, StripState>, monitor: MonitorState): void {
    this.states = states;
    this.monitorState = monitor;
    for (const v of this.views) if (v.strip) v.showState(states[v.strip.id], monitor.blocked.includes(v.strip.id));
    this.showMonitorState();
  }

  /** The monitor's output and volume. An output that is picked is listed also while it is not there. */
  showMonitor(monitor: MonitorSettings): void {
    this.monitor = monitor;
    this.filling = true;
    const list: [string, string][] = [['', 'Off'], [DEFAULT_OUTPUT, 'Default output'],
      ...this.sources.filter((s) => s.kind === 'output' && s.id !== DEFAULT_OUTPUT).map((s): [string, string] => [s.id, s.name])];
    let at = list.findIndex(([id]) => (id && monitor.device ? sameAudio(id, monitor.device) : id === monitor.device));
    if (at < 0) at = list.push([monitor.device, audioName(monitor.device)]) - 1;
    const key = JSON.stringify(list);
    if (key !== this.monitorKey) {
      this.monitorKey = key;
      this.monitorIds = list.map(([id]) => id);
      this.outputs.clear();
      for (const [, name] of list) this.outputs.addItem(undefined, name);
    }
    this.outputs.setCurrentIndex(at);
    this.volume.setValue(monitor.volume);
    this.volumeText.setText(`${monitor.volume}%`);
    this.volume.setEnabled(!!monitor.device);
    this.filling = false;
    this.showMonitorState();
  }

  private setMonitor(change: Partial<MonitorSettings>): void {
    this.showMonitor({ ...this.monitor, ...change });
    this.onMonitor(this.monitor);
  }

  private showMonitorState(): void {
    const { state, twice } = this.monitorState;
    const some = this.strips.some((s) => s.listen);
    const says = !this.monitor.device ? (some ? 'Pick an output to hear the strips that have Monitor on.' : '')
      : !some ? 'Switch Monitor on for the strips you want to hear.'
      : state && (state.state === 'error' || state.state === 'waiting') ? state.message
      : twice ? 'People hear these strips twice: another strip captures this output.' : '';
    if (says !== this.monitorText.fullText()) this.monitorText.setText(says);
  }

  setLevels(l: StripLevels): void {
    if (!this.open) return;
    const now = performance.now();
    const dt = Math.min(0.2, (now - this.last) / 1000);
    this.last = now;
    for (const v of this.views) if (v.strip) v.meter.set(l.strips[v.strip.id], dt);
    this.mix.set(l.mix, dt);
    const shown = Math.max(...l.mix) > 1 ? 'Limited' : '';
    if (shown !== this.mixShown) this.mixText.setText(this.mixShown = shown);
  }

  get isOpen(): boolean {
    return this.open;
  }

  openWindow(stylesheet: string): void {
    this.widget.setStyleSheet(stylesheet);
    this.widget.show();
    this.widget.raise();
    this.widget.activateWindow();
    if (this.open) return;
    this.open = true;
    this.onOpen(true);
  }

  restyle(stylesheet: string): void {
    if (this.open) this.widget.setStyleSheet(stylesheet);
  }

  close(): void {
    if (!this.open) return;
    this.widget.hide();
    this.closed();
  }

  private closed(): void {
    if (!this.open) return;
    this.open = false;
    this.onOpen(false);
  }

  private change(id: string, change: Partial<MixerStrip>): void {
    this.onChanged(this.strips.map((s) => (s.id === id ? { ...s, ...change } : s)));
  }

  /** The Add menu: a submenu for each kind, without what is in the mixer already (an ASIO driver can be there more than once). */
  private buildMenu(): void {
    const list = this.sources.filter((s) => s.kind === 'asio' || !this.strips.some((x) => sameAudio(x.source, s.id)));
    const key = JSON.stringify(list.map((s) => [s.id, s.name]));
    if (key === this.menuKey) return;
    this.menuKey = key;
    const menu = new QMenu();
    for (const kind of Object.keys(AUDIO_KINDS) as AudioKind[]) {
      const { plural, none } = AUDIO_KINDS[kind];
      if (!plural) continue;
      const sub = new QMenu();
      const item = (label: string, run?: () => void) => {
        const a = new QAction();
        a.setText(label.replace(/&/g, '&&'));
        if (run) a.addEventListener('triggered', run);
        else a.setEnabled(false);
        sub.addAction(a);
        this.kept.push(a);
      };
      const of = list.filter((s) => s.kind === kind);
      for (const s of of) item(s.name, () => this.onAdd(s.id));
      if (!of.length) item(this.sources.some((s) => s.kind === kind) ? 'All of them are in the mixer' : none!);
      const holder = new QAction();
      holder.setText(plural);
      holder.setMenu(sub);
      menu.addAction(holder);
      this.kept.push(sub, holder);
    }
    this.kept.push(menu);
    this.add.setMenu(menu);
  }
}
