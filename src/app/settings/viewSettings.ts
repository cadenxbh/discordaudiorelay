import type { TempoRange } from '../../audio';
import type { Config, LayoutConfig, Visualizer } from '../../settings';
import { log } from '../../shared';
import type { AppContext } from '../context';
import type { CoverArt } from '../songs/coverArt';

/** The tempos counted as the beat, by setting. */
const TEMPO: Record<Config['bpm']['range'], TempoRange> = {
  auto: { min: 70, max: 180 }, slow: { min: 50, max: 100 }, medium: { min: 80, max: 160 }, fast: { min: 120, max: 240 },
};

/** The meters and graphs and the Light Show: which are shown, where, and how they look. */
export class ViewSettings {
  constructor(private readonly ctx: AppContext, private readonly covers: CoverArt) {
    const { cfg, ui, relay } = ctx;
    relay.on('frame', (f) => {
      ui.stream.pushFrame(f);
      ui.browser.pushFrame(f);
      ui.background.push(f, 1 / 30);
    });

    ui.onVisualizersChanged = (ids) => {
      cfg.visualizers = ids as Visualizer[];
      ctx.save({ layout: this.layout() });
      this.applySpectrum();
      this.applyTempo();
      this.applyChroma();
      this.applyMixer();
      this.applySpectrograms();
    };
    ui.stream.onLayoutChanged = (layout) => ctx.save({ layout: layout as LayoutConfig });
    ui.onLockChanged = (locked) => ctx.save({ layout: { ...this.layout(), locked } });
    ui.stream.onExpandedChanged = () => {
      this.applyMixer();
      this.applyTempo();
      this.applySpectrograms();
    };
    ui.onSpectrogramsChanged = (card, expanded) => {
      ctx.save({ spectrograms: { card, expanded } });
      this.applySpectrograms();
      log('ui', `spectrograms: card ${JSON.stringify(card)}, expanded ${JSON.stringify(expanded)}`);
    };
    ui.onSpectrumColorsChanged = (on) => ctx.save({ spectrumColors: on });
    ui.onSpectrumDecayChanged = (dbPerSec) => ctx.save({ spectrumDecay: dbPerSec });
    ui.onXYTrailsChanged = (level) => ctx.save({ xyTrails: level });
    ui.onTrailsChanged = (level) => ctx.save({ goniometerTrails: level });
    ui.onScopeTrailsChanged = (level) => ctx.save({ scopeTrails: level });
    ui.onWaveformWindowChanged = (ms) => ctx.save({ waveformWindowMs: ms });
    ui.onScopeWindowChanged = (ms) => ctx.save({ scopeWindowMs: ms });
    ui.onMiniWaveformChanged = (on) => ctx.save({ miniWaveform: on });
    ui.onVuChanged = (s) => ctx.save({ vu: s });
    ui.onBpmChanged = (s) => {
      ctx.save({ bpm: s });
      this.applyTempo();
    };
    ui.onWaterfallChanged = (s) => ctx.save({ waterfall: s });
    ui.onCircleChanged = (s) => ctx.save({ circle: s });
    ui.onChromaChanged = (s) => {
      ctx.save({ chroma: s });
      this.applyChroma();
    };
    ui.onMixerViewChanged = (s) => ctx.save({ mixerView: s });
    ui.onHealthPanelChanged = (on) => ctx.save({ healthPanel: on });

    ui.background.onLog = (m) => log('ui', m);
    if (!ui.background.available) log('ui', `light show unavailable: ${ui.background.problem}`);
    ui.background.onRunning = () => {
      this.applySpectrum();
      this.applyTempo();
      covers.apply();
    };
    ui.onBackgroundChanged = (s) => {
      ctx.save({ background: s });
      this.applyTempo();
      covers.apply();
      log('ui', `background ${s.enabled ? `on: ${ui.background.current.join(' + ')}, panels ${Math.round(s.opacity * 100)}%` : 'off'}`);
    };
    ui.onLightShowWindowChanged = (s) => ctx.save({ lightShowWindow: s });
  }

  /** Shows and applies the settings a preset can change. */
  apply(): void {
    const { cfg, ui } = this.ctx;
    ui.setSizes(cfg.paneSizes);
    if (cfg.layout) ui.stream.setLayout(cfg.layout);
    ui.setVisualizers(cfg.visualizers);
    cfg.layout ??= this.layout(); // an older config: its rows become the first layout
    ui.showLocked(cfg.layout.locked);
    ui.setHealthPanel(cfg.healthPanel);
    this.applySpectrum();
    ui.showSpectrograms(cfg.spectrograms.card, cfg.spectrograms.expanded);
    ui.showSpectrumColors(cfg.spectrumColors);
    ui.showSpectrumDecay(cfg.spectrumDecay);
    ui.showLyrics(cfg.lyrics);
    ui.showTrails(cfg.goniometerTrails);
    ui.showXYTrails(cfg.xyTrails);
    ui.showWaveformWindow(cfg.waveformWindowMs);
    ui.showMiniWaveform(cfg.miniWaveform);
    ui.showScopeWindow(cfg.scopeWindowMs);
    ui.showScopeTrails(cfg.scopeTrails);
    ui.showVu(cfg.vu);
    ui.showBpm(cfg.bpm);
    ui.showWaterfall(cfg.waterfall);
    ui.showCircle(cfg.circle);
    ui.showChroma(cfg.chroma);
    this.applyChroma();
    ui.showMixerView(cfg.mixerView);
    this.applyMixer();
    ui.showBackground(cfg.background);
    this.applyTempo();
    this.covers.apply();
    this.applySpectrograms();
  }

  /** Once at start, after the first apply: from here on, pane sizes are saved as they change. */
  start(): void {
    const { cfg, ui } = this.ctx;
    ui.onSizesChanged = (sizes) => this.ctx.save({ paneSizes: sizes });
    ui.showLightShowWindow(cfg.lightShowWindow);
  }

  private layout(): LayoutConfig {
    return this.ctx.ui.stream.layout() as LayoutConfig;
  }

  /** The analyzer's spectrum is needed by the spectrum views and by the light show, wherever it is shown. */
  private applySpectrum(): void {
    const { cfg, ui, relay } = this.ctx;
    const ids = cfg.visualizers;
    relay.setSpectrumEnabled(ids.includes('spectrum') || ids.includes('spectrogram') || ids.includes('waterfall') || ui.background.running);
  }

  /** The tempo is followed while the BPM view is up or the light show goes by it. */
  private applyTempo(): void {
    const { cfg, ui, relay } = this.ctx;
    const on = cfg.visualizers.includes('bpm') || ui.stream.expandedId === 'bpm' || ui.background.wantsTempo;
    relay.setTempo(on ? TEMPO[cfg.bpm.range] : undefined);
  }

  /** The notes are read while the chromagram is up. */
  private applyChroma(): void {
    const { cfg, relay } = this.ctx;
    relay.setChroma(cfg.visualizers.includes('chroma') ? cfg.chroma.response : undefined);
  }

  /** The strips' levels are sent while the mixer volumes (or the mixer's window) are up. */
  private applyMixer(): void {
    const { ui, relay } = this.ctx;
    relay.setMixLevels(ui.showsMixLevels);
  }

  /** Has the analyzer make columns only for spectrograms on screen (card shown, or expanded). */
  private applySpectrograms(): void {
    const { cfg, ui, relay } = this.ctx;
    relay.setSpectrograms({
      card: cfg.visualizers.includes('spectrogram') ? cfg.spectrograms.card : undefined,
      expanded: ui.stream.expandedId === 'spectrogram' ? cfg.spectrograms.expanded : undefined,
    });
  }
}
