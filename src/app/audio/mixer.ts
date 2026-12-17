import { listPlayed, sortSources } from '../../audio';
import { audioKind, audioLogName, audioName, DEFAULT_OUTPUT, IS_LINUX, log, MIXER, MOST_STRIPS, sameAudio, type MixerStrip } from '../../shared';
import type { AudioSettings } from './audioSettings';
import type { AppContext } from '../context';

/** Programs start and stop playing: looked for again this often while the window is open. */
const LOOK_MS = 4000;

/** The mixer's window and its strips: they are saved here, and mixed on the relay's thread. */
export class Mixer {
  private saveTimer?: NodeJS.Timeout;
  private lookTimer?: NodeJS.Timeout;

  constructor(private readonly ctx: AppContext, private readonly audio: AudioSettings) {
    const { ui: { mixer, stream }, relay } = ctx;
    ctx.ui.onMixer = () => this.open();
    mixer.onChanged = (strips) => this.set(strips);
    stream.onStrip = (id, change) => this.set(this.strips.map((s) => (s.id === id ? { ...s, ...change } : s)));
    mixer.onAdd = (source) => this.add(source);
    mixer.onUse = () => audio.select(MIXER);
    mixer.onOpen = (open) => {
      relay.setMixLevels(ctx.ui.showsMixLevels);
      clearInterval(this.lookTimer);
      if (!open) return;
      void audio.look();
      this.lookTimer = setInterval(() => void this.lookForApps(), LOOK_MS);
    };
    audio.onSources = (list) => mixer.setSources(list);
    audio.onInput = () => this.show();
    mixer.onMonitor = (monitor) => {
      ctx.cfg.monitor = monitor;
      relay.setMonitor(monitor);
      this.saveSoon();
    };
    relay.on('sources', (states, monitor) => {
      mixer.setStates(states, monitor);
      stream.setStripStates(states);
    });
    relay.on('mixLevels', (levels) => {
      mixer.setLevels(levels);
      stream.setMixLevels(levels);
    });
  }

  /** Shows and applies the strips (at start, and when a preset is loaded). */
  apply(): void {
    this.ctx.relay.setMonitor(this.ctx.cfg.monitor);
    this.ctx.relay.setStrips(this.strips);
    this.ctx.ui.mixer.showMonitor(this.ctx.cfg.monitor);
    this.show();
  }

  /** The strips were replaced by a mixer preset. */
  load(): void {
    this.apply();
    this.audio.show(); // the Input box says how many there are
  }

  private get strips(): MixerStrip[] {
    return this.ctx.cfg.mixer.strips;
  }

  private open(): void {
    const { device } = this.ctx.cfg;
    // The first time it has what is sent now, to add to.
    if (!this.strips.length && device && audioKind(device) !== 'mixer') this.set([newStrip(device)]);
    this.show();
    this.ctx.ui.openMixer();
  }

  private add(source: string): void {
    const { cfg } = this.ctx;
    if (this.strips.length >= MOST_STRIPS) return;
    // With the input in use among the strips, going over to the mixer takes nothing away.
    const use = !cfg.device || this.strips.some((s) => sameAudio(s.source, cfg.device!));
    log('audio', `mixer: added ${audioLogName(source)}`);
    this.set([...this.strips, newStrip(source)]);
    if (use && cfg.device !== MIXER) this.audio.select(MIXER);
  }

  private set(strips: MixerStrip[]): void {
    const { cfg, relay } = this.ctx;
    const count = this.strips.length;
    cfg.mixer = { strips };
    relay.setStrips(strips);
    this.show();
    if (strips.length !== count) this.audio.show(); // the Input box says how many there are
    this.saveSoon();
  }

  private saveSoon(): void {
    clearTimeout(this.saveTimer); // (a fader being dragged)
    this.saveTimer = setTimeout(() => this.ctx.save(), 500);
  }

  private show(): void {
    const { cfg: { device }, ui } = this.ctx;
    const other = device === MIXER ? undefined : device ? audioName(device) : '';
    ui.mixer.show(this.strips, other);
    ui.stream.setStrips(this.strips, other);
  }

  private async lookForApps(): Promise<void> {
    const played = await listPlayed();
    if (!played.length && !IS_LINUX) return; // it could not look
    const known = this.audio.sources.filter((s) => s.kind === 'input' || s.id === DEFAULT_OUTPUT || (IS_LINUX && s.kind === 'output'));
    this.audio.setSources(sortSources([...known, ...played]));
  }
}

function newStrip(source: string): MixerStrip {
  return { id: Math.random().toString(36).slice(2, 10), source, name: '', gainDb: 0, pan: 0, mono: false, mute: false, solo: false, listen: false };
}
