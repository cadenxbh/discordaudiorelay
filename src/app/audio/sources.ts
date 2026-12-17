import { log } from '../../shared';
import { listCameras, listScreens } from '../../video';
import type { Sources as Found } from '../../ui';
import type { AppContext } from '../context';

/** The windows are looked for again when they are about to be picked from, but not more often than this. */
const AGAIN_MS = 8000;

/** What the screenshare and the camera can show besides the visuals: cameras (virtual ones included), screens, windows. */
export class Sources {
  private found: Found = { cameras: [], screens: [], windows: [] };
  private looking = false;
  private lookedAt = 0;

  constructor(private readonly ctx: AppContext) {
    ctx.ui.onRefreshSources = () => this.find();
    ctx.ui.onLookForWindows = () => {
      if (Date.now() - this.lookedAt > AGAIN_MS) void this.findScreens();
    };
  }

  /** Looks for everything. */
  find(): void {
    void listCameras().then((names) => {
      log('video', `cameras: ${names.length ? names.join(', ') : 'none'}`);
      this.show({ cameras: names.map((n) => [n, n]) });
    });
    void this.findScreens();
  }

  /** (Cameras come and go rarely, and asking them takes longer.) */
  private async findScreens(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    const list = await listScreens();
    const { screens, windows, problem } = list;
    this.ctx.studio.post({ t: 'screens', list });
    this.looking = false;
    this.lookedAt = Date.now();
    this.show({
      problem, screens: screens.map((s) => [s.id, s.name]),
      windows: windows.filter((w) => !w.minimized).map((w) => [w.id, w.name]),
    });
  }

  private show(found: Partial<Found>): void {
    this.found = { ...this.found, ...found };
    for (const menu of [this.ctx.ui.goLive, this.ctx.ui.camera]) menu.setSources(this.found);
  }
}
