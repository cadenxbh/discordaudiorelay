import { Direction, QBoxLayout, QPushButton, QSize, QWidget } from '@nodegui/nodegui';
import { ElidedLabel } from '../common/elide';
import { icon } from '../common/icons';
import { C } from '../common/theme';

/** `channel` is the channel or call name; `phase` picks the status line. */
export interface VoiceInfo {
  phase: 'connecting' | 'streaming' | 'error';
  message: string;
  channel: string;
  id: string;
}

/** The panel above the account name while in a call (like Discord's): status and channel, then mute and disconnect. */
export class VoicePanel {
  readonly widget = new QWidget();
  onMuteToggled: (muted: boolean) => void = () => {};
  onDisconnect: () => void = () => {};

  private voiceStatus = new ElidedLabel();
  private voiceChannel = new ElidedLabel();
  private muteButton = new QPushButton();
  private disconnectButton = new QPushButton();
  private shown: VoiceInfo | null = null;
  private serverMuted = '';

  constructor() {
    this.widget.setObjectName('voicePanel');
    const vl = new QBoxLayout(Direction.LeftToRight);
    vl.setContentsMargins(6, 3, 4, 3);
    vl.setSpacing(2);
    this.voiceChannel.setObjectName('muted');
    const vtext = new QWidget();
    const vtl = new QBoxLayout(Direction.TopToBottom);
    vtl.setContentsMargins(0, 0, 0, 0);
    vtl.setSpacing(0);
    vtl.addWidget(this.voiceStatus);
    vtl.addWidget(this.voiceChannel);
    vtext.setLayout(vtl);
    this.muteButton.setObjectName('voiceButton');
    this.muteButton.setCheckable(true);
    this.disconnectButton.setObjectName('disconnect');
    this.disconnectButton.setToolTip('Disconnect');
    const hang = icon('disconnect');
    if (hang) this.disconnectButton.setIcon(hang);
    else this.disconnectButton.setText('Leave');
    for (const b of [this.muteButton, this.disconnectButton]) b.setIconSize(new QSize(16, 16));
    vl.addWidget(vtext, 1);
    vl.addWidget(this.muteButton);
    vl.addWidget(this.disconnectButton);
    this.widget.setLayout(vl);
    this.widget.setVisible(false);
    this.setMuted(false);
    this.muteButton.addEventListener('clicked', () => {
      const muted = this.muteButton.isChecked();
      this.setMuted(muted); // icon follows the click at once; the app confirms it via setMuted
      this.onMuteToggled(muted);
    });
    this.disconnectButton.addEventListener('clicked', () => this.onDisconnect());
  }

  /** Shows "Server Muted" in red in the voice panel while a moderator has this account muted. */
  setServerMuted(muted: boolean, deafened: boolean): void {
    this.serverMuted = muted ? (deafened ? 'Server Deafened' : 'Server Muted') : '';
    this.setVoice(this.shown);
  }

  /** null hides it (not in a channel). */
  setVoice(v: VoiceInfo | null): void {
    this.shown = v;
    this.widget.setVisible(!!v);
    if (!v) return;
    const [text, color] = this.serverMuted && v.phase === 'streaming' ? [this.serverMuted, C.red]
      : v.phase === 'streaming' ? ['Voice Connected', C.green]
      : v.phase === 'connecting' ? ['Connecting…', C.yellow]
      : [v.message, C.red];
    this.voiceStatus.setText(text);
    this.voiceStatus.setStyleSheet(`color: ${color}; font-weight: 600;`);
    this.voiceStatus.setToolTip(v.message);
    this.voiceChannel.setText(v.channel);
  }

  setMuted(muted: boolean): void {
    this.muteButton.setChecked(muted);
    this.muteButton.setToolTip(muted ? 'Unmute (Ctrl+M)' : 'Mute (Ctrl+M)');
    const i = icon(muted ? 'muted' : 'mic');
    if (i) this.muteButton.setIcon(i);
    else this.muteButton.setText(muted ? 'Unmute' : 'Mute');
  }

  refreshTheme(): void {
    const hang = icon('disconnect');
    if (hang) this.disconnectButton.setIcon(hang);
    this.setMuted(this.muteButton.isChecked());
    this.setVoice(this.shown);
  }
}
