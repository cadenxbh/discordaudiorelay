import { QAction, QMenu } from '@nodegui/nodegui';
import { askName, confirm } from '../common/dialogs';
import type { PresetKind } from '../common/types';

/** What each kind of preset is called and holds, in menu order. */
const KINDS: Record<PresetKind, { title: string; current: string; holds: string }> = {
  mixer: { title: 'Mixer', current: 'mixer', holds: 'the strips with their sources, volumes and buttons' },
  layout: { title: 'Layout', current: 'layout', holds: 'which panels are shown, where, and how large' },
  settings: { title: 'Settings', current: 'settings', holds: 'input, audio, visualizer, Light Show, screenshare, camera and lyrics settings' },
  all: { title: 'Everything', current: 'setup', holds: 'the mixer, the layout and the settings together' },
};

type List = 'load' | 'update' | 'rename' | 'remove';

function item(text: string, run?: () => void): QAction {
  const a = new QAction();
  a.setText(text);
  if (run) a.addEventListener('triggered', run);
  else a.setEnabled(false);
  return a;
}

/** The submenu of one kind of preset: save what is set now, load one, or update, rename or delete one. */
class KindMenu {
  readonly menu = new QMenu();
  private names: string[] = [];
  /** Pooled entries per list: actions are only ever added (one dropped while Qt still holds it crashes). */
  private readonly pools: Record<List, { menu: QMenu; actions: QAction[]; none: QAction }>;
  /** The fixed top of the menu, which is rebuilt with clear(). */
  private readonly top: QAction[];
  private readonly run: Record<List, (name: string) => void>;

  constructor(owner: PresetsMenu, kind: PresetKind) {
    const { title, current, holds } = KINDS[kind];
    const heading = kind === 'all' ? 'Presets' : `${title} presets`;
    const save = item(`Save the current ${current} as a new preset...`, () => {
      const name = askName(heading, `Name for this preset (${holds}):`);
      if (!name) return;
      if (this.names.includes(name) && !confirm(heading, `Replace the preset "${name}" with the current ${current}?`, 'Replace')) return;
      owner.onSave(name, kind);
    });
    const list = (menu: QMenu) => ({ menu, actions: [], none: item('(no presets yet)') });
    this.pools = { load: list(this.menu), update: list(new QMenu()), rename: list(new QMenu()), remove: list(new QMenu()) };
    const sub = (text: string, { menu }: { menu: QMenu }) => {
      const a = new QAction();
      a.setText(text);
      a.setMenu(menu);
      return a;
    };
    const line = new QAction();
    line.setSeparator(true);
    this.top = [
      save, sub(`Update with the current ${current}`, this.pools.update), sub('Rename', this.pools.rename), sub('Delete', this.pools.remove),
      line, item('Load'),
    ];
    this.run = {
      load: (name) => owner.onLoad(name, kind),
      update: (name) => {
        if (confirm(heading, `Overwrite the preset "${name}" with the current ${current}?`, 'Overwrite')) owner.onUpdate(name, kind);
      },
      rename: (name) => {
        const to = askName(heading, `New name for "${name}":`, name);
        if (!to || to === name) return;
        if (this.names.includes(to)) return void confirm(heading, `There is already a preset called "${to}".`, 'OK', true);
        owner.onRename(name, to, kind);
      },
      remove: (name) => {
        if (confirm(heading, `Delete the preset "${name}"?`, 'Delete')) owner.onDelete(name, kind);
      },
    };
    this.show([]);
  }

  show(names: string[]): void {
    this.names = names;
    for (const [list, { menu, actions, none }] of Object.entries(this.pools) as [List, (typeof this.pools)[List]][]) {
      while (actions.length < names.length) {
        const index = actions.length;
        actions.push(item('', () => {
          const name = this.names[index];
          if (name !== undefined) this.run[list](name);
        }));
      }
      menu.clear();
      if (list === 'load') for (const a of this.top) menu.addAction(a);
      if (!names.length) menu.addAction(none);
      names.forEach((name, i) => {
        actions[i].setText(name.replace(/&/g, '&&'));
        menu.addAction(actions[i]);
      });
    }
  }
}

/** The Presets menu: a submenu each for the mixer, the layout, the settings, and all of them together. */
export class PresetsMenu {
  readonly menu = new QMenu();
  onSave: (name: string, kind: PresetKind) => void = () => {};
  onLoad: (name: string, kind: PresetKind) => void = () => {};
  onUpdate: (name: string, kind: PresetKind) => void = () => {};
  onRename: (from: string, to: string, kind: PresetKind) => void = () => {};
  onDelete: (name: string, kind: PresetKind) => void = () => {};

  private readonly kinds = {} as Record<PresetKind, KindMenu>;
  private readonly holders: QAction[] = [];

  constructor() {
    this.menu.setTitle('&Presets');
    for (const kind of Object.keys(KINDS) as PresetKind[]) {
      this.kinds[kind] = new KindMenu(this, kind);
      const holder = new QAction();
      holder.setText(KINDS[kind].title);
      holder.setMenu(this.kinds[kind].menu);
      if (kind === 'all') this.menu.addSeparator();
      this.menu.addAction(holder);
      this.holders.push(holder);
    }
  }

  /** Lists the saved presets. */
  show(presets: { name: string; kind?: PresetKind }[]): void {
    for (const [kind, menu] of Object.entries(this.kinds)) menu.show(presets.filter((p) => (p.kind ?? 'all') === kind).map((p) => p.name));
  }
}
