import {
  AlignmentFlag, Direction, QApplication, QBoxLayout, QClipboardMode, QIcon, QLabel, QPushButton, QWidget, WidgetAttribute,
} from '@nodegui/nodegui';

/** One program or library the app uses, as this window shows it. */
export interface DependencyItem {
  name: string;
  required: boolean;
  use: string;
  found: boolean;
  detail?: string;
  install: string;
}

function label(id: string, wrap = false): QLabel {
  const l = new QLabel();
  l.setObjectName(id);
  l.setWordWrap(wrap);
  return l;
}

function button(text: string, onClick: () => void): QPushButton {
  const b = new QPushButton();
  b.setText(text);
  b.addEventListener('clicked', onClick);
  return b;
}

/** Name and state, what it is for, and how to get it. */
class Row {
  readonly widget = new QWidget();
  private name = label('strong');
  private state = label('muted');
  private use = label('muted', true);
  private detail = label('', true);
  private install = new QWidget();
  private command = label('command');

  constructor() {
    this.widget.setObjectName('card');
    this.widget.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(8, 6, 8, 6);
    l.setSpacing(3);
    this.widget.setLayout(l);
    const top = new QWidget();
    const tl = new QBoxLayout(Direction.LeftToRight);
    tl.setContentsMargins(0, 0, 0, 0);
    tl.addWidget(this.name);
    tl.addWidget(this.state, 1, AlignmentFlag.AlignRight);
    top.setLayout(tl);
    const il = new QBoxLayout(Direction.LeftToRight);
    il.setContentsMargins(0, 2, 0, 0);
    il.setSpacing(6);
    il.addWidget(this.command, 1);
    il.addWidget(button('Copy', () => QApplication.clipboard()!.setText(this.command.text(), QClipboardMode.Clipboard)));
    this.install.setLayout(il);
    for (const w of [top, this.use, this.detail, this.install]) l.addWidget(w);
  }

  show(d: DependencyItem): void {
    this.name.setText(d.name);
    const kind = d.required ? 'Required' : 'Optional';
    this.state.setText(d.found ? `${kind}, installed${d.detail ? ` (${d.detail})` : ''}` : `${kind}, not installed`);
    this.state.setObjectName(d.found ? 'muted' : d.required ? 'error' : 'strong');
    this.use.setText(d.use);
    this.detail.setText(d.detail ?? '');
    this.detail.setVisible(!d.found && !!d.detail);
    this.command.setText(d.install);
    this.install.setVisible(!d.found);
    this.widget.setVisible(true);
  }
}

/** Help > Dependencies: what the app needs on this computer, and whether it is there. */
export class DependenciesWindow {
  readonly widget = new QWidget();
  onCheck: () => void = () => {};
  onReadMore: () => void = () => {};

  private rows: Row[] = [];
  private list = new QBoxLayout(Direction.TopToBottom);
  private check = button('Check again', () => this.onCheck());

  constructor(icon?: QIcon) {
    const w = this.widget;
    w.setObjectName('main');
    w.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    w.setWindowTitle('Dependencies');
    if (icon) w.setWindowIcon(icon);
    w.setMinimumSize(480, 120);
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(10, 10, 10, 10);
    l.setSpacing(8);
    const intro = label('muted', true);
    intro.setText('Programs this app uses that are not part of it. The required ones must be installed; each optional one adds what it says.');
    l.addWidget(intro);
    const rows = new QWidget();
    this.list.setContentsMargins(0, 0, 0, 0);
    this.list.setSpacing(6);
    rows.setLayout(this.list);
    l.addWidget(rows);
    l.addStretch(1);
    const bar = new QWidget();
    const bl = new QBoxLayout(Direction.LeftToRight);
    bl.setContentsMargins(0, 0, 0, 0);
    bl.setSpacing(6);
    bl.addWidget(button('Read more on GitHub', () => this.onReadMore()));
    bl.addStretch(1);
    bl.addWidget(this.check);
    bar.setLayout(bl);
    l.addWidget(bar);
    w.setLayout(l);
  }

  setChecking(on: boolean): void {
    this.check.setText(on ? 'Checking…' : 'Check again');
    this.check.setEnabled(!on);
  }

  /** Rows are made once and reused, like the app's other lists. */
  setItems(items: DependencyItem[], stylesheet: string): void {
    while (this.rows.length < items.length) {
      const row = new Row();
      this.rows.push(row);
      this.list.addWidget(row.widget);
    }
    this.rows.forEach((row, i) => (items[i] ? row.show(items[i]) : row.widget.setVisible(false)));
    this.widget.setStyleSheet(stylesheet); // after the rows: their names pick the colours
    this.fit();
  }

  /** As high as the rows need (they differ by system, and shrink once something is installed). */
  private fit(): void {
    if (this.widget.isVisible()) this.widget.adjustSize();
  }

  show(): void {
    this.widget.show();
    this.fit();
    this.widget.raise();
    this.widget.activateWindow();
  }
}
