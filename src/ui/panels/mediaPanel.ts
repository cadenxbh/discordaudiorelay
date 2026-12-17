import {
  QWidget,
  QLabel,
  QPushButton,
  QSlider,
  QBoxLayout,
  Direction,
  Orientation,
  QSize,
  QPixmap,
  QImage,
  QImageFormat,
  QPainter,
  QPen,
  QColor,
  QPoint,
  QIcon,
  ImageConversionFlag,
  RenderHint,
  PenCapStyle,
  PenStyle,
  AspectRatioMode,
  TransformationMode,
} from '@nodegui/nodegui';
import { C } from '../common/theme';
import { ElidedLabel } from '../common/elide';
import type { MediaInfo } from '../common/types';

export type MediaAction = 'toggle' | 'next' | 'previous' | 'seek' | 'shuffle' | 'repeat';

/** Control icons are drawn at twice their 16 px size so they stay sharp on scaled screens. */
const S = 32;

function drawIcon(paint: (p: QPainter, c: QColor) => void, hex: string): QIcon {
  const img = new QImage(S, S, QImageFormat.ARGB32_Premultiplied);
  img.fill(new QColor(0, 0, 0, 0));
  const p = new QPainter(img);
  try {
    p.setRenderHint(RenderHint.Antialiasing, true);
    paint(p, new QColor(hex));
  } finally {
    p.end();
  }
  return new QIcon(QPixmap.fromImage(img, ImageConversionFlag.AutoColor));
}

const pts = (...xy: number[]) => {
  const out: QPoint[] = [];
  for (let i = 0; i < xy.length; i += 2) out.push(new QPoint(xy[i], xy[i + 1]));
  return out;
};

function fill(p: QPainter, c: QColor): void {
  p.setPen(PenStyle.NoPen);
  p.setBrush(c);
}

function stroke(p: QPainter, c: QColor): void {
  const pen = new QPen();
  pen.setColor(c);
  pen.setWidth(3);
  pen.setCapStyle(PenCapStyle.RoundCap);
  p.setPen(pen);
}

const ICONS = {
  play: (p: QPainter, c: QColor) => {
    fill(p, c);
    p.drawConvexPolygon(pts(9, 5, 27, 16, 9, 27));
  },
  pause: (p: QPainter, c: QColor) => {
    fill(p, c);
    p.drawRect(8, 6, 6, 20);
    p.drawRect(18, 6, 6, 20);
  },
  next: (p: QPainter, c: QColor) => {
    fill(p, c);
    p.drawConvexPolygon(pts(6, 7, 21, 16, 6, 25));
    p.drawRect(22, 7, 4, 18);
  },
  previous: (p: QPainter, c: QColor) => {
    fill(p, c);
    p.drawConvexPolygon(pts(26, 7, 11, 16, 26, 25));
    p.drawRect(6, 7, 4, 18);
  },
  shuffle: (p: QPainter, c: QColor) => {
    stroke(p, c);
    p.drawLine(5, 9, 11, 9);
    p.drawLine(11, 9, 20, 23);
    p.drawLine(20, 23, 24, 23);
    p.drawLine(5, 23, 11, 23);
    p.drawLine(11, 23, 20, 9);
    p.drawLine(20, 9, 24, 9);
    fill(p, c);
    p.drawConvexPolygon(pts(23, 4, 29, 9, 23, 14));
    p.drawConvexPolygon(pts(23, 18, 29, 23, 23, 28));
  },
  repeat: (p: QPainter, c: QColor) => {
    stroke(p, c);
    p.setBrush(new QColor(0, 0, 0, 0));
    p.drawLine(6, 17, 6, 12);
    p.drawLine(6, 12, 9, 9);
    p.drawLine(9, 9, 22, 9);
    p.drawLine(26, 15, 26, 20);
    p.drawLine(26, 20, 23, 23);
    p.drawLine(23, 23, 10, 23);
    fill(p, c);
    p.drawConvexPolygon(pts(21, 4, 27, 9, 21, 14));
    p.drawConvexPolygon(pts(11, 18, 5, 23, 11, 28));
  },
};
type IconKey = keyof typeof ICONS;

const iconCache = new Map<string, QIcon>();
function controlIcon(key: IconKey, hex: string): QIcon {
  const k = `${key}/${hex}`;
  let i = iconCache.get(k);
  if (!i) iconCache.set(k, (i = drawIcon(ICONS[key], hex)));
  return i;
}

const time = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/**
 * What the system says is playing, with its cover, position and
 * controls. Hidden when nothing is playing or the panel is turned off.
 */
export class MediaPanel {
  readonly widget = new QWidget();
  onAction: (action: MediaAction, app: string, arg?: number | boolean) => void = () => {};

  private cover = new QLabel();
  private title = new ElidedLabel();
  private artist = new ElidedLabel();
  private position = new QSlider();
  private elapsed = new QLabel();
  private length = new QLabel();
  private buttons: Record<'shuffle' | 'previous' | 'toggle' | 'next' | 'repeat', QPushButton>;
  private info?: MediaInfo;
  private coverKey = '';
  private dragging = false;
  private timer?: NodeJS.Timeout;

  constructor() {
    this.widget.setObjectName('mediaPanel');
    const outer = new QBoxLayout(Direction.TopToBottom);
    outer.setContentsMargins(6, 5, 6, 3);
    outer.setSpacing(2);

    this.cover.setFixedSize(40, 40);
    this.cover.setObjectName('cover');
    this.title.setObjectName('strong');
    this.artist.setObjectName('muted');
    const text = new QWidget();
    const tl = new QBoxLayout(Direction.TopToBottom);
    tl.setContentsMargins(0, 0, 0, 0);
    tl.setSpacing(0);
    tl.addStretch(1);
    tl.addWidget(this.title);
    tl.addWidget(this.artist);
    tl.addStretch(1);
    text.setLayout(tl);
    const top = new QWidget();
    const topl = new QBoxLayout(Direction.LeftToRight);
    topl.setContentsMargins(0, 0, 0, 0);
    topl.setSpacing(6);
    topl.addWidget(this.cover);
    topl.addWidget(text, 1);
    top.setLayout(topl);

    this.position.setOrientation(Orientation.Horizontal);
    this.position.setObjectName('seek');
    this.position.setRange(0, 1000);
    for (const l of [this.elapsed, this.length]) {
      l.setObjectName('small');
      l.setMinimumWidth(30);
    }
    const seekRow = new QWidget();
    const sl = new QBoxLayout(Direction.LeftToRight);
    sl.setContentsMargins(0, 0, 0, 0);
    sl.setSpacing(4);
    sl.addWidget(this.elapsed);
    sl.addWidget(this.position, 1);
    sl.addWidget(this.length);
    seekRow.setLayout(sl);

    const make = (tip: string) => {
      const b = new QPushButton();
      b.setObjectName('voiceButton');
      b.setToolTip(tip);
      b.setIconSize(new QSize(14, 14));
      return b;
    };
    this.buttons = {
      shuffle: make('Shuffle'),
      previous: make('Previous'),
      toggle: make('Play / pause'),
      next: make('Next'),
      repeat: make('Repeat'),
    };
    this.buttons.toggle.setIconSize(new QSize(18, 18));
    const controls = new QWidget();
    const cl = new QBoxLayout(Direction.LeftToRight);
    cl.setContentsMargins(0, 0, 0, 0);
    cl.setSpacing(2);
    cl.addStretch(1);
    for (const b of Object.values(this.buttons)) cl.addWidget(b);
    cl.addStretch(1);
    controls.setLayout(cl);

    outer.addWidget(top);
    outer.addWidget(seekRow);
    outer.addWidget(controls);
    this.widget.setLayout(outer);
    this.widget.setVisible(false);

    const app = () => this.info?.app ?? '';
    this.buttons.toggle.addEventListener('clicked', () => this.onAction('toggle', app()));
    this.buttons.next.addEventListener('clicked', () => this.onAction('next', app()));
    this.buttons.previous.addEventListener('clicked', () => this.onAction('previous', app()));
    this.buttons.shuffle.addEventListener('clicked', () => this.onAction('shuffle', app(), !this.info?.shuffle));
    // Off -> list -> track -> off, like most players.
    this.buttons.repeat.addEventListener('clicked', () =>
      this.onAction('repeat', app(), [2, 0, 1][this.info?.repeat ?? 0]));
    this.position.addEventListener('sliderPressed', () => (this.dragging = true));
    this.position.addEventListener('sliderMoved', (v) => this.showTime((v / 1000) * (this.info?.durationMs ?? 0)));
    this.position.addEventListener('sliderReleased', () => {
      this.dragging = false;
      const i = this.info;
      if (!i) return;
      const ms = (this.position.value() / 1000) * i.durationMs;
      // Show the new position right away; the next report confirms it.
      this.info = { ...i, positionMs: ms, updatedAt: Date.now() };
      this.onAction('seek', i.app, ms);
      this.tick();
    });
  }

  /** The session to show, or undefined to hide the panel. */
  setMedia(info: MediaInfo | undefined): void {
    this.info = info;
    this.widget.setVisible(!!info);
    clearInterval(this.timer);
    if (!info) return;
    this.title.setText(info.title || 'Unknown title');
    this.artist.setText(info.artist || info.appName);
    const tip = [info.title, info.artist, info.album, `from ${info.appName}`].filter(Boolean).join('\n');
    this.title.setToolTip(tip);
    this.artist.setToolTip(tip);
    this.cover.setToolTip(tip);
    const playing = info.status === 'playing';
    const on = C.accent;
    const off = C.text;
    const dim = C.muted;
    this.buttons.toggle.setIcon(controlIcon(playing ? 'pause' : 'play', info.canPlayPause ? off : dim));
    this.buttons.toggle.setToolTip(playing ? 'Pause' : 'Play');
    this.buttons.next.setIcon(controlIcon('next', info.canNext ? off : dim));
    this.buttons.previous.setIcon(controlIcon('previous', info.canPrevious ? off : dim));
    this.buttons.shuffle.setIcon(controlIcon('shuffle', info.shuffle ? on : off));
    this.buttons.repeat.setIcon(controlIcon('repeat', info.repeat ? on : off));
    this.buttons.repeat.setToolTip(['Repeat: off', 'Repeat: this track', 'Repeat: all'][info.repeat] ?? 'Repeat');
    this.buttons.toggle.setEnabled(info.canPlayPause);
    this.buttons.next.setEnabled(info.canNext);
    this.buttons.previous.setEnabled(info.canPrevious);
    this.buttons.shuffle.setVisible(info.canShuffle);
    this.buttons.repeat.setVisible(info.canRepeat);
    this.position.setEnabled(info.canSeek && info.durationMs > 0);
    this.position.setVisible(info.durationMs > 0);
    this.elapsed.setVisible(info.durationMs > 0);
    this.length.setVisible(info.durationMs > 0);
    if (info.coverKey !== this.coverKey) {
      this.coverKey = info.coverKey;
      this.cover.clear();
    }
    this.tick();
    if (playing) this.timer = setInterval(() => this.tick(), 500);
  }

  /** Redraws the control icons in the current theme's colors. */
  refreshTheme(): void {
    if (this.info) this.setMedia(this.info);
  }

  /** The cover for a track (matched by key against the current one). */
  setCover(key: string, data: Buffer): void {
    if (key !== this.coverKey) return;
    const pm = new QPixmap();
    if (!pm.loadFromData(data)) return;
    this.cover.setPixmap(pm.scaled(40, 40, AspectRatioMode.KeepAspectRatio, TransformationMode.SmoothTransformation));
  }

  /** Moves the position along while playing (it may only be reported every few seconds). */
  private tick(): void {
    const i = this.info;
    if (!i || this.dragging) return;
    const pos = i.status === 'playing' ? i.positionMs + (Date.now() - i.updatedAt) : i.positionMs;
    const clamped = Math.min(i.durationMs, Math.max(0, pos));
    if (i.durationMs > 0) this.position.setValue(Math.round((clamped / i.durationMs) * 1000));
    this.showTime(clamped);
  }

  private showTime(ms: number): void {
    this.elapsed.setText(time(ms));
    this.length.setText(time(this.info?.durationMs ?? 0));
  }
}
