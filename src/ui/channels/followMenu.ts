import { QAction, QIcon, QMenu, QPixmap } from '@nodegui/nodegui';
import { imageIcon, roundPicture } from '../common/icons';

/** Someone to follow, as the window may show them. */
export interface FollowPerson {
  id: string;
  name: string;
  /** Their user ID to show; empty while it is hidden. */
  idText: string;
  avatarUrl: string;
  friend: boolean;
  /** The call they are in. */
  where?: string;
}

export interface FollowView {
  enabled: boolean;
  /** Who is picked, if anyone. */
  person?: FollowPerson;
  /** Leave when they leave. */
  leave: boolean;
  /** Not into an AFK channel. */
  skipAfk: boolean;
  /** Leave when their channel can't be joined. */
  leaveStuck: boolean;
  /** Show the server they are followed to. */
  showServer: boolean;
  /** The screenshare and the camera stay as they were when moving. */
  keepVideo: boolean;
}

const MOST_LISTED = 25;

/**
 * The Follow menu: on or off, and a quick pick from friends. Everyone else is
 * found in the Preferences window, by name or user ID (see FollowPicker).
 */
export class FollowMenu {
  readonly menu = new QMenu();
  onEnabled: (on: boolean) => void = () => {};
  onOptions: (o: Partial<Pick<FollowView, 'leave' | 'skipAfk' | 'leaveStuck' | 'showServer' | 'keepVideo'>>) => void = () => {};
  onPick: (id: string) => void = () => {};
  /** Friends and people in calls now, the likeliest first (the menu lists only the friends). */
  people: () => FollowPerson[] = () => [];
  /** Finds someone by user ID; a text says why not. */
  lookUp: (id: string) => Promise<FollowPerson | string> = async () => '';
  /** A picture is needed: answer with setImage. */
  onNeedImage: (url: string) => void = () => {};
  /** "Choose someone" was picked. */
  onMore: () => void = () => {};
  /** What is shown changed (for the Preferences window). */
  onShown: () => void = () => {};

  private view: FollowView = { enabled: false, leave: true, skipAfk: true, leaveStuck: true, showServer: true, keepVideo: true };
  private readonly toggle = new QAction();
  private readonly heading = new QAction();
  private readonly more = new QAction();
  private readonly lines = [0, 1].map(() => {
    const a = new QAction();
    a.setSeparator(true);
    return a;
  });
  /** Reused entries for the people (menu actions are only ever added, see appWindow). */
  private readonly pool: QAction[] = [];
  private shown: FollowPerson[] = [];
  private readonly pictures = new Map<string, QIcon | undefined>();

  constructor() {
    this.menu.setTitle('F&ollow');
    this.toggle.setCheckable(true);
    this.toggle.addEventListener('triggered', () => this.onEnabled(this.toggle.isChecked()));
    this.heading.setEnabled(false);
    this.more.setText('Choose someone, or enter a user ID...');
    this.more.addEventListener('triggered', () => this.onMore());
    this.menu.addEventListener('aboutToShow', () => {
      this.shown = this.people().filter((p) => p.friend).slice(0, MOST_LISTED);
      this.fill();
    });
    this.fill();
  }

  get current(): Readonly<FollowView> {
    return this.view;
  }

  show(v: FollowView): void {
    if (JSON.stringify(v) !== JSON.stringify(this.view)) {
      this.view = v;
      this.showToggle();
    }
    this.onShown(); // the people to pick from may have changed too
  }

  /** Someone's round picture; asked for when it is not here yet (onShown tells when it is). */
  picture(url: string): QIcon | undefined {
    if (!this.pictures.has(url)) {
      this.pictures.set(url, undefined);
      this.onNeedImage(url);
    }
    return this.pictures.get(url);
  }

  /** Delivers a picture asked for through onNeedImage. */
  setImage(url: string, data: Buffer): void {
    const pm = new QPixmap();
    if (!pm.loadFromData(data)) return;
    this.pictures.set(url, imageIcon(roundPicture(pm)));
    if (this.menu.isVisible()) this.fill();
    this.onShown();
  }

  private showToggle(): void {
    const { enabled, person } = this.view;
    this.toggle.setText(person ? `Follow ${label(person.name)} between voice channels` : 'Pick someone to follow below');
    this.toggle.setEnabled(!!person);
    this.toggle.setChecked(enabled && !!person);
  }

  private fill(): void {
    this.showToggle();
    const { enabled, person } = this.view;
    const people = this.shown;
    this.heading.setText(people.length ? 'Friends' : 'No friends on this account');
    while (this.pool.length < people.length) {
      const i = this.pool.length;
      const a = new QAction();
      a.setCheckable(true);
      a.addEventListener('triggered', () => {
        const p = this.shown[i];
        a.setChecked(true);
        if (p) this.onPick(p.id);
      });
      this.pool.push(a);
    }
    this.menu.clear();
    for (const a of [this.toggle, this.lines[0], this.heading]) this.menu.addAction(a);
    people.forEach((p, i) => {
      const a = this.pool[i];
      // What follows the tab is lined up on the right, where shortcuts go.
      a.setText(label(p.name) + (p.where ? `  (in ${label(p.where)})` : '') + (p.idText && `\t${p.idText}`));
      a.setIcon(this.picture(p.avatarUrl) ?? new QIcon());
      a.setChecked(enabled && p.id === person?.id);
      this.menu.addAction(a);
    });
    this.menu.addAction(this.lines[1]);
    this.menu.addAction(this.more);
  }
}

/** Text for a menu: short, and with no accidental shortcut letter. */
const label = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s).replace(/&/g, '&&').replace(/\t/g, ' ');
