import { QWidget, QMouseEvent, CursorShape, WidgetAttribute, WidgetEventTypes } from '@nodegui/nodegui';

/** Pane sizes by name (px), saved between runs. */
export type PaneSizes = Record<string, number>;

export interface HandleOptions {
  /** 'x': a vertical bar that sets the target's width. 'y': a horizontal bar that sets its height. */
  axis: 'x' | 'y';
  /** The pane this handle resizes. */
  target?: QWidget;
  /** +1 when the target is before the handle (left / above), -1 when it is after. */
  side?: 1 | -1;
  /** Instead of target and side: picks them when a drag starts (for panes that move around). */
  pick?: () => { target: QWidget; side: 1 | -1 } | undefined;
  min: number;
  /** How much more the target may grow right now (the neighbour's spare space). Unlimited if absent. */
  room?: () => number;
  /** Called with the new size while dragging and once more when released (done = true). */
  onResize?: (size: number, done: boolean, target: QWidget) => void;
}

/**
 * A drag handle between two panes. NodeGui's QSplitter cannot set or report pane sizes, so this
 * sets the target pane's size directly; the other side (a stretching pane) takes up the rest.
 */
export function dragHandle(o: HandleOptions): QWidget {
  const h = new QWidget();
  h.setObjectName('handle');
  h.setAttribute(WidgetAttribute.WA_StyledBackground, true);
  if (o.axis === 'x') {
    h.setFixedWidth(5);
    h.setCursor(CursorShape.SplitHCursor);
  } else {
    h.setFixedHeight(5);
    h.setCursor(CursorShape.SplitVCursor);
  }
  const size = (t: QWidget) => (o.axis === 'x' ? t.width() : t.height());
  const pos = (e: QMouseEvent) => (o.axis === 'x' ? e.globalX() : e.globalY());
  let drag: { from: number; start: number; max: number; target: QWidget; side: 1 | -1 } | undefined;
  let last = 0;

  h.addEventListener(WidgetEventTypes.MouseButtonPress, (native) => {
    const e = new QMouseEvent(native as any);
    const t = o.pick ? o.pick() : o.target ? { target: o.target, side: o.side ?? 1 } : undefined;
    if (!t) return;
    const start = size(t.target);
    drag = { from: pos(e), start, max: o.room ? start + Math.max(0, o.room()) : Infinity, ...t };
  });
  h.addEventListener(WidgetEventTypes.MouseMove, (native) => {
    if (!drag) return;
    const e = new QMouseEvent(native as any);
    const next = Math.round(Math.min(drag.max, Math.max(o.min, drag.start + drag.side * (pos(e) - drag.from))));
    if (next === last) return;
    last = next;
    setPaneSize(drag.target, o.axis, next);
    o.onResize?.(next, false, drag.target);
  });
  h.addEventListener(WidgetEventTypes.MouseButtonRelease, () => {
    if (!drag) return;
    const t = drag.target;
    drag = undefined;
    o.onResize?.(size(t), true, t);
  });
  return h;
}

/** Fixes a pane's width ('x') or height ('y'). */
export function setPaneSize(w: QWidget, axis: 'x' | 'y', px: number): void {
  if (axis === 'x') w.setFixedWidth(px);
  else w.setFixedHeight(px);
}
