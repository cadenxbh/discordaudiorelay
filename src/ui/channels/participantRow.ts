import { AlignmentFlag, Direction, QBoxLayout, QLabel, QTreeWidget, QTreeWidgetItem, QWidget, WidgetAttribute } from '@nodegui/nodegui';
import { ElidedLabel } from '../common/elide';
import { icon } from '../common/icons';
import { C } from '../common/theme';

/**
 * An opaque overlay for a non-interactive row (a participant, or a placeholder). It covers the
 * row's cells so Qt's hover highlight does not show through, and lets the mouse pass to the tree.
 * (Disabling the item would also remove the hover, but Qt then greys out its avatar.)
 */
export type Cover = { main: QWidget; filler: QWidget; avatar: QLabel; name: ElidedLabel; live: QLabel; status: QLabel; on: boolean };

/** Over the animated background the overlays are clear too, so no solid strip shows behind names. */
let clearCovers = false;

/** Switches that on or off; false if it was so already. New and redrawn rows follow it. */
export function setClearCovers(on: boolean): boolean {
  if (clearCovers === on) return false;
  clearCovers = on;
  return true;
}

/** A new overlay on a row, switched off. */
export function makeCover(tree: QTreeWidget, item: QTreeWidgetItem): Cover {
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
  tree.setItemWidget(item, 0, main);
  tree.setItemWidget(item, 1, filler);
  const cover = { main, filler, avatar, name, live, status, on: true };
  setCover(cover, false);
  return cover;
}

/** Shows or blanks a row overlay. Blank overlays are transparent, so the row looks normal. */
export function setCover(c: Cover, on: boolean): void {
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
export function coverStatus(c: Cover, name: 'muted' | 'deafened', fallback: string, server: boolean): void {
  const i = icon(name, server ? C.red : undefined);
  c.status.setToolTip(server ? `Server ${name === 'muted' ? 'muted' : 'deafened'} by a moderator` : `${name === 'muted' ? 'Muted' : 'Deafened'}`);
  if (i) c.status.setPixmap(i.pixmap(16, 16));
  else c.status.setText(fallback);
}
