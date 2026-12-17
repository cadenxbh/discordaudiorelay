import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AspectRatioMode, CompositionMode, ImageConversionFlag, PenStyle, QColor, QIcon, QIconMode, QImage, QImageFormat, QPainter, QPixmap, RenderHint, TransformationMode,
} from '@nodegui/nodegui';
import { APP_DIR } from '../../shared';
import { C } from './theme';

/**
 * Optional SVG icons, loaded from assets/icons/<name>.svg. Anything missing falls back to text,
 * so the UI works without them.
 */
export type IconName = 'voice' | 'group' | 'dm' | 'call' | 'muted' | 'deafened' | 'mic' | 'disconnect';

/** For rows that are used again, to take their icon away. */
export const EMPTY_ICON = new QIcon();

const dir = join(APP_DIR, 'assets', 'icons');
const cache = new Map<string, QIcon | null>();
const appIconFile = join(APP_DIR, 'assets', 'app.ico');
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

/** Someone's picture made round, 48 px; `over` draws on top of it. */
export function roundPicture(pm: QPixmap, over?: (p: QPainter, size: number) => void): QPixmap {
  const S = 48;
  const img = new QImage(S, S, QImageFormat.ARGB32_Premultiplied);
  img.fill(new QColor(0, 0, 0, 0));
  const p = new QPainter(img);
  try {
    p.setRenderHint(RenderHint.Antialiasing, true);
    p.setRenderHint(RenderHint.SmoothPixmapTransform, true);
    p.drawPixmap(0, 0, pm.scaled(S, S, AspectRatioMode.KeepAspectRatioByExpanding, TransformationMode.SmoothTransformation));
    // Keep only what lies under a circle mask (no clip paths in this NodeGui version).
    const mask = new QImage(S, S, QImageFormat.ARGB32_Premultiplied);
    mask.fill(new QColor(0, 0, 0, 0));
    const mp = new QPainter(mask);
    mp.setRenderHint(RenderHint.Antialiasing, true);
    mp.setPen(PenStyle.NoPen);
    mp.setBrush(new QColor(0, 0, 0));
    mp.drawEllipse(0, 0, S, S);
    mp.end();
    p.setCompositionMode(CompositionMode.CompositionMode_DestinationIn);
    p.drawImage(0, 0, mask, 0, 0, S, S);
    p.setCompositionMode(CompositionMode.CompositionMode_SourceOver);
    p.setPen(PenStyle.NoPen);
    over?.(p, S);
  } finally {
    p.end();
  }
  return QPixmap.fromImage(img, ImageConversionFlag.AutoColor);
}
