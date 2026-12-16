import { AlignmentFlag, Direction, QBoxLayout, QIcon, QLabel, QLineEdit, QListWidget, QListWidgetItem, QSize, QWidget, ScrollBarPolicy } from '@nodegui/nodegui';
import type { FollowMenu, FollowPerson } from './followMenu';

const MOST_LISTED = 100;
/** A user ID is looked up once typing has stopped this long. */
const TYPED_MS = 400;
const USER_ID = /^\d{15,21}$/;

/**
 * Choosing who to follow, on their Preferences page: who it is now, and a list of friends and people
 * in calls (picture, name, user ID) with a box that narrows it down or takes anyone's user ID.
 */
export class FollowPicker {
  readonly widget = new QWidget();

  private readonly picture = new QLabel();
  private readonly name = new QLabel();
  private readonly about = new QLabel();
  private readonly box = new QLineEdit();
  private readonly message = new QLabel();
  private readonly list = new QListWidget();
  /** Reused rows (see NodeGui's crash on clear()). */
  private readonly rows: { item: QListWidgetItem; key: string; icon?: QIcon }[] = [];
  private shown: FollowPerson[] = [];
  /** The ID last looked up, and what came of it. */
  private looked?: { id: string; result?: FollowPerson | string };
  private timer?: NodeJS.Timeout;

  constructor(private readonly menu: FollowMenu, private readonly chosen: () => FollowPerson | undefined, pick: (p: FollowPerson) => void) {
    const l = new QBoxLayout(Direction.TopToBottom);
    l.setContentsMargins(0, 0, 0, 0);
    l.setSpacing(6);

    const card = new QWidget();
    card.setObjectName('card');
    const cl = new QBoxLayout(Direction.LeftToRight);
    cl.setContentsMargins(8, 8, 8, 8);
    cl.setSpacing(10);
    this.picture.setFixedSize(40, 40);
    this.name.setObjectName('strong');
    this.about.setObjectName('muted');
    const text = new QWidget();
    const tl = new QBoxLayout(Direction.TopToBottom);
    tl.setContentsMargins(0, 0, 0, 0);
    tl.setSpacing(2);
    tl.addWidget(this.name);
    tl.addWidget(this.about);
    text.setLayout(tl);
    cl.addWidget(this.picture);
    cl.addWidget(text, 1, AlignmentFlag.AlignVCenter);
    card.setLayout(cl);
    l.addWidget(card);

    this.box.setPlaceholderText('Find a friend or someone in a call by name, or enter any user ID');
    this.box.setClearButtonEnabled(true);
    this.box.addEventListener('textChanged', () => this.typed());
    l.addWidget(this.box);
    this.message.setObjectName('muted');
    this.message.setWordWrap(true);
    l.addWidget(this.message);
    this.list.setObjectName('people');
    this.list.setIconSize(new QSize(32, 32));
    this.list.setFixedHeight(300);
    this.list.setHorizontalScrollBarPolicy(ScrollBarPolicy.ScrollBarAlwaysOff);
    this.list.addEventListener('itemClicked', () => {
      const p = this.shown[this.list.currentRow()];
      if (p) pick(p);
      this.refresh();
    });
    l.addWidget(this.list);
    this.widget.setLayout(l);
  }

  refresh(): void {
    const everyone = this.menu.people();
    const chosen = this.chosen();
    const who = chosen && (everyone.find((p) => p.id === chosen.id) ?? chosen);
    this.name.setText(who ? who.name : 'Nobody chosen yet');
    this.about.setText(who ? describe(who) : 'Pick someone below.');
    const face = who && this.menu.picture(who.avatarUrl);
    if (face) this.picture.setPixmap(face.pixmap(40, 40));
    else this.picture.clear();

    const typed = this.box.text().trim();
    let people = everyone;
    let message = '';
    if (USER_ID.test(typed)) {
      people = everyone.filter((p) => p.id === typed);
      if (!people.length) {
        const found = this.looked?.id === typed ? this.looked.result : undefined;
        if (typeof found === 'object') people = [found];
        else message = found ?? 'Looking them up...';
      }
    } else if (typed) {
      const words = typed.toLowerCase();
      people = everyone.filter((p) => p.name.toLowerCase().includes(words) || p.idText.includes(words));
      if (!people.length) message = /^\d+$/.test(typed) ? 'A user ID is a number of 17 to 20 digits.' : 'Nobody by that name among your friends or in a call. Anyone else can be found by their user ID.';
    } else if (!people.length) message = 'No friends found. Enter a user ID above.';
    if (people.length > MOST_LISTED) message = `The first ${MOST_LISTED} of ${people.length}. Type a name to find the others.`;
    if (this.message.text() !== message) this.message.setText(message);
    this.message.setVisible(!!message);
    this.fill(people.slice(0, MOST_LISTED), who?.id);
  }

  private fill(people: FollowPerson[], chosen?: string): void {
    this.shown = people;
    while (this.rows.length < people.length) {
      const item = new QListWidgetItem();
      item.setSizeHint(new QSize(0, 40));
      this.list.addItem(item);
      this.rows.push({ item, key: '' });
    }
    this.rows.forEach((row, i) => {
      const p = people[i];
      const key = p ? `${p.name}\n${describe(p)}` : '';
      if (key !== row.key) {
        if (p) row.item.setText(key);
        if (!p !== !row.key) row.item.setHidden(!p);
        row.key = key;
      }
      if (!p) return;
      const icon = this.menu.picture(p.avatarUrl);
      if (icon !== row.icon) row.item.setIcon((row.icon = icon) ?? new QIcon());
      row.item.setSelected(p.id === chosen);
    });
  }

  private typed(): void {
    clearTimeout(this.timer);
    const id = this.box.text().trim();
    if (USER_ID.test(id) && this.looked?.id !== id) {
      this.timer = setTimeout(() => {
        const looked: typeof this.looked = this.looked = { id };
        void this.menu.lookUp(id).then((result) => {
          looked.result = result;
          this.refresh();
          if (typeof result === 'string') this.looked = undefined; // typed again: asked again
        });
      }, TYPED_MS);
    }
    this.refresh();
  }
}

const describe = (p: FollowPerson) => [p.idText, p.where ? `in ${p.where}` : p.friend ? 'friend, not in a call' : 'not in a call you can see'].filter(Boolean).join('  ·  ');
