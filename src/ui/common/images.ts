import { QIcon, QPixmap } from '@nodegui/nodegui';
import { imageIcon } from './icons';

/** Anything that can show an icon once its image has loaded. */
export type IconTarget = { setIcon: (icon: QIcon) => void };

/** What in one list waits for an image. Cleared whenever the list is drawn again, as its rows get reused. */
export class Waiting {
  private readonly targets = new Map<string, IconTarget[]>();

  constructor(private readonly images: Images) {}

  /** Shows the image at this address, now or once it is there. */
  show(url: string, target: IconTarget): void {
    const icon = this.images.icon(url);
    if (icon) return target.setIcon(icon);
    if (!this.targets.has(url)) this.targets.set(url, []);
    this.targets.get(url)!.push(target);
    this.images.request(url);
  }

  arrived(url: string, icon: QIcon): void {
    for (const t of this.targets.get(url) ?? []) t.setIcon(icon);
    this.targets.delete(url);
  }

  clear(): void {
    this.targets.clear();
  }
}

/** Pictures by address (server icons, avatars): asked for once each through `onNeed`, kept when delivered. */
export class Images {
  onNeed: (url: string) => void = () => {};
  private readonly icons = new Map<string, QIcon>();
  private readonly pixmaps = new Map<string, QPixmap>();
  private readonly requested = new Set<string>();
  private readonly lists: Waiting[] = [];

  /** A list whose rows show these pictures. */
  waiting(): Waiting {
    const list = new Waiting(this);
    this.lists.push(list);
    return list;
  }

  icon(url: string): QIcon | undefined {
    return this.icons.get(url);
  }

  pixmap(url: string): QPixmap | undefined {
    return this.pixmaps.get(url);
  }

  request(url: string): void {
    if (this.requested.has(url)) return;
    this.requested.add(url);
    this.onNeed(url);
  }

  /** The image asked for; undefined when it can't be read. */
  deliver(url: string, data: Buffer): QPixmap | undefined {
    const pm = new QPixmap();
    if (!pm.loadFromData(data)) return undefined;
    const icon = imageIcon(pm);
    this.icons.set(url, icon);
    this.pixmaps.set(url, pm);
    for (const list of this.lists) list.arrived(url, icon);
    return pm;
  }
}
