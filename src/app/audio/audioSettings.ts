import { defaultDevice, listAudioSources, monitorAsOutput, type AudioChoice } from '../../audio';
import { audioKind, audioLogName, audioName, log, MIXER, sameAudio } from '../../shared';
import { AUDIO_KINDS } from '../../ui';
import { errorText, type AppContext } from '../context';

const RESCAN_MS = 3000;

/** The audio input and everything done to its sound: device, bitrate, gain, levelling, fades, and the app's own sounds. */
export class AudioSettings {
  private deviceTimer?: NodeJS.Timeout;
  private scan = 0;
  private gainSaveTimer?: NodeJS.Timeout;
  /** What there is to take sound from. */
  sources: AudioChoice[] = [];
  onSources: (list: AudioChoice[]) => void = () => {};
  /** The input changed. */
  onInput: () => void = () => {};

  constructor(private readonly ctx: AppContext) {
    const { cfg, ui, relay, sounds } = ctx;
    ui.stream.onRefreshDevices = () => void this.loadDevices();
    ui.stream.onDeviceChanged = (device) => this.select(device);
    ui.stream.onBitrateChanged = (bitrate) => {
      if (bitrate === cfg.bitrate) return;
      ctx.save({ bitrate });
      if (cfg.device) relay.setInput(cfg.device, bitrate);
    };
    relay.on('inputError', (message: string) => ui.stream.setPhase('error', `Audio input: ${message} (retrying)`));
    relay.on('bitrate', (sending: number, picked: number) => ui.stream.setSendingBitrate(sending, picked));
    // Gain applies live while dragging; the config is written once the slider settles.
    ui.stream.onGainChanged = (db) => {
      cfg.gainDb = db;
      relay.setGain(db);
      clearTimeout(this.gainSaveTimer);
      this.gainSaveTimer = setTimeout(() => {
        ctx.save();
        log('relay', `gain ${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`);
      }, 500);
    };
    ui.onForceBitrateChanged = (on) => {
      ctx.save({ forceChannelBitrate: on });
      relay.setForceChannelBitrate(on);
    };
    ui.onMonoChanged = (mono) => {
      ctx.save({ mono });
      relay.setMono(mono);
    };
    ui.onAudioToChanged = (audioTo) => {
      ctx.save({ audioTo });
      relay.setAudioTo(audioTo.call, audioTo.share);
    };
    ui.onGateChanged = (g) => {
      ctx.save({ silenceGate: g });
      relay.setSilenceGate(g.enabled, g.thresholdDb, g.holdMs);
    };
    ui.onLevellerChanged = (l) => {
      ctx.save({ leveller: l });
      relay.setLeveller(l.enabled, l.targetLufs, l.strength);
    };
    ui.onLimiterChanged = (l) => {
      ctx.save({ limiter: l });
      relay.setLimiter(l.enabled, l.ceilingDb, l.releaseMs);
    };
    ui.onPauseAloneChanged = (on) => {
      ctx.save({ pauseWhenAlone: on });
      relay.setPauseWhenAlone(on);
    };
    ui.onFadeChanged = (enabled, ms) => {
      ctx.save({ fadeOnMute: enabled, fadeMs: ms });
      relay.setFade(enabled, ms);
    };
    ui.onBuffersChanged = (captureMs, encoderBlockMs) => {
      ctx.save({ captureBufferMs: captureMs, encoderBlockMs });
      relay.setBuffers({ captureMs, encoderBlockMs });
    };
    ui.onSoundsChanged = (enabled, volume) => {
      ctx.save({ soundEffects: enabled, soundVolume: volume });
      sounds.configure(enabled, volume);
      if (enabled) setTimeout(() => sounds.play('unmute'), 400); // a preview at the new volume
    };
    ui.onResetLoudness = () => relay.resetLoudness();
  }

  /** Takes the sound from here from now on. */
  select(device: string): void {
    const { cfg, relay } = this.ctx;
    clearTimeout(this.deviceTimer);
    this.scan++;
    this.ctx.save({ device });
    relay.setInput(device, cfg.bitrate);
    this.show();
    this.onInput();
  }

  /** Fills the Input box. What is picked is in it also while it is not there (an app that is not running). */
  show(): void {
    const { cfg, ui } = this.ctx;
    const n = cfg.mixer.strips.length;
    const entry = (id: string, name = audioName(id)): [string, string] => [id, `${AUDIO_KINDS[audioKind(id)].label}: ${name}`];
    const list = this.sources.map((s) => entry(s.id, s.kind === 'asio' ? undefined : s.name));
    list.unshift([MIXER, n ? `Mixer (${n} ${n === 1 ? 'source' : 'sources'})` : 'Mixer (empty)']);
    const at = cfg.device ? list.findIndex(([id]) => sameAudio(id, cfg.device!)) : -1;
    if (cfg.device && at < 0 && audioKind(cfg.device) !== 'input') list.push(entry(cfg.device));
    ui.stream.setDevices(list, at < 0 ? cfg.device : list[at][0]);
  }

  setSources(list: AudioChoice[]): void {
    this.sources = list;
    this.show();
    this.onSources(list);
  }

  /** Looks for sources again, without changing the input. */
  async look(): Promise<void> {
    try {
      this.setSources(await listAudioSources());
    } catch (e) {
      log('audio', 'device scan failed:', errorText(e));
    }
  }

  /** Shows and applies the settings a preset can change. */
  apply(): void {
    const { cfg, ui, relay } = this.ctx;
    cfg.bitrate = ui.stream.setBitrate(cfg.bitrate); // snapped to the nearest dropdown choice
    ui.stream.setGain(cfg.gainDb);
    relay.setGain(cfg.gainDb);
    ui.setMono(cfg.mono);
    relay.setMono(cfg.mono);
    ui.showAudioTo({ ...cfg.audioTo });
    relay.setAudioTo(cfg.audioTo.call, cfg.audioTo.share);
    ui.showGate(cfg.silenceGate);
    relay.setSilenceGate(cfg.silenceGate.enabled, cfg.silenceGate.thresholdDb, cfg.silenceGate.holdMs);
    ui.showLeveller(cfg.leveller);
    relay.setLeveller(cfg.leveller.enabled, cfg.leveller.targetLufs, cfg.leveller.strength);
    ui.showLimiter(cfg.limiter);
    relay.setLimiter(cfg.limiter.enabled, cfg.limiter.ceilingDb, cfg.limiter.releaseMs);
    ui.showPauseAlone(cfg.pauseWhenAlone);
    relay.setPauseWhenAlone(cfg.pauseWhenAlone);
    ui.showForceBitrate(cfg.forceChannelBitrate);
    relay.setForceChannelBitrate(cfg.forceChannelBitrate);
  }

  /** Shows and applies the rest, once at start. */
  start(): void {
    const { cfg, ui, relay, sounds } = this.ctx;
    ui.showFade(cfg.fadeOnMute, cfg.fadeMs);
    relay.setFade(cfg.fadeOnMute, cfg.fadeMs);
    ui.showSounds(cfg.soundEffects, cfg.soundVolume);
    sounds.configure(cfg.soundEffects, cfg.soundVolume);
    ui.showBuffers(cfg.captureBufferMs, cfg.encoderBlockMs);
    relay.setBuffers({ captureMs: cfg.captureBufferMs, encoderBlockMs: cfg.encoderBlockMs });
  }

  /** ffmpeg is there now, which the devices and the app's sounds were waiting for. */
  ffmpegInstalled(): void {
    const { cfg, ui, relay, sounds } = this.ctx;
    if (!relay.active) ui.stream.setPhase('idle', 'Not connected'); // it said that ffmpeg is missing
    sounds.configure(cfg.soundEffects, cfg.soundVolume);
    void this.loadDevices();
  }

  /** `waitMs`: how long to keep looking for the saved input before using another one. */
  async loadDevices(waitMs = 0): Promise<void> {
    const { cfg, ui, relay } = this.ctx;
    clearTimeout(this.deviceTimer);
    const scan = ++this.scan;
    const again = () => { this.deviceTimer = setTimeout(() => void this.loadDevices(waitMs - RESCAN_MS), RESCAN_MS); };
    try {
      const all = await listAudioSources();
      const list = all.filter((s) => s.kind === 'input').map((s) => s.id);
      if (scan !== this.scan) return; // a newer scan, or an input was picked meanwhile
      log('audio', `devices: ${all.filter((s) => s.kind !== 'app').map((s) => audioLogName(s.id)).join(' | ')}`);
      if (cfg.device) cfg.device = monitorAsOutput(cfg.device) ?? cfg.device; // saved by an older version
      this.setSources(all);
      // Anything but an input device is captured as soon as it is there.
      if (cfg.device && audioKind(cfg.device) !== 'input') {
        relay.setInput(cfg.device, cfg.bitrate);
        return this.onInput();
      }
      if (waitMs > 0 && cfg.device && !list.includes(cfg.device)) {
        ui.status.setText(`Waiting for ${cfg.device}…`);
        return again();
      }
      if (!cfg.device || !list.includes(cfg.device)) {
        // Default to VoiceMeeter's B3 bus (or the like on other systems).
        cfg.device = defaultDevice(list) ?? cfg.device;
        if (cfg.device) this.ctx.save();
      }
      this.show();
      this.onInput();
      if (cfg.device && list.includes(cfg.device)) relay.setInput(cfg.device, cfg.bitrate);
    } catch (e) {
      if (scan !== this.scan) return;
      log('audio', 'device scan failed:', errorText(e));
      if (waitMs > 0 && cfg.device) return again();
      ui.stream.setPhase('error', errorText(e));
    }
  }
}
