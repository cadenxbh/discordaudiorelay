import { Direction, QBoxLayout, QPushButton, QWidget } from '@nodegui/nodegui';

/** "Expand all" and "Collapse all", to put under a tree's search box. */
export function treeButtons(expand: (all: boolean) => void): QWidget {
  const w = new QWidget();
  const l = new QBoxLayout(Direction.LeftToRight);
  l.setContentsMargins(2, 0, 2, 0);
  l.setSpacing(12);
  for (const [text, all] of [['Expand all', true], ['Collapse all', false]] as const) {
    const b = new QPushButton();
    b.setObjectName('link');
    b.setText(text);
    b.addEventListener('clicked', () => expand(all));
    l.addWidget(b);
  }
  l.addStretch(1);
  w.setLayout(l);
  return w;
}
