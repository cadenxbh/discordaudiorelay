import {
  AlignmentFlag, Direction, QBoxLayout, QIcon, QListWidget, QListWidgetItem, QSize, QWidget, ScrollBarPolicy, WidgetEventTypes,
} from '@nodegui/nodegui';
import { EMPTY_ICON, icon } from '../common/icons';
import type { Images, Waiting } from '../common/images';
import { isFolder, type FolderItem, type RailItem, type ServerItem } from '../common/types';
import { closedFolderIcon, folderBand, folderChildIcon, NO_BAND, openFolderIcon } from './railIcons';

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).map((w) => [...w][0]).join('').slice(0, 3) || '?';

/** Rail width: default (icons only), and the width from which names show next to the icons. */
export const RAIL_DEFAULT = 44;
const RAIL_WIDE = 110;

/** The column of servers and folders at the far left. */
export class ServerRail {
  readonly widget = new QWidget();
  onSelected: (id: string) => void = () => {};

  private list = new QListWidget();
  private items: QListWidgetItem[] = [];
  private entries: RailItem[] = [];
  private meta: ({ kind: 'server' | 'folder'; id: string })[] = [];
  private openFolders = new Set<string>();
  private selected = '@me';
  private readonly waiting: Waiting;

  constructor(private readonly images: Images) {
    this.waiting = images.waiting();
    this.widget.setObjectName('rail');
    this.widget.setFixedWidth(RAIL_DEFAULT);
    this.list.setIconSize(new QSize(28, 28));
    this.list.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    const rl = new QBoxLayout(Direction.TopToBottom);
    rl.setContentsMargins(0, 2, 0, 0);
    rl.addWidget(this.list);
    this.widget.setLayout(rl);
    // NodeGui passes the raw native item to click handlers, not its JS wrapper, so wrap it.
    this.list.addEventListener('itemClicked', (item) => this.onClicked(new QListWidgetItem(item as any)));
    // Switching between icon-only and icons-with-names as the rail is dragged.
    let wasWide = false;
    this.widget.addEventListener(WidgetEventTypes.Resize, () => {
      if (this.wide !== wasWide || this.wide) this.refresh();
      wasWide = this.wide;
    });
  }

  /** Shows servers and folders in order. selectedId is the server being shown. */
  setServers(list: RailItem[], selectedId?: string): void {
    this.entries = list;
    if (selectedId) this.selected = selectedId;
    this.refresh();
  }

  /**
   * Draws the rail. Folders open in place; an open folder's servers sit on its tint.
   * Wide rail (dragged out): icons plus names, left-aligned. Narrow: icons only (initials when a
   * server has no icon), centred.
   */
  refresh(): void {
    this.waiting.clear();
    this.meta = [];
    const wide = this.wide;
    let row = 0;
    let current = -1;
    const addServer = (s: ServerItem, folder?: FolderItem) => {
      const item = this.row(row);
      if (folder) item.setBackground(folderBand(folder.color));
      // In the wide rail, a folder's servers are indented under the folder's name.
      const name = folder ? `    ${s.name}` : s.name;
      const text = s.id === '@me' ? (wide ? 'Direct Messages' : 'DM') : wide ? name : initials(s.name);
      item.setText(text);
      item.setToolTip(s.name);
      item.setTextAlignment(wide ? AlignmentFlag.AlignLeft | AlignmentFlag.AlignVCenter : AlignmentFlag.AlignCenter);
      const dmIcon = s.id === '@me' ? icon('dm') : undefined;
      if (dmIcon) this.setIcon(item, dmIcon, wide ? text : '');
      if (s.iconUrl) {
        const url = s.iconUrl;
        this.waiting.show(url, {
          setIcon: (i) => {
            const pm = this.images.pixmap(url);
            this.setIcon(item, folder && pm ? folderChildIcon(pm) : i, wide ? name : '');
          },
        });
      }
      if (s.id === this.selected) current = row;
      this.meta.push({ kind: 'server', id: s.id });
      row++;
    };
    for (const entry of this.entries) {
      if (!isFolder(entry)) {
        addServer(entry);
        continue;
      }
      const open = this.openFolders.has(entry.id);
      const item = this.row(row);
      const label = entry.name || entry.servers.map((s) => s.name).slice(0, 3).join(', ');
      item.setToolTip(label);
      item.setTextAlignment(wide ? AlignmentFlag.AlignLeft | AlignmentFlag.AlignVCenter : AlignmentFlag.AlignCenter);
      const folderRow = row;
      this.meta.push({ kind: 'folder', id: entry.id });
      row++;
      if (open) {
        item.setBackground(folderBand(entry.color));
        this.setIcon(item, openFolderIcon(entry.color), wide ? label : '');
        for (const s of entry.servers) addServer(s, entry);
      } else {
        // Closed: a 2x2 preview of its servers' icons, redrawn as each icon arrives.
        const drawClosed = () => {
          const pms = entry.servers.slice(0, 4).map((s) => (s.iconUrl ? this.images.pixmap(s.iconUrl) : undefined));
          this.setIcon(item, closedFolderIcon(entry.color, pms), wide ? label : '');
        };
        drawClosed();
        for (const s of entry.servers.slice(0, 4)) {
          if (s.iconUrl && !this.images.pixmap(s.iconUrl)) this.waiting.show(s.iconUrl, { setIcon: drawClosed });
        }
        if (entry.servers.some((s) => s.id === this.selected)) current = folderRow;
      }
    }
    for (let i = row; i < this.items.length; i++) this.items[i].setHidden(true);
    this.list.setCurrentRow(Math.max(0, current));
  }

  private setIcon(item: QListWidgetItem, i: QIcon, text: string): void {
    item.setIcon(i);
    item.setText(text);
  }

  private onClicked(item: QListWidgetItem): void {
    const meta = this.meta[this.list.row(item)];
    if (!meta) return;
    if (meta.kind === 'folder') {
      if (this.openFolders.has(meta.id)) this.openFolders.delete(meta.id);
      else this.openFolders.add(meta.id);
      this.refresh();
      return;
    }
    if (meta.id === this.selected) return;
    this.selected = meta.id;
    this.onSelected(meta.id);
  }

  /**
   * Rail row i, reset to blank. Rows are reused, never removed: NodeGui frees an item again when
   * its JS object is garbage-collected, so clearing the list (which frees them first) crashes later.
   */
  private row(i: number): QListWidgetItem {
    let item = this.items[i];
    if (!item) {
      item = new QListWidgetItem();
      this.list.addItem(item);
      this.items.push(item);
    }
    item.setHidden(false);
    item.setIcon(EMPTY_ICON);
    item.setText('');
    item.setToolTip('');
    item.setBackground(NO_BAND);
    item.setSizeHint(new QSize(Math.max(36, this.widget.width() - 8), 34));
    return item;
  }

  private get wide(): boolean {
    return this.widget.width() >= RAIL_WIDE;
  }
}
