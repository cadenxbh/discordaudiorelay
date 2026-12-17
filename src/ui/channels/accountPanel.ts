import {
  AspectRatioMode, CursorShape, Direction, QAction, QBoxLayout, QColor, QLabel, QMenu, QMouseEvent, QPixmap, QPoint, QWidget, TransformationMode,
  WidgetEventTypes,
} from '@nodegui/nodegui';
import { askText } from '../common/dialogs';
import { ElidedLabel } from '../common/elide';
import { roundPicture } from '../common/icons';
import type { Images } from '../common/images';
import { C } from '../common/theme';
import type { PresenceStatus } from '../common/types';

/** The account at the bottom left: avatar, name and status. A click opens the menu that sets the status. */
export class AccountPanel {
  readonly widget = new QWidget();
  /** Status picked in the menu (status, custom text). */
  onStatusChanged: (status: PresenceStatus, customText: string) => void = () => {};

  private avatar = new QLabel();
  private account = new ElidedLabel();
  private live = new ElidedLabel();
  private statusMenu = new QMenu();
  private statusActions = new Map<PresenceStatus, QAction>();
  private clearCustom = new QAction();
  private presence: PresenceStatus = 'online';
  private customText = '';
  private customHidden = false;
  private liveText = '';
  private avatarUrl = '';

  constructor(private readonly images: Images) {
    this.widget.setObjectName('userPanel');
    this.widget.setCursor(CursorShape.PointingHandCursor);
    this.widget.setToolTip('Set your status');
    this.buildStatusMenu();
    this.widget.addEventListener(WidgetEventTypes.MouseButtonPress, (e) => {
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
    this.widget.setLayout(pl);
  }

  setAccount(name: string, avatarUrl?: string): void {
    this.account.setText(name);
    this.avatarUrl = avatarUrl ?? '';
    this.avatar.setVisible(!!avatarUrl);
    if (!avatarUrl) return;
    const pm = this.images.pixmap(avatarUrl);
    if (pm) this.showAvatar(pm);
    else this.images.request(avatarUrl);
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
    const pm = this.images.pixmap(this.avatarUrl);
    if (pm) this.showAvatar(pm);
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
      const text = askText('Custom status', "What's on your mind? (leave empty to clear)", this.customText, 128);
      if (text === undefined) return; // cancelled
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

  /** An image has arrived: the avatar, if it is that one. */
  imageArrived(url: string, pm: QPixmap): void {
    if (url === this.avatarUrl) this.showAvatar(pm);
  }

  /** The avatar, round, with the status dot at the bottom right like Discord. */
  private showAvatar(pm: QPixmap): void {
    this.avatar.setPixmap(avatarWithStatus(pm, this.presence).scaled(24, 24, AspectRatioMode.KeepAspectRatio, TransformationMode.SmoothTransformation));
  }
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
