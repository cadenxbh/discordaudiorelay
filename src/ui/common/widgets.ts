import { Direction, QBoxLayout, QLabel, QPushButton } from '@nodegui/nodegui';

/** A layout from top to bottom. */
export function column(margin: number, spacing: number): QBoxLayout {
  const l = new QBoxLayout(Direction.TopToBottom);
  l.setContentsMargins(margin, margin, margin, margin);
  l.setSpacing(spacing);
  return l;
}

/** Text, in the style of this name (see theme.ts). */
export function label(id: string, wrap = false): QLabel {
  const l = new QLabel();
  if (id) l.setObjectName(id);
  l.setWordWrap(wrap);
  return l;
}

export function button(text: string, onClick: () => void): QPushButton {
  const b = new QPushButton();
  b.setText(text);
  b.addEventListener('clicked', onClick);
  return b;
}
