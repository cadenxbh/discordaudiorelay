import { existsSync } from 'node:fs';
import {
  accountToken, activeAccountId, envToken, listAccounts, removeAccount, saveAccount, setActiveAccount, type Account,
} from '../../settings';
import {
  ApiError, BrowserLogin, cleanBrowserLogin, fetchUser, login, QrLogin, sendSmsCode, submitMfaCode, submitSmsCode,
  type LoginResult,
} from '../../discord';
import { log } from '../../shared';
import { errorText, type AppContext } from '../context';
import type { StreamerMode } from '../settings/streamerMode';

const CAPTCHA_MESSAGE =
  'Discord is asking for a captcha, which only its own website can show. Choose "Log in with your browser" ' +
  'to solve it there, or use a token instead.';

/** Signing in (password, token, browser, QR code), switching between saved accounts, and signing out. */
export class Accounts {
  /** The account in use and its token ('' when signed out). */
  private _current?: Account;
  private _token = '';
  private mfaTicket = '';
  private smsMode = false;
  private browserLogin?: BrowserLogin;
  private qrLogin?: QrLogin;

  /** Another account is taking over (its channels are not known yet). */
  onSwitched: () => void = () => {};

  constructor(private readonly ctx: AppContext, private readonly streamer: StreamerMode) {
    const { ui, gateway } = ctx;
    ui.login.onLogin = (name, password) => this.passwordLogin(name, password);
    ui.login.onCode = (code) => this.submitCode(code);
    ui.login.onSendSms = () => this.sendSms();
    ui.login.onToken = (t) => (t ? void this.signInWithToken(t) : ui.login.setError('Paste a token first.'));
    ui.login.onCancel = () => {
      this.cancelLogins();
      if (this._current) ui.showMain();
    };
    ui.login.onBrowser = () => void this.runBrowserLogin();
    ui.login.onBrowserCancel = () => this.browserLogin?.cancel();
    ui.login.onQr = () => void this.runQrLogin();
    ui.login.onQrCancel = () => this.qrLogin?.cancel();
    ui.onAddAccount = () => {
      this.cancelLogins();
      ui.showLogin(!!this._current);
    };
    ui.onSwitchAccount = (id) => void this.switchTo(id);
    ui.onLogOut = () => void this.signOut();
    gateway.on('authFailed', () => void this.signOut(
      `Discord revoked the login token for ${this._current ? streamer.account(this._current.name) : 'this account'}. Check that account's email for a ` +
      'security notice from Discord, then sign in again.',
    ));
    streamer.onChange(() => this.refreshMenu());
    cleanBrowserLogin();
  }

  get current(): Account | undefined {
    return this._current;
  }

  get token(): string {
    return this._token;
  }

  /** Whether a login is likely to be there, without reading it. */
  hasSavedLogin(): boolean {
    const id = activeAccountId();
    return !!process.env.DISCORD_TOKEN || existsSync('.env') || (!!id && listAccounts().some((a) => a.id === id));
  }

  /** Signs in with the token in .env, or the saved login of the last account; else shows the login view. */
  async start(): Promise<void> {
    const { ui } = this.ctx;
    const fromEnv = envToken();
    if (fromEnv) {
      await this.signInWithToken(fromEnv);
      if (!this._current) {
        ui.showLogin(false); // the main view was shown early; the token did not work
        ui.login.setError('The DISCORD_TOKEN in .env could not be used. Sign in or paste a token.');
      }
      return;
    }
    const id = activeAccountId();
    const acc = id ? listAccounts().find((a) => a.id === id) : undefined;
    const t = acc && (await accountToken(acc.id));
    if (acc && t) await this.use(acc, t, true);
    else ui.showLogin(false);
  }

  refreshMenu(): void {
    const list = listAccounts().map((a, i) => ({ id: a.id, name: this.streamer.account(a.name, i) }));
    this.ctx.ui.menu.setAccounts(list, this._current?.id);
  }

  /** Process exit: never leave the login's browser open. */
  dispose(): void {
    this.browserLogin?.kill();
  }

  /** Starts using an account: connects the gateway and shows the main view. */
  private async use(acc: Account, t: string, alreadySaved = false): Promise<void> {
    const { ui, relay, gateway, directory } = this.ctx;
    log('app', `using account ${acc.name} (${acc.id})`);
    this.cancelLogins();
    await relay.stopAndWait(); // the audio thread sends the "left channel" update first
    await gateway.destroy();
    if (alreadySaved) setActiveAccount(acc.id);
    else await saveAccount(acc, t);
    this._token = t;
    this._current = acc;
    directory.setToken(t);
    this.onSwitched();
    ui.stream.setTarget(null);
    ui.browser.account.setAccount(this.streamer.account(acc.name));
    ui.browser.setChannels('Connecting…', []);
    this.refreshMenu();
    ui.showMain();
    gateway.connect(t);
  }

  private async switchTo(id: string): Promise<void> {
    const { ui } = this.ctx;
    const acc = listAccounts().find((a) => a.id === id);
    const t = acc && (await accountToken(id));
    if (!acc || !t) {
      this.refreshMenu();
      ui.showLogin(!!this._current);
      return ui.login.setError('That saved login could not be read. Sign in again.');
    }
    await this.use(acc, t, true);
  }

  private async signOut(message?: string): Promise<void> {
    const { ui, relay, gateway } = this.ctx;
    log('app', `sign out ${this._current?.name ?? ''}${message ? `: ${message}` : ''}`);
    await relay.stopAndWait(); // the audio thread sends the "left channel" update first
    await gateway.destroy();
    if (this._current) removeAccount(this._current.id);
    this._current = undefined;
    this._token = '';
    this.refreshMenu();
    ui.showLogin(false);
    ui.status.setText('Signed out');
    ui.status.setStats('');
    if (message) ui.login.setError(message);
  }

  /** Validates a token, then uses it. */
  private async signInWithToken(t: string): Promise<void> {
    const view = this.ctx.ui.login;
    view.setBusy(true);
    view.setError();
    view.setInfo('Checking account…');
    try {
      const user = await fetchUser(t);
      await this.use({ id: user.id, name: user.global_name || user.username }, t);
    } catch (e) {
      view.setInfo();
      view.setError(e instanceof ApiError && e.status === 401 ? 'That token is not valid.' : errorText(e));
    } finally {
      view.setBusy(false);
    }
  }

  /** Runs one step of the password login, showing its error if it fails. */
  private async step(run: () => Promise<void>): Promise<void> {
    const view = this.ctx.ui.login;
    view.setBusy(true);
    view.setError();
    try {
      await run();
    } catch (e) {
      view.setError(errorText(e));
    } finally {
      view.setBusy(false);
    }
  }

  private passwordLogin(name: string, password: string): void {
    const view = this.ctx.ui.login;
    if (!name || !password) return view.setError('Enter your email (or phone) and password.');
    void this.step(async () => {
      const res = await login(name, password);
      if (res.kind === 'token') return this.signInWithToken(res.token);
      if (res.kind === 'captcha') return view.setError(CAPTCHA_MESSAGE);
      this.mfaTicket = res.ticket;
      this.smsMode = false;
      view.show('mfa', { sms: res.sms });
    });
  }

  private submitCode(code: string): void {
    if (!code.trim()) return;
    void this.step(async () => {
      const submit = this.smsMode ? submitSmsCode : submitMfaCode;
      await this.signInWithToken(await submit(this.mfaTicket, code));
    });
  }

  private sendSms(): void {
    void this.step(async () => {
      const phone = await sendSmsCode(this.mfaTicket);
      this.smsMode = true;
      this.ctx.ui.login.setInfo(`Code sent to ${phone}. Enter it above.`);
    });
  }

  private async runBrowserLogin(): Promise<void> {
    if (this.browserLogin) return;
    const view = this.ctx.ui.login;
    const attempt = this.browserLogin = new BrowserLogin();
    view.show('browser');
    let t: string | undefined;
    let error = '';
    try {
      t = await attempt.run();
    } catch (e) {
      error = errorText(e);
      log('auth', 'browser login failed:', error);
    }
    this.browserLogin = undefined;
    view.show('credentials');
    if (error) view.setError(error);
    else if (t) await this.signInWithToken(t);
  }

  private async runQrLogin(): Promise<void> {
    if (this.qrLogin) return;
    const view = this.ctx.ui.login;
    const attempt = this.qrLogin = new QrLogin();
    attempt.onCode = (link) => view.setQr(link);
    attempt.onScanned = (name) => view.setQr(undefined, this.streamer.account(name));
    view.setQr();
    view.show('qr');
    let result: LoginResult | undefined;
    let error: string | undefined;
    try {
      result = await attempt.run();
    } catch (e) {
      error = errorText(e);
    }
    this.qrLogin = undefined;
    view.show('credentials');
    if (result?.kind === 'captcha') error = CAPTCHA_MESSAGE;
    if (error) view.setError(error);
    else if (result?.kind === 'token') await this.signInWithToken(result.token);
  }

  /** Stops a browser or QR login that is still waiting. */
  private cancelLogins(): void {
    this.browserLogin?.cancel();
    this.qrLogin?.cancel();
  }
}
