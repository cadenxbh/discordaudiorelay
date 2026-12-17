import type { ColorSettings } from '../../ui';
import { systemPrefersLightNow, watchSystemTheme } from '../../system';
import type { Config } from '../../settings';
import { log } from '../../shared';
import type { AppContext } from '../context';

/** The theme (fixed, or following the system's light / dark mode, checked every few seconds) and the colours. */
export class Theme {
  private stopWatch?: () => void;

  constructor(private readonly ctx: AppContext) {
    const { ui } = ctx;
    ui.onThemeModeChanged = (mode) => {
      ctx.save({ theme: mode });
      ui.showThemeMode(mode);
      this.apply(mode);
      log('ui', `theme ${mode}`);
    };
    ui.onColorsChanged = (c) => ctx.save({ colors: c });
  }

  start(): void {
    const { cfg, ui } = this.ctx;
    ui.showColors(cfg.colors as ColorSettings);
    ui.showThemeMode(cfg.theme);
    this.apply(cfg.theme);
  }

  private apply(mode: Config['theme']): void {
    const { ui } = this.ctx;
    this.stopWatch?.();
    this.stopWatch = undefined;
    if (mode !== 'system') return ui.setTheme(mode);
    ui.setTheme(systemPrefersLightNow() ? 'light' : 'dark'); // at once, so the window never flashes
    this.stopWatch = watchSystemTheme((light) => ui.setTheme(light ? 'light' : 'dark'));
  }
}
