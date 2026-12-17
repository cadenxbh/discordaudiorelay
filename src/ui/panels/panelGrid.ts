import { MouseButton, QWidget, QBoxLayout, QMouseEvent, QPoint, Direction, CursorShape, WidgetAttribute, WidgetEventTypes } from '@nodegui/nodegui';
import { dragHandle, setPaneSize } from './handle';
import type { PanelLayout, PanelRow, VisualizerId } from '../common/types';

/** Card caption and padding around a visualizer, px. */
const CHROME = 24;
/** Smallest height of each visualizer's drawing area, px (see the meters' constructors). */
const CANVAS_MIN: Record<VisualizerId, number> = {
  rms: 38, loudness: 56, spectrum: 76, scope: 56, xy: 76, waveform: 56, spectrogram: 76, goniometer: 76, vu: 80, bpm: 44, waterfall: 76, circle: 76, chroma: 60, mixer: 60,
};
/** Height a visualizer's row starts at, px. */
const DEFAULT_H: Record<VisualizerId, number> = {
  rms: 62, loudness: 84, spectrum: 120, scope: 96, xy: 150, waveform: 100, spectrogram: 160, goniometer: 160, vu: 150, bpm: 90, waterfall: 190, circle: 180, chroma: 180, mixer: 130,
};
const MIN_W = 90;
const MAX = 16777215;
/** Order and grouping of the default layout (and of older configs, which had fixed rows). */
const DEFAULT_ROWS: VisualizerId[][] = [['rms'], ['loudness'], ['spectrum'], ['scope'], ['vu'], ['bpm'], ['xy'], ['waveform'], ['spectrogram', 'goniometer'], ['waterfall'], ['circle', 'chroma'], ['mixer']];

type Zone = 'left' | 'right' | 'above' | 'below' | 'end';

const rowMin = (r: PanelRow) => Math.max(...r.cells.map((c) => CANVAS_MIN[c.id] + CHROME));
const rowDefault = (r: PanelRow) => Math.max(...r.cells.map((c) => DEFAULT_H[c.id]));

/** A layout with the given visualizers in the usual places; sizes from an older config (px by row) carry over. */
export function defaultLayout(ids: VisualizerId[], sizes: Record<string, number> = {}): PanelLayout {
  const rows: PanelRow[] = [];
  for (const group of DEFAULT_ROWS) {
    const cells = group.filter((id) => ids.includes(id)).map((id) => ({ id } as PanelLayout['rows'][0]['cells'][0]));
    if (!cells.length) continue;
    const key = group.length > 1 ? 'bottom' : group[0];
    // Older saved heights, a little smaller: the panes were made a touch shorter overall.
    rows.push({ h: sizes[key] ? Math.round(sizes[key] * 0.94) : undefined, cells });
  }
  const gonio = rows.flatMap((r) => r.cells).find((c) => c.id === 'goniometer');
  if (gonio && sizes.gonio && rows[rows.length - 1].cells.length > 1) gonio.w = sizes.gonio;
  return { rows, locked: false };
}

interface PoolRow {
  widget: QWidget;
  box: QBoxLayout;
  handle: QWidget;
  cellHandles: QWidget[];
  items: QWidget[];
}

/**
 * The visualizer panels as rows of cards. Drag a card by its title onto another card to move it:
 * onto its left or right edge to sit beside it, onto its top or bottom half to get a row of its own
 * above or below. Bars between rows and between cards resize them. Lock stops both.
 *
 * NodeGui cannot reliably delete widgets, so rows and handles are a fixed pool that is reused.
 */
export class PanelGrid {
  readonly widget = new QWidget();
  /** The layout changed by dragging (moved or resized). */
  onChanged: (layout: PanelLayout) => void = () => {};

  private layout: PanelLayout = { rows: [], locked: false };
  private pool: PoolRow[] = [];
  private mark!: QWidget;
  private drag?: { id: VisualizerId; x: number; y: number; moving: boolean; drop?: { id?: VisualizerId; zone: Zone } };

  constructor(private readonly cards: Record<VisualizerId, QWidget>, heads: Record<VisualizerId, QWidget>) {
    const vl = new QBoxLayout(Direction.TopToBottom);
    vl.setContentsMargins(0, 0, 0, 0);
    vl.setSpacing(0);
    const n = Object.keys(cards).length;
    for (let i = 0; i < n; i++) {
      const widget = new QWidget();
      const box = new QBoxLayout(Direction.LeftToRight);
      box.setContentsMargins(0, 0, 0, 0);
      box.setSpacing(0);
      widget.setLayout(box);
      const row: PoolRow = { widget, box, items: [], cellHandles: [], handle: undefined as unknown as QWidget };
      row.handle = dragHandle({
        axis: 'y', target: widget, side: 1, min: 40,
        onResize: (px, done) => {
          const r = this.layout.rows[i];
          if (!r) return;
          r.h = Math.max(rowMin(r), px);
          if (done) this.changed();
        },
      });
      for (let j = 0; j < n - 1; j++) row.cellHandles.push(this.cellHandle(i, j));
      vl.addWidget(widget, 1);
      vl.addWidget(row.handle);
      this.pool.push(row);
    }
    this.widget.setLayout(vl);
    this.widget.setObjectName('main');

    // Drop marker: a translucent box over where the dragged card will go.
    this.mark = new QWidget(this.widget); // a child, outside the layout
    this.mark.setObjectName('dropMark');
    this.mark.setAttribute(WidgetAttribute.WA_StyledBackground, true);
    this.mark.setAttribute(WidgetAttribute.WA_TransparentForMouseEvents, true);
    this.mark.setVisible(false);

    for (const [id, head] of Object.entries(heads) as [VisualizerId, QWidget][]) this.grip(id, head);
  }

  /** Visualizers on screen, in layout order. */
  ids(): VisualizerId[] {
    return this.layout.rows.flatMap((r) => r.cells.map((c) => c.id));
  }

  get(): PanelLayout {
    return JSON.parse(JSON.stringify(this.layout));
  }

  set(layout: PanelLayout): void {
    const seen = new Set<VisualizerId>();
    // Keep only known, unique visualizers and non-empty rows.
    const rows = layout.rows
      .map((r) => ({ h: r.h, cells: r.cells.filter((c) => c.id in this.cards && !seen.has(c.id) && seen.add(c.id)).map((c) => ({ ...c })) }))
      .filter((r) => r.cells.length);
    this.layout = { rows, locked: !!layout.locked };
    this.apply();
  }

  /** Shows exactly these visualizers: new ones get a row at the bottom, removed ones leave theirs. */
  setVisible(ids: VisualizerId[]): void {
    const want = new Set(ids);
    const rows = this.layout.rows
      .map((r) => ({ ...r, cells: r.cells.filter((c) => want.has(c.id)) }))
      .filter((r) => r.cells.length);
    const have = new Set(rows.flatMap((r) => r.cells.map((c) => c.id)));
    for (const id of ids) if (!have.has(id)) rows.push({ cells: [{ id }] });
    this.layout = { ...this.layout, rows };
    this.apply();
  }

  setLocked(on: boolean): void {
    this.layout.locked = on;
    this.apply();
  }

  private changed(): void {
    this.onChanged(this.get());
  }

  /** Puts the cards into the pooled rows as the layout says. */
  private apply(): void {
    const rows = this.layout.rows;
    const locked = this.layout.locked;
    for (const id of Object.keys(this.cards) as VisualizerId[]) {
      if (!rows.some((r) => r.cells.some((c) => c.id === id))) this.cards[id].setVisible(false);
    }
    this.pool.forEach((p, i) => {
      for (const w of p.items) p.box.removeWidget(w);
      p.items = [];
      for (const h of p.cellHandles) h.setVisible(false);
      const r = rows[i];
      const last = i === rows.length - 1;
      p.widget.setVisible(!!r);
      p.handle.setVisible(!!r && !last && !locked);
      if (!r) return;
      // Height: fixed, except the last row, which fills the rest.
      if (last) {
        p.widget.setMinimumHeight(rowMin(r));
        p.widget.setMaximumHeight(MAX);
      } else {
        setPaneSize(p.widget, 'y', Math.max(rowMin(r), r.h ?? rowDefault(r)));
      }
      // Widths: cells with a dragged width keep it; the others share what is left. If every cell
      // has a width, the last one still stretches.
      const stretchers = r.cells.filter((c, j) => c.w === undefined || (j === r.cells.length - 1 && r.cells.every((x) => x.w !== undefined)));
      r.cells.forEach((c, j) => {
        const card = this.cards[c.id];
        const fixed = !stretchers.includes(c);
        if (fixed) setPaneSize(card, 'x', Math.max(MIN_W, c.w!));
        else {
          card.setMinimumWidth(MIN_W);
          card.setMaximumWidth(MAX);
        }
        p.box.addWidget(card, fixed ? 0 : 1);
        card.setVisible(true); // only now: before it is in a row it would open as a window of its own
        p.items.push(card);
        if (j < r.cells.length - 1) {
          const h = p.cellHandles[j];
          p.box.addWidget(h);
          p.items.push(h);
          h.setVisible(!locked);
        }
      });
    });
    for (const head of this.heads.values()) head.setCursor(locked ? CursorShape.ArrowCursor : CursorShape.OpenHandCursor);
  }

  private heads = new Map<VisualizerId, QWidget>();

  /** The bar after cell j of row i: resizes cell j, or the next cell when j is the one filling the row. */
  private cellHandle(i: number, j: number): QWidget {
    const stretching = (r: PanelRow) => r.cells.filter((c, k) => c.w === undefined || (k === r.cells.length - 1 && r.cells.every((x) => x.w !== undefined)));
    return dragHandle({
      axis: 'x', min: MIN_W,
      pick: () => {
        const r = this.layout.rows[i];
        if (!r || !r.cells[j + 1]) return undefined;
        const s = stretching(r);
        const onlyStretcher = s.length === 1 && s[0] === r.cells[j];
        return onlyStretcher ? { target: this.cards[r.cells[j + 1].id], side: -1 } : { target: this.cards[r.cells[j].id], side: 1 };
      },
      room: () => {
        const r = this.layout.rows[i];
        if (!r) return 0;
        return stretching(r).reduce((sum, c) => sum + Math.max(0, this.cards[c.id].width() - MIN_W), 0);
      },
      onResize: (px, done, target) => {
        const r = this.layout.rows[i];
        const cell = r?.cells.find((c) => this.cards[c.id] === target);
        if (!cell) return;
        cell.w = px;
        if (done) {
          this.apply(); // the cell is fixed now: others share the rest
          this.changed();
        }
      },
    });
  }

  // ---------- moving cards ----------

  private grip(id: VisualizerId, head: QWidget): void {
    this.heads.set(id, head);
    head.setCursor(CursorShape.OpenHandCursor);
    head.addEventListener(WidgetEventTypes.MouseButtonPress, (native) => {
      if (this.layout.locked) return;
      const e = new QMouseEvent(native as any);
      if (e.button() !== MouseButton.LeftButton) return;
      this.drag = { id, x: e.globalX(), y: e.globalY(), moving: false };
    });
    head.addEventListener(WidgetEventTypes.MouseMove, (native) => {
      const d = this.drag;
      if (!d) return;
      const e = new QMouseEvent(native as any);
      if (!d.moving && Math.abs(e.globalX() - d.x) + Math.abs(e.globalY() - d.y) < 8) return;
      if (!d.moving) {
        d.moving = true;
        head.setCursor(CursorShape.ClosedHandCursor);
      }
      d.drop = this.dropAt(e.globalX(), e.globalY(), d.id);
      this.showMark(d.drop);
    });
    head.addEventListener(WidgetEventTypes.MouseButtonRelease, () => {
      const d = this.drag;
      this.drag = undefined;
      this.mark.setVisible(false);
      head.setCursor(this.layout.locked ? CursorShape.ArrowCursor : CursorShape.OpenHandCursor);
      if (d?.moving && d.drop) this.move(d.id, d.drop);
    });
  }

  /** Which card (and which part of it) is under a screen point. */
  private dropAt(gx: number, gy: number, dragged: VisualizerId): { id?: VisualizerId; zone: Zone } | undefined {
    for (const id of this.ids()) {
      const card = this.cards[id];
      const o = card.mapToGlobal(new QPoint(0, 0));
      const fx = (gx - o.x()) / card.width();
      const fy = (gy - o.y()) / card.height();
      if (fx < 0 || fx > 1 || fy < 0 || fy > 1) continue;
      if (id === dragged) return undefined;
      const zone: Zone = fx < 0.25 ? 'left' : fx > 0.75 ? 'right' : fy < 0.5 ? 'above' : 'below';
      return { id, zone };
    }
    const o = this.widget.mapToGlobal(new QPoint(0, 0));
    const inside = gx >= o.x() && gx <= o.x() + this.widget.width() && gy >= o.y() && gy <= o.y() + this.widget.height();
    return inside ? { zone: 'end' } : undefined;
  }

  private showMark(drop?: { id?: VisualizerId; zone: Zone }): void {
    if (!drop) return void this.mark.setVisible(false);
    const base = this.widget.mapToGlobal(new QPoint(0, 0));
    let x: number, y: number, w: number, h: number;
    if (drop.id) {
      const card = this.cards[drop.id];
      const o = card.mapToGlobal(new QPoint(0, 0));
      x = o.x() - base.x();
      y = o.y() - base.y();
      w = card.width();
      h = card.height();
      if (drop.zone === 'left') w = Math.round(w / 3);
      if (drop.zone === 'right') {
        x += w - Math.round(w / 3);
        w = Math.round(w / 3);
      }
      if (drop.zone === 'above') h = Math.round(h / 3);
      if (drop.zone === 'below') {
        y += h - Math.round(h / 3);
        h = Math.round(h / 3);
      }
    } else {
      x = 0;
      w = this.widget.width();
      h = 24;
      y = this.widget.height() - h;
    }
    this.mark.setGeometry(x, y, w, h);
    this.mark.raise();
    this.mark.setVisible(true);
  }

  private move(id: VisualizerId, drop: { id?: VisualizerId; zone: Zone }): void {
    const rows = this.layout.rows;
    // Take the card out (and its row, if it was alone there).
    const from = rows.findIndex((r) => r.cells.some((c) => c.id === id));
    if (from < 0) return;
    rows[from].cells = rows[from].cells.filter((c) => c.id !== id);
    if (!rows[from].cells.length) rows.splice(from, 1);
    const cell = { id };
    if (drop.zone === 'end' || !drop.id) {
      rows.push({ cells: [cell] });
    } else {
      const ri = rows.findIndex((r) => r.cells.some((c) => c.id === drop.id));
      if (ri < 0) return;
      const row = rows[ri];
      const ci = row.cells.findIndex((c) => c.id === drop.id);
      if (drop.zone === 'left' || drop.zone === 'right') {
        row.cells.splice(drop.zone === 'left' ? ci : ci + 1, 0, cell);
        for (const c of row.cells) c.w = undefined; // share the row evenly again
      } else {
        rows.splice(drop.zone === 'above' ? ri : ri + 1, 0, { cells: [cell] });
      }
    }
    this.apply();
    this.changed();
  }
}
