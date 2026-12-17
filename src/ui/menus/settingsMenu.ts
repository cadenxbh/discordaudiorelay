import { ContextMenuPolicy, QAction, QMenu, QPoint, type QWidget } from '@nodegui/nodegui';
import { style } from '../common/theme';

/** A right-click on the widget, or on anything in it, shows a menu that opens its settings. */
export function settingsMenu(widget: QWidget, name: string, open: () => void): void {
  const menu = new QMenu();
  const item = new QAction();
  item.setText(`${name} settings...`);
  item.addEventListener('triggered', open);
  menu.addAction(item);
  widget.setContextMenuPolicy(ContextMenuPolicy.CustomContextMenu);
  widget.addEventListener('customContextMenuRequested', (pos) => {
    menu.setStyleSheet(style()); // (it belongs to no window that would give it the theme)
    menu.popup(widget.mapToGlobal(new QPoint(pos.x, pos.y)));
  });
}
