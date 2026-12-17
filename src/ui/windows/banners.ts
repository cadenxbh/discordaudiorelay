import { QWidget, QLabel, QPushButton, QBoxLayout, Direction, WidgetAttribute } from '@nodegui/nodegui';
import type { BannerKind, BannerSettings } from '../common/types';

type Next = [label: string, run: () => void];

function button(text: string, onClick: () => void, tip = ''): QPushButton {
  const b = new QPushButton();
  b.setText(text);
  if (tip) b.setToolTip(tip);
  b.addEventListener('clicked', onClick);
  return b;
}

/** One line across the window: a message, a button for what to do about it, and Dismiss. */
class Banner {
  readonly widget = new QWidget();
  /** Dismiss was clicked. (The message is gone already.) */
  onDismiss: () => void = () => {};

  private readonly label = new QLabel();
  private readonly nextButton = button('', () => this.next?.[1]());
  private readonly moreButton = button('', () => this.more?.[1]());
  private readonly dismissButton: QPushButton;
  private message = '';
  private next?: Next;
  private more?: Next;
  private allowed = true;
  private dismissed = false;
  private timer?: NodeJS.Timeout;
  private exampleTimer?: NodeJS.Timeout;

  /** `id` picks its color (see theme.ts). */
  constructor(id: string, tip = '') {
    this.dismissButton = button('Dismiss', () => {
      this.hide();
      this.onDismiss();
    }, tip);
    const l = new QBoxLayout(Direction.LeftToRight);
    l.setContentsMargins(8, 4, 8, 4);
    l.setSpacing(6);
    this.label.setWordWrap(true);
    l.addWidget(this.label, 1);
    l.addWidget(this.moreButton);
    l.addWidget(this.nextButton);
    l.addWidget(this.dismissButton);
    this.widget.setLayout(l);
    this.widget.setObjectName(id);
    this.widget.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    this.widget.setVisible(false);
  }

  /** Shows a message; none hides the line. `more` is a second button, before the one of `next`. One that was dismissed stays away until it changes. False: it is new, but this banner is switched off. */
  show(message = '', next?: Next, hideAfterMs = 0, more?: Next): boolean {
    const same = message === this.message;
    if (!same) this.dismissed = false;
    this.message = message;
    this.next = next;
    this.more = more;
    clearTimeout(this.timer);
    if (message && hideAfterMs) this.timer = setTimeout(() => this.hide(), hideAfterMs);
    this.refresh();
    return !message || same || this.allowed;
  }

  /** The same message may be shown again after this (it was asked for). */
  forget(): void {
    this.message = '';
    this.dismissed = false;
  }

  allow(on: boolean): void {
    this.allowed = on;
    this.refresh();
  }

  /** Shows what it looks like for a while, whatever else it has to say. Its buttons do nothing meanwhile. */
  example(message: string, next: string, ms: number): void {
    clearTimeout(this.exampleTimer);
    this.exampleTimer = setTimeout(() => {
      this.exampleTimer = undefined;
      this.refresh();
    }, ms);
    this.draw(message, next, '', false);
  }

  private hide(): void {
    this.dismissed = true;
    this.refresh();
  }

  private refresh(): void {
    if (this.exampleTimer) return;
    this.draw(this.allowed && !this.dismissed ? this.message : '', this.next?.[0] ?? '', this.more?.[0] ?? '', true);
  }

  private draw(message: string, next: string, more: string, usable: boolean): void {
    this.label.setText(message);
    this.nextButton.setText(next);
    this.nextButton.setVisible(!!next);
    this.nextButton.setEnabled(usable);
    this.moreButton.setText(more);
    this.moreButton.setVisible(!!more);
    this.dismissButton.setEnabled(usable);
    this.widget.setVisible(!!message);
  }
}

const EXAMPLES: Record<BannerKind, [message: string, next: string]> = {
  streamer: ['Example: streamer mode is on, because OBS is running.', 'Disable'],
  missing: ['Example: a program the app needs is not installed.', 'Details'],
  muted: ['Example: muted by a moderator, nobody in the call can hear you.', ''],
  rejoin: ['Example: you were in a call before the app restarted.', 'Rejoin'],
  follow: ['Example: the person you follow is in a channel that is full.', 'Try again'],
  answers: ['Example: your settings were exported.', ''],
  update: ['Example: a new version is available.', 'Update'],
};

/** The messages across the whole window, over every view: below the menu bar, or at the bottom. */
export class Banners {
  readonly widget = new QWidget();

  onDismissUpdate: () => void = () => {};
  onShowDependencies: () => void = () => {};
  /** A message whose banner is switched off, to be shown in a less noticeable place. */
  onHidden: (message: string) => void = () => {};

  /** From top to bottom. */
  private readonly lines: Record<BannerKind, Banner> = {
    streamer: new Banner('streamer', 'Hide this. Streamer mode stays on.'),
    missing: new Banner('notice', 'Hide this until something else is missing'),
    muted: new Banner('mutedBanner', 'Hide this until it happens again'),
    rejoin: new Banner('notice'),
    follow: new Banner('notice'),
    answers: new Banner('info'),
    update: new Banner('update', 'Hide this until there is another new version'),
  };
  private hideAfterMs = 0;

  constructor() {
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(0);
    for (const b of Object.values(this.lines)) l.addWidget(b.widget);
    this.widget.setLayout(l);
    this.lines.update.onDismiss = () => this.onDismissUpdate();
  }

  configure(s: BannerSettings): void {
    this.hideAfterMs = s.hideAfterSec * 1000;
    for (const [kind, b] of this.entries()) b.allow(s.enabled && s[kind]);
  }

  /** Shows every kind that these settings allow for a moment. */
  showExamples(s: BannerSettings, ms = 6000): void {
    for (const [kind, b] of this.entries()) if (s.enabled && s[kind]) b.example(...EXAMPLES[kind], ms);
  }

  private entries(): [BannerKind, Banner][] {
    return Object.entries(this.lines) as [BannerKind, Banner][];
  }

  private say(kind: BannerKind, message?: string, next?: Next, hideAfterMs = 0, more?: Next): void {
    if (!this.lines[kind].show(message, next, hideAfterMs, more)) this.onHidden(message!);
  }

  /** Purple: names are hidden. `program`: because that is running. */
  setStreamer(on: boolean, program?: string, disable: () => void = () => {}): void {
    this.say('streamer', on ? `Streamer mode is on${program ? `, because ${program} is running` : ''}. Personal details are hidden.` : undefined,
      ['Disable', disable], this.hideAfterMs);
  }

  /** Yellow: a program the app can't do without is not installed. Stays until it is (no message). */
  setMissing(message?: string): void {
    this.say('missing', message, ['Details', () => this.onShowDependencies()]);
  }

  /** Red, while a moderator has this account muted or deafened. */
  setServerMuted(muted: boolean, deafened: boolean): void {
    this.say('muted', !muted ? undefined : deafened
      ? 'Server deafened by a moderator: nobody in the call can hear you.'
      : 'Server muted by a moderator: nobody in the call can hear you.');
  }

  /** Blue-purple: there is a newer version, and what can be done about it. None hides it. `asked`: also if this was dismissed. */
  setUpdate(message?: string, next?: Next, o: { asked?: boolean; more?: Next } = {}): void {
    if (o.asked) this.lines.update.forget();
    this.say('update', message, next, this.hideAfterMs, o.more);
  }

  /**
   * Yellow: rejoining after a restart, and how that went. With hideAfterMs it goes away by itself;
   * no message hides it.
   */
  setNotice(message?: string, o: { button?: Next; hideAfterMs?: number } = {}): void {
    this.say('rejoin', message, o.button, o.hideAfterMs ?? this.hideAfterMs);
  }

  /** Yellow: the person followed could not be followed into their channel. No message hides it. */
  setFollow(message?: string, next?: Next): void {
    this.say('follow', message, next, this.hideAfterMs);
  }

  /** Gray: the answer to something picked in a menu, with a next step. No message hides it. */
  setInfo(message?: string, next?: Next): void {
    this.lines.answers.forget(); // (the same answer again is an answer too)
    this.say('answers', message, next, this.hideAfterMs);
  }
}
