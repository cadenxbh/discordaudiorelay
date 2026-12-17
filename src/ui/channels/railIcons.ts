import { QBrush, QColor, QIcon, QImage, QImageFormat, QPainter, QPixmap, ImageConversionFlag, PenStyle, RenderHint, AspectRatioMode, TransformationMode } from '@nodegui/nodegui';
import { imageIcon } from '../common/icons';

/** Rail icons are drawn at twice their 28 px display size so they stay sharp on scaled screens. */
const S = 56;
/** Discord's default folder color. */
const DEFAULT_FOLDER = 0x5865f2;

function rgb(color: number | undefined, alpha = 255): QColor {
  const c = color ?? DEFAULT_FOLDER;
  return new QColor((c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff, alpha);
}

function fit(pm: QPixmap, size: number): QPixmap {
  return pm.scaled(size, size, AspectRatioMode.KeepAspectRatio, TransformationMode.SmoothTransformation);
}

/** Draws on a transparent S x S canvas and returns it as an icon. */
function draw(paint: (p: QPainter) => void): QIcon {
  const img = new QImage(S, S, QImageFormat.ARGB32_Premultiplied);
  img.fill(new QColor(0, 0, 0, 0));
  const p = new QPainter(img);
  try {
    p.setRenderHint(RenderHint.Antialiasing, true);
    p.setPen(PenStyle.NoPen);
    paint(p);
  } finally {
    p.end();
  }
  return imageIcon(QPixmap.fromImage(img, ImageConversionFlag.AutoColor));
}

/**
 * A closed folder: a tinted square holding up to four of its servers' icons in a 2x2 grid, like
 * Discord. Servers whose icon is missing (or still loading) show as a plain tile.
 */
export function closedFolderIcon(color: number | undefined, icons: (QPixmap | undefined)[]): QIcon {
  return draw((p) => {
    p.setBrush(rgb(color, 90));
    p.drawRoundedRect(0, 0, S, S, 12, 12);
    const cell = 22;
    const gap = 4;
    const origin = (S - 2 * cell - gap) / 2;
    icons.slice(0, 4).forEach((pm, i) => {
      const x = origin + (i % 2) * (cell + gap);
      const y = origin + Math.floor(i / 2) * (cell + gap);
      if (pm) p.drawPixmap(x, y, fit(pm, cell));
      else {
        p.setBrush(new QColor(70, 70, 70));
        p.drawRoundedRect(x, y, cell, cell, 5, 5);
      }
    });
  });
}

/** An open folder: a folder shape in the folder's color. */
export function openFolderIcon(color: number | undefined): QIcon {
  return draw((p) => {
    p.setBrush(rgb(color, 60));
    p.drawRoundedRect(0, 0, S, S, 12, 12);
    p.setBrush(rgb(color));
    p.drawRoundedRect(12, 16, 14, 8, 2, 2); // tab
    p.drawRoundedRect(12, 20, 32, 22, 3, 3); // body
  });
}

/** A server inside an open folder: its icon a little smaller, sitting on the folder's band. */
export function folderChildIcon(pm: QPixmap): QIcon {
  return draw((p) => p.drawPixmap(6, 6, fit(pm, S - 12)));
}

/**
 * Row backgrounds: an open folder and its servers share one band of the folder's color, so it is
 * plain which servers are inside; everything else has none.
 */
export function folderBand(color: number | undefined): QBrush {
  return new QBrush(rgb(color, 75));
}
export const NO_BAND = new QBrush(new QColor(0, 0, 0, 0));
