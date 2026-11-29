import { pool } from '../db/pool';
import { AppError, unauthorized } from '../lib/errors';
import { issueOtp, verifyOtp } from './otp';
import { verifyTxnPin } from './auth';

/**
 * Authorises a single transaction: PIN always, plus a one-time code bound to the exact payment details when the amount
 * or risk calls for it. First call without a code sends one and answers 428 OTP_REQUIRED; the client then repeats the
 * same request with the code.
 */
export async function authoriseTransaction(p: {
  userId: number;
  pin: string;
  otp?: string;
  context: Record<string, unknown>;
  requireOtp: boolean;
}): Promise<'PIN' | 'PIN+OTP'> {
  await verifyTxnPin(p.userId, p.pin);
  if (!p.requireOtp) return 'PIN';
  if (!p.otp) {
    await issueOtp(pool, p.userId, 'TXN', p.context);
    throw new AppError(428, 'OTP_REQUIRED', 'For your security we sent a verification code to your phone. Enter it to continue.');
  }
  const ok = await verifyOtp(pool, p.userId, 'TXN', p.otp.trim(), p.context);
  if (!ok) throw unauthorized('That code is not correct, has expired, or was issued for a different payment', 'BAD_OTP');
  return 'PIN+OTP';
}
