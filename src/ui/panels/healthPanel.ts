import { QWidget, QLabel, QGridLayout, QBoxLayout, Direction } from '@nodegui/nodegui';
import { C } from '../common/theme';
import type { HealthInfo, StreamStatsInfo } from '../common/types';
import { NetGraph } from './netGraph';

const TIPS: Record<string, string> = {
  'Gateway ping': 'Round trip to the voice server over its control connection.',
  'UDP ping': 'Round trip on the audio path itself.',
  E2EE: "Discord's end-to-end encryption for voice (DAVE).",
  'Privacy code': 'Compare with what others see in the Discord client to verify the E2EE session.',
  'Packets / s': 'Opus frames sent per second. 50 is perfect (one per 20 ms).',
  'Encode latency': 'From a 20 ms block entering the Opus encoder to its packet leaving it: average / worst in the last second.',
  'Input jitter': 'Worst timing deviation of frames coming out of the encoder in the last second.',
  'Input gaps': 'Times audio packets reached the sender more than 60 ms apart (they bunch up when the app is busy).',
  'App lag': 'How long the window was busy drawing, worst in the last second. It rises with the Light Show behind many panels, and only '
    + 'makes the window less smooth: sound and video are sent from threads of their own.',
  Leveller: 'How much the loudness leveller is turning the audio up or down right now.',
  'Not sent': 'Frames dropped because voice was reconnecting.',
  Sending: 'Whether audio is going out, or why not (muted, silence gate, nobody else in the call).',
  'In call': 'Other people in the call, and the channel user limit if it has one.',
  'Channel rate': "The channel's bitrate setting / the most the server's boost level allows. Discord clients "
    + 'encode at the channel setting; this app sends the bitrate you pick. Whether listeners get more than the '
    + "channel setting is up to Discord's servers.",
};

type Level = 'good' | 'warn' | 'bad' | 'none';

const STREAM_TIPS: Record<string, string> = {
  Viewers: 'People watching the screenshare now.',
  'Frame rate': 'Frames sent in the last second / the frame rate set.',
  Encoder: 'The H.264 encoder in use (hardware ones leave the CPU alone).',
  'Video rate': 'Video sent in the last second.',
  Target: 'What the encoder is set to now, of the bitrate picked (kbps). With adaptive bitrate it drops when the connection struggles.',
  'Bandwidth est.': "Discord's estimate of how much video your connection can carry.",
  'Video loss': 'Share of video packets the server reported missing.',
  'Frames held': 'Frames not sent in the last second (the stream connection was not ready).',
};

const ENCODERS: Record<string, string> = {
  h264_nvenc: 'NVENC (GPU)', h264_qsv: 'Quick Sync (GPU)', h264_amf: 'AMF (GPU)', h264_vaapi: 'VAAPI (GPU)',
  h264_videotoolbox: 'VideoToolbox (GPU)', libx264: 'x264 (CPU)',
};

const STREAM_ROWS: [string, (s: StreamStatsInfo) => [string, Level]][] = [
  ['Viewers', (s) => [String(s.viewers ?? 0), 'none']],
  ['Video', (s) => [`${s.width}x${s.height}`, 'none']],
  ['Frame rate', (s) => [`${Math.round(s.sentFps)} / ${s.fps} fps`, s.sentFps >= s.fps * 0.9 ? 'good' : s.sentFps >= s.fps * 0.6 ? 'warn' : 'bad']],
  ['Encoder', (s) => [ENCODERS[s.encoder] ?? s.encoder, 'none']],
  ['Video rate', (s) => [`${Math.round(s.sentKbps)} kbps`, 'none']],
  ['Target', (s) => [s.adaptive ? `${s.targetKbps} of ${s.pickedKbps}` : `${s.targetKbps} fixed`, s.targetKbps >= s.pickedKbps ? 'good' : 'warn']],
  ['Bandwidth est.', (s) => s.estimateKbps === undefined ? ['–', 'none'] : [`${s.estimateKbps} kbps`, s.estimateKbps >= s.pickedKbps ? 'good' : 'warn']],
  ['Video loss', (s) => s.loss === undefined ? ['–', 'none'] : [`${(s.loss * 100).toFixed(1)}%`, s.loss < 0.02 ? 'good' : s.loss < 0.08 ? 'warn' : 'bad']],
  ['Frames held', (s) => [String(s.dropped), s.dropped ? 'warn' : 'good']],
];
const COLORS = (): Record<Level, string> => ({ good: C.green, warn: C.yellow, bad: C.red, none: C.text });

const ROWS: [string, (h: HealthInfo) => [string, Level]][] = [
  ['Connection', (h) => [h.connection, h.connection === 'ready' ? 'good' : h.connection === 'idle' ? 'none' : 'warn']],
  ['Gateway ping', (h) => ms(h.wsPing)],
  ['UDP ping', (h) => ms(h.udpPing)],
  ['Encryption', (h) => [cipher(h.encryption), h.encryption ? 'good' : 'none']],
  ['E2EE', (h) => [h.e2ee ?? '–', h.e2ee?.startsWith('DAVE') ? 'good' : h.e2ee ? 'warn' : 'none']],
  ['Privacy code', (h) => [h.privacyCode ?? '–', 'none']],
  ['In call', (h) => [`${h.others}${h.userLimit ? ` / ${h.userLimit}` : ''}`, 'none']],
  ['Channel rate', (h) => h.channelKbps === undefined ? ['–', 'none']
    : [`${h.channelKbps} / ${h.maxChannelKbps} kbps`, 'none']],
  ['Sending', (h) => SENDING[h.sending]],
  ['Send rate', (h) => [`${h.sendKbps} kbps`, h.sending !== 'live' ? 'none' : h.sendKbps > 0 ? 'good' : h.connection === 'ready' ? 'bad' : 'none']],
  ['Packets / s', (h) => h.sending !== 'live' ? [String(h.packetsPerSec), 'none']
    : [String(h.packetsPerSec), Math.abs(h.packetsPerSec - 50) <= 2 ? 'good' : h.packetsPerSec ? 'warn' : 'bad']],
  ['Encode latency', (h) => h.encodeLatencyMs === undefined ? ['–', 'none']
    : [`${h.encodeLatencyMs} / ${h.encodeLatencyMaxMs} ms`, h.encodeLatencyMs < 45 ? 'good' : h.encodeLatencyMs < 80 ? 'warn' : 'bad']],
  ['Input jitter', (h) => [`${h.jitterMs} ms`, h.jitterMs < 15 ? 'good' : h.jitterMs < 40 ? 'warn' : 'bad']],
  ['Input gaps', (h) => [String(h.gaps), h.gaps ? 'warn' : 'good']],
  ['Not sent', (h) => [String(h.dropped), h.dropped ? 'warn' : 'good']],
  ['App lag', (h) => h.appLagMs === undefined ? ['–', 'none']
    : [`${h.appLagMs} ms`, h.appLagMs < 60 ? 'good' : h.appLagMs < 200 ? 'warn' : 'bad']],
  ['Leveller', (h) => [h.levellerDb === undefined ? 'Off' : `${h.levellerDb > 0 ? '+' : ''}${h.levellerDb.toFixed(1)} dB`, 'none']],
  ['Enc. restarts', (h) => [String(h.encoderRestarts), h.encoderRestarts ? 'warn' : 'good']],
  ['Reconnects', (h) => [String(h.reconnects), h.reconnects ? 'warn' : 'good']],
  ['Uptime', (h) => [duration(h.uptimeSec), 'none']],
];

const SENDING: Record<HealthInfo['sending'], [string, Level]> = {
  live: ['Audio', 'good'],
  muted: ['Muted', 'none'],
  gate: ['Gated (quiet)', 'none'],
  alone: ['Paused, alone', 'none'],
  off: ['Turned off', 'none'],
  share: ['Screenshare only', 'good'],
};

function cipher(mode?: string): string {
  if (!mode) return '–';
  if (mode.includes('aes256_gcm')) return 'AES-256-GCM';
  if (mode.includes('xchacha20')) return 'XChaCha20';
  return mode;
}

function ms(v?: number): [string, Level] {
  if (v === undefined) return ['–', 'none'];
  return [`${Math.round(v)} ms`, v < 100 ? 'good' : v < 250 ? 'warn' : 'bad'];
}

function duration(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}h ` : ''}${m}m ${s % 60}s`;
}

/** Live readout of the voice connection and the audio pipeline, with an overall verdict. */
export class HealthPanel {
  readonly widget = new QWidget();
  private summary = new QLabel();
  private values: QLabel[] = [];
  private graph = new NetGraph();
  private stream = new VideoSection('SCREENSHARE', STREAM_ROWS);
  private camera = new VideoSection('CAMERA', STREAM_ROWS.filter(([name]) => name !== 'Viewers'));

  constructor() {
    this.widget.setObjectName('card');
    const outer = new QBoxLayout(Direction.TopToBottom);
    outer.setContentsMargins(6, 4, 6, 4);
    outer.setSpacing(2);
    const title = new QLabel();
    title.setText('HEALTH');
    title.setObjectName('caption');
    outer.addWidget(title);
    outer.addWidget(this.summary);

    const grid = new QGridLayout();
    grid.setColumnStretch(1, 1);
    grid.setContentsMargins(0, 0, 0, 0);
    grid.setVerticalSpacing(0);
    grid.setHorizontalSpacing(6);
    ROWS.forEach(([name], i) => {
      const k = new QLabel();
      k.setText(name);
      k.setToolTip(TIPS[name] ?? '');
      k.setObjectName('muted');
      const v = new QLabel();
      grid.addWidget(k, i, 0);
      grid.addWidget(v, i, 1);
      this.values.push(v);
    });
    const gw = new QWidget();
    gw.setLayout(grid);
    outer.addWidget(gw);

    outer.addWidget(this.stream.widget);
    outer.addWidget(this.camera.widget);
    outer.addSpacing(4);
    outer.addWidget(this.graph.widget, 1);
    this.widget.setLayout(outer);
    this.update();
  }

  private last?: HealthInfo;
  private codeHidden = false;

  setCodeHidden(on: boolean): void {
    if (this.codeHidden === on) return;
    this.codeHidden = on;
    this.update(this.last, false);
  }

  /** Re-colors the readout after a theme change. */
  refreshTheme(): void {
    this.update(this.last, false);
    this.stream.refreshTheme();
    this.camera.refreshTheme();
  }

  update(h?: HealthInfo, sample = true): void {
    this.last = h;
    if (sample) this.graph.add(h?.connection === 'idle' ? undefined : h);
    this.graph.widget.update();
    const levels: Level[] = [];
    ROWS.forEach(([name, get], i) => {
      let [text, level] = h ? get(h) : ['–', 'none' as Level];
      if (name === 'Privacy code' && this.codeHidden) [text, level] = ['Hidden', 'none'];
      levels.push(level);
      this.values[i].setText(text);
      this.values[i].setStyleSheet(`color: ${COLORS()[level]};`);
    });
    const verdict: [string, string] = !h || h.connection === 'idle'
      ? ['Offline', C.muted]
      : levels.includes('bad') ? ['Problems', C.red]
      : levels.includes('warn') ? ['Degraded', C.yellow]
      : ['Healthy', C.green];
    this.summary.setText(`● ${verdict[0]}`);
    this.summary.setToolTip('');
    this.summary.setStyleSheet(`color: ${verdict[1]}; font-weight: 600;`);
  }

  /** The screenshare's numbers (undefined hides the section). */
  setStream(st?: StreamStatsInfo): void {
    this.stream.show(st);
  }

  /** The camera's numbers (undefined hides the section). */
  setCamera(st?: StreamStatsInfo): void {
    this.camera.show(st);
  }
}

/** Numbers of a picture being sent: shown only while there are any. */
class VideoSection {
  readonly widget = new QWidget();
  private values: QLabel[] = [];
  private last?: StreamStatsInfo;

  constructor(title: string, private readonly rows: typeof STREAM_ROWS) {
    const box = new QBoxLayout(Direction.TopToBottom);
    box.setContentsMargins(0, 4, 0, 0);
    box.setSpacing(0);
    const caption = new QLabel();
    caption.setText(title);
    caption.setObjectName('caption');
    box.addWidget(caption);
    const grid = new QGridLayout();
    grid.setColumnStretch(1, 1);
    grid.setContentsMargins(0, 0, 0, 0);
    grid.setVerticalSpacing(0);
    grid.setHorizontalSpacing(6);
    rows.forEach(([name], i) => {
      const k = new QLabel();
      k.setText(name);
      k.setToolTip(STREAM_TIPS[name] ?? '');
      k.setObjectName('muted');
      const v = new QLabel();
      grid.addWidget(k, i, 0);
      grid.addWidget(v, i, 1);
      this.values.push(v);
    });
    const holder = new QWidget();
    holder.setLayout(grid);
    box.addWidget(holder);
    this.widget.setLayout(box);
    this.widget.setVisible(false);
  }

  show(st?: StreamStatsInfo): void {
    this.last = st;
    this.widget.setVisible(!!st);
    if (!st) return;
    this.rows.forEach(([, get], i) => {
      const [text, level] = get(st);
      this.values[i].setText(text);
      this.values[i].setStyleSheet(`color: ${COLORS()[level]};`);
    });
  }

  refreshTheme(): void {
    this.show(this.last);
  }
}
