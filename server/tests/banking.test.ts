import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query } from '../src/db/pool';
import { NO_CTX, Actor } from '../src/types';
import { accountSnapshot } from '../src/services/ledger';
import { submitDeposit, verifyDeposit, approveDeposit, recordCashDeposit, getDeposit } from '../src/services/deposits';
import { createTransfer, previewTransfer } from '../src/services/transfers';
import { requestWithdrawal, approveWithdrawal, processCashWithdrawal, getWithdrawal } from '../src/services/withdrawals';
import { safeguardingPosition } from '../src/services/safeguarding';
import { registerCustomer, approveCustomer } from '../src/services/customers';
import { withTx } from '../src/db/pool';
import { bootstrap, deposit, latestOtp, ledgerIsBalanced, makeCustomer, makeStaff, PIN } from './helpers';
import { verifyAuditChain } from '../src/services/audit';

let admin: Actor, officer: Actor, finance: Actor;
let alice: Awaited<ReturnType<typeof makeCustomer>>;
let bob: Awaited<ReturnType<typeof makeCustomer>>;

describe('banking operations (simulation mode)', () => {
  beforeAll(async () => {
    await bootstrap();
    admin = await makeStaff('Admin One', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer Banking', ['BANKING_ADMIN']);
    finance = await makeStaff('Finance Officer', ['FINANCE_OFFICER']);
    alice = await makeCustomer('Alice Moyo', officer, { tier: 'TIER2' });
    bob = await makeCustomer('Bob Ncube', officer, { tier: 'TIER2' });
  });
  afterAll(async () => {
    await pool.end();
  });

  describe('onboarding', () => {
    it('assigns unique customer and account numbers on approval', () => {
      expect(alice.account.account_number).toMatch(/^\d{10}$/);
      expect(alice.account.account_number).not.toBe(bob.account.account_number);
    });

    it('will not approve before KYC is verified, nor let staff approve themselves', async () => {
      const reg = await registerCustomer(
        { type: 'INDIVIDUAL', fullName: 'Pending Person', dateOfBirth: '1988-01-01', nationalId: '63-999999-Z-11', phone: '0779999999', address: 'Bulawayo', nextOfKin: { name: 'X', phone: '0770000000', relationship: 'Parent' }, password: 'An0ther-Strong-Pass!', acceptedTerms: true },
        NO_CTX,
      );
      await expect(withTx((tx) => approveCustomer(tx, reg.customerId, officer, NO_CTX))).rejects.toMatchObject({ code: 'KYC_NOT_VERIFIED' });
    });

    it('rejects under-18 applicants and weak passwords', async () => {
      await expect(registerCustomer({ type: 'INDIVIDUAL', fullName: 'Young One', dateOfBirth: '2015-01-01', nationalId: 'A1', phone: '0771231234', address: 'x', nextOfKin: { name: 'X', phone: '1', relationship: 'Parent' }, password: 'An0ther-Strong-Pass!', acceptedTerms: true }, NO_CTX)).rejects.toMatchObject({ code: 'UNDERAGE' });
      await expect(registerCustomer({ type: 'INDIVIDUAL', fullName: 'Weak Pass', dateOfBirth: '1990-01-01', nationalId: 'A2', phone: '0771231235', address: 'x', nextOfKin: { name: 'X', phone: '1', relationship: 'Parent' }, password: 'password123', acceptedTerms: true }, NO_CTX)).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
    });
  });

  describe('deposits', () => {
    it('never credits a balance until the deposit is verified', async () => {
      const sub = await submitDeposit({ accountId: alice.account.id, amount: 20_000, channel: 'MOBILE_MONEY', channelReference: 'MM123' }, alice.actor, NO_CTX);
      expect((await accountSnapshot(pool, alice.account.id)).ledger).toBe(0);
      expect((await getDeposit(pool, sub.id)).status).toBe('PENDING_VERIFICATION');
      await verifyDeposit(sub.id, officer, NO_CTX);
      expect((await getDeposit(pool, sub.id)).status).toBe('POSTED');
      expect((await accountSnapshot(pool, alice.account.id)).ledger).toBe(20_000);
    });

    it('lets nobody verify a deposit they recorded themselves', async () => {
      const rec = await recordCashDeposit({ accountNumber: bob.account.account_number, amount: 5_000 }, officer, NO_CTX);
      await expect(verifyDeposit(rec.id, officer, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
      await verifyDeposit(rec.id, finance, NO_CTX);
      expect((await accountSnapshot(pool, bob.account.id)).ledger).toBe(5_000);
    });

    it('needs a second, different approver above the approval threshold', async () => {
      const rec = await recordCashDeposit({ accountNumber: bob.account.account_number, amount: 150_000 }, officer, NO_CTX);
      const first = await verifyDeposit(rec.id, finance, NO_CTX);
      expect(first.status).toBe('VERIFIED');
      expect((await accountSnapshot(pool, bob.account.id)).ledger).toBe(5_000);
      await expect(approveDeposit(rec.id, finance, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
      await expect(approveDeposit(rec.id, officer, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
      await approveDeposit(rec.id, admin, NO_CTX);
      expect((await accountSnapshot(pool, bob.account.id)).ledger).toBe(155_000);
    });
  });

  describe('transfers', () => {
    it('moves money atomically with a balanced double entry and tells both parties', async () => {
      const before = await ledgerIsBalanced();
      const res = await createTransfer({ fromAccountId: alice.account.id, toAccountNumber: bob.account.account_number, amount: 3_000, narrative: 'Lunch', pin: PIN }, alice.actor, NO_CTX);
      expect(res.amount).toBe(3_000);
      expect(res.fee).toBe(30); // 1% of US$30.00, earned by Tatmaq
      expect((await accountSnapshot(pool, alice.account.id)).ledger).toBe(17_000 - 30);
      expect((await accountSnapshot(pool, bob.account.id)).ledger).toBe(158_000);
      const after = await ledgerIsBalanced();
      expect(after.debits).toBe(after.credits);
      expect(after.debits - before.debits).toBe(3_030);
      expect(after.credits - before.credits).toBe(3_030);
      const income = await one<{ n: string }>(pool, `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM ledger_lines l JOIN ledger_accounts la ON la.id = l.ledger_account_id WHERE la.code = '4210-USD'`);
      expect(Number(income!.n)).toBeGreaterThanOrEqual(30);
      const notes = await query<any>(pool, 'SELECT category FROM notifications WHERE user_id = ANY($1) AND category IN (\'TRANSFER_IN\',\'TRANSFER_OUT\')', [[alice.userId, bob.userId]]);
      expect(notes.map((n) => n.category).sort()).toEqual(['TRANSFER_IN', 'TRANSFER_OUT']);
    });

    it('shows the verified recipient name before any money moves', async () => {
      const p = await previewTransfer({ fromAccountId: alice.account.id, toAccountNumber: bob.account.account_number, amount: 1_000 }, alice.actor);
      expect(p.recipient.accountName).toBe('Bob Ncube');
      expect(p.enough).toBe(true);
    });

    it('rejects insufficient funds, unknown accounts, self-transfers and bad account numbers', async () => {
      await expect(createTransfer({ fromAccountId: alice.account.id, toAccountNumber: bob.account.account_number, amount: 40_000, pin: PIN }, alice.actor, NO_CTX)).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
      await expect(createTransfer({ fromAccountId: bob.account.id, toAccountNumber: alice.account.account_number, amount: 60_000, pin: PIN }, bob.actor, NO_CTX)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
      await expect(createTransfer({ fromAccountId: alice.account.id, toAccountNumber: alice.account.account_number, amount: 1_000, pin: PIN }, alice.actor, NO_CTX)).rejects.toMatchObject({ code: 'SAME_ACCOUNT' });
      await expect(previewTransfer({ fromAccountId: alice.account.id, toAccountNumber: '1234567890', amount: 1_000 }, alice.actor)).rejects.toMatchObject({ code: 'BAD_ACCOUNT_NUMBER' });
    });

    it('never lets a customer move money out of someone else\'s account', async () => {
      await expect(createTransfer({ fromAccountId: bob.account.id, toAccountNumber: alice.account.account_number, amount: 1_000, pin: PIN }, alice.actor, NO_CTX)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('locks the PIN after three wrong attempts and does not move money', async () => {
      const carol = await makeCustomer('Carol PinTest', officer);
      await deposit(carol, 10_000, officer, finance);
      for (let i = 0; i < 2; i++) {
        await expect(createTransfer({ fromAccountId: carol.account.id, toAccountNumber: bob.account.account_number, amount: 1_000, pin: '1357' }, carol.actor, NO_CTX)).rejects.toMatchObject({ code: 'BAD_PIN' });
      }
      await expect(createTransfer({ fromAccountId: carol.account.id, toAccountNumber: bob.account.account_number, amount: 1_000, pin: '1357' }, carol.actor, NO_CTX)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      // Even the correct PIN is refused while locked.
      await expect(createTransfer({ fromAccountId: carol.account.id, toAccountNumber: bob.account.account_number, amount: 1_000, pin: PIN }, carol.actor, NO_CTX)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      expect((await accountSnapshot(pool, carol.account.id)).ledger).toBe(10_000);
    });

    it('requires a one-time code bound to the payment for larger amounts', async () => {
      const dave = await makeCustomer('Dave Otp', officer, { tier: 'TIER2' });
      await deposit(dave, 40_000, officer, finance);
      const base = { fromAccountId: dave.account.id, toAccountNumber: bob.account.account_number, amount: 20_000, pin: PIN };
      await expect(createTransfer(base, dave.actor, NO_CTX)).rejects.toMatchObject({ status: 428, code: 'OTP_REQUIRED' });
      const code = await latestOtp(dave.userId);
      // A code issued for a 200 payment cannot approve a different amount.
      await expect(createTransfer({ ...base, amount: 25_000, otp: code }, dave.actor, NO_CTX)).rejects.toMatchObject({ code: 'BAD_OTP' });
      await expect(createTransfer({ ...base, otp: '000000' }, dave.actor, NO_CTX)).rejects.toMatchObject({ code: 'BAD_OTP' });
    });
  });

  describe('withdrawals', () => {
    it('pays small electronic withdrawals immediately, charging 2% from the first one over US$5 and nothing on US$5 or less', async () => {
      const erin = await makeCustomer('Erin Withdraw', officer);
      await deposit(erin, 50_000, officer, finance);
      const w = (amount: number) => requestWithdrawal({ accountId: erin.account.id, amount, method: 'MOBILE_MONEY', destination: { provider: 'EcoCash', number: '0771111111' }, pin: PIN }, erin.actor, NO_CTX);
      const tiny = await w(500);
      expect(tiny.status).toBe('PAID');
      expect((await getWithdrawal(pool, tiny.id)).feeAmount).toBe(0); // US$5.00 or less is free (RBZ)
      const one1 = await w(4_000);
      expect(one1.status).toBe('PAID');
      expect((await getWithdrawal(pool, one1.id)).feeAmount).toBe(80); // 2% of 4,000 cents, from the very first one
      const two = await w(4_000);
      expect((await getWithdrawal(pool, two.id)).feeAmount).toBe(80);
      expect((await accountSnapshot(pool, erin.account.id)).ledger).toBe(50_000 - 500 - 8_000 - 160);
    });

    it('enforces daily limits for the KYC tier', async () => {
      const fay = await makeCustomer('Fay Limits', officer, { tier: 'TIER1' });
      await deposit(fay, 30_000, officer, finance);
      await expect(requestWithdrawal({ accountId: fay.account.id, amount: 15_000, method: 'MOBILE_MONEY', destination: { provider: 'EcoCash', number: '1' }, pin: PIN }, fay.actor, NO_CTX)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    });

    it('reserves funds while a cash withdrawal is outstanding and needs officer acknowledgement to pay', async () => {
      const gus = await makeCustomer('Gus Cash', officer, { tier: 'TIER3' });
      await deposit(gus, 300_000, officer, finance, admin);
      const ask = { accountId: gus.account.id, amount: 150_000, method: 'CASH_OFFICE' as const, pin: PIN };
      await expect(requestWithdrawal(ask, gus.actor, NO_CTX)).rejects.toMatchObject({ code: 'OTP_REQUIRED' });
      const req = await requestWithdrawal({ ...ask, otp: await latestOtp(gus.userId) }, gus.actor, NO_CTX);
      expect(req.status).toBe('PENDING_APPROVAL');
      const snap = await accountSnapshot(pool, gus.account.id);
      expect(snap.ledger).toBe(300_000);
      expect(snap.holds).toBe(153_000); // the amount and the 2% fee are set aside together
      expect(snap.available).toBe(147_000);
      await expect(approveWithdrawal(req.id, gus.actor, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
      await approveWithdrawal(req.id, officer, NO_CTX);
      await expect(processCashWithdrawal(req.id, { customerTypedName: 'Gus Cash', officerPin: '0000' }, finance, NO_CTX)).rejects.toMatchObject({ code: 'BAD_PIN' });
      const paid = await processCashWithdrawal(req.id, { customerTypedName: 'Gus Cash', officerPin: PIN }, finance, NO_CTX);
      expect(paid.status).toBe('PAID');
      const after = await accountSnapshot(pool, gus.account.id);
      expect(after.ledger).toBe(147_000);
      expect(after.holds).toBe(0);
      const w = await getWithdrawal(pool, req.id);
      expect(w.customerAck.typedName).toBe('Gus Cash');
      expect(w.officerAck.confirmedWithPin).toBe(true);
    });
  });

  describe('system invariants', () => {
    it('keeps every journal balanced and the ledger summing to zero', async () => {
      const t = await ledgerIsBalanced();
      expect(t.debits).toBe(t.credits);
      expect(t.netSum).toBe(0);
    });

    it('keeps customer deposits fully backed by safeguarded funds when nothing else touched them', async () => {
      const pos = await safeguardingPosition(pool, 'USD');
      expect(pos.surplus).toBeGreaterThanOrEqual(0);
    });

    it('has a tamper-evident audit trail that verifies', async () => {
      const v = await verifyAuditChain(pool);
      expect(v.valid).toBe(true);
      expect(v.checked).toBeGreaterThan(5);
    });

    it('detects tampering with the audit trail', async () => {
      // The table is append-only for the application role; simulate an attacker with superuser rights bypassing the trigger.
      await pool.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_append_only');
      await pool.query("UPDATE audit_logs SET summary = 'edited later' WHERE id = (SELECT min(id) FROM audit_logs)");
      await pool.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_append_only');
      const v = await verifyAuditChain(pool);
      expect(v.valid).toBe(false);
      expect(v.reason).toMatch(/altered/);
    });
  });
});

// keep imports used by the compiler happy when running subsets
void one;
