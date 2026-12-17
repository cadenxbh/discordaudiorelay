/** Client identity shared by REST calls and the gateway, so both describe the same client. */
import { dump, log } from '../../shared';

export const API = 'https://discord.com/api/v9';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const CLIENT_PROPERTIES = {
  os: 'Windows',
  browser: 'Chrome',
  device: '',
  system_locale: 'en-US',
  browser_user_agent: USER_AGENT,
  browser_version: '131.0.0.0',
  os_version: '10',
  referrer: '',
  referring_domain: '',
  release_channel: 'stable',
};

const superProperties = Buffer.from(JSON.stringify(CLIENT_PROPERTIES)).toString('base64');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: any,
  ) {
    super(describeError(status, body));
  }
}

/** JSON request against the Discord REST API. Throws ApiError on a non-2xx response. */
export async function api<T = any>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const id = ++requestId;
  const allHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT,
    'X-Super-Properties': superProperties,
    'X-Discord-Locale': 'en-US',
    ...headers,
  };
  log('rest', `#${id} -> ${method} ${path}` +
    ` headers=${dump(Object.fromEntries(Object.keys(allHeaders).map((k) => [k, k === 'X-Super-Properties' ? '(client properties)' : allHeaders[k]])))}` +
    (body === undefined ? '' : ` body=${dump(body)}`));
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(API + path, {
      method,
      headers: allHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    log('rest', `#${id} <- network error after ${Date.now() - started} ms:`, (e as Error).message, (e as any).cause ?? '');
    throw new Error(`Could not reach Discord: ${(e as Error).message}`);
  }
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    log('rest', `#${id} <- ${res.status} non-JSON body (${text.length} chars): ${text.slice(0, 200)}`);
    if (!res.ok) throw new ApiError(res.status, {});
  }
  const extra = ['retry-after', 'x-ratelimit-remaining', 'cf-ray']
    .map((h) => (res.headers.get(h) ? `${h}=${res.headers.get(h)}` : ''))
    .filter(Boolean)
    .join(' ');
  log('rest', `#${id} <- ${res.status} ${res.statusText} in ${Date.now() - started} ms ${extra} body=${path === '/experiments' ? '(experiments, omitted)' : dump(json)}`);
  if (!res.ok) throw new ApiError(res.status, json);
  return json as T;
}

let requestId = 0;

/** Turns Discord's nested `errors` object into one readable line. */
function describeError(status: number, body: any): string {
  const messages: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node._errors)) for (const e of node._errors) messages.push(e.message);
    for (const [k, v] of Object.entries(node)) if (k !== '_errors') walk(v);
  };
  walk(body?.errors);
  return messages.join(' ') || body?.message || `HTTP ${status}`;
}
