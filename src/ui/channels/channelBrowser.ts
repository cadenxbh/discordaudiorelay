import {
  ContextMenuPolicy, Direction, ItemDataRole, ItemFlag, QAction, QBoxLayout, QMenu, QPoint, QTreeWidget, QTreeWidgetItem, QWidget, ScrollBarPolicy,
  WidgetEventTypes,
} from '@nodegui/nodegui';
import { ElidedLabel } from '../common/elide';
import { EMPTY_ICON, icon } from '../common/icons';
import { Images } from '../common/images';
import type { ChannelSection, MeterFrame, ParticipantItem } from '../common/types';
import { settingsMenu } from '../menus/settingsMenu';
import { LyricsPanel } from '../panels/lyricsPanel';
import { MediaPanel } from '../panels/mediaPanel';
import { Oscilloscope } from '../views';
import { AccountPanel } from './accountPanel';
import { coverStatus, makeCover, setClearCovers, setCover, type Cover } from './participantRow';
import { ServerRail } from './serverRail';
import { VoicePanel } from './voicePanel';

/** Width of the status column (call / muted / deafened). */
const STATUS_WIDTH = 24;

/** A pooled tree row and its child rows. */
type Row = { item: QTreeWidgetItem; kids: Row[]; cover?: Cover };

/** Hides pooled rows from index n on. */
function hideFrom(level: Row[], n: number): void {
  for (let i = n; i < level.length; i++) level[i].item.setHidden(true);
}

/**
 * Left side: server rail, then the voice channels (with who is in them) or DMs of the selected
 * server, then the account panel. Images are requested by URL through onNeedImage and delivered
 * with setImage; avatars are shown whole (square), not cropped.
 */
export class ChannelBrowser {
  /** Icons by address, for everything here. */
  readonly images = new Images();
  readonly servers = new ServerRail(this.images);
  readonly side = new QWidget();
  readonly voice = new VoicePanel();
  /** Now playing (the system's media session), between the voice panel and the account. */
  readonly media = new MediaPanel();
  /** Synced lyrics, just above the now-playing panel. */
  readonly lyrics = new LyricsPanel();
  readonly account = new AccountPanel(this.images);

  onChannelSelected: (id: string | null) => void = () => {};
  onChannelActivated: (id: string) => void = () => {};
  /** "Follow" was picked after a right-click on someone in a call. */
  onFollow: (userId: string) => void = () => {};

  private top: Row[] = [];
  private lastChannels?: [string, ChannelSection[], string | undefined];
  /** Asked to open a page of the Preferences. */
  onSettings: (page: string) => void = () => {};
  /** Small oscilloscope of the input, above the lyrics and the player. */
  private miniWave = new Oscilloscope(true);
  private miniBox = new QWidget();
  private header = new ElidedLabel();
  private tree = new QTreeWidget();
  private personMenu = new QMenu();
  private followPerson = new QAction();
  /** The person whose row was pressed last. */
  private pressed?: { id: string; name: string };
  private shownPeople = new Map<string, string>();
  private suppress = false;

  private readonly waiting = this.images.waiting();

  constructor() {
    // Channel column
    this.side.setObjectName('side');
    this.side.setFixedWidth(190); // the drag bar next to it changes this
    this.header.setObjectName('sideHeader');
    this.tree.setHeaderHidden(true);
    this.tree.setColumnCount(2); // name | status (call, muted, deafened)
    this.tree.setColumnWidth(0, 140);
    this.tree.setColumnWidth(1, STATUS_WIDTH);
    // The name column takes all the width the status column does not, so names use the panel's
    // width (Qt keeps column widths fixed otherwise).
    this.tree.addEventListener(WidgetEventTypes.Resize, () =>
      this.tree.setColumnWidth(0, Math.max(60, this.tree.width() - STATUS_WIDTH - 12)));
    this.tree.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);

    const sl = new QBoxLayout(Direction.TopToBottom);
    sl.setContentsMargins(0, 0, 0, 0);
    sl.setSpacing(0);
    sl.addWidget(this.header);
    sl.addWidget(this.tree, 1);
    sl.addWidget(this.voice.widget);
    this.miniBox.setObjectName('voicePanel');
    const ml = new QBoxLayout(Direction.TopToBottom);
    ml.setContentsMargins(6, 4, 6, 4);
    ml.addWidget(this.miniWave.widget);
    this.miniBox.setLayout(ml);
    this.miniWave.widget.setFixedHeight(28);
    this.miniBox.setVisible(false);
    sl.addWidget(this.miniBox);
    sl.addWidget(this.lyrics.widget);
    sl.addWidget(this.media.widget);
    settingsMenu(this.miniBox, 'Oscilloscope', () => this.onSettings('scopes'));
    settingsMenu(this.lyrics.widget, 'Lyrics', () => this.onSettings('lyricsApp'));
    settingsMenu(this.media.widget, 'Now Playing', () => this.onSettings('nowplaying'));
    sl.addWidget(this.account.widget);
    this.side.setLayout(sl);

    this.tree.addEventListener('currentItemChanged', (current) => {
      if (!this.suppress) this.onChannelSelected(current ? channelId(new QTreeWidgetItem(current as any)) : null);
    });
    // One click joins (or moves to) a channel, like Discord.
    this.tree.addEventListener('itemClicked', (item) => {
      const id = item && channelId(new QTreeWidgetItem(item as any)); // the raw native item, not its wrapper
      if (id) this.onChannelActivated(id);
    });
    // Right-click on someone: follow them. (Qt reports the press, with its row, before the menu request.)
    this.followPerson.addEventListener('triggered', () => this.pressed && this.onFollow(this.pressed.id));
    this.personMenu.addAction(this.followPerson);
    this.tree.addEventListener('itemPressed', (item) => {
      const id = item && personId(new QTreeWidgetItem(item as any));
      this.pressed = id ? { id, name: this.shownPeople.get(id) ?? 'them' } : undefined;
    });
    this.tree.setContextMenuPolicy(ContextMenuPolicy.CustomContextMenu);
    this.tree.addEventListener('customContextMenuRequested', (pos) => {
      if (!this.pressed) return;
      this.followPerson.setText(`Follow ${this.pressed.name.replace(/&/g, '&&')} between voice channels`);
      this.personMenu.popup(this.tree.mapToGlobal(new QPoint(pos.x, pos.y)));
    });
  }

  setChannels(title: string, sections: ChannelSection[], selectedId?: string): void {
    this.lastChannels = [title, sections, selectedId];
    this.header.setText(title);
    this.suppress = true;
    this.waiting.clear();
    this.shownPeople.clear();
    let top = 0;
    let any = false;
    for (const sec of sections) {
      let parent: Row | undefined;
      if (sec.name) {
        parent = this.row(this.top, top++, undefined);
        parent.item.setText(0, sec.name.toUpperCase());
        parent.item.setFlags(ItemFlag.ItemIsEnabled); // collapsible, not selectable
      }
      let n = 0;
      for (const c of sec.channels) {
        any = true;
        const row = parent ? this.row(parent.kids, n++, parent.item) : this.row(this.top, top++, undefined);
        const item = row.item;
        item.setText(0, c.name);
        item.setFlags(ItemFlag.ItemIsEnabled | ItemFlag.ItemIsSelectable);
        item.setData(0, ItemDataRole.UserRole, `c:${c.id}`);
        if (c.iconUrl) this.waiting.show(c.iconUrl, { setIcon: (i) => item.setIcon(0, i) });
        else {
          const fallback = icon(c.kind === 'voice' ? 'voice' : 'group');
          if (fallback) item.setIcon(0, fallback);
        }
        if (c.callActive) setStatus(item, 'call', 'call');
        c.members.forEach((m, j) => this.fillParticipant(this.row(row.kids, j, item), m));
        hideFrom(row.kids, c.members.length);
        item.setExpanded(true);
        if (c.id === selectedId) item.setSelected(true);
      }
      if (parent) {
        hideFrom(parent.kids, n);
        parent.item.setExpanded(true); // after the children exist, or Qt ignores it
      }
    }
    if (!any) {
      const empty = this.row(this.top, top++, undefined);
      empty.item.setFlags(ItemFlag.ItemIsEnabled);
      const c = this.cover(empty); // not interactive: no hover
      c.avatar.setVisible(false);
      c.name.setText('No joinable voice channels');
    }
    hideFrom(this.top, top);
    this.suppress = false;
  }

  /** Tree row i of a level, reset to blank and shown. Rows are reused, never removed (see ServerRail.row). */
  private row(level: Row[], i: number, parent: QTreeWidgetItem | undefined): Row {
    let r = level[i];
    if (!r) {
      r = { item: new QTreeWidgetItem(), kids: [] };
      if (parent) parent.addChild(r.item);
      else this.tree.addTopLevelItem(r.item);
      level.push(r);
    }
    const it = r.item;
    if (r.cover?.on) setCover(r.cover, false);
    it.setHidden(false);
    it.setSelected(false);
    it.setText(0, '');
    it.setText(1, '');
    it.setIcon(0, EMPTY_ICON);
    it.setIcon(1, EMPTY_ICON);
    it.setData(0, ItemDataRole.UserRole, '');
    return r;
  }

  private fillParticipant(row: Row, m: ParticipantItem): void {
    const c = this.cover(row);
    row.item.setFlags(ItemFlag.ItemIsEnabled); // not selectable
    row.item.setData(0, ItemDataRole.UserRole, `u:${m.id}`);
    this.shownPeople.set(m.id, m.name);
    c.name.setText(m.name);
    c.avatar.setVisible(true);
    this.waiting.show(m.avatarUrl, {
      setIcon: (i) => c.avatar.setPixmap(i.pixmap(18, 18)), // whole image, aspect kept
    });
    // Deafened implies muted, so show the stronger state only. Moderator mutes / deafens are red.
    c.status.clear();
    c.status.setToolTip('');
    if (m.deafened) coverStatus(c, 'deafened', 'deaf', !!m.serverDeafened);
    else if (m.muted) coverStatus(c, 'muted', 'muted', !!m.serverMuted);
    c.live.setVisible(!!m.streaming);
  }

  /** The row's overlay, created on first use (and then reused with the row), switched on. */
  private cover(row: Row): Cover {
    row.cover ??= makeCover(this.tree, row.item);
    setCover(row.cover, true);
    return row.cover;
  }

  setMiniScopeTrails(level: number): void {
    this.miniWave.setTrails(level);
  }

  /** Sets the time across the mini oscilloscope, ms. */
  setMiniScopeWindow(ms: number): void {
    this.miniWave.setWindow(ms);
  }

  /** Turns the mini oscilloscope on or off. */
  setMiniWaveform(on: boolean): void {
    this.miniBox.setVisible(on);
  }

  /** Feeds the mini waveform (ignored while it is hidden). */
  pushFrame(f: MeterFrame): void {
    if (this.miniBox.isVisible()) this.miniWave.push(f, 1 / 30);
  }

  /** See-through mode (animated background running): user rows lose their solid backing. */
  setSeeThrough(on: boolean): void {
    if (setClearCovers(on) && this.lastChannels) this.setChannels(...this.lastChannels);
  }

  /** Redraws everything with the current theme (colors and icons). */
  refreshTheme(): void {
    this.voice.refreshTheme();
    this.servers.refresh();
    if (this.lastChannels) this.setChannels(...this.lastChannels);
    this.media.refreshTheme();
    this.lyrics.refreshTheme();
    this.miniWave.reset();
  }

  /** Delivers an image asked for through images.onNeed. */
  setImage(url: string, data: Buffer): void {
    const pm = this.images.deliver(url, data);
    if (pm) this.account.imageArrived(url, pm);
  }
}

/** Status column: the SVG icon if provided, else a short word. */
function setStatus(item: QTreeWidgetItem, name: 'call' | 'muted' | 'deafened', fallback: string): void {
  const i = icon(name);
  if (i) item.setIcon(1, i);
  else item.setText(1, fallback);
}

function personId(item: QTreeWidgetItem): string | null {
  const v = item.data(0, ItemDataRole.UserRole).toString();
  return v.startsWith('u:') ? v.slice(2) : null;
}

function channelId(item: QTreeWidgetItem): string | null {
  const v = item.data(0, ItemDataRole.UserRole).toString();
  return v.startsWith('c:') ? v.slice(2) : null;
}
