import { Db, one } from '../db/pool';
import { Currency } from '../lib/money';
import { AppError, notFound } from '../lib/errors';
import { monthStart } from '../lib/dates';
import { getBusinessDate } from './settings';

export interface LimitPolicy {
  tier: string;
  currency: Currency;
  maxBalance: number;
  perTxn: number;
  dailyWithdrawal: number;
  monthlyWithdrawal: number;
  /** Smallest withdrawal, unless it takes everything in the account. Below it the 2% charge the Reserve Bank allows cannot cover the cost of paying it out. */
  minWithdrawal: number;
  dailyTransfer: number;
  monthlyTransfer: number;
  otpThreshold: number;
  approvalThreshold: number;
}

export async function getLimitPolicy(db: Db, tier: string, currency: Currency): Promise<LimitPolicy> {
  const r = await one<any>(db, 'SELECT * FROM limit_policies WHERE tier = $1 AND currency = $2', [tier, currency]);
  if (!r) throw notFound(`No limit policy for ${tier} in ${currency}`);
  return {
    tier: r.tier, currency: r.currency, maxBalance: r.max_balance, perTxn: r.per_txn_limit, dailyWithdrawal: r.daily_withdrawal,
    monthlyWithdrawal: r.monthly_withdrawal, minWithdrawal: r.min_withdrawal, dailyTransfer: r.daily_transfer, monthlyTransfer: r.monthly_transfer,
    otpThreshold: r.otp_threshold, approvalThreshold: r.approval_threshold,
  };
}

export const limitTierFor = (customer: { kyc_tier: string; type: string }) => (customer.type === 'BUSINESS' ? 'BUSINESS' : customer.kyc_tier);

/** Money a customer has sent out (in one currency) on the current business day and month-to-date. */
export async function outflowUsage(db: Db, customerId: number, currency: Currency, kind: 'WITHDRAWAL' | 'TRANSFER') {
  const today = await getBusinessDate(db);
  const from = monthStart(today);
  if (kind === 'WITHDRAWAL') {
    const row = await one<{ d: string; m: string }>(
      db,
      `WITH w AS (
         SELECT amount, business_date FROM withdrawals
          WHERE customer_id = $1 AND currency = $2 AND status IN ('PENDING_APPROVAL','APPROVED','PAID') AND business_date >= $3
         UNION ALL
         SELECT ct.amount, ct.created_at::date FROM card_transactions ct JOIN accounts a ON a.id = ct.account_id
          WHERE a.customer_id = $1 AND ct.currency = $2 AND ct.kind = 'ATM' AND ct.status = 'APPROVED' AND ct.created_at::date >= $3)
       SELECT COALESCE(SUM(amount) FILTER (WHERE business_date = $4), 0) AS d, COALESCE(SUM(amount), 0) AS m FROM w`,
      [customerId, currency, from, today],
    );
    return { today: Number(row!.d), month: Number(row!.m) };
  }
  const row = await one<{ d: string; m: string }>(
    db,
    `SELECT COALESCE(SUM(t.amount) FILTER (WHERE t.business_date = $4), 0) AS d, COALESCE(SUM(t.amount), 0) AS m
       FROM transfers t JOIN accounts a ON a.id = t.from_account_id
      WHERE a.customer_id = $1 AND t.currency = $2 AND t.status = 'POSTED' AND t.business_date >= $3`,
    [customerId, currency, from, today],
  );
  return { today: Number(row!.d), month: Number(row!.m) };
}

/** Throws LIMIT_EXCEEDED (422) naming the limit that was hit. */
export async function assertWithinLimits(
  db: Db,
  p: { customerId: number; tier: string; currency: Currency; kind: 'WITHDRAWAL' | 'TRANSFER'; amount: number },
) {
  const policy = await getLimitPolicy(db, p.tier, p.currency);
  const used = await outflowUsage(db, p.customerId, p.currency, p.kind);
  const daily = p.kind === 'WITHDRAWAL' ? policy.dailyWithdrawal : policy.dailyTransfer;
  const monthly = p.kind === 'WITHDRAWAL' ? policy.monthlyWithdrawal : policy.monthlyTransfer;
  const fail = (limit: string, max: number, left: number) =>
    new AppError(422, 'LIMIT_EXCEEDED', `This would go over your ${limit} limit. Your ${limit} limit is ${max / 100} ${p.currency} and you can still use ${Math.max(0, left) / 100} ${p.currency}.`, { limit, max, remaining: Math.max(0, left) });
  if (p.amount > policy.perTxn) throw fail('per-transaction', policy.perTxn, policy.perTxn);
  if (used.today + p.amount > daily) throw fail('daily', daily, daily - used.today);
  if (used.month + p.amount > monthly) throw fail('monthly', monthly, monthly - used.month);
  return { policy, usedToday: used.today, usedMonth: used.month, dailyLeft: daily - used.today - p.amount, monthlyLeft: monthly - used.month - p.amount };
}

export function assertBalanceCap(policy: LimitPolicy, currentBalance: number, incoming: number, who: 'sender' | 'recipient' | 'account' = 'account') {
  if (currentBalance + incoming > policy.maxBalance) {
    const msg = who === 'recipient'
      ? 'This transfer cannot be completed because it would take the recipient over their account limit.'
      : 'This would take the account over the balance limit for its verification level. Upgrade your KYC level to hold more.';
    throw new AppError(422, 'BALANCE_CAP', msg);
  }
}
