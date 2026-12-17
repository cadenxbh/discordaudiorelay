import { QAction, QMenu } from '@nodegui/nodegui';

/** A submenu (QMenu.addMenu(title) is broken in this NodeGui version, so attach it to an action). */
export function submenu(parent: QMenu, title: string): QMenu {
  const menu = new QMenu();
  menu.setTitle(title);
  const a = new QAction();
  a.setText(title);
  a.setMenu(menu);
  parent.addAction(a);
  return menu;
}

/** A non-clickable label inside a menu. */
export function section(menu: QMenu, text: string): void {
  const a = new QAction();
  a.setText(text);
  a.setEnabled(false);
  menu.addAction(a);
}

/** Checkable choices in a menu; returns a function that ticks the current value. */
export function choices<T extends number | string>(menu: QMenu, options: [T, string][], onPick: (v: T) => void): (v: T) => void {
  const actions = new Map<T, QAction>();
  for (const [v, label] of options) {
    const a = new QAction();
    a.setText(label);
    a.setCheckable(true);
    a.addEventListener('triggered', () => {
      show(v);
      onPick(v);
    });
    menu.addAction(a);
    actions.set(v, a);
  }
  const show = (v: T) => {
    for (const [k, a] of actions) a.setChecked(k === v);
  };
  return show;
}
