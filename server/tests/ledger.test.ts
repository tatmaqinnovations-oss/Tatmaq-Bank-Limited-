import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, withTx, one, query } from '../src/db/pool';
import { resetDatabase } from '../src/db/migrate';
import { ensureChart, sys } from '../src/services/chart';
import { credit, debit, postEntry, reverseEntry, accountSnapshot, lockAccounts } from '../src/services/ledger';

// Minimal raw fixtures: a customer account needs a user, customer, account and a liability ledger account.
async function makeCustomerAccount(n: number, overdraft = 0) {
  const u = await one<{ id: number }>(pool, `INSERT INTO users (kind, username, password_hash, phone) VALUES ('CUSTOMER', $1, 'x', $2) RETURNING id`, [`user${n}`, `+26377000${n}`]);
  const c = await one<{ id: number }>(
    pool,
    `INSERT INTO customers (user_id, full_name, phone, address, next_of_kin, status) VALUES ($1, $2, $3, 'Harare', '{}', 'ACTIVE') RETURNING id`,
    [u!.id, `Customer ${n}`, `+26377000${n}`],
  );
  const a = await one<{ id: number }>(
    pool,
    `INSERT INTO accounts (customer_id, account_number, category, currency, status, overdraft_limit) VALUES ($1, $2, 'CURRENT', 'USD', 'ACTIVE', $3) RETURNING id`,
    [c!.id, `300000000${n}`, overdraft],
  );
  const la = await one<{ id: number }>(
    pool,
    `INSERT INTO ledger_accounts (code, name, class, normal_side, currency, kind, customer_account_id)
     VALUES ($1, $2, 'LIABILITY', 'CREDIT', 'USD', 'CUSTOMER', $3) RETURNING id`,
    [`CA-300000000${n}`, `Customer ${n}`, a!.id],
  );
  await query(pool, 'UPDATE accounts SET ledger_account_id = $1 WHERE id = $2', [la!.id, a!.id]);
  await query(pool, 'INSERT INTO ledger_balances (ledger_account_id, max_net_debit) VALUES ($1, $2)', [la!.id, overdraft]);
  return { accountId: a!.id, ledgerId: la!.id };
}

async function fund(ledgerId: number, amount: number) {
  await withTx(async (tx) => {
    const cash = await sys(tx, '1010', 'USD');
    await postEntry(tx, { entryType: 'TEST_DEPOSIT', description: 'test deposit', currency: 'USD', lines: [debit(cash, amount), credit(ledgerId, amount)] });
  });
}

describe('ledger', () => {
  beforeAll(async () => {
    await resetDatabase();
    await ensureChart(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('posts balanced entries and keeps database balances in step', async () => {
    const a = await makeCustomerAccount(1);
    await fund(a.ledgerId, 10_000);
    const snap = await accountSnapshot(pool, a.accountId);
    expect(snap.ledger).toBe(10_000);
    expect(snap.available).toBe(10_000);
    const cash = await sys(pool, '1010', 'USD');
    const bal = await one<{ net_debit: number }>(pool, 'SELECT net_debit FROM ledger_balances WHERE ledger_account_id = $1', [cash]);
    expect(bal!.net_debit).toBeGreaterThanOrEqual(10_000);
  });

  it('rejects unbalanced entries in the service', async () => {
    const a = await makeCustomerAccount(2);
    const cash = await sys(pool, '1010', 'USD');
    await expect(
      withTx((tx) => postEntry(tx, { entryType: 'BAD', description: 'bad', currency: 'USD', lines: [debit(cash, 500), credit(a.ledgerId, 400)] })),
    ).rejects.toMatchObject({ code: 'UNBALANCED_ENTRY' });
  });

  it('rejects unbalanced entries even when inserted with raw SQL (deferred constraint trigger)', async () => {
    const a = await makeCustomerAccount(3);
    const cash = await sys(pool, '1010', 'USD');
    await expect(
      withTx(async (tx) => {
        const e = await one<{ id: number }>(tx, `INSERT INTO journal_entries (reference, entry_type, description, currency, business_date) VALUES ('RAW-1','RAW','raw','USD', current_date) RETURNING id`);
        await tx.query(`INSERT INTO ledger_lines (entry_id, line_no, ledger_account_id, currency, debit, credit) VALUES ($1,1,$2,'USD',100,0)`, [e!.id, cash]);
        await tx.query(`INSERT INTO ledger_lines (entry_id, line_no, ledger_account_id, currency, debit, credit) VALUES ($1,2,$2,'USD',0,90)`, [e!.id, a.ledgerId]);
      }),
    ).rejects.toThrow(/not balanced/);
  });

  it('is append-only: posted history cannot be updated, deleted or truncated', async () => {
    const a = await makeCustomerAccount(4);
    await fund(a.ledgerId, 1_000);
    await expect(pool.query('UPDATE ledger_lines SET credit = credit + 1')).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM ledger_lines')).rejects.toThrow(/append-only/);
    await expect(pool.query("UPDATE journal_entries SET description = 'edited'")).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM journal_entries')).rejects.toThrow(/append-only/);
    await expect(pool.query('TRUNCATE ledger_lines')).rejects.toThrow(/append-only/);
  });

  it('refuses to overdraw a customer account', async () => {
    const a = await makeCustomerAccount(5);
    await fund(a.ledgerId, 5_000);
    const cash = await sys(pool, '1010', 'USD');
    await expect(
      withTx((tx) => postEntry(tx, { entryType: 'WD', description: 'too much', currency: 'USD', lines: [debit(a.ledgerId, 5_001), credit(cash, 5_001)] })),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    const snap = await accountSnapshot(pool, a.accountId);
    expect(snap.ledger).toBe(5_000);
  });

  it('allows spending inside an authorised overdraft only', async () => {
    const a = await makeCustomerAccount(6, 2_000);
    await fund(a.ledgerId, 1_000);
    const cash = await sys(pool, '1010', 'USD');
    await withTx((tx) => postEntry(tx, { entryType: 'WD', description: 'within overdraft', currency: 'USD', lines: [debit(a.ledgerId, 2_500), credit(cash, 2_500)] }));
    expect((await accountSnapshot(pool, a.accountId)).ledger).toBe(-1_500);
    await expect(
      withTx((tx) => postEntry(tx, { entryType: 'WD', description: 'beyond overdraft', currency: 'USD', lines: [debit(a.ledgerId, 600), credit(cash, 600)] })),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
  });

  it('reverses an entry once with an equal and opposite entry and leaves the original untouched', async () => {
    const a = await makeCustomerAccount(7);
    await fund(a.ledgerId, 3_000);
    const cash = await sys(pool, '1010', 'USD');
    const posted = await withTx((tx) => postEntry(tx, { entryType: 'WD', description: 'to reverse', currency: 'USD', lines: [debit(a.ledgerId, 1_200), credit(cash, 1_200)] }));
    expect((await accountSnapshot(pool, a.accountId)).ledger).toBe(1_800);
    const approver = await one<{ id: number }>(pool, `INSERT INTO users (kind, username, password_hash) VALUES ('STAFF','approver7','x') RETURNING id`);
    const maker = await one<{ id: number }>(pool, `INSERT INTO users (kind, username, password_hash) VALUES ('STAFF','maker7','x') RETURNING id`);
    const rev = await withTx((tx) => reverseEntry(tx, posted.id, { reason: 'posted in error', createdBy: maker!.id, approvedBy: approver!.id }));
    expect(rev.reference).toMatch(/^REV-/);
    expect((await accountSnapshot(pool, a.accountId)).ledger).toBe(3_000);
    await expect(withTx((tx) => reverseEntry(tx, posted.id, { reason: 'again', createdBy: maker!.id, approvedBy: approver!.id }))).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
    await expect(withTx((tx) => reverseEntry(tx, rev.id, { reason: 'undo undo', createdBy: maker!.id, approvedBy: approver!.id }))).rejects.toMatchObject({ code: 'ALREADY_A_REVERSAL' });
    const original = await one<any>(pool, 'SELECT description FROM journal_entries WHERE id = $1', [posted.id]);
    expect(original.description).toBe('to reverse');
  });

  it('treats an idempotency key as a single posting', async () => {
    const a = await makeCustomerAccount(8);
    const cash = await sys(pool, '1010', 'USD');
    const input = { entryType: 'DEP', description: 'dep', currency: 'USD' as const, idempotencyKey: 'idem-key-8', lines: [debit(cash, 700), credit(a.ledgerId, 700)] };
    const first = await withTx((tx) => postEntry(tx, input));
    const second = await withTx((tx) => postEntry(tx, input));
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.id).toBe(first.id);
    expect((await accountSnapshot(pool, a.accountId)).ledger).toBe(700);
  });

  it('never lets concurrent withdrawals overdraw an account', async () => {
    const a = await makeCustomerAccount(9);
    await fund(a.ledgerId, 10_000);
    const cash = await sys(pool, '1010', 'USD');
    const attempts = Array.from({ length: 25 }, () =>
      withTx(async (tx) => {
        const snaps = await lockAccounts(tx, [a.accountId]);
        if (snaps.get(a.accountId)!.available < 1_000) return 'declined';
        await postEntry(tx, { entryType: 'WD', description: 'race', currency: 'USD', lines: [debit(a.ledgerId, 1_000), credit(cash, 1_000)] });
        return 'ok';
      }).catch(() => 'declined'),
    );
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r === 'ok')).toHaveLength(10);
    expect((await accountSnapshot(pool, a.accountId)).ledger).toBe(0);
  });
});
