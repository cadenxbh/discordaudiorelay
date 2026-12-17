import { log } from '../../shared';

const cache = new Map<string, Promise<Buffer | undefined>>();

/** Downloads an image once (avatars, server and group icons); later calls share the result. */
export function fetchImage(url: string): Promise<Buffer | undefined> {
  let p = cache.get(url);
  if (!p) {
    p = fetch(url)
      .then(async (r) => (r.ok ? Buffer.from(await r.arrayBuffer()) : undefined))
      .catch((e) => {
        log('images', `failed ${url}: ${e.message}`);
        return undefined;
      });
    cache.set(url, p);
  }
  return p;
}
