import { QWidget, QIcon, QKeySequence, QShortcut, WidgetAttribute, WidgetEventTypes, WindowType } from '@nodegui/nodegui';

export interface LightShowWindowSettings {
  width: number;
  height: number;
  onTop: boolean;
}

/** The Light Show in a window of its own. The picture comes from VisualBackground (addView). */
export class LightShowWindow {
  readonly widget = new QWidget();
  /** Closed, by its close button or close(). */
  onClosed: () => void = () => {};
  /** Resized (not by going full screen). */
  onResized: (width: number, height: number) => void = () => {};

  private resizeTimer?: NodeJS.Timeout;
  private open = false;

  constructor(icon?: QIcon) {
    const w = this.widget;
    w.setWindowTitle('Light Show (F11 or double-click: full screen)');
    if (icon) w.setWindowIcon(icon);
    // The picture covers it. No stylesheet here: Qt would paint its background over the picture.
    w.setAttribute(WidgetAttribute.WA_OpaquePaintEvent, true);
    w.setMinimumSize(160, 90);
    w.addEventListener(WidgetEventTypes.Close, () => this.closed());
    w.addEventListener(WidgetEventTypes.MouseButtonDblClick, () => this.toggleFullScreen());
    w.addEventListener(WidgetEventTypes.Resize, () => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        if (this.open && !w.isFullScreen() && !w.isMinimized()) this.onResized(w.width(), w.height());
      }, 500);
    });
    const key = (keys: string, run: () => void) => {
      const s = new QShortcut(w);
      s.setKey(new QKeySequence(keys));
      s.addEventListener('activated', run);
      this.shortcuts.push(s);
    };
    key('F11', () => this.toggleFullScreen());
    key('Esc', () => w.isFullScreen() && w.showNormal());
  }
  private shortcuts: QShortcut[] = [];

  get isOpen(): boolean {
    return this.open;
  }

  show(s: LightShowWindowSettings): void {
    if (!this.open) this.widget.resize(s.width, s.height);
    this.open = true;
    this.setOnTop(s.onTop);
    this.widget.show();
    this.widget.raise();
    this.widget.activateWindow();
  }

  close(): void {
    if (!this.open) return;
    if (this.widget.isFullScreen()) this.widget.showNormal();
    this.widget.hide();
    this.closed();
  }

  setOnTop(on: boolean): void {
    if (on === this.onTop) return;
    this.onTop = on;
    const visible = this.widget.isVisible();
    this.widget.setWindowFlag(WindowType.WindowStaysOnTopHint, on); // hides the window
    if (visible) this.widget.show();
  }
  private onTop = false;

  private toggleFullScreen(): void {
    if (this.widget.isFullScreen()) this.widget.showNormal();
    else this.widget.showFullScreen();
  }

  private closed(): void {
    if (!this.open) return;
    this.open = false;
    clearTimeout(this.resizeTimer);
    this.onClosed();
  }
}
