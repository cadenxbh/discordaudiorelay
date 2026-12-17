import {
  Direction, QBoxLayout, QIcon, QKeySequence, QLabel, QPushButton, QShortcut, QWidget, WidgetAttribute, WidgetEventTypes,
} from '@nodegui/nodegui';
import { DependencyList, type DependencyItem } from './dependencyList';
import { applyTheme, style, themeName, type ThemeName } from '../common/theme';
import { Tutorials } from './tutorials';

export type GuidePage = 'dependencies' | 'tutorials';

/**
 * What opens before the main window the first time, and from the Help menu later: first what the app
 * needs installed, then how to use it. Previous and Next sit in the corners at the bottom.
 */
export class GuideWindow {
  readonly widget = new QWidget();
  readonly dependencies = new DependencyList();
  readonly tutorials: Tutorials;
  /** It was closed; `finished`: from the last page. */
  onClosed: (finished: boolean) => void = () => {};

  private page: GuidePage = 'dependencies';
  private items: DependencyItem[] = [];
  private readonly previous: QPushButton;
  private readonly next: QPushButton;
  private readonly hint = new QLabel();
  private readonly kept: unknown[] = [];
  private isOpen = false;

  constructor(folder: string, icon?: QIcon) {
    const w = this.widget;
    w.setObjectName('main');
    w.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    if (icon) w.setWindowIcon(icon);
    w.setMinimumSize(920, 480);
    w.resize(940, 700);
    this.tutorials = new Tutorials(folder);

    const footer = new QWidget();
    footer.setObjectName('footer');
    footer.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    const fl = new QBoxLayout(Direction.LeftToRight);
    fl.setContentsMargins(14, 8, 14, 8);
    fl.setSpacing(10);
    const button = (text: string, run: () => void) => {
      const b = new QPushButton();
      b.setText(text);
      b.setMinimumSize(90, 0);
      b.addEventListener('clicked', run);
      return b;
    };
    this.previous = button('Previous', () => this.go('dependencies'));
    this.next = button('Next', () => (this.page === 'dependencies' ? this.go('tutorials') : this.close()));
    this.next.setObjectName('primary');
    this.hint.setObjectName('muted');
    fl.addWidget(this.previous);
    fl.addStretch(1);
    fl.addWidget(this.hint);
    fl.addWidget(this.next);
    footer.setLayout(fl);

    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(0);
    l.addWidget(this.dependencies.widget, 1);
    l.addWidget(this.tutorials.widget, 1);
    l.addWidget(footer);
    w.setLayout(l);

    w.addEventListener(WidgetEventTypes.Close, () => this.closed());
    const shortcut = (keys: string, run: () => void) => {
      const s = new QShortcut(w);
      s.setKey(new QKeySequence(keys));
      s.addEventListener('activated', run);
      this.kept.push(s);
    };
    shortcut('Esc', () => {
      if (this.page !== 'tutorials' || !this.tutorials.clearSearch()) this.close();
    });
    shortcut('Ctrl+F', () => this.page === 'tutorials' && this.tutorials.focusSearch());
  }

  /** The page that can be seen, if any. */
  get showing(): GuidePage | undefined {
    return this.isOpen ? this.page : undefined;
  }

  /** Opens it at a page; `tutorial` is the file name of one, such as "mixer.md", or "mixer.md#on-a-strip". */
  open(page: GuidePage, tutorial?: string): void {
    this.isOpen = true;
    this.widget.setStyleSheet(style());
    this.go(page, tutorial);
    this.widget.show();
    this.widget.raise();
    this.widget.activateWindow();
  }

  close(): void {
    if (!this.isOpen) return;
    this.widget.close();
    this.closed();
  }

  showItems(items: DependencyItem[]): void {
    this.items = items;
    this.dependencies.show(items);
    if (this.showing === 'dependencies') this.widget.setStyleSheet(style()); // after the rows: their names pick the colors
    this.refresh();
  }

  setTheme(name: ThemeName): void {
    if (name !== themeName) applyTheme(name);
    this.tutorials.restyle();
    if (this.isOpen) this.widget.setStyleSheet(style());
  }

  private closed(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.tutorials.hide();
    this.onClosed(this.page === 'tutorials');
  }

  private go(page: GuidePage, tutorial?: string): void {
    this.page = page;
    this.dependencies.widget.setVisible(page === 'dependencies');
    this.tutorials.widget.setVisible(page === 'tutorials');
    if (page === 'tutorials') this.tutorials.show(tutorial);
    else this.tutorials.hide();
    this.widget.setWindowTitle(`Discord Audio Relay: ${page === 'tutorials' ? 'guide' : 'dependencies'}`);
    this.widget.setStyleSheet(style());
    this.refresh();
  }

  private refresh(): void {
    const first = this.page === 'dependencies';
    const ready = !!this.items.length && this.items.every((d) => d.found || !d.required);
    this.previous.setEnabled(!first);
    this.next.setText(first ? 'Next' : 'Close');
    this.next.setEnabled(!first || ready);
    this.hint.setText(first && this.items.length && !ready ? 'Install the required ones to go on.' : '');
  }
}
