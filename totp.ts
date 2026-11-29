import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { config } from '../config';
import { one, pool, query, withTx } from '../db/pool';
import { safeEqual } from '../lib/crypto';
import { badRequest, unauthorized } from '../lib/errors';

/**
 * Authenticator-app sign-in (RFC 6238: HMAC-SHA1, 6 digits, 30 second steps) for staff. It needs no SMS provider and no partner, and it
 * works offline on the person's phone. Secrets are stored encrypted, a code can be used only once, and ten single-use recovery codes are
 * issued at enrolment for a lost phone.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const ISSUER = 'Tatmaq';
const RECOVERY_CODES = 10;
// No 0/o/1/l/i: recovery codes are read aloud and written on paper.
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('Not a base32 string');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', secret).update(msg).digest();
  const offset = h[h.length - 1] & 0x0f;
  const bin = ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const timeStep = (atMs = Date.now()) => Math.floor(atMs / 1000 / STEP_SECONDS);
export const totpCode = (secret: Buffer, atMs = Date.now()) => hotp(secret, timeStep(atMs));

/** The time step a code belongs to (allowing one step either side for clock drift), or null when it matches none. */
export function matchTotp(secret: Buffer, code: string, atMs = Date.now(), window = 1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = timeStep(atMs);
  let hit: number | null = null;
  for (let w = -window; w <= window; w++) if (safeEqual(hotp(secret, now + w), code)) hit = now + w;
  return hit;
}

// ----------------------------------------------------------------------------- secrets at rest

const sealKey = () => Buffer.from(crypto.hkdfSync('sha256', config.secrets.docKey, Buffer.alloc(0), 'tatmaq-totp-secret-v1', 32));

function seal(secret: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sealKey(), iv);
  const data = Buffer.concat([cipher.update(secret), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

function unseal(stored: string): Buffer {
  const [iv, tag, data] = stored.split('.').map((p) => Buffer.from(p, 'base64url'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', sealKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

const recoveryHash = (userId: number, code: string) =>
  crypto.createHmac('sha256', config.secrets.sessionPepper).update(`recovery:${userId}:${code.toLowerCase().replace(/[\s-]/g, '')}`).digest('hex');

// ----------------------------------------------------------------------------- enrolment

export interface Enrolment {
  /** For typing into an authenticator app by hand. */
  secret: string;
  otpauthUrl: string;
  qrDataUrl: string;
}

/** Starts (or repeats) enrolment. The secret stays pending, and the old one keeps working, until a code from the new one is confirmed. */
export async function beginEnrolment(userId: number): Promise<Enrolment> {
  const user = await one<{ username: string }>(pool, 'SELECT username FROM users WHERE id = $1', [userId]);
  if (!user) throw badRequest('Unknown user');
  const row = await one<{ pending_secret_enc: string | null }>(pool, 'SELECT pending_secret_enc FROM staff_totp WHERE user_id = $1', [userId]);
  let secret: Buffer;
  if (row?.pending_secret_enc) {
    secret = unseal(row.pending_secret_enc);
  } else {
    secret = crypto.randomBytes(20);
    await query(
      pool,
      `INSERT INTO staff_totp (user_id, pending_secret_enc) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET pending_secret_enc = EXCLUDED.pending_secret_enc`,
      [userId, seal(secret)],
    );
  }
  const base32 = base32Encode(secret);
  const otpauthUrl = `otpauth://totp/${encodeURIComponent(`${ISSUER}:${user.username}`)}?secret=${base32}&issuer=${ISSUER}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
  return { secret: base32, otpauthUrl, qrDataUrl: await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 224, errorCorrectionLevel: 'M' }) };
}

/** Makes the pending secret the live one once the person proves their app shows the right codes. Returns recovery codes on first enrolment. */
export async function confirmEnrolment(userId: number, code: string): Promise<{ recoveryCodes: string[] | null }> {
  const row = await one<{ pending_secret_enc: string | null; confirmed_at: string | null }>(pool, 'SELECT pending_secret_enc, confirmed_at FROM staff_totp WHERE user_id = $1', [userId]);
  if (!row?.pending_secret_enc) throw badRequest('Start the set-up first, then enter a code from your authenticator app.', 'NO_ENROLMENT');
  const step = matchTotp(unseal(row.pending_secret_enc), code.trim());
  if (step === null) throw unauthorized('That code is not correct. Check that the time on your phone is automatic, then try the next code.', 'BAD_OTP');
  await query(pool, `UPDATE staff_totp SET secret_enc = pending_secret_enc, pending_secret_enc = NULL, confirmed_at = now(), last_step = $2 WHERE user_id = $1`, [userId, step]);
  return { recoveryCodes: row.confirmed_at ? null : await issueRecoveryCodes(userId) };
}

/** Replaces any unused recovery codes with a fresh set. The codes are shown once and kept only as keyed hashes. */
export async function issueRecoveryCodes(userId: number): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const raw = Array.from({ length: 12 }, () => RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)]).join('');
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
  });
  await withTx(async (tx) => {
    await query(tx, 'DELETE FROM staff_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [userId]);
    for (const c of codes) await query(tx, 'INSERT INTO staff_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [userId, recoveryHash(userId, c)]);
  });
  return codes;
}

// ----------------------------------------------------------------------------- checking codes

export async function hasTotp(userId: number): Promise<boolean> {
  return !!(await one(pool, 'SELECT 1 FROM staff_totp WHERE user_id = $1 AND confirmed_at IS NOT NULL', [userId]));
}

/** A current authenticator code. Each time step can be used once, so a code seen over someone's shoulder is useless a moment later. */
export async function verifyTotpCode(userId: number, code: string): Promise<boolean> {
  const row = await one<{ secret_enc: string; last_step: number }>(pool, 'SELECT secret_enc, last_step FROM staff_totp WHERE user_id = $1 AND confirmed_at IS NOT NULL', [userId]);
  if (!row) return false;
  const step = matchTotp(unseal(row.secret_enc), code.trim());
  if (step === null || step <= row.last_step) return false;
  return !!(await one(pool, 'UPDATE staff_totp SET last_step = $2 WHERE user_id = $1 AND last_step < $2 RETURNING 1', [userId, step]));
}

/** An authenticator code or, when the phone is lost, one of the recovery codes (each works once). */
export async function verifyStaffCode(userId: number, input: string): Promise<'TOTP' | 'RECOVERY' | null> {
  const code = input.trim();
  if (/^\d{6}$/.test(code)) return (await verifyTotpCode(userId, code)) ? 'TOTP' : null;
  if (!/^[a-z0-9]{4}-?[a-z0-9]{4}-?[a-z0-9]{4}$/i.test(code)) return null;
  return (await one(pool, 'UPDATE staff_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id', [userId, recoveryHash(userId, code)])) ? 'RECOVERY' : null;
}

export async function totpStatus(userId: number) {
  const row = await one<{ confirmed_at: string | null }>(pool, 'SELECT confirmed_at FROM staff_totp WHERE user_id = $1', [userId]);
  const left = await one<{ n: number }>(pool, 'SELECT count(*) AS n FROM staff_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [userId]);
  return { enrolled: !!row?.confirmed_at, enrolledAt: row?.confirmed_at ?? null, recoveryCodesLeft: left?.n ?? 0 };
}

/** Removes the authenticator and its recovery codes. The person must enrol again at their next sign-in. */
export async function resetTotp(userId: number): Promise<void> {
  await withTx(async (tx) => {
    await query(tx, 'DELETE FROM staff_recovery_codes WHERE user_id = $1', [userId]);
    await query(tx, 'DELETE FROM staff_totp WHERE user_id = $1', [userId]);
  });
}
