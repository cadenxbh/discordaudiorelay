import { api, ApiError } from '../client/client';
import { log, mask } from '../../shared';

export type LoginResult =
  | { kind: 'token'; token: string }
  | { kind: 'mfa'; ticket: string; totp: boolean; sms: boolean; backup: boolean }
  | { kind: 'captcha' };

export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
}

let fingerprint: string | undefined;

async function getFingerprint(): Promise<Record<string, string>> {
  if (!fingerprint) {
    try {
      fingerprint = (await api<{ fingerprint: string }>('GET', '/experiments')).fingerprint;
      log('auth', 'fingerprint obtained');
    } catch (e) {
      log('auth', 'fingerprint request failed, continuing without it:', (e as Error).message);
      return {};
    }
  }
  return { 'X-Fingerprint': fingerprint };
}

/** Step 1: email (or phone) + password. */
export async function login(loginName: string, password: string): Promise<LoginResult> {
  log('auth', `step 1: password login for ${mask(loginName)} (password ${password.length} chars)`);
  try {
    const res = await api(
      'POST',
      '/auth/login',
      { login: loginName, password, undelete: false, login_source: null, gift_code_sku_id: null },
      await getFingerprint(),
    );
    if (res.token) {
      log('auth', 'password login: success');
      return { kind: 'token', token: res.token };
    }
    if (res.mfa && res.ticket) {
      log('auth', `password login: 2FA required (totp=${!!res.totp} sms=${!!res.sms})`);
      return { kind: 'mfa', ticket: res.ticket, totp: !!res.totp, sms: !!res.sms, backup: res.backup !== false };
    }
    log('auth', `password login: unexpected response keys: ${Object.keys(res).join(',')}`);
    throw new Error('Unexpected login response from Discord.');
  } catch (e) {
    if (e instanceof ApiError && e.body?.captcha_key) {
      log('auth', `password login: captcha required (${e.body.captcha_service ?? 'unknown'})`);
      return { kind: 'captcha' };
    }
    if (e instanceof ApiError) log('auth', `password login failed: HTTP ${e.status} code=${e.body?.code ?? '-'}: ${e.message}`);
    else log('auth', 'password login failed:', (e as Error).message);
    throw e;
  }
}

/** Last step of a QR login: the encrypted token for a confirmed code, or undefined if Discord wants a captcha. */
export async function redeemQrTicket(ticket: string): Promise<string | undefined> {
  try {
    const res = await api('POST', '/users/@me/remote-auth/login', { ticket }, await getFingerprint());
    if (!res.encrypted_token) throw new Error('Discord accepted the QR login but returned no token.');
    return res.encrypted_token;
  } catch (e) {
    if (e instanceof ApiError && e.body?.captcha_key) {
      log('auth', `QR login: captcha required (${e.body.captcha_service ?? 'unknown'})`);
      return undefined;
    }
    log('auth', 'QR login failed:', (e as Error).message);
    throw e;
  }
}

/** Step 2 (accounts with 2FA): authenticator code or backup code. */
export async function submitMfaCode(ticket: string, code: string): Promise<string> {
  code = code.replace(/[\s-]/g, '');
  const body = { code, ticket, login_source: null, gift_code_sku_id: null };
  if (/^\d{6}$/.test(code)) {
    log('auth', 'step 2: authenticator code (6 digits)');
    return logged('totp', api('POST', '/auth/mfa/totp', body));
  }
  log('auth', `step 2: backup code (${code.length} chars)`);
  // Backup codes are 8 characters. Newer API has its own route; older accepts them on /totp.
  try {
    return await logged('backup', api('POST', '/auth/mfa/backup', body));
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      log('auth', 'backup route not found, retrying backup code on the totp route');
      return logged('totp (backup code)', api('POST', '/auth/mfa/totp', body));
    }
    throw e;
  }
}

/** Step 2 (SMS 2FA): ask Discord to text a code. Returns the masked phone number. */
export async function sendSmsCode(ticket: string): Promise<string> {
  log('auth', 'step 2: requesting SMS code');
  const phone = (await api('POST', '/auth/mfa/sms/send', { ticket })).phone;
  log('auth', `SMS code sent to ${phone ?? '(unknown number)'}`);
  return phone;
}

export async function submitSmsCode(ticket: string, code: string): Promise<string> {
  log('auth', `step 2: SMS code (${code.trim().length} chars)`);
  return logged('sms', api('POST', '/auth/mfa/sms', { code: code.trim(), ticket, login_source: null, gift_code_sku_id: null }));
}

/** Logs the outcome of a 2FA request and returns its token. */
async function logged(method: string, req: Promise<any>): Promise<string> {
  try {
    const res = await req;
    if (!res.token) throw new Error('Discord accepted the code but returned no token.');
    log('auth', `2FA (${method}) accepted`);
    return res.token;
  } catch (e) {
    log('auth', `2FA (${method}) failed:`, (e as Error).message);
    throw e;
  }
}

/** Checks a token and returns the account it belongs to. */
export async function fetchUser(token: string): Promise<DiscordUser> {
  log('auth', 'step 3: checking token with /users/@me');
  try {
    const user = await api<DiscordUser>('GET', '/users/@me', undefined, { Authorization: token });
    log('auth', `token belongs to ${user.username} (${user.id})`);
    return user;
  } catch (e) {
    log('auth', 'token check failed:', (e as Error).message);
    throw e;
  }
}
