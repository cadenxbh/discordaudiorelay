import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AlignmentFlag, Direction, ItemDataRole, QBoxLayout, QLabel, QLineEdit, QMovie, QPixmap, QPushButton, QScrollArea, QSize, QTreeWidget,
  QTreeWidgetItem, QWidget, ScrollBarPolicy, TextFormat, TextInteractionFlag, WidgetAttribute,
} from '@nodegui/nodegui';
import { log } from '../../shared';
import { parseMarkdown, plainText, type Block } from './markdown';
import { C } from '../common/theme';
import { treeButtons } from '../common/treeButtons';
import { button, label } from '../common/widgets';

/** The widest a line of text gets, and a picture. */
const WIDTH = 640;

/** A tutorial, or a category: a page that lists the ones in it. */
interface Page {
  /** The file's name, or the category's. */
  id: string;
  title: string;
  /** Its category's title; a category has none. */
  under?: string;
  source: string;
  /** What the search looks in. */
  words: string;
  item: QTreeWidgetItem;
  children: Page[];
  shown?: ShownPage;
}

interface ShownPage {
  widget: QWidget;
  /** Its headings, by what links to them end in. */
  headings: Map<string, QWidget>;
  /** Writes the texts in the colors of the theme. */
  color(): void;
  /** Loads its pictures, and starts the moving ones. */
  start(): void;
  /** Lets go of them: a page keeps only its text while another one is read. */
  stop(): void;
}

/** One category of the index, docs/guide/README.md. */
interface Category {
  title: string;
  entries: { title: string; file: string; about: string }[];
}

function readIndex(source: string): Category[] {
  const out: Category[] = [];
  for (const line of source.split(/\r?\n/)) {
    const heading = /^##\s+(.+)$/.exec(line);
    const entry = /^-\s+\[([^\]]+)\]\(([\w-]+\.md)\):?\s*(.*)$/.exec(line);
    if (heading) out.push({ title: heading[1].trim(), entries: [] });
    else if (entry) out[out.length - 1]?.entries.push({ title: entry[1], file: entry[2], about: entry[3] });
  }
  return out.filter((c) => c.entries.length);
}

/**
 * The tutorials: a tree by category with a search box on the left, the chosen one on the right, and
 * the next and the previous one at the top. They are the Markdown files in docs/guide, the same ones
 * GitHub shows; README.md there puts them in order.
 */
export class Tutorials {
  readonly widget = new QWidget();
  /** A link to somewhere else was clicked, as written in the file. */
  onLink: (url: string) => void = () => {};

  private readonly search = new QLineEdit();
  private readonly tree = new QTreeWidget();
  private readonly scroll = new QScrollArea();
  private readonly list = new QBoxLayout(Direction.TopToBottom);
  private readonly place = label('muted');
  private readonly nothing = label('muted');
  private readonly before: QPushButton;
  private readonly after: QPushButton;
  private readonly top: Page[] = [];
  private readonly pages = new Map<string, Page>();
  private current?: Page;
  private filling = false;
  private open = false;

  constructor(private readonly folder: string) {
    const side = new QWidget();
    side.setObjectName('side');
    side.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    side.setFixedWidth(220);
    const sl = new QBoxLayout(Direction.TopToBottom);
    sl.setContentsMargins(6, 6, 6, 6);
    sl.setSpacing(6);
    this.search.setPlaceholderText('Search the guide');
    this.search.setClearButtonEnabled(true);
    this.search.addEventListener('textChanged', () => this.find());
    sl.addWidget(this.search);
    sl.addWidget(treeButtons((all) => this.expand(all)));
    this.tree.setHeaderHidden(true);
    this.tree.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    this.tree.addEventListener('currentItemChanged', (item) => {
      if (this.filling || !item) return;
      this.choose(this.pages.get(new QTreeWidgetItem(item as never).data(0, ItemDataRole.UserRole).toString()));
    });
    sl.addWidget(this.tree, 1);
    side.setLayout(sl);

    const bar = new QWidget();
    bar.setObjectName('info');
    bar.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    const bl = new QBoxLayout(Direction.LeftToRight);
    bl.setContentsMargins(14, 6, 14, 6);
    bl.setSpacing(6);
    this.before = button('Previous tutorial', () => this.step(-1));
    this.after = button('Next tutorial', () => this.step(1));
    bl.addWidget(this.place, 1);
    bl.addWidget(this.before);
    bl.addWidget(this.after);
    bar.setLayout(bl);

    const content = new QWidget();
    content.setObjectName('main');
    content.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    this.list.setContentsMargins(18, 14, 18, 18);
    this.nothing.setText('Nothing found in the guide.');
    this.nothing.setVisible(false);
    this.list.addWidget(this.nothing);
    this.list.addStretch(1);
    content.setLayout(this.list);
    this.scroll.setWidgetResizable(true);
    this.scroll.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    this.scroll.setWidget(content);
    const right = new QWidget();
    const rl = new QBoxLayout(Direction.TopToBottom);
    rl.setContentsMargins(0, 0, 0, 0);
    rl.setSpacing(0);
    rl.addWidget(bar);
    rl.addWidget(this.scroll, 1);
    right.setLayout(rl);

    const l = new QBoxLayout(Direction.LeftToRight);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(0);
    l.addWidget(side);
    l.addWidget(right, 1);
    this.widget.setLayout(l);

    this.filling = true;
    this.read();
    this.expand(true); // once the children are in, or Qt ignores it
    this.filling = false;
  }

  /** It can be seen now: shows a tutorial, or a heading in it (by default the one read last, at first the first one). */
  show(id?: string): void {
    this.open = true;
    if (id && this.search.text()) this.search.setText('');
    this.choose((id && this.pages.get(id.split('#')[0])) || this.current || this.tutorials()[0], true);
    if (id?.includes('#')) this.follow(id);
    this.search.setFocus();
  }

  /** It can't be seen any more: nothing has to move. */
  hide(): void {
    this.open = false;
    this.current?.shown?.stop();
  }

  restyle(): void {
    for (const p of this.pages.values()) p.shown?.color();
  }

  focusSearch(): void {
    this.search.setFocus();
    this.search.selectAll();
  }

  /** Empties the search box; false if it was empty. */
  clearSearch(): boolean {
    if (!this.search.text()) return false;
    this.search.clear();
    return true;
  }

  // ---------- the tree ----------

  private read(): void {
    const load = (file: string): string | undefined => {
      try {
        return readFileSync(join(this.folder, file), 'utf8');
      } catch (e) {
        log('ui', `the guide's ${file} could not be read:`, (e as Error).message);
        return undefined;
      }
    };
    for (const category of readIndex(load('README.md') ?? '')) {
      const source = `# ${category.title}\n\n${category.entries.map((e) => `- [${e.title}](${e.file}): ${e.about}`).join('\n')}\n`;
      const parent = this.add({ id: `category:${category.title}`, title: category.title, source, words: '' });
      for (const e of category.entries) {
        const text = load(e.file);
        if (text === undefined) continue;
        this.add({
          id: e.file, title: e.title, under: category.title, source: text,
          words: `${category.title} ${e.title} ${e.about} ${plainText(text)}`.toLowerCase(),
        }, parent);
      }
    }
  }

  private add(p: Omit<Page, 'item' | 'children'>, parent?: Page): Page {
    const item = new QTreeWidgetItem();
    item.setText(0, p.title);
    item.setData(0, ItemDataRole.UserRole, p.id);
    const page: Page = { ...p, item, children: [] };
    if (parent) {
      parent.item.addChild(item);
      parent.children.push(page);
    } else {
      this.tree.addTopLevelItem(item);
      this.top.push(page);
    }
    this.pages.set(p.id, page);
    return page;
  }

  private expand(all: boolean): void {
    for (const p of this.top) p.item.setExpanded(all);
  }

  /** The tutorials in order, only the ones the search finds. */
  private tutorials(): Page[] {
    const words = this.search.text().toLowerCase().split(/\s+/).filter(Boolean);
    return this.top.flatMap((p) => p.children).filter((p) => words.every((w) => p.words.includes(w)));
  }

  private find(): void {
    const found = this.tutorials();
    for (const p of this.top) {
      for (const child of p.children) child.item.setHidden(!found.includes(child));
      p.item.setHidden(!p.children.some((child) => found.includes(child)));
    }
    const searching = !!this.search.text().trim(), now = this.current;
    if (searching) this.expand(true);
    this.nothing.setVisible(!found.length);
    if (!found.length) {
      now?.shown?.stop();
      now?.shown?.widget.setVisible(false);
      return this.refreshBar();
    }
    // Stays on the one being read if it is among them.
    this.choose(now && (!searching || found.includes(now)) ? now : found[0], true);
  }

  private step(by: 1 | -1): void {
    this.choose(this.beside(by));
  }

  /** The next or the previous one; from a category its first one, or the one before that. */
  private beside(by: 1 | -1): Page | undefined {
    const list = this.tutorials(), now = this.current;
    if (!now) return list[0];
    const at = list.indexOf(now);
    if (at >= 0) return list[at + by];
    const first = list.findIndex((p) => now.children.includes(p));
    return first < 0 ? list[0] : list[by > 0 ? first : first - 1];
  }

  // ---------- the page ----------

  private choose(page: Page | undefined, again = false): void {
    if (!page || (page === this.current && !again)) return;
    const same = page === this.current;
    if (!same) {
      this.current?.shown?.stop();
      this.current?.shown?.widget.setVisible(false);
    }
    this.current = page;
    this.filling = true;
    if (page.under) this.top.find((p) => p.title === page.under)?.item.setExpanded(true);
    for (const p of this.pages.values()) p.item.setSelected(p === page);
    this.filling = false;
    const shown = (page.shown ??= this.build(page));
    this.nothing.setVisible(false);
    if (this.open) shown.start();
    shown.widget.setVisible(true);
    if (!same) this.scroll.verticalScrollBar().setValue(0);
    this.refreshBar();
  }

  private refreshBar(): void {
    const p = this.current;
    this.place.setText(p ? (p.under ? `${p.under} > ${p.title}` : p.title) : '');
    this.before.setEnabled(!!this.beside(-1));
    this.after.setEnabled(!!this.beside(1));
  }

  private follow(url: string): void {
    const [file, heading] = url.split('#');
    const page = file ? this.pages.get(file) : this.current;
    if (!page) return this.onLink(url);
    if (this.search.text()) this.search.setText('');
    this.choose(page);
    const at = heading && page.shown?.headings.get(heading);
    // Once Qt has laid the page out.
    if (at) setTimeout(() => page === this.current && this.scroll.verticalScrollBar().setValue(page.shown!.widget.pos().y + at.pos().y - 8), 30);
  }

  private build(page: Page): ShownPage {
    const widget = new QWidget();
    widget.setMaximumWidth(WIDTH);
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(9);
    const blocks = () => parseMarkdown(page.source, C);
    const texts: [number, QLabel][] = [];
    const pictures: Picture[] = [];
    const headings = new Map<string, QWidget>();
    blocks().forEach((b, i) => {
      if (b.kind === 'picture') {
        const p = new Picture(join(this.folder, b.file), b);
        pictures.push(p);
        l.addWidget(p.label);
        return;
      }
      const text = label('', true);
      text.setTextFormat(TextFormat.RichText);
      text.setTextInteractionFlags(TextInteractionFlag.TextBrowserInteraction);
      text.addEventListener('linkActivated', (url) => this.follow(url));
      if (b.anchor) headings.set(b.anchor, text);
      texts.push([i, text]);
      l.addWidget(text);
    });
    widget.setLayout(l);
    // In a row of its own: Qt works out a page's height for the width it offers, and only a row tells it
    // that the page stops at its widest. Without it the page gets too low, and its parts overlap.
    const row = new QWidget();
    const rl = new QBoxLayout(Direction.LeftToRight);
    rl.setContentsMargins(0, 0, 0, 0);
    rl.setSpacing(0);
    rl.addWidget(widget, 1);
    rl.addStretch(0);
    row.setLayout(rl);
    this.list.insertWidget(this.list.count() - 1, row);
    const color = () => {
      const now = blocks();
      for (const [i, text] of texts) text.setText((now[i] as Block & { kind: 'text' }).html);
    };
    color();
    return {
      widget: row, headings, color,
      start: () => pictures.forEach((p) => p.start()),
      stop: () => pictures.forEach((p) => p.stop()),
    };
  }
}

/** A picture on a page, loaded while the page is shown. A GIF plays. */
class Picture {
  readonly label = new QLabel();
  private movie?: QMovie;
  private on = false;

  constructor(private readonly file: string, private readonly block: Block & { kind: 'picture' }) {
    this.label.setAlignment(AlignmentFlag.AlignLeft | AlignmentFlag.AlignTop);
  }

  start(): void {
    if (this.on) return;
    this.on = true;
    const picture = new QPixmap(this.file);
    if (!picture.width()) return this.label.setText(this.block.alt);
    const w = Math.min(this.block.width ?? picture.width(), WIDTH, picture.width());
    const h = Math.round((picture.height() * w) / picture.width());
    this.label.setFixedSize(w, h);
    if (!this.file.endsWith('.gif')) {
      this.label.setScaledContents(true); // sharp on any screen: they are made at twice the size
      return this.label.setPixmap(picture);
    }
    const m = this.movie = new QMovie();
    m.setFileName(this.file);
    m.setScaledSize(new QSize(w, h));
    this.label.setMovie(m);
    m.start();
  }

  stop(): void {
    if (!this.on) return;
    this.on = false;
    this.movie?.stop();
    this.label.clear(); // keeps its size, so the page does not jump
    this.movie = undefined;
  }
}
