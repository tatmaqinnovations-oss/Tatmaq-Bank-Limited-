import { Db, Tx, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { conflict } from '../lib/errors';
import { credit, debit, postEntry } from './ledger';
import { sys } from './chart';

/**
 * Customer money must never become the institution's operating money by accident. Customer deposits are backed by the
 * safeguarded account (1010); the institution's own funds sit in 1020. These helpers keep the two apart.
 *
 * Only money customers are owed needs backing. An account that is overdrawn under an authorised facility owes the institution, so its
 * negative balance never reduces what must be held: whatever an overdraft draws out of 1010 is topped up from own cash.
 */
export async function safeguardingPosition(db: Db, currency: Currency) {
  const liab = await one<{ n: string }>(
    db,
    `SELECT COALESCE(SUM(GREATEST(-lb.net_debit, 0)), 0) AS n FROM ledger_balances lb JOIN ledger_accounts la ON la.id = lb.ledger_account_id
      WHERE la.kind = 'CUSTOMER' AND la.currency = $1`,
    [currency],
  );
  const cash = await one<{ net_debit: number }>(db, 'SELECT net_debit FROM ledger_balances WHERE ledger_account_id = $1', [await sys(db, '1010', currency)]);
  const own = await one<{ net_debit: number }>(db, 'SELECT net_debit FROM ledger_balances WHERE ledger_account_id = $1', [await sys(db, '1020', currency)]);
  const customerLiabilities = Number(liab!.n);
  const safeguardedCash = cash!.net_debit;
  return {
    currency,
    customerLiabilities,
    safeguardedCash,
    ownCash: own!.net_debit,
    // Positive: the institution's own money is sitting in the customer account. Negative: customer deposits are under-backed.
    surplus: safeguardedCash - customerLiabilities,
    coverageRatio: customerLiabilities === 0 ? null : safeguardedCash / customerLiabilities,
  };
}

/** Called before any payout: if the safeguarded account is short (for example after interest was credited), top it up from own funds first. */
export async function ensureSettlementFunds(tx: Tx, currency: Currency, needed: number, userId?: number): Promise<void> {
  const cash = await sys(tx, '1010', currency);
  const own = await sys(tx, '1020', currency);
  const rows = await query<{ ledger_account_id: number; net_debit: number }>(
    tx,
    'SELECT ledger_account_id, net_debit FROM ledger_balances WHERE ledger_account_id = ANY($1::bigint[]) ORDER BY ledger_account_id FOR UPDATE',
    [[cash, own]],
  );
  const cashBal = rows.find((r) => r.ledger_account_id === cash)!.net_debit;
  if (cashBal >= needed) return;
  const shortfall = needed - cashBal;
  const ownBal = rows.find((r) => r.ledger_account_id === own)!.net_debit;
  if (ownBal < shortfall) {
    throw conflict('We cannot complete this payout right now because settlement liquidity is too low. The team has been alerted.', 'INSUFFICIENT_LIQUIDITY');
  }
  await postEntry(tx, {
    entryType: 'SAFEGUARD_TOPUP',
    description: 'Top-up of safeguarded customer funds from institutional cash',
    currency,
    refPrefix: 'SGT',
    createdBy: userId ?? null,
    lines: [debit(cash, shortfall), credit(own, shortfall)],
    metadata: { reason: 'settlement shortfall before payout' },
  });
}

/** End-of-day: release surplus own money from the safeguarded account, or top it up when customer deposits are under-backed. */
export async function runSafeguardingSweep(tx: Tx, currency: Currency): Promise<{ moved: number; direction: 'RELEASE' | 'TOPUP' | 'NONE'; shortfallRemaining: number }> {
  const pos = await safeguardingPosition(tx, currency);
  const cash = await sys(tx, '1010', currency);
  const own = await sys(tx, '1020', currency);
  if (pos.surplus > 0) {
    await postEntry(tx, {
      entryType: 'SAFEGUARD_RELEASE', description: 'Release of institutional money from the safeguarded customer account', currency, refPrefix: 'SGR',
      lines: [debit(own, pos.surplus), credit(cash, pos.surplus)], metadata: { surplus: pos.surplus },
    });
    return { moved: pos.surplus, direction: 'RELEASE', shortfallRemaining: 0 };
  }
  if (pos.surplus < 0) {
    const need = -pos.surplus;
    const give = Math.min(need, Math.max(0, pos.ownCash));
    if (give > 0) {
      await postEntry(tx, {
        entryType: 'SAFEGUARD_TOPUP', description: 'End-of-day top-up of safeguarded customer funds from institutional cash', currency, refPrefix: 'SGT',
        lines: [debit(cash, give), credit(own, give)], metadata: { shortfall: need },
      });
    }
    return { moved: give, direction: 'TOPUP', shortfallRemaining: need - give };
  }
  return { moved: 0, direction: 'NONE', shortfallRemaining: 0 };
}
