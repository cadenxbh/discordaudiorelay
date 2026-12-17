import {
  Orientation, QBoxLayout, QCheckBox, QComboBox, QGridLayout, QScrollArea, QSlider, QWheelEvent, QWidget, Direction, WidgetEventTypes,
} from '@nodegui/nodegui';
import { button, column, label } from '../common/widgets';
import type { PreferenceRow, Shown } from './preferenceTypes';

const LABEL_WIDTH = 210;

/** Makes the widgets of the rows on the pages, inside the window's scroll area. */
export class PreferenceRows {
  constructor(private readonly scroll: QScrollArea) {}

  make(r: PreferenceRow): Shown {
    const widget = new QWidget();
    const l = column(0, 2);
    const hint = label('muted', true);
    const name = label(r.kind === 'note' ? 'muted' : '', r.kind !== 'ticks');
    name.setText(r.label);
    const line = new QWidget();
    const ll = new QBoxLayout(Direction.LeftToRight);
    ll.setContentsMargins(0, 0, 0, 0);
    ll.setSpacing(10);
    line.setLayout(ll);
    if (r.kind !== 'check' && r.kind !== 'note' && r.kind !== 'ticks' && r.kind !== 'widget') {
      name.setFixedWidth(LABEL_WIDTH);
      ll.addWidget(name);
    }

    let show: () => void = () => {};
    let enable: (on: boolean) => void = (on) => line.setEnabled(on);
    switch (r.kind) {
      case 'check': {
        const box = new QCheckBox();
        box.setText(r.label.replace(/&/g, '&&'));
        box.addEventListener('clicked', () => r.set(box.isChecked()));
        show = () => box.isChecked() !== r.get() && box.setChecked(r.get());
        ll.addWidget(box);
        ll.addStretch(1);
        break;
      }
      case 'choice':
        show = this.choice(r, ll);
        break;
      case 'slider':
        show = this.slider(r, ll);
        break;
      case 'ticks': {
        ll.addWidget(name);
        ll.addStretch(1);
        for (const [text, run] of r.shortcuts ?? []) ll.addWidget(button(text, run));
        break;
      }
      case 'button':
        ll.addWidget(button(r.button, r.run));
        ll.addStretch(1);
        break;
      case 'note':
        ll.addWidget(name, 1);
        break;
      case 'widget': {
        const own = r.make();
        ll.addWidget(own.widget, 1);
        show = () => own.refresh();
        break;
      }
    }
    l.addWidget(line);
    if (r.kind === 'ticks') {
      const grid = this.ticks(r);
      l.addWidget(grid.widget);
      show = grid.refresh;
      enable = (on) => {
        line.setEnabled(on);
        grid.widget.setEnabled(on);
      };
    }
    if (r.hint) l.addWidget(hint);
    widget.setLayout(l);
    let hinted: string | undefined;
    return {
      widget,
      refresh: () => {
        show();
        enable(r.enabled?.() ?? true);
        const text = typeof r.hint === 'function' ? r.hint() : r.hint;
        if (r.hint && text !== hinted) {
          hint.setText(hinted = text ?? '');
          hint.setVisible(!!text);
        }
      },
    };
  }

  /** Adds a choice to a line; returns what shows its setting. */
  choice(r: PreferenceRow & { kind: 'choice' }, into: QBoxLayout): () => void {
    const box = new QComboBox();
    this.noWheel(box);
    let options: [unknown, string][] = [];
    let listed = '';
    // 'activated' comes only from the user, not from showing a value.
    box.addEventListener('activated', (i) => options[i] && (r.set as (v: unknown) => void)(options[i][0]));
    into.addWidget(box);
    into.addStretch(1);
    return () => {
      const value = r.get();
      options = r.options();
      // A value from an older version or an edited file, which the list does not have.
      if (!options.some(([v]) => v === value)) options = [...options, [value, `${value}`]];
      const key = JSON.stringify(options);
      if (key !== listed) {
        listed = key;
        box.clear();
        for (const [, text] of options) box.addItem(undefined, text);
      }
      const i = options.findIndex(([v]) => v === value);
      if (box.currentIndex() !== i) box.setCurrentIndex(i);
    };
  }

  private slider(r: PreferenceRow & { kind: 'slider' }, into: QBoxLayout): () => void {
    const s = new QSlider();
    this.noWheel(s);
    s.setOrientation(Orientation.Horizontal);
    s.setRange(0, Math.round((r.max - r.min) / r.step));
    s.setPageStep(Math.max(1, Math.round((r.max - r.min) / r.step / 10)));
    s.setFixedWidth(220);
    const text = label('');
    const at = (n: number) => Number((r.min + n * r.step).toFixed(4));
    let quiet = false;
    s.addEventListener('valueChanged', (n) => {
      if (quiet) return;
      text.setText(r.show(at(n)));
      r.set(at(n));
    });
    into.addWidget(s);
    into.addWidget(text, 1);
    return () => {
      if (s.isSliderDown()) return; // it is being moved
      const value = r.get();
      const n = Math.round((value - r.min) / r.step);
      if (s.value() !== n) {
        quiet = true;
        s.setValue(n);
        quiet = false;
      }
      text.setText(r.show(value));
    };
  }

  /** Tick boxes in columns, under group names. Boxes are only ever added (apps turn up while it is open). */
  private ticks(r: PreferenceRow & { kind: 'ticks' }): Shown {
    const COLUMNS = 3;
    const widget = new QWidget();
    const grid = new QGridLayout();
    grid.setContentsMargins(0, 2, 0, 0);
    grid.setHorizontalSpacing(12);
    grid.setVerticalSpacing(4);
    widget.setLayout(grid);
    const boxes = new Map<string, QCheckBox>();
    const places = new Map<string, { row: number; used: number }>();
    const none = label('muted');
    none.setText(r.none ?? '');
    grid.addWidget(none, 0, 0, 1, COLUMNS);
    let next = 1;
    return {
      widget,
      refresh: () => {
        const on = new Set(r.get());
        for (const [group, items] of r.groups()) {
          let place = places.get(group);
          if (!place) {
            if (group) {
              const heading = label('caption');
              heading.setText(group.toUpperCase());
              grid.addWidget(heading, next++, 0, 1, COLUMNS);
            }
            places.set(group, place = { row: next, used: 0 });
            next += group ? Math.ceil(items.length / COLUMNS) : 1000; // a list without groups can grow
          }
          for (const [id, name] of items) {
            let box = boxes.get(id);
            if (!box) {
              const b = box = new QCheckBox();
              b.setText(name.replace(/&/g, '&&'));
              b.addEventListener('clicked', () => {
                const now = new Set(r.get());
                if (b.isChecked()) now.add(id);
                else now.delete(id);
                r.set([...now]);
              });
              boxes.set(id, b);
              grid.addWidget(b, place.row + Math.floor(place.used / COLUMNS), place.used % COLUMNS);
              place.used++;
            }
            if (box.isChecked() !== on.has(id)) box.setChecked(on.has(id));
          }
        }
        none.setVisible(!boxes.size && !!r.none);
      },
    };
  }

  /** The wheel scrolls the page, also over a control: it must not change a setting in passing. */
  private noWheel(w: QWidget): void {
    w.addEventListener(WidgetEventTypes.Wheel, (e) => {
      const bar = this.scroll.verticalScrollBar();
      bar.setValue(bar.value() - Math.round(new QWheelEvent(e!).angleDelta().y / 2));
      w.setEventProcessed(true);
    });
  }
}
