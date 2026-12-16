import {
  QWidget,
  QLabel,
  QListWidget,
  QListWidgetItem,
  QPushButton,
  QTreeWidget,
  QTreeWidgetItem,
  QBoxLayout,
  Direction,
  QSize,
  QIcon,
  QPixmap,
  ItemFlag,
  ItemDataRole,
  AlignmentFlag,
  ScrollBarPolicy,
  WidgetAttribute,
  WidgetEventTypes,
  AspectRatioMode,
  TransformationMode,
  QMenu,
  QAction,
  CursorShape,
  QMouseEvent,
  ContextMenuPolicy,
  QPoint,
  QInputDialog,
  QColor,
} from '@nodegui/nodegui';
import { C } from './theme';
import { Oscilloscope } from './views';
import { MediaPanel } from './mediaPanel';
import { LyricsPanel } from './lyricsPanel';
import { ElidedLabel } from './elide';
import { icon, imageIcon, roundPicture } from './icons';
import { isFolder, type ServerItem, type FolderItem, type RailItem, type ChannelSection, type ChannelItem, type ParticipantItem, type MeterFrame, type PresenceStatus } from './types';
import { closedFolderIcon, openFolderIcon, folderChildIcon, folderBand, NO_BAND } from './railIcons';

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).map((w) => [...w][0]).join('').slice(0, 3) || '?';

const EMPTY_ICON = new QIcon();
/** Rail width: default (icons only), and the width from which names show next to the icons. */
export const RAIL_DEFAULT = 44;
const RAIL_WIDE = 110;
/** Width of the status column (call / muted / deafened). */
const STATUS_WIDTH = 24;

/**
 * An opaque overlay for a non-interactive row (a participant, or a placeholder). It covers the
 * row's cells so Qt's hover highlight does not show through, and lets the mouse pass to the tree.
 * (Disabling the item would also remove the hover, but Qt then greys out its avatar.)
 */
type Cover = { main: QWidget; filler: QWidget; avatar: QLabel; name: ElidedLabel; live: QLabel; status: QLabel; on: boolean };

/** A pooled tree row and its child rows. */
type Row = { item: QTreeWidgetItem; kids: Row[]; cover?: Cover };

/** Hides pooled rows from index n on. */
function hideFrom(level: Row[], n: number): void {
  for (let i = n; i < level.length; i++) level[i].item.setHidden(true);
}

/** Anything that can show an icon once its image has loaded. */
type IconTarget = { setIcon: (icon: QIcon) => void };

/**
 * Left side: server rail, then the voice channels (with who is in them) or DMs of the selected
 * server, then the account panel. Images are requested by URL through onNeedImage and delivered
 * with setImage; avatars are shown whole (square), not cropped.
 */
export class ChannelBrowser {
  readonly rail = new QWidget();
  readonly side = new QWidget();

  onServerSelected: (id: string) => void = () => {};
  onChannelSelected: (id: string | null) => void = () => {};
  onChannelActivated: (id: string) => void = () => {};
  onNeedImage: (url: string) => void = () => {};

  onMuteToggled: (muted: boolean) => void = () => {};
  onDisconnect: () => void = () => {};
  /** "Follow" was picked after a right-click on someone in a call. */
  onFollow: (userId: string) => void = () => {};

  private servers = new QListWidget();
  private railItems: QListWidgetItem[] = [];
  private railList: RailItem[] = [];
  private railMeta: ({ kind: 'server' | 'folder'; id: string })[] = [];
  private openFolders = new Set<string>();
  private selectedServer = '@me';
  private top: Row[] = [];
  private liveId: string | undefined;
  private voicePanel = new QWidget();
  private lastChannels?: [string, ChannelSection[], string | undefined];
  private lastVoice: Parameters<ChannelBrowser['setVoice']>[0] = null;
  /** Now playing (the system's media session), between the voice panel and the account. */
  readonly media = new MediaPanel();
  /** Synced lyrics, just above the now-playing panel. */
  readonly lyrics = new LyricsPanel();
  /** Small oscilloscope of the input, above the lyrics and the player. */
  private miniWave = new Oscilloscope(true);
  private miniBox = new QWidget();
  private voiceStatus = new ElidedLabel();
  private voiceChannel = new ElidedLabel();
  private muteButton = new QPushButton();
  private disconnectButton = new QPushButton();
  private header = new ElidedLabel();
  private tree = new QTreeWidget();
  private avatar = new QLabel();
  private statusMenu = new QMenu();
  private statusActions = new Map<PresenceStatus, QAction>();
  private clearCustom = new QAction();
  private presence: PresenceStatus = 'online';
  private customText = '';
  private liveText = '';
  /** Status picked in the menu under the account (status, custom text). */
  onStatusChanged: (status: PresenceStatus, customText: string) => void = () => {};
  private account = new ElidedLabel();
  private live = new ElidedLabel();
  private accountAvatarUrl = '';
  private customHidden = false;
  private personMenu = new QMenu();
  private followPerson = new QAction();
  /** The person whose row was pressed last. */
  private pressed?: { id: string; name: string };
  private shownPeople = new Map<string, string>();
  private suppress = false;

  private icons = new Map<string, QIcon>();
  private pixmaps = new Map<string, QPixmap>();
  private requested = new Set<string>();
  // Items waiting for an image, per list. Reset whenever that list is re-rendered (rows get reused).
  private serverPending = new Map<string, IconTarget[]>();
  private treePending = new Map<string, IconTarget[]>();

  constructor() {
    // Server rail
    this.rail.setObjectName('rail');
    this.rail.setFixedWidth(RAIL_DEFAULT);
    this.servers.setIconSize(new QSize(28, 28));
    this.servers.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    const rl = new QBoxLayout(Direction.TopToBottom);
    rl.setContentsMargins(0, 2, 0, 0);
    rl.addWidget(this.servers);
    this.rail.setLayout(rl);
    // NodeGui passes the raw native item to click handlers, not its JS wrapper, so wrap it.
    this.servers.addEventListener('itemClicked', (item) => this.onRailClicked(new QListWidgetItem(item as any)));
    // Switching between icon-only and icons-with-names as the rail is dragged.
    let wasWide = false;
    this.rail.addEventListener(WidgetEventTypes.Resize, () => {
      if (this.railWide !== wasWide || this.railWide) this.renderRail();
      wasWide = this.railWide;
    });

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

    // Voice panel (like Discord's): status and channel, then mute and disconnect.
    this.voicePanel.setObjectName('voicePanel');
    const vl = new QBoxLayout(Direction.LeftToRight);
    vl.setContentsMargins(6, 3, 4, 3);
    vl.setSpacing(2);
    this.voiceChannel.setObjectName('muted');
    const vtext = new QWidget();
    const vtl = new QBoxLayout(Direction.TopToBottom);
    vtl.setContentsMargins(0, 0, 0, 0);
    vtl.setSpacing(0);
    vtl.addWidget(this.voiceStatus);
    vtl.addWidget(this.voiceChannel);
    vtext.setLayout(vtl);
    this.muteButton.setObjectName('voiceButton');
    this.muteButton.setCheckable(true);
    this.disconnectButton.setObjectName('disconnect');
    this.disconnectButton.setToolTip('Disconnect');
    const hang = icon('disconnect');
    if (hang) this.disconnectButton.setIcon(hang);
    else this.disconnectButton.setText('Leave');
    for (const b of [this.muteButton, this.disconnectButton]) b.setIconSize(new QSize(16, 16));
    vl.addWidget(vtext, 1);
    vl.addWidget(this.muteButton);
    vl.addWidget(this.disconnectButton);
    this.voicePanel.setLayout(vl);
    this.voicePanel.setVisible(false);
    this.setMuted(false);
    this.muteButton.addEventListener('clicked', () => {
      const muted = this.muteButton.isChecked();
      this.setMuted(muted); // icon follows the click at once; the app confirms it via setMuted
      this.onMuteToggled(muted);
    });
    this.disconnectButton.addEventListener('clicked', () => this.onDisconnect());

    const panel = new QWidget();
    panel.setObjectName('userPanel');
    panel.setCursor(CursorShape.PointingHandCursor);
    panel.setToolTip('Set your status');
    this.buildStatusMenu();
    panel.addEventListener(WidgetEventTypes.MouseButtonPress, (e) => {
      const ev = new QMouseEvent(e as any);
      this.statusMenu.exec(new QPoint(ev.globalX(), ev.globalY()));
    });
    const pl = new QBoxLayout(Direction.LeftToRight);
    pl.setContentsMargins(6, 3, 6, 3);
    pl.setSpacing(6);
    this.avatar.setFixedSize(24, 24);
    this.account.setObjectName('strong');
    this.live.setObjectName('muted');
    const names = new QWidget();
    const nl = new QBoxLayout(Direction.TopToBottom);
    nl.setContentsMargins(0, 0, 0, 0);
    nl.setSpacing(0);
    nl.addWidget(this.account);
    nl.addWidget(this.live);
    names.setLayout(nl);
    pl.addWidget(this.avatar);
    pl.addWidget(names, 1);
    panel.setLayout(pl);

    const sl = new QBoxLayout(Direction.TopToBottom);
    sl.setContentsMargins(0, 0, 0, 0);
    sl.setSpacing(0);
    sl.addWidget(this.header);
    sl.addWidget(this.tree, 1);
    sl.addWidget(this.voicePanel);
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
    sl.addWidget(panel);
    this.side.setLayout(sl);

    this.tree.addEventListener('currentItemChanged', (current) => {
      if (!this.suppress) this.onChannelSelected(current ? channelId(new QTreeWidgetItem(current as any)) : null);
    });
    // One click joins (or moves to) a channel, like Discord.
    this.tree.addEventListener('itemClicked', (item) => {
      const id = item && channelId(new QTreeWidgetItem(item as any)); // raw native item, as above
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

  /** Shows the rail: servers and folders in order. selectedId is the server being shown. */
  setServers(list: RailItem[], selectedId?: string): void {
    this.railList = list;
    if (selectedId) this.selectedServer = selectedId;
    this.renderRail();
  }

  /**
   * Draws the rail from railList. Folders open in place; an open folder's servers sit on its tint.
   * Wide rail (dragged out): icons plus names, left-aligned. Narrow: icons only (initials when a
   * server has no icon), centred.
   */
  private renderRail(): void {
    this.suppress = true;
    this.serverPending.clear();
    this.railMeta = [];
    const wide = this.railWide;
    let row = 0;
    let current = -1;
    const addServer = (s: ServerItem, folder?: FolderItem) => {
      const item = this.railRow(row);
      if (folder) item.setBackground(folderBand(folder.color));
      // In the wide rail, a folder's servers are indented under the folder's name.
      const name = folder ? `    ${s.name}` : s.name;
      const text = s.id === '@me' ? (wide ? 'Direct Messages' : 'DM') : wide ? name : initials(s.name);
      item.setText(text);
      item.setToolTip(s.name);
      item.setTextAlignment(wide ? AlignmentFlag.AlignLeft | AlignmentFlag.AlignVCenter : AlignmentFlag.AlignCenter);
      const dmIcon = s.id === '@me' ? icon('dm') : undefined;
      if (dmIcon) this.setRailIcon(item, dmIcon, wide ? text : '');
      if (s.iconUrl) {
        const url = s.iconUrl;
        this.withIcon(url, this.serverPending, {
          setIcon: (i) => {
            const pm = this.pixmaps.get(url);
            this.setRailIcon(item, folder && pm ? folderChildIcon(pm) : i, wide ? name : '');
          },
        });
      }
      if (s.id === this.selectedServer) current = row;
      this.railMeta.push({ kind: 'server', id: s.id });
      row++;
    };
    for (const entry of this.railList) {
      if (!isFolder(entry)) {
        addServer(entry);
        continue;
      }
      const open = this.openFolders.has(entry.id);
      const item = this.railRow(row);
      const label = entry.name || entry.servers.map((s) => s.name).slice(0, 3).join(', ');
      item.setToolTip(label);
      item.setTextAlignment(wide ? AlignmentFlag.AlignLeft | AlignmentFlag.AlignVCenter : AlignmentFlag.AlignCenter);
      const folderRow = row;
      this.railMeta.push({ kind: 'folder', id: entry.id });
      row++;
      if (open) {
        item.setBackground(folderBand(entry.color));
        this.setRailIcon(item, openFolderIcon(entry.color), wide ? label : '');
        for (const s of entry.servers) addServer(s, entry);
      } else {
        // Closed: a 2x2 preview of its servers' icons, redrawn as each icon arrives.
        const drawClosed = () => {
          const pms = entry.servers.slice(0, 4).map((s) => (s.iconUrl ? this.pixmaps.get(s.iconUrl) : undefined));
          this.setRailIcon(item, closedFolderIcon(entry.color, pms), wide ? label : '');
        };
        drawClosed();
        for (const s of entry.servers.slice(0, 4)) {
          if (s.iconUrl && !this.pixmaps.has(s.iconUrl)) this.withIcon(s.iconUrl, this.serverPending, { setIcon: drawClosed });
        }
        if (entry.servers.some((s) => s.id === this.selectedServer)) current = folderRow;
      }
    }
    for (let i = row; i < this.railItems.length; i++) this.railItems[i].setHidden(true);
    this.servers.setCurrentRow(Math.max(0, current));
    this.suppress = false;
  }

  private setRailIcon(item: QListWidgetItem, i: QIcon, text: string): void {
    item.setIcon(i);
    item.setText(text);
  }

  private onRailClicked(item: QListWidgetItem): void {
    const meta = this.railMeta[this.servers.row(item)];
    if (!meta) return;
    if (meta.kind === 'folder') {
      if (this.openFolders.has(meta.id)) this.openFolders.delete(meta.id);
      else this.openFolders.add(meta.id);
      this.renderRail();
      return;
    }
    if (meta.id === this.selectedServer) return;
    this.selectedServer = meta.id;
    this.onServerSelected(meta.id);
  }

  /**
   * Rail row i, reset to blank. Rows are reused, never removed: NodeGui frees an item again when
   * its JS object is garbage-collected, so clearing the list (which frees them first) crashes later.
   */
  private railRow(i: number): QListWidgetItem {
    let item = this.railItems[i];
    if (!item) {
      item = new QListWidgetItem();
      this.servers.addItem(item);
      this.railItems.push(item);
    }
    item.setHidden(false);
    item.setIcon(EMPTY_ICON);
    item.setText('');
    item.setToolTip('');
    item.setBackground(NO_BAND);
    item.setSizeHint(new QSize(Math.max(36, this.rail.width() - 8), 34));
    return item;
  }

  private get railWide(): boolean {
    return this.rail.width() >= RAIL_WIDE;
  }

  setChannels(title: string, sections: ChannelSection[], selectedId?: string): void {
    this.lastChannels = [title, sections, selectedId];
    this.header.setText(title);
    this.suppress = true;
    this.treePending.clear();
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
        if (c.iconUrl) this.withIcon(c.iconUrl, this.treePending, { setIcon: (i) => item.setIcon(0, i) });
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

  /** Tree row i of a level, reset to blank and shown. Rows are reused, never removed (see railRow). */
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
    this.withIcon(m.avatarUrl, this.treePending, {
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
    if (!row.cover) {
      const main = new QWidget();
      const avatar = new QLabel();
      avatar.setFixedSize(18, 18);
      const name = new ElidedLabel();
      const status = new QLabel();
      // Discord's red LIVE tag, at the row's right end (next to the status icon) while streaming.
      const live = new QLabel();
      live.setText('LIVE');
      live.setStyleSheet(LIVE_TAG);
      live.setVisible(false);
      const l = new QBoxLayout(Direction.LeftToRight);
      l.setContentsMargins(2, 0, 2, 0);
      l.setSpacing(5);
      l.addWidget(avatar);
      l.addWidget(name, 1);
      l.addWidget(live);
      main.setLayout(l);
      main.setAttribute(WidgetAttribute.WA_StyledBackground, true);
      main.setAttribute(WidgetAttribute.WA_TransparentForMouseEvents, true);
      // Item widgets are per cell: column 0 has avatar and name, column 1 the status icon.
      const filler = new QWidget();
      const fl = new QBoxLayout(Direction.LeftToRight);
      fl.setContentsMargins(0, 0, 0, 0);
      fl.addWidget(status, 0, AlignmentFlag.AlignCenter);
      filler.setLayout(fl);
      filler.setAttribute(WidgetAttribute.WA_StyledBackground, true);
      filler.setAttribute(WidgetAttribute.WA_TransparentForMouseEvents, true);
      this.tree.setItemWidget(row.item, 0, main);
      this.tree.setItemWidget(row.item, 1, filler);
      row.cover = { main, filler, avatar, name, live, status, on: true };
      setCover(row.cover, false);
    }
    setCover(row.cover, true);
    return row.cover;
  }

  /**
   * Voice panel above the account name. null hides it (not in a channel). `channel` is the
   * channel or call name; `phase` picks the status line.
   */
  /** Shows "Server Muted" in red in the voice panel while a moderator has this account muted. */
  setServerMuted(muted: boolean, deafened: boolean): void {
    this.serverMuted = muted ? (deafened ? 'Server Deafened' : 'Server Muted') : '';
    this.setVoice(this.lastVoice);
  }
  private serverMuted = '';

  setVoice(v: { phase: 'connecting' | 'streaming' | 'error'; message: string; channel: string; id: string } | null): void {
    this.lastVoice = v;
    this.liveId = v?.id;
    this.voicePanel.setVisible(!!v);
    if (!v) return;
    const [text, color] = this.serverMuted && v.phase === 'streaming' ? [this.serverMuted, C.red]
      : v.phase === 'streaming' ? ['Voice Connected', C.green]
      : v.phase === 'connecting' ? ['Connecting…', C.yellow]
      : [v.message, C.red];
    this.voiceStatus.setText(text);
    this.voiceStatus.setStyleSheet(`color: ${color}; font-weight: 600;`);
    this.voiceStatus.setToolTip(v.message);
    this.voiceChannel.setText(v.channel);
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

  /** Redraws everything with the current theme (colors and icons). */
  /** See-through mode (animated background running): user rows lose their solid backing. */
  setSeeThrough(on: boolean): void {
    if (clearCovers === on) return;
    clearCovers = on;
    if (this.lastChannels) this.setChannels(...this.lastChannels);
  }

  refreshTheme(): void {
    const hang = icon('disconnect');
    if (hang) this.disconnectButton.setIcon(hang);
    this.setMuted(this.muteButton.isChecked());
    this.setVoice(this.lastVoice);
    this.renderRail();
    if (this.lastChannels) this.setChannels(...this.lastChannels);
    this.media.refreshTheme();
    this.lyrics.refreshTheme();
    this.miniWave.reset();
  }

  setMuted(muted: boolean): void {
    this.muteButton.setChecked(muted);
    this.muteButton.setToolTip(muted ? 'Unmute (Ctrl+M)' : 'Mute (Ctrl+M)');
    const i = icon(muted ? 'muted' : 'mic');
    if (i) this.muteButton.setIcon(i);
    else this.muteButton.setText(muted ? 'Unmute' : 'Mute');
  }

  setAccount(name: string, avatarUrl?: string): void {
    this.account.setText(name);
    this.accountAvatarUrl = avatarUrl ?? '';
    this.avatar.setVisible(!!avatarUrl);
    if (!avatarUrl) return;
    const pm = this.pixmaps.get(avatarUrl);
    if (pm) this.showAccountAvatar(pm);
    else this.request(avatarUrl);
  }

  /** Connection text under the name ('' when connected): shown instead of the custom status. */
  setLive(text: string): void {
    this.liveText = text;
    this.showSubtitle();
  }

  /** Shows the account's status (dot on the avatar, ticked in the menu) and custom status text. */
  showStatus(status: PresenceStatus, customText: string): void {
    this.presence = status;
    this.customText = customText;
    for (const [s, a] of this.statusActions) a.setChecked(s === status);
    this.clearCustom.setEnabled(!!customText);
    this.showSubtitle();
    const pm = this.pixmaps.get(this.accountAvatarUrl);
    if (pm) this.showAccountAvatar(pm);
  }

  /** Keeps the custom status text off the screen (streamer mode). */
  setCustomHidden(on: boolean): void {
    this.customHidden = on;
    this.showSubtitle();
  }

  private showSubtitle(): void {
    const text = this.liveText || (this.customHidden ? '' : this.customText);
    this.live.setText(text);
    this.live.setVisible(!!text);
  }

  private buildStatusMenu(): void {
    const names: [PresenceStatus, string][] = [['online', 'Online'], ['idle', 'Idle'], ['dnd', 'Do Not Disturb'], ['invisible', 'Invisible']];
    for (const [s, name] of names) {
      const a = new QAction();
      a.setText(name);
      a.setCheckable(true);
      a.addEventListener('triggered', () => {
        this.showStatus(s, this.customText);
        this.onStatusChanged(s, this.customText);
      });
      this.statusMenu.addAction(a);
      this.statusActions.set(s, a);
    }
    this.statusMenu.addSeparator();
    const set = new QAction();
    set.setText('Set custom status...');
    set.addEventListener('triggered', () => {
      const d = new QInputDialog();
      d.setWindowTitle('Custom status');
      d.setLabelText("What's on your mind? (leave empty to clear)");
      d.setTextValue(this.customText);
      d.setOkButtonText('Save');
      d.exec();
      if (d.result() !== 1) return; // cancelled
      const text = d.textValue().trim().slice(0, 128);
      this.showStatus(this.presence, text);
      this.onStatusChanged(this.presence, text);
    });
    this.statusMenu.addAction(set);
    this.clearCustom.setText('Clear custom status');
    this.clearCustom.addEventListener('triggered', () => {
      this.showStatus(this.presence, '');
      this.onStatusChanged(this.presence, '');
    });
    this.statusMenu.addAction(this.clearCustom);
  }

  /** Delivers an image requested through onNeedImage. */
  setImage(url: string, data: Buffer): void {
    const pm = new QPixmap();
    if (!pm.loadFromData(data)) return;
    const icon = imageIcon(pm);
    this.icons.set(url, icon);
    this.pixmaps.set(url, pm);
    for (const pending of [this.serverPending, this.treePending]) {
      for (const t of pending.get(url) ?? []) t.setIcon(icon);
      pending.delete(url);
    }
    if (url === this.accountAvatarUrl) this.showAccountAvatar(pm);
  }

  /** The avatar, round, with the status dot at the bottom right like Discord. */
  private showAccountAvatar(pm: QPixmap): void {
    this.avatar.setPixmap(avatarWithStatus(pm, this.presence).scaled(24, 24, AspectRatioMode.KeepAspectRatio, TransformationMode.SmoothTransformation));
  }

  private withIcon(url: string, pending: Map<string, IconTarget[]>, target: IconTarget): void {
    const icon = this.icons.get(url);
    if (icon) return target.setIcon(icon);
    if (!pending.has(url)) pending.set(url, []);
    pending.get(url)!.push(target);
    this.request(url);
  }

  private request(url: string): void {
    if (this.requested.has(url)) return;
    this.requested.add(url);
    this.onNeedImage(url);
  }
}

/** Over the animated background the overlays are clear too, so no solid strip shows behind names. */
let clearCovers = false;

/** Shows or blanks a row overlay. Blank overlays are transparent, so the row looks normal. */
function setCover(c: Cover, on: boolean): void {
  c.on = on;
  const bg = on && !clearCovers ? `background: ${C.bg};` : 'background: transparent;';
  c.main.setStyleSheet(bg);
  c.filler.setStyleSheet(bg);
  if (!on) {
    c.avatar.clear();
    c.name.setText('');
    c.status.clear();
    c.live.setVisible(false);
  }
}

const LIVE_TAG = 'background: #ed4245; color: #ffffff; font-size: 9px; font-weight: 700; border-radius: 3px; padding: 0px 4px;';

/** The overlay's status: the SVG icon if provided, else a short word. */
function coverStatus(c: Cover, name: 'muted' | 'deafened', fallback: string, server: boolean): void {
  const i = icon(name, server ? C.red : undefined);
  c.status.setToolTip(server ? `Server ${name === 'muted' ? 'muted' : 'deafened'} by a moderator` : `${name === 'muted' ? 'Muted' : 'Deafened'}`);
  if (i) c.status.setPixmap(i.pixmap(16, 16));
  else c.status.setText(fallback);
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

const STATUS_COLORS: Record<PresenceStatus, string> = { online: '#23a55a', idle: '#f0b232', dnd: '#f23f43', invisible: '#80848e' };

/** Round avatar (48 px) with a Discord-style status dot cut into the bottom right. */
function avatarWithStatus(pm: QPixmap, status: PresenceStatus): QPixmap {
  return roundPicture(pm, (p, size) => {
    // Ring in the panel color, then the dot, then the cut-outs that make idle / dnd / invisible.
    const r = 9;
    const cx = size - r - 1;
    const cy = size - r - 1;
    const panel = new QColor(C.panel);
    p.setBrush(panel);
    p.drawEllipse(cx - r - 3, cy - r - 3, 2 * r + 6, 2 * r + 6);
    p.setBrush(new QColor(STATUS_COLORS[status]));
    p.drawEllipse(cx - r, cy - r, 2 * r, 2 * r);
    p.setBrush(panel);
    if (status === 'idle') p.drawEllipse(cx - r - 2, cy - r - 2, r * 1.3, r * 1.3);
    else if (status === 'dnd') p.drawRoundedRect(cx - r * 0.6, cy - 2, r * 1.2, 4, 2, 2);
    else if (status === 'invisible') p.drawEllipse(cx - r / 2, cy - r / 2, r, r);
  });
}
