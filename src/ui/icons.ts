import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QIcon, QIconMode, QPixmap } from '@nodegui/nodegui';
import { C } from './theme';

/**
 * Optional SVG icons, loaded from assets/icons/<name>.svg. Anything missing falls back to text,
 * so the UI works without them.
 */
export type IconName = 'voice' | 'group' | 'dm' | 'call' | 'muted' | 'deafened' | 'mic' | 'disconnect';

const dir = join(__dirname, '..', '..', 'assets', 'icons'); // dist/ui -> project root
const cache = new Map<string, QIcon | null>();
const appIconFile = join(__dirname, '..', '..', 'assets', 'app.ico');
let appIconCache: QIcon | null | undefined;

/** The window / taskbar icon (assets/app.ico), if present. */
export function appIcon(): QIcon | undefined {
  if (appIconCache === undefined) appIconCache = existsSync(appIconFile) ? new QIcon(appIconFile) : null;
  return appIconCache ?? undefined;
}

/**
 * An icon in the theme's text color (or `tint`): the SVG's #d6d6d6 fill is swapped for it, and it is drawn
 * at 48 px so it stays sharp when scaled.
 */
export function icon(name: IconName, tint?: string): QIcon | undefined {
  const key = `${name}|${tint ?? ''}`;
  if (!cache.has(key)) {
    const file = join(dir, `${name}.svg`);
    let q: QIcon | null = null;
    if (existsSync(file)) {
      const svg = readFileSync(file, 'utf8')
        .replace(/#d6d6d6/gi, tint ?? C.text)
        .replace(/height="24px"/, 'height="48px"')
        .replace(/width="24px"/, 'width="48px"');
      const pm = new QPixmap();
      if (pm.loadFromData(Buffer.from(svg), 'SVG' as any)) {
        q = new QIcon(pm);
        q.addPixmap(pm, QIconMode.Disabled); // same look on non-interactive rows
      }
    }
    cache.set(key, q);
  }
  return cache.get(key) ?? undefined;
}

/** Forgets the icons (after a theme change), so the next icon() call recolors them. */
export function clearIconCache(): void {
  cache.clear();
}

/** An icon from an image, drawn the same on non-interactive (disabled) rows as on normal ones. */
export function imageIcon(pm: QPixmap): QIcon {
  const q = new QIcon(pm);
  q.addPixmap(pm, QIconMode.Disabled);
  return q;
}
