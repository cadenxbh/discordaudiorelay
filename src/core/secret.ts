import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log';
import { IS_MAC, IS_WIN, run, userDataRoot } from './platform';

/**
 * Encrypts / decrypts small secrets for the current user, with the system's own tools (no native
 * module). Secrets and keys only ever travel over stdin / stdout, never on a command line.
 *
 * - Windows: DPAPI, through PowerShell's SecureString.
 * - macOS and Linux: AES-256-GCM with a random key kept in the login keychain, or in the desktop's
 *   keyring (GNOME Keyring, KWallet) through libsecret's secret-tool. A Linux system with neither
 *   keeps the key in a file only this user can read: no better than that file's permissions.
 */
export async function protect(plain: string): Promise<string> {
  if (IS_WIN) {
    return powershell(
      '$t = [Console]::In.ReadToEnd(); ConvertFrom-SecureString (ConvertTo-SecureString $t -AsPlainText -Force)',
      plain,
    );
  }
  const { store, key } = await keyForWriting();
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [store, iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

export async function unprotect(blob: string): Promise<string> {
  if (IS_WIN) {
    return powershell(
      '$s = ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()); ' +
        '[Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))',
      blob,
    );
  }
  const [store, iv, tag, data] = blob.split(':');
  if (!data) throw new Error('not a secret made on this system');
  const key = store === 'file' ? fileKey() : await keyringRead();
  if (!key) throw new Error('its key is missing');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

async function powershell(script: string, input: string): Promise<string> {
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input, timeoutMs: 30000 });
  if (r.code !== 0) throw new Error(r.err.trim().split('\n')[0] || `powershell exited (${r.code})`);
  return r.out.trim();
}

// ---------- the key, on macOS and Linux ----------

const SERVICE = 'DiscordAudioRelay';
const ACCOUNT = 'token-key';
/** Unlocking a keychain or keyring may wait for the user to type a password. */
const ASK_MS = 120_000;

/** The stored key; undefined if there is none yet. Throws if the keyring can't be used (locked, absent). */
async function keyringRead(): Promise<Buffer | undefined> {
  const r = IS_MAC
    ? await run('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'], { timeoutMs: ASK_MS })
    : await run('secret-tool', ['lookup', 'service', SERVICE, 'account', ACCOUNT], { timeoutMs: ASK_MS });
  if (r.code === 0) {
    const key = Buffer.from(r.out.trim(), 'base64');
    if (key.length === 32) return key;
  }
  // "No such item": 44 from macOS, 1 without a word from secret-tool.
  if (IS_MAC ? r.code === 44 : r.code === 1 && !r.err.trim()) return undefined;
  throw new Error(r.code === -1 ? 'no keyring tool' : r.err.trim().split('\n')[0] || `keyring exited (${r.code})`);
}

async function keyringWrite(key: Buffer): Promise<void> {
  const value = key.toString('base64');
  // `security -i` reads its commands from stdin, which keeps the key off the command line.
  if (IS_MAC) await run('security', ['-i'], { input: `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w "${value}"\n`, timeoutMs: ASK_MS });
  else await run('secret-tool', ['store', '--label=Discord Audio Relay', 'service', SERVICE, 'account', ACCOUNT], { input: value, timeoutMs: ASK_MS });
  if (!(await keyringRead())?.equals(key)) throw new Error('the keyring did not keep the key');
}

const keyFile = join(userDataRoot, 'DiscordAudioRelay', 'token.key');

function fileKey(): Buffer | undefined {
  try {
    const key = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'base64');
    return key.length === 32 ? key : undefined;
  } catch {
    return undefined;
  }
}

/** The key to encrypt with, made on first use. Which store it is in is noted in each secret. */
async function keyForWriting(): Promise<{ store: 'keyring' | 'file'; key: Buffer }> {
  try {
    let key = await keyringRead();
    if (!key) {
      key = randomBytes(32);
      await keyringWrite(key);
    }
    return { store: 'keyring', key };
  } catch (e) {
    if (IS_MAC) throw new Error(`the login keychain could not be used (${(e as Error).message})`);
    log('app', `no usable keyring (${(e as Error).message}): the token's key goes in a file only this user can read`);
  }
  let key = fileKey();
  if (!key) {
    key = randomBytes(32);
    mkdirSync(join(userDataRoot, 'DiscordAudioRelay'), { recursive: true, mode: 0o700 });
    writeFileSync(keyFile, key.toString('base64'), { mode: 0o600 });
  }
  return { store: 'file', key };
}
