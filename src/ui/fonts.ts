import { QFont } from '@nodegui/nodegui';
import { IS_MAC, IS_WIN } from '../core/platform';

/** The interface font. ("Sans Serif" is whatever the Linux desktop uses.) */
export const FONT_FAMILY = IS_WIN ? 'Segoe UI' : IS_MAC ? 'Helvetica Neue' : 'Sans Serif';

/** Point sizes assume 96 dots per inch, as on Windows; macOS counts 72, which would draw them a quarter smaller. */
const PT = IS_MAC ? 96 / 72 : 1;

/** A stylesheet with its "9pt"-style sizes made to look the same on every system. */
export const scalePoints = (css: string): string =>
  PT === 1 ? css : css.replace(/([\d.]+)pt\b/g, (_m, n) => `${Math.round(Number(n) * PT * 10) / 10}pt`);

export function uiFont(pt: number, weight?: number): QFont {
  const size = Math.round(pt * PT);
  return weight === undefined ? new QFont(FONT_FAMILY, size) : new QFont(FONT_FAMILY, size, weight as any);
}
