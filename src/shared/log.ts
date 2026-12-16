import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';
import { dataDir, PACKAGED } from './platform';

/**
 * Two log files, in the project root (or the settings folder, for a packaged copy): latest.log (this run, or the one that just closed)
 * and previous.log (the run before). Each start moves latest.log to previous.log.
 * Writes are synchronous so nothing is lost if the app crashes or exits abruptly.
 */
const root = PACKAGED ? dataDir : join(__dirname, '..', '..'); // dist/shared/log.js -> project root
const LATEST = join(root, 'latest.log');
const PREVIOUS = join(root, 'previous.log');

let ready = false;

/** Strips anything that looks like a credential before it reaches the file. */
function redact(text: string): string {
  return text
    .replace(/("(?:token|password|code|ticket|secret_key)"\s*:\s*)("[^"]*"|\[[^\]]*\])/gi, '$1"[redacted]"')
    // Voice encryption key in @discordjs/voice state dumps: a byte object, a Buffer, or an array.
    .replace(/("secretKey"\s*:\s*)(\{"type":"Buffer","data":\[[^\]]*\]\}|\{[^{}]*\}|\[[^\]]*\]|"[^"]*")/g, '$1"[redacted]"')
    .replace(/("(?:sessionId|session_id)"\s*:\s*")([^"]{3})[^"]*(")/g, '$1$2***$3')
    .replace(/[\w-]{24,}\.[\w-]{6}\.[\w-]{27,}/g, '[redacted-token]');
}

/** Fields whose values are secret: replaced entirely (length kept, which helps spot empty/garbled input). */
const SECRET_KEYS = new Set([
  'token', 'password', 'ticket', 'code', 'secret_key', 'authorization', 'captcha_key', 'captcha_rqdata',
  'captcha_rqtoken', 'captcha_session_id', 'x-captcha-key', 'x-captcha-rqtoken', 'encrypted_token', 'mfa_ticket',
]);
/** Fields that identify a person or session: partly masked so they are still recognisable. */
const PARTIAL_KEYS = new Set(['login', 'email', 'phone', 'session_id', 'fingerprint', 'x-fingerprint']);

export function mask(value: string): string {
  if (value.includes('@')) {
    const [user, domain] = value.split('@');
    return `${user.slice(0, 2)}***@${domain.slice(0, 2)}***`;
  }
  return value.length <= 6 ? '***' : `${value.slice(0, 3)}***${value.slice(-2)}`;
}

/** Deep copy of a JSON-ish value with secrets removed, for logging request/response bodies. */
export function redactValue(v: unknown, depth = 0): unknown {
  if (depth > 6) return '[…]';
  if (Array.isArray(v)) return v.length > 20 ? `[${v.length} items]` : v.map((x) => redactValue(x, depth + 1));
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    const key = k.toLowerCase();
    // Discord's numeric error `code` (e.g. 50035) is useful and harmless; 2FA codes are strings.
    if (key === 'code' && typeof val === 'number') out[k] = val;
    else if (SECRET_KEYS.has(key)) out[k] = val == null ? val : `[redacted ${String(val).length} chars]`;
    else if (PARTIAL_KEYS.has(key) && typeof val === 'string') out[k] = mask(val);
    else out[k] = redactValue(val, depth + 1);
  }
  return out;
}

/** Compact JSON of a redacted value, capped so huge payloads don't flood the log. */
export function dump(v: unknown, max = 1500): string {
  const s = JSON.stringify(redactValue(v)) ?? String(v);
  return s.length > max ? `${s.slice(0, max)}… (${s.length} chars)` : s;
}

/** Where lines go instead of the file (a worker thread hands them to the main thread). */
let sink: ((line: string) => void) | undefined;

/** Sends this thread's log lines to `fn` (already redacted and formatted) instead of the file. */
export function setLogSink(fn: (line: string) => void): void {
  sink = fn;
}

/** This run's log file so far. */
export function recentLog(): string {
  try {
    return readFileSync(LATEST, 'utf8');
  } catch {
    return '';
  }
}

export function log(scope: string, ...parts: unknown[]): void {
  if (!ready && !sink) return;
  const line = `${new Date().toISOString()} [${scope}] ${redact(format(...parts))}\n`;
  if (sink) return sink(line);
  writeLogLine(line);
}

/** Appends a finished line (from this thread or a worker's sink) to the log file. */
export function writeLogLine(line: string): void {
  if (!ready) return;
  try {
    appendFileSync(LATEST, line);
  } catch {
    // logging must never break the app
  }
}

export function initLog(): void {
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    if (existsSync(LATEST)) renameSync(LATEST, PREVIOUS);
    writeFileSync(LATEST, '');
    ready = true;
  } catch {
    return;
  }
  log('app', `start pid=${process.pid} node=${process.version} platform=${process.platform}`);
  process.on('uncaughtException', (e) => log('crash', 'uncaught exception:', e));
  process.on('unhandledRejection', (e) => log('crash', 'unhandled rejection:', e));
  process.on('exit', (code) => log('app', `exit code=${code}`));
  const original = { warn: console.warn, error: console.error };
  console.warn = (...a: unknown[]) => (log('console', ...a), original.warn(...a));
  console.error = (...a: unknown[]) => (log('console', ...a), original.error(...a));
}
