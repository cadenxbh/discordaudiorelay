import type { QImage } from '@nodegui/nodegui';

const NOTHING = Buffer.alloc(0);

/**
 * Gives back an image's pixels now; it must not be used afterwards. Needed for every image made
 * again and again: the garbage collector only sees a small object and not the pixels behind it, so
 * left to itself it lets gigabytes of them pile up first.
 */
export function freeImage(img: QImage | undefined): void {
  img?.loadFromData(NOTHING); // the toolkit has no call for this; loading nothing empties the image
}
