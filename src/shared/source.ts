/**
 * What a picture can be made from, by id: '' for the visuals, `screen:…` for a screen, `window:…` for
 * another program's window, else a camera by its name. A window's id holds its handle (valid while
 * it is open), its program and its title (to find it again later).
 */
export type SourceKind = 'visuals' | 'screen' | 'window' | 'camera';

export function sourceKind(id: string): SourceKind {
  return id === '' ? 'visuals' : id.startsWith('screen:') ? 'screen' : id.startsWith('window:') ? 'window' : 'camera';
}

/** Longest title kept in an id. */
const MAX_TITLE = 120;

export function windowId(handle: string | number, program: string, title: string): string {
  const plain = (s: string) => s.replace(/[|\x00-\x1f]/g, ' ').trim();
  return `window:${handle}|${plain(program).slice(0, 60)}|${plain(title).slice(0, MAX_TITLE)}`;
}

export function windowParts(id: string): { handle: string; program: string; title: string } {
  const [handle = '', program = '', title = ''] = id.slice('window:'.length).split('|');
  return { handle, program, title };
}

/**
 * The one of `ids` that is the same source as `id`. A window is known by its handle, whatever its title
 * is now; opened anew, by its program and its exact title (never another window of that program:
 * that one was not picked to be shown).
 */
export function findSource(id: string, ids: string[]): string | undefined {
  if (sourceKind(id) !== 'window' || ids.includes(id)) return ids.find((x) => x === id);
  const want = windowParts(id);
  const windows = ids.filter((x) => sourceKind(x) === 'window').map((x) => ({ x, ...windowParts(x) }))
    .filter((w) => w.program === want.program);
  return (windows.find((w) => w.handle === want.handle) ?? windows.find((w) => w.title === want.title))?.x;
}

/** A source in words for the log, which does not say what windows there are. */
export function sourceName(id: string): string {
  switch (sourceKind(id)) {
    case 'visuals': return 'the visuals';
    case 'screen': return `screen ${id.slice('screen:'.length).replace(/^\\\\\.\\DISPLAY|^Capture screen /, '')}`;
    case 'window': return 'a window';
    default: return `camera "${id}"`;
  }
}

/** A copy of settings with no windows in them: which ones are open is nobody else's business. */
export function withoutWindows<T>(settings: T): T {
  return JSON.parse(JSON.stringify(settings, (key, v) => (key === 'source' && typeof v === 'string' && sourceKind(v) === 'window' ? '' : v)));
}
