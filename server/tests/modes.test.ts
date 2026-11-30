import { beforeAll, describe, expect, it } from 'vitest';
import { one, pool, query, withTx } from '../src/db/pool';
import { resetRuntimeCache } from '../src/runtime';
import { setSetting } from '../src/services/settings';
import { Actor, NO_CTX } from '../src/types';
import { registerCustomer } from '../src/services/customers';
import { requestCard } from '../src/services/cards';
import { createTransfer, previewTransfer } from '../src/services/transfers';
import { previewWithdrawal } from '../src/services/withdrawals';
import { previewApplication, submitApplication } from '../src/services/loans';
import { submitDeposit } from '../src/services/deposits';
import { accrueInterest } from '../src/services/interest';
import { getProduct, saveProduct } from '../src/services/products';
import { decideApproval } from '../src/services/approvals';
import { gateStatus, setRegistrationOpen, updateGateEvidence } from '../src/services/gate';
import { requestGoLive } from '../src/services/goLive';
import { currentLegal } from '../src/services/legalDocs';
import { publishLegal } from '../src/services/legalPublish';
import { base32Decode, beginEnrolment, confirmEnrolment, totpCode } from '../src/services/totp';
import { postEntry, debit, credit } from '../src/services/ledger';
import { sys } from '../src/services/chart';
import { bootstrap, deposit, fundInstitution, makeCustomer, makeStaff, PIN } from './helpers';

const enrol = async (userId: number) => {
  const secret = base32Decode((await beginEnrolment(userId)).secret);
  await confirmEnrolment(userId, totpCode(secret));
};

// Counsel's final wording, as someone would paste it into the Go live page.
export const COUNSEL = {
  version: '2026.1',
  terms: 'These are the terms between Tatmaq Bank Limited and you.\n\n## 1. Who we are\n\nTatmaq Bank Limited provides these services under licence RBZ/DTMFI/2026/007, with customer money held at First Partner Bank.\n\n## 2. Your account\n\nWe open an account once we have verified who you are.\n\n## 3. Complaints\n\nTell us, and if you are not satisfied you may go to the Reserve Bank.\n',
  privacy: 'This notice explains what we do with your information.\n\n## 1. What we collect\n\nThe details you give us to open an account.\n\n## 2. Who sees it\n\nOnly staff who need it, and regulators when the law says so.\n',
};

const applicant = {
  type: 'INDIVIDUAL' as const, fullName: 'Walk In Applicant', dateOfBirth: '1990-05-14', nationalId: '63-555555-X-42', phone: '0771234567', email: 'walkin@example.test',
  address: '12 Samora Machel Ave, Harare', nextOfKin: { name: 'Next Kin', phone: '0772000000', relationship: 'Sibling' }, password: 'Sup3r-Secret-Pass!', currencies: ['USD' as const], acceptedTerms: true,
};

describe('SETUP mode: online with real records, customer money locked', () => {
  let admin: Actor;
  let customer: Awaited<ReturnType<typeof makeCustomer>>;

  beforeAll(async () => {
    await bootstrap('SETUP');
    admin = await makeStaff('Setup Admin', ['SUPER_ADMIN']);
  });

  it('keeps registration closed until counsel has approved the terms, then lets it open', async () => {
    await expect(registerCustomer(applicant, NO_CTX)).rejects.toMatchObject({ code: 'REGISTRATION_CLOSED' });
    await expect(withTx((tx) => setRegistrationOpen(tx, true, admin, NO_CTX))).rejects.toMatchObject({ code: 'TERMS_NOT_APPROVED' });

    // The built-in wording is a draft that says so, and cannot be approved as it stands.
    const draft = await currentLegal(pool);
    expect(draft.terms.version).toContain('draft');
    expect(draft.terms.sections[0]!.paragraphs.join(' ')).toContain('Please do not send money to Tatmaq');
    expect(draft.terms.sections[0]!.paragraphs.join(' ')).not.toMatch(/simulat/i);
    await withTx((tx) => updateGateEvidence(tx, { termsApprovedByLegal: true, approvedTermsVersion: draft.terms.version }, admin, NO_CTX));
    await expect(withTx((tx) => setRegistrationOpen(tx, true, admin, NO_CTX))).rejects.toMatchObject({ code: 'TERMS_NOT_APPROVED' });

    // Counsel's wording is published as a new version. Approval of some other version does not count; approval of this one does.
    expect(await withTx((tx) => publishLegal(tx, COUNSEL, admin, NO_CTX))).toEqual({ status: 'PUBLISHED', version: '2026.1' });
    await expect(withTx((tx) => setRegistrationOpen(tx, true, admin, NO_CTX))).rejects.toMatchObject({ code: 'TERMS_NOT_APPROVED' });
    expect((await currentLegal(pool)).terms.status).toContain('DRAFT');
    await withTx((tx) => updateGateEvidence(tx, { approvedTermsVersion: '2026.1' }, admin, NO_CTX));
    await withTx((tx) => setRegistrationOpen(tx, true, admin, NO_CTX));

    const legal = await currentLegal(pool);
    expect(legal.terms).toMatchObject({ version: '2026.1', status: expect.stringContaining('APPROVED'), intro: 'These are the terms between Tatmaq Bank Limited and you.' });
    expect(legal.terms.sections.map((s) => s.heading)).toEqual(['1. Who we are', '2. Your account', '3. Complaints']);
    expect(legal.privacy.sections).toHaveLength(2);
    // A customer accepts the version they were shown, and the record says so.
    const applied = await registerCustomer(applicant, NO_CTX);
    expect(applied.customerId).toBeGreaterThan(0);
    expect(await one<any>(pool, `SELECT subject_type FROM signatures WHERE subject_id = $1`, [applied.customerId])).toMatchObject({ subject_type: 'TERMS_2026.1' });
  });

  it('lets people apply and be verified, but moves no customer money in any way', async () => {
    customer = await makeCustomer('Locked Lena', admin, { tier: 'TIER2' });
    const locked = { code: 'MONEY_LOCKED', status: 423 };
    await expect(submitDeposit({ accountId: customer.account.id, amount: 1_000, channel: 'BANK_TRANSFER' }, customer.actor, NO_CTX)).rejects.toMatchObject(locked);
    await expect(deposit(customer, 5_000, admin, admin)).rejects.toMatchObject(locked);
    await expect(previewWithdrawal({ accountId: customer.account.id, amount: 100, method: 'CASH_OFFICE' }, customer.actor)).rejects.toMatchObject(locked);
    await expect(previewTransfer({ fromAccountId: customer.account.id, toAccountNumber: customer.account.account_number, amount: 100 }, customer.actor)).rejects.toMatchObject(locked);
    await expect(createTransfer({ fromAccountId: customer.account.id, toAccountNumber: customer.account.account_number, amount: 100, pin: PIN }, customer.actor, NO_CTX)).rejects.toMatchObject(locked);
    await expect(previewApplication({ productId: 1, accountId: customer.account.id, amount: 15_000, termMonths: 4, repaymentDay: 28, purpose: 'x', netMonthlyIncome: 40_000, existingObligations: 0 } as any, customer.actor)).rejects.toMatchObject(locked);
    await expect(submitApplication({ productId: 1, accountId: customer.account.id, amount: 15_000, termMonths: 4, repaymentDay: 28, purpose: 'x', netMonthlyIncome: 40_000, existingObligations: 0 } as any, customer.actor, NO_CTX)).rejects.toMatchObject(locked);
    // A card can be made ahead of opening day (it needs no money, and its fee is waived while the ledger is locked) but it can pay nothing.
    const prelaunchCard = await requestCard({ accountId: customer.account.id, type: 'VIRTUAL' }, customer.actor, NO_CTX);
    expect(prelaunchCard.status).toBe('ACTIVE');
    expect(await one(pool, 'SELECT fee_amount FROM cards WHERE id = $1', [prelaunchCard.id])).toMatchObject({ fee_amount: 0 });
    expect(await one(pool, 'SELECT count(*) AS n FROM journal_entries WHERE entry_type = $1', ['DEPOSIT'])).toMatchObject({ n: 0 });
  });

  it('refuses a posting that touches customer money even if a service forgot to check', async () => {
    const cash = await sys(pool, '1010', 'USD');
    const customerAccount = (await one<{ ledger_account_id: number }>(pool, 'SELECT ledger_account_id FROM accounts WHERE id = $1', [customer.account.id]))!.ledger_account_id;
    // The service-level answer...
    await expect(withTx((tx) => postEntry(tx, { entryType: 'DEPOSIT', description: 'sneaky', currency: 'USD', lines: [debit(cash, 100), credit(customerAccount, 100)] }))).rejects.toMatchObject({ code: 'MONEY_LOCKED' });
    // ...and the database's own, with the service bypassed entirely.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const je = await client.query(`INSERT INTO journal_entries (reference, entry_type, description, currency, business_date, posted_at, is_simulated, metadata) VALUES ('RAW-1','TEST','raw','USD', current_date, now(), FALSE, '{}') RETURNING id`);
      await expect(client.query(`INSERT INTO ledger_lines (entry_id, line_no, ledger_account_id, currency, debit, credit) VALUES ($1, 1, $2, 'USD', 100, 0)`, [je.rows[0].id, cash])).rejects.toThrow(/MONEY_LOCKED/);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    // The institution's own money is not customer money: capital can be recorded while the doors are shut.
    await fundInstitution(500_000);
    const posted = await one<{ n: number }>(pool, `SELECT count(*) AS n FROM journal_entries WHERE entry_type = 'CAPITAL'`);
    expect(posted!.n).toBe(1);
  });

  it('cannot be switched to another mode by editing the database', async () => {
    await expect(pool.query(`UPDATE system_settings SET value = '"SIMULATION"' WHERE key = 'system.mode'`)).rejects.toThrow(/cannot change from SETUP to SIMULATION/);
    await expect(pool.query(`UPDATE system_settings SET value = '"PRODUCTION"' WHERE key = 'system.mode'`)).rejects.toThrow(/second person/);
    await expect(pool.query(`UPDATE system_settings SET value = '"LIVE"' WHERE key = 'system.mode'`)).rejects.toThrow(/Unknown system mode/);
    await expect(pool.query(`DELETE FROM system_settings WHERE key = 'system.mode'`)).rejects.toThrow(/cannot be deleted/);
    await expect(pool.query('TRUNCATE system_settings')).rejects.toThrow(/not allowed/);
    // Other settings are untouched by the rule.
    await setSetting(pool, 'registration.open', true, null);
  });
});

describe('going live', () => {
  let chair: Actor;
  let treasurer: Actor;
  let evidence: Record<string, unknown>;

  const complete = async () => {
    await withTx((tx) => updateGateEvidence(tx, evidence, chair, NO_CTX));
    await withTx((tx) => setSetting(tx, 'branding.contact', { email: 'help@tatmaq.example', phone: '0242 700 100', whatsapp: null, address: '14 Samora Machel Avenue, Harare', hours: null }, chair.userId));
    return gateStatus(pool);
  };

  beforeAll(async () => {
    await bootstrap('SETUP');
    chair = await makeStaff('Chair Person', ['SUPER_ADMIN']);
    treasurer = await makeStaff('Treasurer', ['SUPER_ADMIN']);
    await enrol(chair.userId);
    await enrol(treasurer.userId);
    await withTx((tx) => publishLegal(tx, COUNSEL, chair, NO_CTX));
    evidence = {
      licenceType: 'DTMFI', licenceReference: 'RBZ/DTMFI/2026/007', licenceIssuedOn: '2026-03-01', licenceExpiresOn: '2031-02-28',
      legalAdviceReference: 'LEG-2026-07', dpcMembershipReference: 'DPC-4471',
      safeguardingBank: 'First Partner Bank', safeguardingAccountName: 'Tatmaq Customer Funds Trust', safeguardingAccountNumber: '0123456789', safeguardingLetterReference: 'FPB-LTR-2026-33',
      amlOfficerName: 'Anesu Moyo', amlOfficerAppointed: true, amlPolicyApproved: true,
      termsApprovedByLegal: true, approvedTermsVersion: '2026.1', tariffReviewed: true, backupDrillOn: '2026-11-20',
      dataControllerLicence: 'POTRAZ/DC/2026/0118', dataProtectionOfficer: 'Rudo Chikwanha', taxReviewed: true,
    };
  });

  it('lists exactly what is missing and refuses while any required item is outstanding', async () => {
    const start = await gateStatus(pool);
    expect(start.mode).toBe('SETUP');
    expect(start.liveAllowed).toBe(false);
    for (const key of ['licence', 'legal', 'safeguarding', 'terms', 'aml', 'data', 'tax', 'contact', 'tariff', 'drill', 'backups', 'daily']) expect(start.missing).toContain(key);
    expect(start.missing).not.toContain('payments'); // the Reserve Bank's card authorisation is needed to switch card payments on, not to go live
    expect(start.termsVersion).toBe('2026.1');
    // Platform checks that already hold: two administrators with authenticators, email configured, database closed to the public API.
    for (const key of ['admins', 'staff2fa', 'messaging', 'exposure', 'tls']) expect(start.missing).not.toContain(key);
    await expect(withTx((tx) => requestGoLive(tx, { typedName: 'Chair Person', attestation: start.attestation }, chair, NO_CTX))).rejects.toMatchObject({ code: 'GATE_CLOSED' });
  });

  it('needs contact details customers can use, and names what is still missing', async () => {
    await withTx((tx) => setSetting(tx, 'branding.contact', { email: 'help@tatmaq.example', phone: null, whatsapp: null, address: '  ', hours: null }, chair.userId));
    const item = (await gateStatus(pool)).items.find((i) => i.key === 'contact')!;
    expect(item.done).toBe(false);
    expect(item.required).toBe(true);
    expect(item.detail).toBe('Still to fill in: a phone number, an office address');
  });

  it('checks the platform itself, not just what people type in', async () => {
    await complete();
    const before = await gateStatus(pool);
    expect(before.missing.sort()).toEqual(['backups', 'daily']);
    await query(pool, `INSERT INTO backup_runs (status, trigger, file_name, size_bytes, finished_at, verified_ok, verified_at) VALUES ('OK','SCHEDULED','x.tar.enc',1000, now(), TRUE, now())`);
    await query(pool, `INSERT INTO job_runs (job, finished_at, ok) VALUES ('daily', now(), TRUE)`);
    expect((await gateStatus(pool)).missing).toEqual([]);

    // A staff account that never enrolled an authenticator blocks go-live; so does a lapsed licence.
    const intern = await makeStaff('Intern', ['BANKING_ADMIN']);
    expect((await gateStatus(pool)).missing).toEqual(['staff2fa']);
    await query(pool, `UPDATE users SET status = 'DISABLED' WHERE id = $1`, [intern.userId]);
    await withTx((tx) => updateGateEvidence(tx, { licenceExpiresOn: '2020-01-01', licenceIssuedOn: '2019-01-01' }, chair, NO_CTX));
    expect((await gateStatus(pool)).missing).toEqual(['licence']);
    await withTx((tx) => updateGateEvidence(tx, { licenceExpiresOn: '2031-02-28', licenceIssuedOn: '2026-03-01' }, chair, NO_CTX));

    // Interest on deposits needs a deposit-taking licence; a partner-only set-up must deactivate the interest-bearing products first.
    await withTx((tx) => updateGateEvidence(tx, { licenceType: 'PARTNER_ONLY', partnerName: 'First Partner Bank', partnerAgreementDate: '2026-05-01' }, chair, NO_CTX));
    const partner = await gateStatus(pool);
    expect(partner.missing).toEqual(['products']);
    expect(partner.items.find((i) => i.key === 'products')!.detail).toContain('Everyday Savings');
    await withTx((tx) => updateGateEvidence(tx, { licenceType: 'DTMFI' }, chair, NO_CTX));
    expect((await gateStatus(pool)).liveAllowed).toBe(true);
  });

  it('needs a signed attestation, a second person, and evidence that still holds at the moment of approval', async () => {
    const g = await gateStatus(pool);
    await expect(withTx((tx) => requestGoLive(tx, { typedName: 'Chair Person', attestation: 'I agree' }, chair, NO_CTX))).rejects.toMatchObject({ code: 'BAD_ATTESTATION' });
    await expect(withTx((tx) => requestGoLive(tx, { typedName: 'Someone Else', attestation: g.attestation }, chair, NO_CTX))).rejects.toMatchObject({ code: 'BAD_SIGNATURE' });
    const banker = await makeStaff('Banker', ['BANKING_ADMIN']);
    await expect(withTx((tx) => requestGoLive(tx, { typedName: 'Banker', attestation: g.attestation }, banker, NO_CTX))).rejects.toMatchObject({ code: 'MISSING_PERMISSION' });
    await query(pool, `UPDATE users SET status = 'DISABLED' WHERE id = $1`, [banker.userId]); // never enrolled an authenticator

    const req = await withTx((tx) => requestGoLive(tx, { typedName: 'chair person', attestation: g.attestation }, chair, NO_CTX));
    await expect(withTx((tx) => requestGoLive(tx, { typedName: 'Chair Person', attestation: g.attestation }, chair, NO_CTX))).rejects.toMatchObject({ code: 'ALREADY_PENDING' });
    await expect(decideApproval(req.id, 'APPROVE', '', chair, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    expect((await gateStatus(pool)).pendingRequest).toMatchObject({ id: req.id });

    // Something the approver relied on changes after the request: the approval is refused and nothing moves.
    await withTx((tx) => updateGateEvidence(tx, { legalAdviceReference: '' }, chair, NO_CTX));
    await expect(decideApproval(req.id, 'APPROVE', '', treasurer, NO_CTX)).rejects.toMatchObject({ code: 'GATE_CLOSED' });
    expect((await one<any>(pool, `SELECT value FROM system_settings WHERE key = 'system.mode'`)).value).toBe('SETUP');
    expect((await one<any>(pool, 'SELECT status FROM approval_requests WHERE id = $1', [req.id])).status).toBe('PENDING');
    await withTx((tx) => updateGateEvidence(tx, { legalAdviceReference: 'LEG-2026-07' }, chair, NO_CTX));

    const done = await decideApproval(req.id, 'APPROVE', 'Reviewed every item', treasurer, NO_CTX);
    expect(done).toMatchObject({ status: 'APPROVED', result: { mode: 'PRODUCTION' } });
    resetRuntimeCache();
    const after = await gateStatus(pool);
    expect(after.mode).toBe('PRODUCTION');
    expect(after.goLive).toMatchObject({ approvalReference: expect.stringMatching(/^APR-/), requestedBy: 'Chair Person', approvedBy: 'Treasurer' });
    expect(await one(pool, `SELECT 1 FROM audit_logs WHERE action = 'GO_LIVE'`)).toBeTruthy();
    expect(after.registrationOpen).toBe(true);
  });

  it('is one way, and money flows once live', async () => {
    await expect(pool.query(`UPDATE system_settings SET value = '"SETUP"' WHERE key = 'system.mode'`)).rejects.toThrow(/cannot change from PRODUCTION to SETUP/);
    await expect(pool.query(`UPDATE system_settings SET value = '"SIMULATION"' WHERE key = 'system.mode'`)).rejects.toThrow(/cannot change/);
    expect((await currentLegal(pool)).terms.sections[0]!.paragraphs.join(' ')).toContain('RBZ/DTMFI/2026/007');

    await fundInstitution(2_000_000);
    const lena = await makeCustomer('Live Lena', chair, { tier: 'TIER2' });
    const dep = await deposit(lena, 50_000, chair, treasurer);
    expect(dep.status).toBe('POSTED');
    const row = await one<any>(pool, `SELECT is_simulated FROM journal_entries WHERE entry_type = 'DEPOSIT' ORDER BY id DESC LIMIT 1`);
    expect(row.is_simulated).toBe(false);
  });

  it('follows the recorded authorisation: no lending and no deposit interest without the right licence', async () => {
    const lena = await one<any>(pool, `SELECT c.id, c.user_id FROM customers c WHERE c.full_name = 'Live Lena'`);
    const actor = { userId: lena.user_id, kind: 'CUSTOMER', label: 'Live Lena', roles: [], permissions: new Set<string>(), customerId: lena.id } as Actor;
    const account = await one<any>(pool, 'SELECT id FROM accounts WHERE customer_id = $1 ORDER BY id LIMIT 1', [lena.id]);
    const loan = { productId: 1, accountId: account.id, amount: 15_000, termMonths: 4, repaymentDay: 28, purpose: 'x', netMonthlyIncome: 40_000, existingObligations: 0 } as any;

    await withTx((tx) => updateGateEvidence(tx, { licenceType: 'PARTNER_ONLY' }, chair, NO_CTX));
    await expect(previewApplication(loan, actor)).rejects.toMatchObject({ code: 'LENDING_NOT_AUTHORISED' });
    const savings = await one<any>(pool, `SELECT id FROM savings_products WHERE code = 'SAV-USD'`);
    const product = await getProduct(pool, savings.id);
    await expect(withTx((tx) => saveProduct(tx, { ...product, dayCount: product.dayCount as 360 | 365, active: true }, chair, NO_CTX))).rejects.toMatchObject({ code: 'INTEREST_NOT_AUTHORISED' });
    expect(await withTx((tx) => accrueInterest(tx, '2026-12-01'))).toEqual({ accounts: 0, byCurrency: {} });

    await withTx((tx) => updateGateEvidence(tx, { licenceType: 'DTMFI' }, chair, NO_CTX));
    expect((await previewApplication(loan, actor)).quote).toBeTruthy();
    await withTx((tx) => saveProduct(tx, { ...product, dayCount: product.dayCount as 360 | 365, active: true }, chair, NO_CTX));
  });
});

describe('SIMULATION mode is for demos only', () => {
  it('can never become a real installation', async () => {
    await bootstrap('SIMULATION');
    await expect(pool.query(`UPDATE system_settings SET value = '"SETUP"' WHERE key = 'system.mode'`)).rejects.toThrow(/cannot change from SIMULATION to SETUP/);
    await expect(pool.query(`UPDATE system_settings SET value = '"PRODUCTION"' WHERE key = 'system.mode'`)).rejects.toThrow(/cannot change/);
    // Registration is always open in a demo, with no go-live evidence at all.
    expect((await registerCustomer({ ...applicant, nationalId: '63-777777-X-42', email: 'demo@example.test', phone: '0779999999' }, NO_CTX)).customerId).toBeGreaterThan(0);
  });
});
