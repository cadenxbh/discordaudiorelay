import { constants, generateKeyPair, privateDecrypt, type KeyObject } from 'node:crypto';
import { promisify } from 'node:util';
import { log } from '../../shared';
import { redeemQrTicket, type LoginResult } from './auth';

/**
 * Discord's QR code login: the app shows a code, the user scans it with the Discord phone app and
 * confirms there, and Discord hands over a login encrypted to a key only this attempt has.
 */
const URL = 'wss://remote-auth-gateway.discord.gg/?v=2';
/** Codes last a few minutes. They renew by themselves this often, then the login stops. */
const MAX_CODES = 4;

type Outcome = LoginResult | 'expired' | undefined;

export class QrLogin {
  /** A new code to show, as the link it stands for. Replaces any earlier one. */
  onCode: (link: string) => void = () => {};
  /** The code was scanned; the user still has to confirm on the phone. */
  onScanned: (username: string) => void = () => {};

  private cancelled = false;
  private stop?: () => void;

  /** Resolves once confirmed on the phone, or to undefined after cancel(). */
  async run(): Promise<LoginResult | undefined> {
    for (let n = 1; n <= MAX_CODES; n++) {
      log('auth', `QR login: requesting code ${n} of ${MAX_CODES}`);
      const keys = await promisify(generateKeyPair)('rsa', { modulusLength: 2048 });
      if (this.cancelled) return undefined;
      const outcome = await this.attempt(keys.publicKey, keys.privateKey);
      if (this.cancelled) return undefined;
      if (outcome !== 'expired') return outcome;
      log('auth', 'QR login: code expired');
    }
    throw new Error('The QR code expired. Choose "Log in with a QR code" for a new one.');
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    log('auth', 'QR login: cancelled');
    this.stop?.();
  }

  /** One connection, good for one code. */
  private attempt(publicKey: KeyObject, privateKey: KeyObject): Promise<Outcome> {
    const decrypt = (data: string) =>
      privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(data, 'base64'));

    return new Promise<Outcome>((resolve, reject) => {
      let heartbeat: NodeJS.Timeout | undefined;
      let acked = true;
      let shown = false;
      let settled = false;
      // Discord refuses connections without this origin. Node takes headers here; the DOM types don't know that.
      const ws = new WebSocket(URL, { headers: { Origin: 'https://discord.com' } } as any);

      const finish = (done: () => void) => {
        if (settled) return;
        settled = true;
        clearInterval(heartbeat);
        ws.close();
        done();
      };
      const fail = (message: string) => finish(() => reject(new Error(message)));
      const lost = () =>
        shown ? finish(() => resolve('expired')) : fail('Could not get a QR code from Discord. Check your connection and try again.');
      const send = (packet: object) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(packet));
      };
      this.stop = () => {
        finish(() => {});
        resolve(undefined); // also when the phone has already confirmed
      };

      const handle = (m: any) => {
        switch (m.op) {
          case 'hello':
            heartbeat = setInterval(() => {
              if (!acked) return lost();
              acked = false;
              send({ op: 'heartbeat' });
            }, m.heartbeat_interval);
            send({ op: 'init', encoded_public_key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') });
            break;
          case 'heartbeat_ack':
            acked = true;
            break;
          case 'nonce_proof':
            send({ op: 'nonce_proof', nonce: decrypt(m.encrypted_nonce).toString('base64url') });
            break;
          case 'pending_remote_init':
            shown = true;
            log('auth', 'QR login: code ready');
            this.onCode(`https://discord.com/ra/${m.fingerprint}`);
            break;
          case 'pending_ticket': {
            // id:discriminator:avatar:username
            const username = decrypt(m.encrypted_user_payload).toString('utf8').split(':').slice(3).join(':');
            log('auth', 'QR login: scanned, waiting for the phone to confirm');
            this.onScanned(username);
            break;
          }
          case 'pending_login':
            log('auth', 'QR login: confirmed on the phone');
            finish(() =>
              redeemQrTicket(m.ticket).then(
                (encrypted) => resolve(encrypted ? { kind: 'token', token: decrypt(encrypted).toString('utf8') } : { kind: 'captcha' }),
              ).catch(reject),
            );
            break;
          case 'cancel':
            log('auth', 'QR login: declined on the phone');
            fail('The login was declined on the phone.');
            break;
        }
      };
      ws.onmessage = (e) => {
        if (settled) return;
        try {
          handle(JSON.parse(String(e.data)));
        } catch (err) {
          log('auth', 'QR login: unreadable message:', (err as Error).message);
          fail('Discord sent something unexpected during the QR login. Try again.');
        }
      };
      ws.onclose = (e) => {
        if (!settled) log('auth', `QR login: connection closed (${e.code})`);
        lost();
      };
    });
  }
}
