import { Db, one, query } from '../db/pool';
import { hashOtp, randomDigits, safeEqual, sha256 } from '../lib/crypto';
import { AppError, badRequest } from '../lib/errors';
import { adapters } from '../adapters';
import { getSetting, isSimulation } from './settings';

export type OtpPurpose = 'LOGIN' | 'TXN' | 'PIN_RESET' | 'PASSWORD_RESET' | 'ENROL';

const MAX_ATTEMPTS = 5;

const contextHash = (context: unknown) => (context === undefined ? null : sha256(JSON.stringify(context)));

/**
 * One-time codes are 6 digits, expire quickly, are single use, are stored only as a keyed hash and may be bound to
 * the exact transaction being authorised (amount, recipient) so a code for one payment cannot approve another.
 */
export async function issueOtp(db: Db, userId: number, purpose: OtpPurpose, context?: unknown): Promise<{ channel: 'SMS' | 'EMAIL'; sentTo: string }> {
  const user = await one<{ phone: string | null; email: string | null }>(db, 'SELECT phone, email FROM users WHERE id = $1', [userId]);
  if (!user) throw badRequest('Unknown user');
  // The text message is preferred; email is used when there is no phone, or no SMS provider is configured.
  const channels = await adapters.messaging.channels(db);
  const channel = user.phone && channels.SMS ? 'SMS' : user.email && channels.EMAIL ? 'EMAIL' : null;
  if (!channel) throw new AppError(503, 'NO_OTP_CHANNEL', 'We cannot send verification codes right now. Please contact Tatmaq support.');
  await query(db, 'UPDATE otp_codes SET consumed_at = now() WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL', [userId, purpose]);
  const code = randomDigits(6);
  const ttl = await getSetting(db, 'security.otp_ttl_minutes');
  await query(
    db,
    `INSERT INTO otp_codes (user_id, purpose, code_hash, context_hash, expires_at) VALUES ($1,$2,$3,$4, now() + ($5 || ' minutes')::interval)`,
    [userId, purpose, hashOtp(userId, purpose, code), contextHash(context), String(ttl)],
  );
  const sim = (await isSimulation(db)) ? ' (SIMULATION - no real SMS was sent)' : '';
  const body = `Your Tatmaq verification code is ${code}. It expires in ${ttl} minutes. Never share it with anyone.${sim}`;
  const to = channel === 'SMS' ? user.phone! : user.email!;
  await adapters.messaging.send(db, { userId, channel, to, subject: channel === 'EMAIL' ? 'Your Tatmaq verification code' : undefined, body, kind: 'OTP' });
  return { channel, sentTo: maskAddress(channel, to) };
}

/** "SMS to +263***789" or "email to ta***@example.com": enough for the person to recognise it, not enough to learn it. */
export const maskAddress = (channel: 'SMS' | 'EMAIL', to: string) =>
  channel === 'SMS' ? `${to.slice(0, 4)}***${to.slice(-3)}` : `${to.slice(0, 2)}***${to.slice(to.indexOf('@'))}`;

/** Consumes the code on success. Wrong codes count against a small attempt budget. */
export async function verifyOtp(db: Db, userId: number, purpose: OtpPurpose, code: string, context?: unknown): Promise<boolean> {
  const row = await one<{ id: number; code_hash: string; context_hash: string | null; attempts: number }>(
    db,
    `SELECT id, code_hash, context_hash, attempts FROM otp_codes
      WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL AND expires_at > now() ORDER BY id DESC LIMIT 1`,
    [userId, purpose],
  );
  if (!row) return false;
  if (row.attempts >= MAX_ATTEMPTS) return false;
  const codeOk = safeEqual(row.code_hash, hashOtp(userId, purpose, code));
  const ctx = contextHash(context);
  const contextOk = row.context_hash === null || row.context_hash === ctx;
  if (!codeOk || !contextOk) {
    await query(db, 'UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
    return false;
  }
  await query(db, 'UPDATE otp_codes SET consumed_at = now() WHERE id = $1', [row.id]);
  return true;
}
