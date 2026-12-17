import { QLabel, QStatusBar } from '@nodegui/nodegui';
import { C } from '../common/theme';
import type { GoLiveState } from '../common/types';

type VoiceState = 'idle' | 'connecting' | 'streaming' | 'error';

/** The line along the bottom. Left: what's happening, then the voice and live badges; right: stats and machine usage. */
export class StatusBar {
  readonly widget = new QStatusBar();

  private statusText = new QLabel();
  private statsText = new QLabel();
  private voiceText = new QLabel();
  private liveText = new QLabel();
  private cameraText = new QLabel();
  private usageText = new QLabel();
  private spacer = new QLabel();
  private voiceState: VoiceState = 'idle';
  private liveState: [GoLiveState, string[]] = ['off', []];
  private cameraState: GoLiveState = 'off';

  constructor() {
    this.widget.setSizeGripEnabled(true);
    this.widget.addWidget(this.statusText);
    this.widget.addWidget(this.voiceText);
    this.widget.addWidget(this.liveText);
    this.widget.addWidget(this.cameraText);
    this.widget.addWidget(this.spacer, 1);
    this.widget.addPermanentWidget(this.statsText);
    this.widget.addPermanentWidget(this.usageText);
    this.refreshTheme();
  }

  /** Draws the badges in the current theme's colors. */
  refreshTheme(): void {
    this.setVoice(this.voiceState);
    this.setLive(...this.liveState);
    this.setCamera(this.cameraState);
  }

  /** On the left: what is happening. */
  setText(text: string): void {
    this.statusText.setText(text);
  }

  /** On the right: live numbers. */
  setStats(text: string): void {
    this.statsText.setText(text);
  }

  /** The voice connection. */
  setVoice(state: VoiceState): void {
    this.voiceState = state;
    const [text, color] = {
      idle: ['Not in a call', C.muted],
      connecting: ['Connecting…', C.yellow],
      streaming: ['Connected', C.green],
      error: ['Voice error', C.red],
    }[state];
    this.voiceText.setText(text);
    this.voiceText.setStyleSheet(`color: ${color};`);
  }

  /** The screenshare's badge; hovering it lists who is watching. */
  setLive(state: GoLiveState, viewers: string[]): void {
    this.liveState = [state, viewers];
    const live = state === 'live';
    const n = viewers.length;
    this.liveText.setText(live ? `LIVE${n ? ` · ${n} watching` : ''}` : state === 'starting' ? 'Starting screenshare…' : 'Not screensharing');
    this.liveText.setToolTip(!live ? '' : n ? `Watching:\n${viewers.join('\n')}` : 'Nobody is watching yet');
    this.liveText.setStyleSheet(live ? `color: #ffffff; background: ${C.red}; font-weight: 600; border-radius: 3px; padding: 0 5px;`
      : `color: ${state === 'starting' ? C.yellow : C.muted};`);
  }

  /** The account's camera, while it is on. */
  setCamera(state: GoLiveState): void {
    this.cameraState = state;
    const on = state === 'live';
    this.cameraText.setText(on ? 'Camera on' : state === 'starting' ? 'Turning the camera on…' : '');
    this.cameraText.setStyleSheet(`color: ${on ? C.green : C.yellow};`);
  }

  /** This app's CPU and GPU use (all its processes), % of the machine. */
  setUsage(cpu: number, gpu?: number): void {
    const pct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
    this.usageText.setText(`CPU ${pct(cpu)}${gpu === undefined ? '' : `   GPU ${pct(gpu)}`}`);
  }
}
