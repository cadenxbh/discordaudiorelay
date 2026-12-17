import { ButtonRole, Direction, QBoxLayout, QDialog, QLabel, QLineEdit, QMessageBox, QPushButton } from '@nodegui/nodegui';

/**
 * Asks for a line of text; undefined when cancelled. (Not a QInputDialog: NodeGui passes it text that is
 * freed already, so its label, its button or what is being edited could come out empty.)
 */
export function askText(title: string, label: string, value = '', most = 60): string | undefined {
  const d = new QDialog();
  d.setWindowTitle(title);
  const says = new QLabel();
  says.setText(label);
  const line = new QLineEdit();
  line.setMaxLength(most);
  line.setText(value);
  line.selectAll();
  const save = new QPushButton();
  save.setText('Save');
  save.setDefault(true); // (Enter)
  save.addEventListener('clicked', () => d.accept());
  const cancel = new QPushButton();
  cancel.setText('Cancel');
  cancel.addEventListener('clicked', () => d.reject());
  const buttons = new QBoxLayout(Direction.LeftToRight);
  buttons.addStretch(1);
  buttons.addWidget(save);
  buttons.addWidget(cancel);
  const l = new QBoxLayout(Direction.TopToBottom);
  l.addWidget(says);
  l.addWidget(line);
  l.addLayout(buttons);
  d.setLayout(l);
  d.setMinimumWidth(360);
  line.setFocus();
  d.exec();
  return d.result() === 1 ? line.text().trim() : undefined;
}

/** Asks for a name; undefined when cancelled or empty. */
export const askName = (title: string, label: string, value = ''): string | undefined => askText(title, label, value) || undefined;

/** A yes / cancel question; true when the first button was clicked. `only`: there is nothing to cancel. */
export function confirm(title: string, text: string, yes: string, only = false): boolean {
  const box = new QMessageBox();
  box.setWindowTitle(title);
  box.setText(text);
  let ok = false;
  const y = new QPushButton();
  y.setText(yes);
  y.addEventListener('clicked', () => (ok = true));
  box.addButton(y, ButtonRole.AcceptRole);
  if (!only) {
    const n = new QPushButton();
    n.setText('Cancel');
    box.addButton(n, ButtonRole.RejectRole);
  }
  y.setDefault(true); // (box.setDefaultButton always throws in NodeGui)
  box.exec();
  return ok;
}
