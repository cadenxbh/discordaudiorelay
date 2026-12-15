import { QLabel, QFontMetrics, QSizePolicyPolicy, TextElideMode, WidgetEventTypes } from '@nodegui/nodegui';

/**
 * A label that fits its text to whatever width it is given: "Long channel na…" when narrow, the
 * whole name when wide. It never forces its parent wider, so panes can be dragged narrower.
 * The full text is in the tooltip while it is cut.
 */
export class ElidedLabel extends QLabel {
  private full = '';

  constructor() {
    super();
    this.setSizePolicy(QSizePolicyPolicy.Ignored, QSizePolicyPolicy.Preferred);
    this.setMinimumWidth(10);
    this.addEventListener(WidgetEventTypes.Resize, () => this.fit());
  }

  setText(text: string | number): void {
    this.full = String(text);
    this.fit();
  }

  /** The whole text, not the shortened one on screen. */
  fullText(): string {
    return this.full;
  }

  private fit(): void {
    const shown = new QFontMetrics(this.font()).elidedText(this.full, TextElideMode.ElideRight, Math.max(0, this.width()));
    super.setText(shown);
    this.setToolTip(shown === this.full ? '' : this.full);
  }
}
