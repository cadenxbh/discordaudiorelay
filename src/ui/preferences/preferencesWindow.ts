import {
  Direction, ItemDataRole, QBoxLayout, QIcon, QKeySequence, QLineEdit, QPushButton, QScrollArea, QShortcut, QTreeWidget, QTreeWidgetItem,
  QWidget, ScrollBarPolicy, WidgetAttribute, WidgetEventTypes,
} from '@nodegui/nodegui';
import { treeButtons } from '../common/treeButtons';
import { button, column, label } from '../common/widgets';
import { GUIDE_LINKS } from './guideLinks';
import { PreferenceRows } from './preferenceRows';
import type { Edits, PreferencePage, PreferenceRow, PreviewKind, PreviewSource, Shown, VideoPreviewSource } from './preferenceTypes';

/** A page on screen, made when first shown. */
interface ShownPage {
  widget: QWidget;
  rows: Shown[];
}

/** A page in the tree. */
interface Node {
  page: PreferencePage;
  path: string;
  item: QTreeWidgetItem;
  children: Node[];
  preview?: PreviewKind;
  /** The tutorial about it. */
  guide?: string;
  shown?: ShownPage;
}

/**
 * The Preferences window: a tree of categories with a search box above it, and the settings of the
 * chosen one on the right (those of a whole branch when that is chosen, or everything a search
 * finds). Nothing takes effect before Apply; Cancel, Esc and closing the window drop the edits. It
 * knows nothing about the settings themselves: see pages/.
 */
export class PreferencesWindow {
  readonly widget = new QWidget();
  /** Open the guide at a tutorial. */
  onGuide: (tutorial: string) => void = () => {};

  private readonly search = new QLineEdit();
  private readonly tree = new QTreeWidget();
  private readonly scroll = new QScrollArea();
  private readonly rows = new PreferenceRows(this.scroll);
  private readonly list = new QBoxLayout(Direction.TopToBottom);
  private readonly nothing = label('muted');
  private readonly previewBox = new QWidget();
  private readonly playing = new QWidget();
  private readonly playingName = label('strong');
  private readonly picture = new QWidget();
  private readonly about = label('muted');
  private showEffect: () => void = () => {};
  private readonly edited = label('muted');
  private readonly applyButton: QPushButton;
  private readonly nodes: Node[] = [];
  private readonly byId = new Map<string, Node>();
  private readonly kept: unknown[] = [];
  private current: Node;
  /** A search's results are shown, not narrowed down to a category. */
  private everywhere = false;
  private filling = false;
  private previewing = false;
  private videos: ('goLive' | 'camera')[] = [];
  private stale = false;

  constructor(pages: PreferencePage[], private readonly preview: PreviewSource, private readonly video: VideoPreviewSource,
    private readonly edits: Edits, icon?: QIcon) {
    const w = this.widget;
    w.setObjectName('main');
    w.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    w.setWindowTitle('Preferences');
    if (icon) w.setWindowIcon(icon);
    w.setMinimumSize(870, 420);
    w.resize(900, 680);

    const side = new QWidget();
    side.setObjectName('side');
    side.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    side.setFixedWidth(220);
    const sl = column(6, 6);
    this.search.setPlaceholderText('Search settings');
    this.search.setClearButtonEnabled(true);
    this.search.addEventListener('textChanged', () => this.find());
    sl.addWidget(this.search);
    sl.addWidget(treeButtons((all) => this.expand(all)));
    this.tree.setHeaderHidden(true);
    this.tree.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    this.tree.addEventListener('currentItemChanged', (item) => {
      if (this.filling || !item) return;
      const node = this.byId.get(new QTreeWidgetItem(item as never).data(0, ItemDataRole.UserRole).toString());
      if (node) this.choose(node);
    });
    // Also when Qt has it as the current one already: back from all of a search's results to this category.
    this.tree.addEventListener('itemClicked', (item) => {
      const node = item && this.byId.get(new QTreeWidgetItem(item as never).data(0, ItemDataRole.UserRole).toString());
      if (node && (this.everywhere || node !== this.current)) this.choose(node);
    });
    sl.addWidget(this.tree, 1);
    side.setLayout(sl);

    const right = new QWidget();
    const rl = column(0, 0);
    this.previewBox.setObjectName('topCard');
    this.previewBox.setLayout(this.previewLayout());
    this.previewBox.setVisible(false);
    rl.addWidget(this.previewBox);
    rl.addWidget(video.widget);
    const content = new QWidget();
    content.setObjectName('main');
    content.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    this.list.setContentsMargins(14, 10, 14, 14);
    this.list.setSpacing(14);
    this.nothing.setText('No settings found.');
    this.nothing.setVisible(false);
    this.list.addWidget(this.nothing);
    const end = new QWidget();
    this.list.addWidget(end, 1);
    content.setLayout(this.list);
    this.scroll.setWidgetResizable(true);
    this.scroll.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    this.scroll.setWidget(content);
    rl.addWidget(this.scroll, 1);
    const footer = new QWidget();
    footer.setObjectName('footer');
    const fl = new QBoxLayout(Direction.LeftToRight);
    fl.setContentsMargins(14, 8, 14, 8);
    fl.setSpacing(8);
    fl.addWidget(this.edited, 1);
    this.applyButton = button('Apply', () => this.edits.apply());
    this.applyButton.setObjectName('primary');
    const cancel = button('Cancel', () => this.close());
    for (const b of [this.applyButton, cancel]) b.setMinimumSize(80, 0);
    fl.addWidget(this.applyButton);
    fl.addWidget(cancel);
    footer.setLayout(fl);
    rl.addWidget(footer);
    right.setLayout(rl);

    const l = new QBoxLayout(Direction.LeftToRight);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(0);
    l.addWidget(side);
    l.addWidget(right, 1);
    w.setLayout(l);

    this.filling = true;
    for (const p of pages) this.nodes.push(this.add(p));
    // Once the children are in, or Qt ignores it.
    this.expand(true);
    this.filling = false;
    this.current = this.nodes[0];

    w.addEventListener(WidgetEventTypes.Hide, () => this.showPreviews(false));
    w.addEventListener(WidgetEventTypes.Close, () => {
      this.showPreviews(false);
      this.edits.clear();
    });
    this.shortcut('Esc', () => (this.search.text() ? this.search.clear() : this.close()));
    this.shortcut('Ctrl+F', () => {
      this.search.setFocus();
      this.search.selectAll();
    });
  }

  /** Opens the window, at a category if one is named. */
  open(stylesheet: string, page?: string): void {
    this.widget.setStyleSheet(stylesheet);
    const node = page === undefined ? undefined : this.byId.get(page);
    if (node) {
      this.filling = true;
      this.search.setText('');
      this.filling = false;
      for (const n of this.byId.values()) {
        n.item.setHidden(false);
        if (node.path.startsWith(`${n.path} > `)) n.item.setExpanded(true);
      }
      this.choose(node);
    } else this.arrange();
    this.widget.show();
    this.widget.raise();
    this.widget.activateWindow();
    this.search.setFocus();
    this.arrange(); // the preview only runs in a window that is open
  }

  /** Closes it, without what was not applied. */
  close(): void {
    this.showPreviews(false);
    this.widget.hide();
    this.edits.clear();
  }

  restyle(stylesheet: string): void {
    this.widget.setStyleSheet(stylesheet);
  }

  /** Settings changed, here or elsewhere: shows them as they are now (once, however many changed). */
  refresh(): void {
    if (this.stale || !this.widget.isVisible()) return; // opening it refreshes it
    this.stale = true;
    setImmediate(() => {
      this.stale = false;
      this.refreshNow();
    });
  }

  private refreshNow(): void {
    for (const n of this.visible()) n.shown?.rows.forEach((r) => r.refresh());
    this.refreshFrame();
    if (this.previewing) this.showPreview(true);
    if (this.videos.length) this.video.show(this.videos);
  }

  /** The parts around the pages: the preview's words, and whether there is something to apply. */
  private refreshFrame(): void {
    this.playingName.setText(`Playing now: ${this.preview.playing()}`);
    this.about.setText(this.preview.about());
    this.showEffect();
    const n = this.edits.count;
    this.edited.setText(n ? `${n} ${n === 1 ? 'change' : 'changes'} not applied yet` : '');
    this.applyButton.setEnabled(n > 0);
  }

  private shortcut(keys: string, run: () => void): void {
    const s = new QShortcut(this.widget);
    s.setKey(new QKeySequence(keys));
    s.addEventListener('activated', run);
    this.kept.push(s);
  }

  private expand(all: boolean): void {
    for (const n of this.byId.values()) if (n.children.length) n.item.setExpanded(all);
  }

  private add(page: PreferencePage, parent?: Node): Node {
    const item = new QTreeWidgetItem();
    item.setText(0, page.title);
    item.setData(0, ItemDataRole.UserRole, page.id);
    if (parent) parent.item.addChild(item);
    else this.tree.addTopLevelItem(item);
    const node: Node = {
      page, item, children: [], preview: page.preview ?? parent?.preview,
      guide: GUIDE_LINKS[page.id] ?? parent?.guide,
      path: parent ? `${parent.path} > ${page.title}` : page.title,
    };
    this.byId.set(page.id, node);
    for (const c of page.children ?? []) node.children.push(this.add(c, node));
    return node;
  }

  private choose(node: Node): void {
    this.current = node;
    this.everywhere = false;
    this.select(node);
    this.arrange();
    this.scroll.verticalScrollBar().setValue(0);
  }

  private select(node?: Node): void {
    for (const n of this.byId.values()) n.item.setSelected(n === node);
  }

  /** The search text changed: the tree keeps the categories with results, and all results are shown. */
  private find(): void {
    if (this.filling) return;
    const words = this.words();
    this.everywhere = words.length > 0;
    const keep = (n: Node): boolean => {
      const inside = n.children.map(keep).some(Boolean); // every child, not up to the first
      const on = inside || !words.length || n.page.rows.some((r) => matches(n, r, words));
      n.item.setHidden(!on);
      return on;
    };
    this.nodes.forEach(keep);
    if (!words.length) return this.choose(this.current);
    this.expand(true);
    this.select();
    this.arrange();
    this.scroll.verticalScrollBar().setValue(0);
  }

  private words(): string[] {
    return this.search.text().toLowerCase().split(/\s+/).filter(Boolean);
  }

  /** The pages shown now, in tree order. */
  private visible(): Node[] {
    const words = this.words();
    const branch = (n: Node): Node[] => [n, ...n.children.flatMap(branch)];
    return (this.everywhere ? this.nodes : [this.current]).flatMap(branch)
      .filter((n) => (words.length ? n.page.rows.some((r) => matches(n, r, words)) : n.page.rows.length > 0));
  }

  /** Puts the right pages, and the right rows of them, on the right. */
  private arrange(): void {
    const words = this.words();
    const on = this.visible();
    for (const n of this.byId.values()) {
      if (!on.includes(n)) n.shown?.widget.setVisible(false);
    }
    for (const n of on) {
      const page = (n.shown ??= this.build(n));
      page.rows.forEach((r, i) => {
        r.widget.setVisible(!words.length || matches(n, n.page.rows[i], words));
        r.refresh();
      });
      page.widget.setVisible(true);
    }
    this.nothing.setVisible(!on.length);
    this.refreshFrame();
    this.showPreviews(this.widget.isVisible(), on);
  }

  /** The pictures for these pages: the Light Show's or the videos', whichever comes first. */
  private showPreviews(open: boolean, pages: Node[] = []): void {
    const kinds = open ? pages.flatMap((n) => n.preview ?? []) : [];
    const lightShow = kinds[0] === 'lightShow';
    const videos = lightShow ? [] : (['goLive', 'camera'] as const).filter((v) => kinds.includes(v) || kinds.includes('bothVideos'));
    this.showPreview(lightShow);
    if (videos.length) this.video.show(videos);
    else if (this.videos.length) this.video.hide();
    this.videos = videos;
  }

  private showPreview(on: boolean): void {
    this.previewBox.setVisible(on);
    if (this.preview.problem || (!on && !this.previewing)) return;
    this.previewing = on;
    if (on) this.preview.show(this.playing, this.picture, this.widget);
    else this.preview.hide(this.playing);
  }

  /** What plays now on the left; on the right the settings here, with the effect to look at. */
  private previewLayout(): QBoxLayout {
    const l = new QBoxLayout(Direction.LeftToRight);
    l.setContentsMargins(14, 12, 14, 4);
    l.setSpacing(12);
    if (this.preview.problem) {
      const why = label('muted', true);
      why.setText(this.preview.problem);
      l.addWidget(why, 1);
      return l;
    }
    const effect = new QWidget();
    const el = new QBoxLayout(Direction.LeftToRight);
    el.setContentsMargins(0, 0, 0, 0);
    el.setSpacing(8);
    const name = label('strong');
    name.setText('Preview:');
    el.addWidget(name);
    this.showEffect = this.rows.choice(this.preview.effect, el);
    effect.setLayout(el);
    effect.setFixedHeight(24);
    this.playingName.setFixedHeight(24);
    for (const [picture, title] of [[this.playing, this.playingName], [this.picture, effect]] as [QWidget, QWidget][]) {
      picture.setFixedSize(304, 171);
      picture.setAttribute(WidgetAttribute.WA_OpaquePaintEvent, true);
      const side = new QWidget();
      side.setFixedWidth(304);
      const sl = column(0, 5);
      sl.addWidget(title);
      sl.addWidget(picture);
      if (picture === this.picture) sl.addWidget(this.about);
      else sl.addStretch(1);
      side.setLayout(sl);
      l.addWidget(side);
    }
    l.addStretch(1);
    return l;
  }

  private build(n: Node): ShownPage {
    const widget = new QWidget();
    const l = column(0, 7);
    const title = label('title');
    title.setText(n.path);
    if (n.guide) {
      const head = new QWidget();
      const hl = new QBoxLayout(Direction.LeftToRight);
      hl.setContentsMargins(0, 0, 0, 0);
      hl.setSpacing(8);
      const guide = button('Guide', () => this.onGuide(n.guide!));
      guide.setObjectName('cardLink');
      guide.setToolTip('Read in the guide how this works');
      hl.addWidget(title, 1);
      hl.addWidget(guide);
      head.setLayout(hl);
      l.addWidget(head);
    } else l.addWidget(title);
    const rows = n.page.rows.map((r) => {
      const row = this.rows.make(r);
      l.addWidget(row.widget);
      return row;
    });
    widget.setLayout(l);
    // Pages sit in the order of the tree, whenever they were made (after the "nothing found" line).
    const order = [...this.byId.values()];
    const before = order.slice(0, order.indexOf(n)).filter((x) => x.shown).length;
    this.list.insertWidget(1 + before, widget);
    return { widget, rows };
  }

}

/** Every word is in the row's own text, its choices, or its place in the tree. */
function matches(n: Node, r: PreferenceRow, words: string[]): boolean {
  if (r.kind === 'note') return false;
  const hint = typeof r.hint === 'function' ? r.hint() : r.hint;
  const inside = r.kind === 'choice' ? r.options().map(([, t]) => t) : r.kind === 'ticks' ? r.groups().flatMap(([g, items]) => [g, ...items.map(([, t]) => t)]) : [];
  const text = [n.path, r.label, hint, r.words, ...inside].join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}
