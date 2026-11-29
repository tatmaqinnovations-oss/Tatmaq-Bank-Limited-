import crypto from 'node:crypto';
import { config } from '../config';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function scrypt(secret: string | Buffer, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** Hash format: scrypt$N$r$p$salt$hash (base64). Passwords and PINs are never stored or logged in plain text. */
async function hashSecret(secret: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(secret, salt, SCRYPT.keylen);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const [alg, , , , saltB64, hashB64] = stored.split('$');
  if (alg !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(secret, Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

export const hashPassword = (password: string) => hashSecret(password);
export const verifyPassword = (password: string, stored: string) => verifySecret(password, stored);

// A PIN has very little entropy, so it is peppered with a server-side secret before hashing and
// protected by lockouts in the service layer. The pepper never leaves the server.
const pinInput = (pin: string) => crypto.createHmac('sha256', config.secrets.pinPepper).update(pin).digest('hex');
export const hashPin = (pin: string) => hashSecret(pinInput(pin));
export const verifyPin = (pin: string, stored: string) => verifySecret(pinInput(pin), stored);

export const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const randomDigits = (n: number) => Array.from({ length: n }, () => crypto.randomInt(0, 10)).join('');
export const hashSessionToken = (token: string) =>
  crypto.createHmac('sha256', config.secrets.sessionPepper).update(token).digest('hex');
export const hashOtp = (userId: number, purpose: string, code: string) =>
  crypto.createHmac('sha256', config.secrets.sessionPepper).update(`${userId}:${purpose}:${code}`).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/** AES-256-GCM for documents at rest. Returns the ciphertext plus the IV and auth tag to store with the metadata. */
export function encryptBuffer(plain: Buffer): { data: Buffer; iv: string; tag: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.secrets.docKey, iv);
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { data, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

export function decryptBuffer(data: Buffer, iv: string, tag: string): Buffer {
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.secrets.docKey, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(data), decipher.final()]);
}
