import { pool, one, query, withTx } from '../src/db/pool';
import { resetDatabase } from '../src/db/migrate';
import { initialiseInstallation } from '../src/bootstrap';
import { ensureChart } from '../src/services/chart';
import { loadPermissions, seedRbac } from '../src/services/rbac';
import { seedLoanProducts, seedSavingsProducts } from '../src/services/products';
import { seedChargesAndLimits } from '../src/services/fees';
import { setBusinessDate } from '../src/services/settings';
import { todayCAT } from '../src/lib/dates';
import { hashPassword, hashPin } from '../src/lib/crypto';
import { Actor, NO_CTX } from '../src/types';
import { approveCustomer, registerCustomer, verifyKyc } from '../src/services/customers';
import { setInitialPin } from '../src/services/auth';

export const PASSWORD = 'Sup3r-Secret-Pass!';
export const PIN = '8642';

export async function bootstrap(mode: 'SIMULATION' | 'SETUP' = 'SIMULATION') {
  await resetDatabase();
  await initialiseInstallation(pool, mode);
  await ensureChart(pool);
  await seedRbac(pool);
  await seedSavingsProducts(pool);
  await seedLoanProducts(pool);
  await seedChargesAndLimits(pool);
  // The seeded smallest withdrawal (US$35) would refuse the small amounts most tests move. It is tested in minwithdrawal.test.ts.
  await query(pool, 'UPDATE limit_policies SET min_withdrawal = 0');
  await setBusinessDate(pool, todayCAT());
}

/**
 * For tests of something other than charges (interest, overdrafts): makes every transaction free, so a balance is exactly what the test
 * moved. The charges themselves are tested where they belong (banking, pricing and card-payment tests).
 */
export async function makeTransactionsFree() {
  await query(pool, `UPDATE fee_schedule SET percent_bps = 0, flat_amount = 0, min_amount = 0 WHERE applies_to IN ('TRANSFER', 'WITHDRAWAL', 'QR_PAYMENT')`);
}

/** The Reserve Bank's authorisation of the QR card, as the go-live record holds it. Live card payments cannot be switched on without it. */
export async function recordPaymentAuthorisation(reference = 'RBZ/NPS/TEST/0001') {
  await query(pool, `INSERT INTO system_settings (key, value) VALUES ('regulatory.gate', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = system_settings.value || EXCLUDED.value`, [JSON.stringify({ paymentAuthorisationReference: reference })]);
}

/**
 * Puts a SETUP installation into PRODUCTION for tests of live behaviour. It records the same two-person approval the database insists on,
 * without the evidence ceremony that modes.test.ts exercises properly.
 */
export async function goLive() {
  const a = await makeStaff('Live Requester', ['SUPER_ADMIN']);
  const b = await makeStaff('Live Approver', ['SUPER_ADMIN']);
  await query(
    pool,
    `INSERT INTO approval_requests (reference, type, title, payload, status, requested_by, decided_by, decided_at) VALUES ('APR-TEST-GOLIVE','GO_LIVE','Go live (test)','{}','APPROVED',$1,$2,now())`,
    [a.userId, b.userId],
  );
  await query(pool, `UPDATE system_settings SET value = to_jsonb('PRODUCTION'::text) WHERE key = 'system.mode'`);
  await query(pool, `INSERT INTO system_settings (key, value) VALUES ('registration.open', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
  return { requester: a, approver: b };
}

export async function actorFor(userId: number): Promise<Actor> {
  const u = await one<any>(pool, 'SELECT * FROM users WHERE id = $1', [userId]);
  const { roles, permissions } = await loadPermissions(pool, userId);
  const c = await one<any>(pool, 'SELECT id, full_name FROM customers WHERE user_id = $1', [userId]);
  const e = await one<any>(pool, 'SELECT full_name FROM employees WHERE user_id = $1', [userId]);
  return { userId, kind: u.kind, label: c?.full_name ?? e?.full_name ?? u.username, roles, permissions, customerId: c?.id };
}

let staffSeq = 0;
export async function makeStaff(name: string, roles: string[]): Promise<Actor> {
  staffSeq++;
  const u = await one<{ id: number }>(
    pool,
    `INSERT INTO users (kind, username, email, phone, password_hash, pin_hash, mfa_required) VALUES ('STAFF',$1,$1,$2,$3,$4,TRUE) RETURNING id`,
    [`staff${staffSeq}@tatmaq.test`, `+2637110000${staffSeq}`, await hashPassword(PASSWORD), await hashPin(PIN)],
  );
  await query(pool, `INSERT INTO employees (user_id, staff_number, full_name) VALUES ($1,$2,$3)`, [u!.id, `T${staffSeq}`, name]);
  for (const r of roles) await query(pool, 'INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [u!.id, r]);
  return actorFor(u!.id);
}

let custSeq = 0;
export async function makeCustomer(name: string, staff: Actor, opts: { tier?: 'TIER1' | 'TIER2' | 'TIER3'; currencies?: ('USD' | 'ZWG')[]; pin?: boolean } = {}) {
  custSeq++;
  const { customerId, userId } = await registerCustomer(
    {
      type: 'INDIVIDUAL', fullName: name, dateOfBirth: '1990-05-14', nationalId: `63-${100000 + custSeq}-X-42`, phone: `077${String(1000000 + custSeq)}`,
      email: `cust${custSeq}@example.test`, address: '12 Samora Machel Ave, Harare', nextOfKin: { name: 'Next Kin', phone: '0772000000', relationship: 'Sibling' },
      password: PASSWORD, currencies: opts.currencies ?? ['USD'], acceptedTerms: true,
    },
    NO_CTX,
  );
  for (const kind of ['KYC_ID', 'PROOF_OF_RESIDENCE']) {
    await query(pool, `INSERT INTO documents (reference, kind, customer_id, filename, mime, size_bytes, sha256, storage_path, iv, auth_tag) VALUES ($1,$2,$3,'x.png','image/png',1,'00','none','iv','tag')`, [`DOC-${customerId}-${kind}`, kind, customerId]);
  }
  await withTx(async (tx) => {
    await verifyKyc(tx, customerId, { tier: opts.tier ?? 'TIER2' }, staff, NO_CTX);
    await approveCustomer(tx, customerId, staff, NO_CTX);
  });
  if (opts.pin !== false) await setInitialPin(userId, PASSWORD, PIN);
  const actor = await actorFor(userId);
  const accounts = await query<any>(pool, 'SELECT * FROM accounts WHERE customer_id = $1 ORDER BY id', [customerId]);
  return { customerId, userId, actor, accounts, account: accounts[0] as { id: number; account_number: string; currency: 'USD' | 'ZWG' } };
}

/** The most recent one-time code sent to a user through the simulated SMS outbox. */
export async function latestOtp(userId: number): Promise<string> {
  const row = await one<{ body: string }>(pool, `SELECT body FROM outbox_messages WHERE user_id = $1 AND kind = 'OTP' ORDER BY id DESC LIMIT 1`, [userId]);
  const m = row?.body.match(/code is (\d{6})/);
  if (!m) throw new Error('no OTP found in outbox');
  return m[1];
}

/** Seeds the institution's own operating cash so loans, payouts and top-ups have something to draw on. */
export async function fundInstitution(amount: number, currency: 'USD' | 'ZWG' = 'USD') {
  const { sys } = await import('../src/services/chart');
  const { postEntry, debit, credit } = await import('../src/services/ledger');
  await withTx(async (tx) => {
    await postEntry(tx, { entryType: 'CAPITAL', description: 'Test capital', currency, lines: [debit(await sys(tx, '1020', currency), amount), credit(await sys(tx, '3000', currency), amount)] });
  });
}

/** Deposits money into a customer account through the real verify-and-post workflow. */
export async function deposit(customer: Awaited<ReturnType<typeof makeCustomer>>, amount: number, officer: Actor, verifier: Actor, approver?: Actor) {
  const { recordCashDeposit, verifyDeposit, approveDeposit } = await import('../src/services/deposits');
  const rec = await recordCashDeposit({ accountNumber: customer.account.account_number, amount }, officer, NO_CTX);
  const res = await verifyDeposit(rec.id, verifier, NO_CTX);
  if (res.status === 'VERIFIED' && approver) await approveDeposit(rec.id, approver, NO_CTX);
  return { ...rec, ...res };
}

export async function ledgerIsBalanced() {
  const t = await one<{ d: string; c: string }>(pool, 'SELECT COALESCE(SUM(debit),0) AS d, COALESCE(SUM(credit),0) AS c FROM ledger_lines');
  const n = await one<{ s: string }>(pool, 'SELECT COALESCE(SUM(net_debit),0) AS s FROM ledger_balances');
  return { debits: Number(t!.d), credits: Number(t!.c), netSum: Number(n!.s) };
}
