import { applyPreset, snapshot } from '../settings';
import { log } from '../shared';
import type { AppContext } from './context';

/** The saved presets: named copies of the settings. */
export class Presets {
  /** A preset's settings are in the config now, and need applying. */
  onLoaded: () => void = () => {};

  constructor(private readonly ctx: AppContext) {
    const { cfg, ui } = ctx;
    ui.onSavePreset = (name) => {
      ctx.save({ presets: [...cfg.presets.filter((p) => p.name !== name), { name, settings: snapshot(cfg) }] });
      this.show();
      log('app', `preset saved: ${name}`);
    };
    ui.onUpdatePreset = (name) => {
      const p = this.find(name);
      if (!p) return;
      p.settings = snapshot(cfg);
      ctx.save();
      log('app', `preset updated: ${name}`);
    };
    ui.onRenamePreset = (from, to) => {
      const p = this.find(from);
      if (!p || this.find(to)) return;
      p.name = to;
      ctx.save();
      this.show();
    };
    ui.onDeletePreset = (name) => {
      ctx.save({ presets: cfg.presets.filter((p) => p.name !== name) });
      this.show();
      log('app', `preset deleted: ${name}`);
    };
    ui.onLoadPreset = (name) => {
      const p = this.find(name);
      if (!p) return;
      ui.stream.collapse();
      applyPreset(cfg, p);
      ctx.save();
      this.onLoaded();
      ui.setStatus(`Loaded preset ${name}`);
      log('app', `preset loaded: ${name}`);
    };
  }

  show(): void {
    this.ctx.ui.showPresets(this.ctx.cfg.presets.map((p) => p.name));
  }

  private find(name: string) {
    return this.ctx.cfg.presets.find((p) => p.name === name);
  }
}
