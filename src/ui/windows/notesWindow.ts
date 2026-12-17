import {
  Direction, QBoxLayout, QIcon, QKeySequence, QLabel, QPushButton, QScrollArea, QShortcut, QWidget, ScrollBarPolicy, TextFormat,
  TextInteractionFlag, WidgetAttribute,
} from '@nodegui/nodegui';
import { parseMarkdown } from '../guide/markdown';
import { C } from '../common/theme';

/** What is new: in the version there is to update to, or in this one once the app updated itself. */
export class NotesWindow {
  readonly widget = new QWidget();
  onLink: (url: string) => void = () => {};

  private readonly text = new QLabel();
  private readonly scroll = new QScrollArea();
  private readonly kept: unknown[] = [];
  private source = '';
  private readonly next = new QPushButton();
  private run?: () => void;

  constructor(icon?: QIcon) {
    const w = this.widget;
    w.setObjectName('main');
    w.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    w.setWindowTitle("Discord Audio Relay: what's new");
    if (icon) w.setWindowIcon(icon);
    w.setMinimumSize(420, 300);
    w.resize(640, 560);

    this.text.setWordWrap(true);
    this.text.setTextFormat(TextFormat.RichText);
    this.text.setTextInteractionFlags(TextInteractionFlag.TextBrowserInteraction);
    this.text.addEventListener('linkActivated', (url) => this.onLink(url));
    const content = new QWidget();
    content.setObjectName('main');
    content.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    const cl = new QBoxLayout(Direction.TopToBottom);
    cl.setContentsMargins(18, 14, 18, 18);
    cl.addWidget(this.text);
    cl.addStretch(1);
    content.setLayout(cl);
    this.scroll.setWidgetResizable(true);
    this.scroll.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    this.scroll.setWidget(content);

    const footer = new QWidget();
    footer.setObjectName('footer');
    footer.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    const fl = new QBoxLayout(Direction.LeftToRight);
    fl.setContentsMargins(14, 8, 14, 8);
    const close = new QPushButton();
    close.setText('Close');
    close.setMinimumSize(90, 0);
    close.addEventListener('clicked', () => this.close());
    fl.addStretch(1);
    this.next.setObjectName('primary');
    this.next.setMinimumSize(90, 0);
    this.next.addEventListener('clicked', () => {
      this.close();
      this.run?.();
    });
    fl.addWidget(this.next);
    fl.addWidget(close);
    footer.setLayout(fl);

    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(0);
    l.addWidget(this.scroll, 1);
    l.addWidget(footer);
    w.setLayout(l);
    const esc = new QShortcut(w);
    esc.setKey(new QKeySequence('Esc'));
    esc.addEventListener('activated', () => this.close());
    this.kept.push(esc);
  }

  /** `source`: Markdown. `next`: a button for what can be done about it, which also closes the window. */
  open(source: string, style: string, next?: [label: string, run: () => void]): void {
    this.source = source;
    this.run = next?.[1];
    this.next.setText(next?.[0] ?? '');
    this.next.setVisible(!!next);
    this.restyle(style);
    this.widget.show();
    this.widget.raise();
    this.widget.activateWindow();
    this.scroll.verticalScrollBar().setValue(0);
  }

  restyle(style: string): void {
    this.widget.setStyleSheet(style);
    this.text.setText(parseMarkdown(this.source, C).map((b, i) => (b.kind === 'text' ? `<p style="margin-top:${b.anchor && i ? 14 : 0}px; margin-bottom:6px">${b.html}</p>` : '')).join(''));
  }

  close(): void {
    this.widget.close();
  }
}
