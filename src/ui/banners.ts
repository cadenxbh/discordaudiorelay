import { QWidget, QLabel, QPushButton, QBoxLayout, Direction, WidgetAttribute } from '@nodegui/nodegui';

/** One line across the window: a message, then its buttons. `id` picks its color (see theme.ts). */
class Banner {
  readonly widget = new QWidget();
  private label = new QLabel();

  constructor(id: string, ...buttons: QPushButton[]) {
    const l = new QBoxLayout(Direction.LeftToRight);
    l.setContentsMargins(8, 4, 8, 4);
    l.setSpacing(6);
    this.label.setWordWrap(true);
    l.addWidget(this.label, 1);
    for (const b of buttons) l.addWidget(b);
    this.widget.setLayout(l);
    this.widget.setObjectName(id);
    this.widget.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    this.widget.setVisible(false);
  }

  /** Shows a message; none hides the line. */
  show(message?: string): void {
    this.label.setText(message ?? '');
    this.widget.setVisible(!!message);
  }
}

function button(text: string, onClick: () => void, tip = ''): QPushButton {
  const b = new QPushButton();
  b.setText(text);
  if (tip) b.setToolTip(tip);
  b.addEventListener('clicked', onClick);
  return b;
}

/** The messages below the menu bar, across the whole window, over every view. */
export class Banners {
  readonly widget = new QWidget();

  onDownloadUpdate: () => void = () => {};
  onDismissUpdate: () => void = () => {};
  onShowDependencies: () => void = () => {};

  private noticeAction?: () => void;
  private noticeTimer?: NodeJS.Timeout;
  private noticeButton = button('', () => this.noticeAction?.());
  private followAction?: () => void;
  private followButton = button('', () => this.followAction?.());
  private reportAction?: () => void;
  private reportButton = button('', () => this.reportAction?.());

  private muted = new Banner('mutedBanner');
  private missing = new Banner('notice', button('Details', () => this.onShowDependencies()));
  private notice = new Banner('notice', this.noticeButton, button('Dismiss', () => this.setNotice()));
  private follow = new Banner('notice', this.followButton, button('Dismiss', () => this.setFollow()));
  private report = new Banner('info', this.reportButton, button('Dismiss', () => this.setInfo()));
  private update = new Banner('update',
    button('Download', () => this.onDownloadUpdate()),
    button('Dismiss', () => this.onDismissUpdate(), 'Hide this until there is another new version'));

  constructor() {
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(0);
    for (const b of [this.missing, this.muted, this.notice, this.follow, this.report, this.update]) l.addWidget(b.widget);
    this.widget.setLayout(l);
  }

  /** Yellow: a program the app can't do without is not installed. Stays until it is (no message). */
  setMissing(message?: string): void {
    this.missing.show(message);
  }

  /** Red, while a moderator has this account muted or deafened. */
  setServerMuted(muted: boolean, deafened: boolean): void {
    this.muted.show(!muted ? undefined : deafened
      ? 'Server deafened by a moderator: nobody in the call can hear you.'
      : 'Server muted by a moderator: nobody in the call can hear you.');
  }

  /** Blue-purple: there is a newer version. None hides it. */
  setUpdate(message?: string): void {
    this.update.show(message);
  }

  /**
   * Yellow: rejoining after a restart, and how that went. With hideAfterMs it goes away by itself;
   * no message hides it.
   */
  setNotice(message?: string, o: { button?: [string, () => void]; hideAfterMs?: number } = {}): void {
    clearTimeout(this.noticeTimer);
    this.noticeAction = o.button?.[1];
    this.noticeButton.setText(o.button?.[0] ?? '');
    this.noticeButton.setVisible(!!o.button);
    this.notice.show(message);
    if (message && o.hideAfterMs) this.noticeTimer = setTimeout(() => this.setNotice(), o.hideAfterMs);
  }

  /** Yellow: the person followed could not be followed into their channel. No message hides it. */
  setFollow(message?: string, next?: [string, () => void]): void {
    this.followAction = next?.[1];
    this.followButton.setText(next?.[0] ?? '');
    this.followButton.setVisible(!!next);
    this.follow.show(message);
  }

  /** Gray: the answer to something picked in a menu, with a next step. No message hides it. */
  setInfo(message?: string, next?: [string, () => void]): void {
    this.reportAction = next?.[1];
    this.reportButton.setText(next?.[0] ?? '');
    this.reportButton.setVisible(!!next);
    this.report.show(message);
  }
}
