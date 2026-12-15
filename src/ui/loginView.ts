import { QWidget, QLabel, QLineEdit, QPixmap, QPushButton, QBoxLayout, Direction, EchoMode, SizeConstraint } from '@nodegui/nodegui';
import { QR_SIZE, qrCode } from '../core/qr';

type Step = 'credentials' | 'mfa' | 'token' | 'browser' | 'qr';

const CARD_WIDTH = 300;
const INNER_WIDTH = CARD_WIDTH - 24; // minus the card's left/right margins

const QR_MARGIN = 4; // light modules around the code, which scanners need
const QR_MODULE = 5; // pixels per module
const QR_PIXELS = (QR_SIZE + 2 * QR_MARGIN) * QR_MODULE;

/** The code as a picture, always black on white: many scanners can't read it inverted. */
function qrPixmap(text: string): QPixmap {
  const code = qrCode(text);
  const px = Buffer.alloc(QR_PIXELS * QR_PIXELS, 255);
  for (let i = 0; i < px.length; i++) {
    const x = Math.floor((i % QR_PIXELS) / QR_MODULE) - QR_MARGIN;
    const y = Math.floor(i / QR_PIXELS / QR_MODULE) - QR_MARGIN;
    if (x >= 0 && y >= 0 && x < QR_SIZE && y < QR_SIZE && code[y * QR_SIZE + x]) px[i] = 0;
  }
  const pixmap = new QPixmap();
  pixmap.loadFromData(Buffer.concat([Buffer.from(`P5 ${QR_PIXELS} ${QR_PIXELS} 255\n`), px])); // PGM
  return pixmap;
}

/**
 * A label. Wrapping labels get a fixed width so Qt can work out their height; without it the
 * card's height is guessed wrong and the fields below overlap.
 */
function label(text: string, id?: string, wrap = false): QLabel {
  const l = new QLabel();
  l.setText(text);
  if (wrap) {
    l.setWordWrap(true);
    l.setFixedWidth(INNER_WIDTH);
  }
  if (id) l.setObjectName(id);
  return l;
}

function button(text: string, id?: string): QPushButton {
  const b = new QPushButton();
  b.setText(text);
  if (id) b.setObjectName(id);
  return b;
}

function field(placeholder = '', password = false): QLineEdit {
  const f = new QLineEdit();
  f.setPlaceholderText(placeholder);
  if (password) f.setEchoMode(EchoMode.Password);
  return f;
}

/** A vertical group of widgets that can be shown or hidden as one step. */
function step(...widgets: QWidget[]): QWidget {
  const w = new QWidget();
  const l = new QBoxLayout(Direction.TopToBottom);
  l.setContentsMargins(0, 0, 0, 0);
  l.setSpacing(4);
  for (const x of widgets) l.addWidget(x);
  w.setLayout(l);
  return w;
}

/** Sign-in card: email + password, then 2FA if the account has it; or a QR code scanned with the phone; or on Discord's page in the browser; or a pasted token. */
export class LoginView {
  readonly widget = new QWidget();

  onLogin: (login: string, password: string) => void = () => {};
  onCode: (code: string) => void = () => {};
  onSendSms: () => void = () => {};
  onToken: (token: string) => void = () => {};
  onBrowser: () => void = () => {};
  onBrowserCancel: () => void = () => {};
  onQr: () => void = () => {};
  onQrCancel: () => void = () => {};
  onCancel: () => void = () => {};

  private login = field();
  private password = field('', true);
  private code = field('123456 or backup code');
  private token = field('Paste token', true);
  private error = label('', 'error', true);
  private info = label('', 'muted', true);
  private qr = label('');
  private qrHint = label('', undefined, true);
  private smsButton = button('Text me a code instead', 'link');
  private cancel = button('Cancel', 'link');
  private submitButtons: QPushButton[] = [];
  private steps: Record<Step, QWidget>;

  constructor() {
    const signIn = button('Log in', 'primary');
    const verify = button('Verify', 'primary');
    const useQr = button('Log in with a QR code');
    useQr.setToolTip('Scan a code with the Discord app on your phone');
    const stopQr = button('Back', 'link');
    const useBrowser = button('Log in with your browser');
    useBrowser.setToolTip("Opens Discord's own login page, which can also show a captcha");
    const stopBrowser = button('Stop and go back', 'link');
    const useToken = button('Use a token instead', 'link');
    const back1 = button('Back to email login', 'link');
    const back2 = button('Back', 'link');
    const saveToken = button('Continue', 'primary');
    this.submitButtons = [signIn, verify, saveToken, useQr, useBrowser];

    this.steps = {
      credentials: step(
        label('EMAIL OR PHONE', 'caption'), this.login,
        label('PASSWORD', 'caption'), this.password,
        signIn, useQr, useBrowser, useToken,
      ),
      mfa: step(
        label('TWO-FACTOR CODE', 'caption'),
        label('Authenticator code, or a backup code.', 'muted', true),
        this.code, verify, this.smsButton, back2,
      ),
      token: step(
        label('TOKEN', 'caption'), this.token,
        label('Stored encrypted for your user account on this computer.', 'muted', true),
        saveToken, back1,
      ),
      browser: step(
        label("Log in on Discord's page in the browser window that opened. The app continues by itself after that.", undefined, true),
        label('The window is separate from your normal browsing and is removed afterwards.', 'muted', true),
        stopBrowser,
      ),
      qr: step(
        this.qrBox(), this.qrHint,
        label('The relay gets the account that is signed in on the phone, so switch to your spare account there first.', 'muted', true),
        stopQr,
      ),
    };

    const card = new QWidget();
    card.setObjectName('card');
    card.setFixedWidth(CARD_WIDTH);
    const cl = new QBoxLayout(Direction.TopToBottom);
    cl.setContentsMargins(12, 10, 12, 12);
    cl.setSpacing(6);
    const title = label('Discord sign-in', 'title');
    const sub = label('Use a spare account. The relay joins voice as this user.', 'muted', true);
    cl.addWidget(title);
    cl.addWidget(sub);
    for (const s of Object.values(this.steps)) cl.addWidget(s);
    cl.addWidget(this.error);
    cl.addWidget(this.info);
    cl.addWidget(this.cancel);
    cl.setSizeConstraint(SizeConstraint.SetMinimumSize); // never squeeze the card below its contents
    card.setLayout(cl);

    // Centre the card with stretches, not an alignment flag: an aligned item in a box layout is
    // sized from its height-for-width, which Qt gets wrong here and squeezes the fields together.
    const row = new QWidget();
    const rl = new QBoxLayout(Direction.LeftToRight);
    rl.setContentsMargins(0, 0, 0, 0);
    rl.addStretch(1);
    rl.addWidget(card);
    rl.addStretch(1);
    row.setLayout(rl);
    const outer = new QBoxLayout(Direction.TopToBottom);
    outer.addStretch(1);
    outer.addWidget(row);
    outer.addStretch(1);
    this.widget.setLayout(outer);
    this.widget.setObjectName('main');

    const submitLogin = () => this.onLogin(this.login.text().trim(), this.password.text());
    signIn.addEventListener('clicked', submitLogin);
    this.password.addEventListener('returnPressed', submitLogin);
    const submitCode = () => this.onCode(this.code.text());
    verify.addEventListener('clicked', submitCode);
    this.code.addEventListener('returnPressed', submitCode);
    const submitToken = () => this.onToken(this.token.text().trim().replace(/^"|"$/g, ''));
    saveToken.addEventListener('clicked', submitToken);
    this.token.addEventListener('returnPressed', submitToken);
    this.smsButton.addEventListener('clicked', () => this.onSendSms());
    useBrowser.addEventListener('clicked', () => this.onBrowser());
    stopBrowser.addEventListener('clicked', () => this.onBrowserCancel());
    useQr.addEventListener('clicked', () => this.onQr());
    stopQr.addEventListener('clicked', () => this.onQrCancel());
    useToken.addEventListener('clicked', () => this.show('token'));
    back1.addEventListener('clicked', () => this.show('credentials'));
    back2.addEventListener('clicked', () => this.show('credentials'));
    this.cancel.addEventListener('clicked', () => this.onCancel());

    this.show('credentials');
    this.setCancelable(false);
  }

  show(which: Step, opts: { sms?: boolean } = {}): void {
    for (const [k, w] of Object.entries(this.steps)) w.setVisible(k === which);
    this.smsButton.setVisible(!!opts.sms);
    this.setError();
    this.setInfo();
    if (which === 'mfa') this.code.setText('');
    if (which === 'credentials') this.password.setText('');
  }

  /** The QR code, centred in the card. Its space is kept while there is no code, so nothing jumps. */
  private qrBox(): QWidget {
    this.qr.setFixedSize(QR_PIXELS, QR_PIXELS);
    const box = new QWidget();
    const l = new QBoxLayout(Direction.LeftToRight);
    l.setContentsMargins(0, 4, 0, 4);
    l.addStretch(1);
    l.addWidget(this.qr);
    l.addStretch(1);
    box.setLayout(l);
    return box;
  }

  /** Fills the QR step: without a link while waiting for Discord, then the code, then who scanned it. */
  setQr(link?: string, scannedBy?: string): void {
    if (scannedBy === undefined) {
      if (link) this.qr.setPixmap(qrPixmap(link));
      else this.qr.clear();
    }
    this.qrHint.setText(
      scannedBy !== undefined ? `Scanned by ${scannedBy}. Confirm the login on the phone.`
        : link ? 'In the Discord app on your phone, open Settings, then Scan QR Code, and scan this.'
          : 'Getting a code from Discord…');
  }

  /** Clears everything (after a successful login or when adding another account). */
  reset(): void {
    this.login.setText('');
    this.token.setText('');
    this.show('credentials');
    this.setBusy(false);
  }

  setCancelable(on: boolean): void {
    this.cancel.setVisible(on);
  }

  setBusy(busy: boolean): void {
    for (const b of this.submitButtons) b.setEnabled(!busy);
  }

  setError(msg = ''): void {
    this.error.setText(msg);
    this.error.setVisible(!!msg);
  }

  setInfo(msg = ''): void {
    this.info.setText(msg);
    this.info.setVisible(!!msg);
  }
}
