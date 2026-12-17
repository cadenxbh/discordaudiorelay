import {
  Direction, QApplication, QBoxLayout, QClipboardMode, QPushButton, QScrollArea, QWidget, ScrollBarPolicy, WidgetAttribute,
} from '@nodegui/nodegui';
import { button, label } from '../common/widgets';

/** One program or library the app uses, as this list shows it. */
export interface DependencyItem {
  name: string;
  required: boolean;
  use: string;
  found: boolean;
  /** It is there, but has to be installed again. */
  lacks?: boolean;
  detail?: string;
  install: string;
  /** The app can install it. */
  canInstall: boolean;
  /** What its installer says right now. */
  installing?: string;
  /** Waiting for its turn. */
  queued?: boolean;
  /** How the last try ended, if not well. */
  error?: string;
}

function row(spacing: number, top = 0): [QWidget, QBoxLayout] {
  const w = new QWidget();
  const l = new QBoxLayout(Direction.LeftToRight);
  l.setContentsMargins(0, top, 0, 0);
  l.setSpacing(spacing);
  w.setLayout(l);
  return [w, l];
}

/** Name and state, what it is for, and how to get it. */
class Row {
  readonly widget = new QWidget();
  private item?: DependencyItem;
  private readonly name = label('strong');
  private readonly kind = label('muted');
  private readonly state = label('muted');
  private readonly use = label('muted', true);
  private readonly detail = label('', true);
  private readonly get: QWidget;
  private readonly command = label('command');
  private readonly button: QPushButton;

  constructor(onInstall: (name: string) => void) {
    this.widget.setObjectName('card');
    this.widget.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(10, 7, 10, 8);
    l.setSpacing(3);
    this.widget.setLayout(l);
    const [top, tl] = row(8);
    tl.addWidget(this.name);
    tl.addWidget(this.kind);
    tl.addStretch(1);
    tl.addWidget(this.state);
    const [get, gl] = row(6, 3);
    this.get = get;
    this.button = button('Install', () => this.item && onInstall(this.item.name));
    gl.addWidget(this.button);
    gl.addWidget(this.command, 1);
    gl.addWidget(button('Copy', () => QApplication.clipboard()!.setText(this.command.text(), QClipboardMode.Clipboard)));
    for (const w of [top, this.use, this.detail, get]) l.addWidget(w);
  }

  show(d: DependencyItem): void {
    this.item = d;
    const busy = d.installing !== undefined;
    this.name.setText(d.name);
    this.kind.setText(d.required ? 'Required' : 'Optional');
    this.state.setText(busy ? 'Installing…' : d.queued ? 'Waiting…' : d.found ? `Installed${d.detail ? ` (${d.detail})` : ''}`
      : d.lacks ? 'Installed, but does not work with this app' : 'Not installed');
    this.state.setObjectName(busy || d.queued ? 'strong' : d.found ? 'good' : d.required || d.lacks ? 'error' : 'muted');
    this.use.setText(d.use);
    const says = d.installing || (d.error ? `That did not work: ${d.error}` : !d.found && d.detail) || '';
    this.detail.setText(says);
    this.detail.setVisible(!!says);
    this.command.setText(d.install);
    this.button.setText(d.lacks ? 'Reinstall updated version' : 'Install');
    this.button.setVisible(d.canInstall);
    this.get.setVisible(!d.found && !busy && !d.queued);
    this.widget.setVisible(true);
  }
}

/** The first page of the guide's window: what the app needs on this computer, and whether it is there. */
export class DependencyList {
  readonly widget = new QWidget();
  onInstall: (name: string) => void = () => {};
  onInstallAll: () => void = () => {};
  onCheck: () => void = () => {};
  onReadMore: () => void = () => {};

  private readonly rows: Row[] = [];
  private readonly list = new QBoxLayout(Direction.TopToBottom);
  private readonly check = button('Check again', () => this.onCheck());
  private readonly all = button('Install all', () => this.onInstallAll());
  private readonly summary = label('muted', true);

  constructor() {
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(16, 14, 16, 12);
    l.setSpacing(8);
    const title = label('title');
    title.setText('What this app needs on your computer');
    l.addWidget(title);
    l.addWidget(this.summary);
    const scroll = new QScrollArea();
    scroll.setWidgetResizable(true);
    scroll.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    const rows = new QWidget();
    rows.setObjectName('main');
    const holder = new QBoxLayout(Direction.TopToBottom);
    holder.setContentsMargins(0, 0, 6, 0);
    const inner = new QWidget();
    this.list.setContentsMargins(0, 0, 0, 0);
    this.list.setSpacing(6);
    inner.setLayout(this.list);
    holder.addWidget(inner);
    holder.addStretch(1);
    rows.setLayout(holder);
    scroll.setWidget(rows);
    l.addWidget(scroll, 1);
    const [bar, bl] = row(6);
    bl.addWidget(this.all);
    bl.addWidget(this.check);
    bl.addStretch(1);
    bl.addWidget(button('Read more on GitHub', () => this.onReadMore()));
    l.addWidget(bar);
    this.widget.setLayout(l);
  }

  setChecking(on: boolean): void {
    this.check.setText(on ? 'Checking…' : 'Check again');
    this.check.setEnabled(!on);
  }

  /** Rows are made once and reused, like the app's other lists. */
  show(items: DependencyItem[]): void {
    while (this.rows.length < items.length) {
      const r = new Row((name) => this.onInstall(name));
      this.rows.push(r);
      this.list.addWidget(r.widget);
    }
    this.rows.forEach((r, i) => (items[i] ? r.show(items[i]) : r.widget.setVisible(false)));
    const missing = items.filter((d) => !d.found), required = missing.filter((d) => d.required);
    const busy = items.some((d) => d.installing !== undefined || d.queued);
    this.all.setEnabled(!busy && missing.some((d) => d.canInstall));
    this.summary.setText(!items.length ? 'Looking at what is installed…'
      : required.length ? `Needed before you can go on: ${required.map((d) => d.name).join(' and ')}.`
        : missing.length ? 'Everything required is installed. The optional ones each add what they say, and can also be installed later.'
          : 'Everything is installed.');
  }
}
