import { applyPreset, snapshot, type PresetKind } from '../../settings';
import { log } from '../../shared';
import type { AppContext } from '../context';

const CALLED: Record<PresetKind, string> = { mixer: 'mixer preset', layout: 'layout preset', settings: 'settings preset', all: 'preset' };

/** The saved presets: named copies of the mixer, the layout, the settings, or all of them. */
export class Presets {
  /** A preset's settings are in the config now, and need applying. */
  onLoaded: (kind: PresetKind) => void = () => {};

  constructor(private readonly ctx: AppContext) {
    const { cfg, ui, ui: { presets } } = ctx;
    presets.onSave = (name, kind) => {
      const was = this.find(name, kind);
      ctx.save({ presets: [...cfg.presets.filter((p) => p !== was), { name, kind, settings: snapshot(cfg, kind) }] });
      this.show();
      log('app', `preset saved: ${name} (${kind})`);
    };
    presets.onUpdate = (name, kind) => {
      const p = this.find(name, kind);
      if (!p) return;
      p.settings = snapshot(cfg, kind);
      ctx.save();
      log('app', `preset updated: ${name} (${kind})`);
    };
    presets.onRename = (from, to, kind) => {
      const p = this.find(from, kind);
      if (!p || this.find(to, kind)) return;
      p.name = to;
      ctx.save();
      this.show();
    };
    presets.onDelete = (name, kind) => {
      const was = this.find(name, kind);
      ctx.save({ presets: cfg.presets.filter((p) => p !== was) });
      this.show();
      log('app', `preset deleted: ${name} (${kind})`);
    };
    presets.onLoad = (name, kind) => {
      const p = this.find(name, kind);
      if (!p) return;
      if (kind === 'layout' || kind === 'all') ui.stream.collapse();
      applyPreset(cfg, p);
      ctx.save();
      this.onLoaded(kind);
      ui.status.setText(`Loaded ${CALLED[kind]} ${name}`);
      log('app', `preset loaded: ${name} (${kind})`);
    };
  }

  show(): void {
    this.ctx.ui.presets.show(this.ctx.cfg.presets);
  }

  private find(name: string, kind: PresetKind) {
    return this.ctx.cfg.presets.find((p) => p.name === name && (p.kind ?? 'all') === kind);
  }
}
