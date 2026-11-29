// What an authenticator app does, so the browser checks can sign in as staff on a real (non-demo) installation.
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of text.replace(/[\s=-]/g, '').toUpperCase()) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

const step = (ms = Date.now()) => Math.floor(ms / 1000 / 30);

function code(secret, at) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(at));
  const h = crypto.createHmac('sha1', secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, '0');
}

/** One person's authenticator. Each code works once, so next() waits for a fresh time step rather than reusing one. */
export class Authenticator {
  constructor(base32Secret) {
    this.secret = base32Decode(base32Secret);
    this.last = 0;
  }

  async next() {
    while (step() <= this.last) await new Promise((r) => setTimeout(r, 1000));
    this.last = step();
    return code(this.secret, this.last);
  }
}
