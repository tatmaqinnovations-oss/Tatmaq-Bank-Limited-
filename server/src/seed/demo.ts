/**
 * Demo data. Everything here goes through the same services and workflows as real use (registration, KYC, deposits with
 * verification, transfers with PINs and codes, loans with four-eyes approval, interest runs...). Nothing is inserted
 * directly into balances. The system is in SIMULATION mode, so every record is labelled as simulated.
 *
 *   npm run seed:demo            seeds an empty database
 *   npm run seed:demo -- --reset wipes the database first
 */
import PDFDocument from 'pdfkit';
import '../lib/pdfFonts';
import { pool, one, query, withTx } from '../db/pool';
import { resetDatabase } from '../db/migrate';
import { bootstrapReferenceData } from '../bootstrap';
import { config } from '../config';
import { hashPassword, hashPin } from '../lib/crypto';
import { addDays, todayCAT } from '../lib/dates';
import { Actor, NO_CTX } from '../types';
import { loadPermissions } from '../services/rbac';
import { setBusinessDate, getBusinessDate, getMode, setSetting } from '../services/settings';
import { assignComplaint, lodgeComplaint, resolveComplaint } from '../services/complaints';
import { currentLegal, termsHash } from '../services/legalDocs';
import { approveCustomer, registerCustomer, verifyKyc } from '../services/customers';
import { setInitialPin } from '../services/auth';
import { createApprovalRequest, decideApproval } from '../services/approvals';
import { recordCashDeposit, submitDeposit, verifyDeposit, approveDeposit, simulateChannelConfirmation } from '../services/deposits';
import { createTransfer } from '../services/transfers';
import { requestWithdrawal } from '../services/withdrawals';
import { openSavingsAccount } from '../services/savings';
import { accountSnapshot } from '../services/ledger';
import { acceptAgreement, decideApplication, disburseLoan, issueAgreement, reviewApplication, submitApplication } from '../services/loans';
import { repayLoan } from '../services/loanOps';
import { approveInterestRun, listInterestRuns, payInterestRun } from '../services/interest';
import { activateCard, approveCard, requestCard, simulateCardAuthorisation } from '../services/cards';
import { acceptPayment } from '../services/qrpay';
import { runEndOfDay } from '../services/eod';
import { storeDocument } from '../services/documents';
import { autoMatch, injectStatementException } from '../services/recon';

const PASSWORD = 'Demo-Pass-2026!';
const PIN = '2468';
const HISTORY_DAYS = 100;

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261128);
const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
const between = (a: number, b: number) => Math.round(a + rand() * (b - a));

async function actorFor(userId: number): Promise<Actor> {
  const u = await one<any>(pool, 'SELECT kind, username FROM users WHERE id = $1', [userId]);
  const { roles, permissions } = await loadPermissions(pool, userId);
  const c = await one<any>(pool, 'SELECT id, full_name FROM customers WHERE user_id = $1', [userId]);
  const e = await one<any>(pool, 'SELECT full_name FROM employees WHERE user_id = $1', [userId]);
  return { userId, kind: u.kind, label: c?.full_name ?? e?.full_name ?? u.username, roles, permissions, customerId: c?.id };
}

async function makeStaff(fullName: string, email: string, phone: string, role: string, title: string) {
  const u = await one<{ id: number }>(pool, `INSERT INTO users (kind, username, email, phone, password_hash, pin_hash, mfa_required) VALUES ('STAFF',$1,$1,$2,$3,$4,TRUE) RETURNING id`, [email, phone, await hashPassword(PASSWORD), await hashPin(PIN)]);
  const n = (await one<{ n: number }>(pool, `SELECT nextval('staff_no_seq') AS n`))!.n;
  await query(pool, `INSERT INTO employees (user_id, staff_number, full_name, job_title) VALUES ($1,$2,$3,$4)`, [u!.id, `ST${String(n).padStart(4, '0')}`, fullName, title]);
  await query(pool, 'INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [u!.id, role]);
  return actorFor(u!.id);
}

function sampleDocument(title: string, lines: string[]): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A5', margin: 36 });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.rect(24, 24, doc.page.width - 48, doc.page.height - 48).strokeColor('#94A3B8').stroke();
  doc.fillColor('#DC2626').font('Helvetica-Bold').fontSize(9).text('SIMULATED SAMPLE DOCUMENT - NOT A REAL RECORD', { align: 'center' });
  doc.moveDown().fillColor('#0E1B2C').fontSize(15).text(title, { align: 'center' });
  doc.moveDown();
  doc.font('Helvetica').fontSize(11);
  for (const l of lines) doc.text(l);
  doc.end();
  return done;
}

interface Spec {
  name: string; email: string; phone: string; nationalId: string; dob: string; address: string; tier: 'TIER1' | 'TIER2' | 'TIER3';
  employer?: string; jobTitle?: string; months?: number; income?: number; currencies?: ('USD' | 'ZWG')[];
}
const SPECS: Spec[] = [
  { name: 'Tariro Mutasa', email: 'tariro@demo.tatmaq.test', phone: '0771100001', nationalId: '63-112233-K-42', dob: '1991-03-12', address: '14 Josiah Tongogara Ave, Harare', tier: 'TIER2', employer: 'Delta Beverages', jobTitle: 'Accounts clerk', months: 36, income: 52_000, currencies: ['USD', 'ZWG'] },
  { name: 'Blessing Ncube', email: 'blessing@demo.tatmaq.test', phone: '0772200002', nationalId: '08-445566-B-12', dob: '1988-07-02', address: '31 Fife Street, Bulawayo', tier: 'TIER2', employer: 'Bulawayo City Council', jobTitle: 'Technician', months: 60, income: 61_000 },
  { name: 'Chipo Moyo', email: 'chipo@demo.tatmaq.test', phone: '0773300003', nationalId: '29-778899-C-29', dob: '1994-11-23', address: '5 Chinhoyi Road, Mutare', tier: 'TIER2', employer: 'Mutare Teachers College', jobTitle: 'Lecturer', months: 18, income: 48_000 },
  { name: 'Tafara Zulu', email: 'tafara@demo.tatmaq.test', phone: '0774400004', nationalId: '50-101112-T-04', dob: '1985-01-30', address: '9 Main Street, Gweru', tier: 'TIER3', employer: 'Zulu Hardware', jobTitle: 'Owner', months: 120, income: 90_000 },
  { name: 'Rutendo Chigumba', email: 'rutendo@demo.tatmaq.test', phone: '0775500005', nationalId: '42-131415-R-16', dob: '1996-05-19', address: '77 Borrowdale Road, Harare', tier: 'TIER2', employer: 'Econet Wireless', jobTitle: 'Sales agent', months: 14, income: 45_000 },
  { name: 'Kudzai Mapfumo', email: 'kudzai@demo.tatmaq.test', phone: '0776600006', nationalId: '15-161718-K-30', dob: '1990-09-09', address: '22 Rotten Row, Harare', tier: 'TIER2', employer: 'OK Zimbabwe', jobTitle: 'Supervisor', months: 30, income: 47_000 },
  { name: 'Nomsa Dlamini', email: 'nomsa@demo.tatmaq.test', phone: '0777700007', nationalId: '08-192021-N-08', dob: '1993-12-01', address: '48 Lobengula Street, Bulawayo', tier: 'TIER2', employer: 'Nyaradzo', jobTitle: 'Agent', months: 8, income: 40_000 },
  { name: 'Farai Chitsa', email: 'farai@demo.tatmaq.test', phone: '0778800008', nationalId: '70-222324-F-25', dob: '1987-04-17', address: '3 Airport Road, Masvingo', tier: 'TIER1', employer: 'Self employed', jobTitle: 'Market trader', months: 60, income: 38_000 },
  { name: 'Simba Gumbo', email: 'simba@demo.tatmaq.test', phone: '0779900009', nationalId: '47-252627-S-33', dob: '1999-08-08', address: '16 Nelson Mandela Ave, Harare', tier: 'TIER2', employer: 'CBZ Holdings', jobTitle: 'Teller', months: 24, income: 55_000 },
];

async function otpWrap<T>(userId: number, fn: (otp?: string) => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    if (e.code !== 'OTP_REQUIRED') throw e;
    const row = await one<{ body: string }>(pool, `SELECT body FROM outbox_messages WHERE user_id = $1 AND kind = 'OTP' ORDER BY id DESC LIMIT 1`, [userId]);
    return fn(row!.body.match(/code is (\d{6})/)![1]);
  }
}

/** --reset wipes the whole schema. It is for demo and test databases only, so it refuses anything that looks like real operation. */
async function assertSafeToErase() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to erase a database when NODE_ENV=production.');
  const has = await one<{ t: string | null }>(pool, `SELECT to_regclass('public.journal_entries')::text AS t`);
  if (!has?.t) return;
  const mode = await getMode(pool);
  if (mode === 'SETUP' || mode === 'PRODUCTION') throw new Error(`Refusing to erase a database in ${mode} mode.`);
  const real = await one<{ n: number }>(pool, `SELECT (SELECT count(*) FROM journal_entries WHERE is_simulated = FALSE) + (SELECT count(*) FROM customers WHERE is_simulated = FALSE) AS n`);
  if (real && real.n > 0) throw new Error('Refusing to erase this database: it holds records that are not marked as simulated.');
}

export async function seedDemo(opts: { reset?: boolean } = {}) {
  if (!config.deployment.allowSimulation) throw new Error('Demo data can only be created where simulation is allowed (not on a deployed instance).');
  if (opts.reset) {
    await assertSafeToErase();
    await resetDatabase();
  }
  await bootstrapReferenceData({ initialMode: 'SIMULATION' });
  const mode = await getMode(pool);
  if (mode !== 'SIMULATION') throw new Error(`This database is in ${mode} mode. Demo data can only go into an empty database, or into one in SIMULATION mode.`);
  const existing = await one<{ n: number }>(pool, 'SELECT count(*) AS n FROM customers');
  if (existing!.n > 0) {
    console.log('Database already has customers; skipping demo seed (use --reset to wipe).');
    return;
  }
  console.log('Seeding demo data...');
  const start = addDays(todayCAT(), -HISTORY_DAYS);
  await setSetting(pool, 'system.auto_advance', false, null);
  await setBusinessDate(pool, start);

  const admin = await makeStaff('Rudo Chikwanha', 'admin@demo.tatmaq.test', '0711000001', 'SUPER_ADMIN', 'Managing Director');
  const admin2 = await makeStaff('Kuda Mhlanga', 'director@demo.tatmaq.test', '0711000002', 'SUPER_ADMIN', 'Finance Director');
  const officer = await makeStaff('Tendai Moyo', 'officer@demo.tatmaq.test', '0711000003', 'BANKING_ADMIN', 'Banking Operations Officer');
  const fin1 = await makeStaff('Nyasha Dube', 'finance@demo.tatmaq.test', '0711000004', 'FINANCE_OFFICER', 'Credit and Finance Officer');
  const fin2 = await makeStaff('Farai Sibanda', 'accountant@demo.tatmaq.test', '0711000005', 'FINANCE_OFFICER', 'Accountant');

  // Institution's own funds: shareholder capital, approved by someone other than the person who proposed it.
  const cap = async (amount: number, currency: 'USD' | 'ZWG', source: string, ref: string) => {
    const req = await withTx((tx) => createApprovalRequest(tx, { type: 'FUND_CONTRIBUTION', title: `Capital of ${amount / 100} ${currency} from ${source}`, amount, currency, payload: { kind: 'CAPITAL', amount, currency, source, evidenceRef: ref } }, fin1, NO_CTX));
    await decideApproval(req.id, 'APPROVE', 'Verified against the shareholders\' resolution and bank statement', admin, NO_CTX);
  };
  await cap(6_000_000, 'USD', 'Founding shareholders', 'SHR-RES-2026-01');
  await cap(80_000_000, 'ZWG', 'Founding shareholders', 'SHR-RES-2026-02');

  const customers: Array<{ spec: Spec; customerId: number; userId: number; actor: Actor; accounts: { id: number; currency: string }[] }> = [];
  for (const spec of SPECS) {
    const { customerId, userId } = await registerCustomer(
      { type: 'INDIVIDUAL', fullName: spec.name, dateOfBirth: spec.dob, nationalId: spec.nationalId, phone: spec.phone, email: spec.email, address: spec.address, nextOfKin: { name: 'Family contact', phone: '0772000000', relationship: 'Sibling' }, employment: { employer: spec.employer, jobTitle: spec.jobTitle, employmentType: 'PERMANENT', monthsEmployed: spec.months }, password: PASSWORD, currencies: spec.currencies ?? ['USD'], acceptedTerms: true },
      NO_CTX,
    );
    const docs: Array<[string, string, string[]]> = [['KYC_ID', 'National identity card', [`Name: ${spec.name}`, `ID number: ${spec.nationalId}`, `Date of birth: ${spec.dob}`]]];
    if (spec.tier !== 'TIER1') docs.push(['PROOF_OF_RESIDENCE', 'Proof of residence', [`Name: ${spec.name}`, `Address: ${spec.address}`, 'Utility bill dated this month']]);
    for (const [kind, title, lines] of docs) {
      await withTx(async (tx) => storeDocument(tx, { kind: kind as any, customerId, filename: `${kind.toLowerCase()}.pdf`, data: await sampleDocument(title, lines), uploadedBy: userId, generated: true }));
    }
    await withTx(async (tx) => {
      await verifyKyc(tx, customerId, { tier: spec.tier, notes: 'Documents checked against originals' }, officer, NO_CTX);
      await approveCustomer(tx, customerId, officer, NO_CTX);
    });
    await setInitialPin(userId, PASSWORD, PIN);
    const actor = await actorFor(userId);
    customers.push({ spec, customerId, userId, actor, accounts: await query<any>(pool, 'SELECT id, currency FROM accounts WHERE customer_id = $1 ORDER BY id', [customerId]) });
  }
  const byName = (n: string) => customers.find((c) => c.spec.name.startsWith(n))!;
  const usd = (c: (typeof customers)[number]) => c.accounts.find((a) => a.currency === 'USD')!;

  const CAP: Record<string, number> = { TIER1: 50_000, TIER2: 500_000, TIER3: 5_000_000 };
  /** Customers cannot hold more than their verification level allows, so the seed only pays in what fits. */
  const fits = async (c: (typeof customers)[number], amount: number) => (await accountSnapshot(pool, usd(c).id)).ledger + amount <= CAP[c.spec.tier] * 0.9;
  const cashIn = async (c: (typeof customers)[number], amount: number, payer?: string) => {
    if (!(await fits(c, amount))) return;
    const rec = await recordCashDeposit({ accountNumber: (await one<any>(pool, 'SELECT account_number FROM accounts WHERE id = $1', [usd(c).id]))!.account_number, amount, payerName: payer }, officer, NO_CTX);
    const v = await verifyDeposit(rec.id, fin1, NO_CTX);
    if (v.status === 'VERIFIED') await approveDeposit(rec.id, admin, NO_CTX);
  };
  const mobileIn = async (c: (typeof customers)[number], amount: number) => {
    if (!(await fits(c, amount))) return;
    const d = await submitDeposit({ accountId: usd(c).id, amount, channel: 'MOBILE_MONEY', channelReference: `EC${between(100000, 999999)}`, payerName: c.spec.name }, c.actor, NO_CTX);
    const r = await simulateChannelConfirmation(d.id, admin, NO_CTX);
    if (r.status === 'VERIFIED') await approveDeposit(d.id, admin2, NO_CTX);
  };
  const send = async (from: (typeof customers)[number], to: (typeof customers)[number], amount: number, narrative: string) => {
    const bal = (await accountSnapshot(pool, usd(from).id)).available;
    if (bal < amount + 200) return;
    const toNo = (await one<any>(pool, 'SELECT account_number FROM accounts WHERE id = $1', [usd(to).id]))!.account_number;
    await otpWrap(from.userId, (otp) => createTransfer({ fromAccountId: usd(from).id, toAccountNumber: toNo, amount, narrative, pin: PIN, otp }, from.actor, NO_CTX)).catch(() => undefined);
  };
  const withdraw = async (c: (typeof customers)[number], amount: number) => {
    const bal = (await accountSnapshot(pool, usd(c).id)).available;
    if (bal < amount + 500) return;
    await otpWrap(c.userId, (otp) => requestWithdrawal({ accountId: usd(c).id, amount, method: 'MOBILE_MONEY', destination: { provider: 'EcoCash', number: c.spec.phone }, pin: PIN, otp }, c.actor, NO_CTX)).catch(() => undefined);
  };

  // Scripted milestones by day, with a little deterministic everyday activity in between.
  const loanApps = new Map<string, number>();
  const skipPayment = new Set<string>();
  for (let d = 0; d < HISTORY_DAYS; d++) {
    const today = await getBusinessDate(pool);
    if (d === 0) {
      for (const c of customers) await cashIn(c, c.spec.tier === 'TIER1' ? between(8_000, 30_000) : between(20_000, 70_000), c.spec.name);
      await cashIn(byName('Tafara'), 400_000, 'Zulu Hardware (shop takings)');
    }
    if (d === 1) for (const c of customers.slice(0, 5)) await mobileIn(c, between(5_000, 30_000));
    if (d === 3) {
      await otpWrap(byName('Tariro').userId, (otp) => openSavingsAccount({ productId: 2, fromAccountId: usd(byName('Tariro')).id, amount: 25_000, pin: PIN, otp }, byName('Tariro').actor, NO_CTX));
      await otpWrap(byName('Blessing').userId, (otp) => openSavingsAccount({ productId: 2, fromAccountId: usd(byName('Blessing')).id, amount: 30_000, pin: PIN, otp }, byName('Blessing').actor, NO_CTX));
      await otpWrap(byName('Tafara').userId, (otp) => openSavingsAccount({ productId: 4, fromAccountId: usd(byName('Tafara')).id, amount: 150_000, pin: PIN, otp }, byName('Tafara').actor, NO_CTX));
      await otpWrap(byName('Chipo').userId, (otp) => openSavingsAccount({ productId: 3, fromAccountId: usd(byName('Chipo')).id, amount: 15_000, pin: PIN, otp }, byName('Chipo').actor, NO_CTX));
    }
    if (d === 6) {
      for (const n of ['Tariro', 'Blessing', 'Tafara', 'Simba']) {
        const c = byName(n);
        const card = await requestCard({ accountId: usd(c).id, type: 'VIRTUAL' }, c.actor, NO_CTX);
        await simulateCardAuthorisation({ cardId: card.id, amount: between(800, 4_500), merchant: pick(['OK Mart Borrowdale', 'TM Pick n Pay Avondale', 'Zuva Service Station', 'Simbisa Chicken Inn']), kind: 'PURCHASE' }, admin).catch(() => undefined);
      }
      const phys = byName('Tariro');
      const pc = await requestCard({ accountId: usd(phys).id, type: 'PHYSICAL' }, phys.actor, NO_CTX);
      await approveCard(pc.id, officer, NO_CTX);
      // Her card arrives and she activates it; Tafara runs a hardware shop and takes QR card payments, so the demo can show both sides.
      const code = (await one<any>(pool, 'SELECT public_code FROM cards WHERE id = $1', [pc.id]))!.public_code as string;
      await activateCard(pc.id, { last4: code.slice(-4), pin: PIN }, phys.actor, NO_CTX);
      const shop = byName('Tafara');
      const terms = (await currentLegal(pool)).terms;
      await query(pool, 'UPDATE customers SET merchant_enabled = TRUE, merchant_enabled_at = now(), merchant_enabled_by = $2, merchant_terms_accepted_at = now(), merchant_terms_version = $3, merchant_terms_hash = $4 WHERE id = $1', [shop.customerId, admin.userId, terms.version, termsHash(terms)]);
      for (const [amount, reference] of [[1_850, 'Paint and brushes'], [3_200, 'Cement, 2 bags']] as const) {
        await acceptPayment({ code, amount, pin: PIN, reference }, shop.actor, NO_CTX).catch(() => undefined);
      }
    }
    if (d === 9) {
      const apps: Array<[string, number, number, number]> = [['Tariro', 30_000, 6, 1], ['Blessing', 50_000, 8, 2], ['Kudzai', 20_000, 4, 1], ['Simba', 25_000, 5, 1]];
      for (const [n, amount, term, product] of apps) {
        const c = byName(n);
        const app = await submitApplication({ productId: product, accountId: usd(c).id, amount, termMonths: term, repaymentDay: 28, purpose: pick(['School fees', 'Stock for my stall', 'Home improvements', 'Medical bills']), employer: c.spec.employer, monthsEmployed: c.spec.months, netMonthlyIncome: c.spec.income!, existingObligations: 0, documentIds: [] }, c.actor, NO_CTX);
        await reviewApplication(app.id, 'Income and employment confirmed with the employer', fin1, NO_CTX);
        await decideApplication(app.id, 'APPROVE', { notes: 'Within policy, affordability checked' }, fin2, NO_CTX);
        await issueAgreement(app.id, fin2, NO_CTX);
        loanApps.set(n, app.id);
      }
    }
    if (d === 11) {
      for (const [n, appId] of loanApps) {
        const c = byName(n);
        await acceptAgreement(appId, { typedName: c.spec.name, pin: PIN }, c.actor, NO_CTX);
        await disburseLoan(appId, fin1, NO_CTX);
      }
      skipPayment.add('Kudzai');
    }
    // Everyday life: salaries in, small transfers, withdrawals, card payments.
    if (d > 1 && d % 7 === 2) for (const c of customers.filter((x) => x.spec.tier !== 'TIER1').slice(0, 6)) await mobileIn(c, between(10_000, 45_000));
    const a = pick(customers), b = pick(customers.filter((x) => x !== a));
    if (rand() < 0.75) await send(a, b, between(500, 6_000), pick(['Groceries', 'Rent share', 'School fees', 'Thank you', 'Lunch', 'Transport']));
    if (rand() < 0.5) await withdraw(pick(customers), between(3_500, 8_000)); // never under the smallest withdrawal, US$35
    // Loan repayments on the due date, except the borrower who falls behind.
    const due = await query<any>(pool, `SELECT l.id, c.full_name, l.instalment, s.principal_due - s.principal_paid + s.interest_due - s.interest_paid AS owed, c.id AS cid FROM loan_schedule s JOIN loans l ON l.id = s.loan_id JOIN customers c ON c.id = l.customer_id WHERE l.status = 'ACTIVE' AND s.due_date = $1 AND s.status IN ('SCHEDULED','DUE','PARTIAL')`, [today]);
    for (const row of due) {
      const c = customers.find((x) => x.customerId === row.cid)!;
      const first = c.spec.name.split(' ')[0];
      if (skipPayment.has(first)) continue;
      const bal = (await accountSnapshot(pool, usd(c).id)).available;
      if (bal < Number(row.owed)) await cashIn(c, Number(row.owed) + 2_000, c.spec.name);
      await repayLoan({ loanId: row.id, amount: Number(row.owed), pin: PIN }, c.actor, NO_CTX).catch(() => undefined);
    }
    await runEndOfDay(admin, NO_CTX);
    // Month end: approve and pay the interest run that end of day prepared.
    for (const run of (await listInterestRuns(pool)).filter((r) => r.status === 'DRAFT')) {
      await withTx((tx) => approveInterestRun(tx, run.id, admin, NO_CTX));
      await withTx((tx) => payInterestRun(tx, run.id, admin2, NO_CTX));
    }
  }

  // Today's state: a few things waiting for people, so every queue in the admin portal has something real in it.
  const tafara = byName('Tafara');
  for (let i = 0; i < 3; i++) await cashIn(tafara, 95_000 - i * 1_000, 'Zulu Hardware (shop takings)').catch(() => undefined); // just under the reporting threshold: triggers a structuring alert
  await submitDeposit({ accountId: usd(byName('Chipo')).id, amount: 18_000, channel: 'BANK_TRANSFER', channelReference: 'FBC884201', payerName: 'Chipo Moyo' }, byName('Chipo').actor, NO_CTX);
  await submitDeposit({ accountId: usd(byName('Nomsa')).id, amount: 9_500, channel: 'MOBILE_MONEY', channelReference: 'EC774412', payerName: 'Nomsa Dlamini' }, byName('Nomsa').actor, NO_CTX);
  const rutendo = byName('Rutendo');
  await cashIn(rutendo, 60_000, 'Rutendo Chigumba');
  await otpWrap(rutendo.userId, (otp) => requestWithdrawal({ accountId: usd(rutendo).id, amount: 8_000, method: 'CASH_OFFICE', pin: PIN, otp }, rutendo.actor, NO_CTX));
  const lena = byName('Nomsa');
  await submitApplication({ productId: 1, accountId: usd(lena).id, amount: 15_000, termMonths: 4, repaymentDay: 28, purpose: 'Sewing machine', employer: 'Nyaradzo', monthsEmployed: 8, netMonthlyIncome: 40_000, existingObligations: 0, documentIds: [] }, lena.actor, NO_CTX).catch(() => undefined);
  // The complaints desk: one answered, one still open. Contact details are made-up demonstration ones, so the public pages show how they look.
  await setSetting(pool, 'branding.contact', { email: 'help@demo.tatmaq.test', phone: '+263 242 000 000', whatsapp: null, address: 'Demonstration office, Harare (not a real address)', hours: 'Monday to Friday, 8:00 to 16:30' }, null);
  const answered = await lodgeComplaint({ category: 'CHARGES', subject: 'A charge I did not expect', details: 'I was charged a fee on a transfer and I did not understand why it was taken.' }, byName('Kudzai').actor, NO_CTX);
  await assignComplaint(answered.id, officer.userId, officer, NO_CTX);
  await resolveComplaint(answered.id, { outcome: 'NOT_UPHELD', resolution: 'The charge was correct: a transfer to another customer costs 1% above US$5, which is on Rates and charges and shown before you confirm. We are sorry it was not clear to you, and we explained it to you by phone.' }, officer, NO_CTX);
  await lodgeComplaint({ category: 'WITHDRAWAL', subject: 'My mobile money payout is late', details: 'I asked for US$80.00 to be sent to my EcoCash number three days ago and it has not arrived yet.' }, byName('Blessing').actor, NO_CTX);
  const simba = byName('Simba');
  await requestCard({ accountId: usd(simba).id, type: 'PHYSICAL' }, simba.actor, NO_CTX).catch(() => undefined);
  await withTx((tx) => createApprovalRequest(tx, { type: 'FUND_EXPENSE', title: 'Expense 450.00 USD: Office rent for the month', amount: 45_000, currency: 'USD', payload: { category: '5320', amount: 45_000, currency: 'USD', payee: 'Eastgate Properties', description: 'Office rent for the month' } }, fin1, NO_CTX));
  await injectStatementException(pool, { currency: 'USD', direction: 'DEBIT', amount: 350, description: 'Partner bank monthly service charge' }, admin);
  // Everything that has a ledger entry is matched; only the injected bank charge is left as a real exception to resolve.
  for (const currency of ['USD', 'ZWG'] as const) await withTx((tx) => autoMatch(tx, currency, admin, NO_CTX));
  // One applicant is still waiting for approval, with documents uploaded.
  const pend = await registerCustomer({ type: 'INDIVIDUAL', fullName: 'Tapiwa Marufu', dateOfBirth: '1995-02-14', nationalId: '58-303132-T-07', phone: '0780000010', email: 'tapiwa@demo.tatmaq.test', address: '19 Seke Road, Chitungwiza', nextOfKin: { name: 'Mai Marufu', phone: '0771999999', relationship: 'Mother' }, password: PASSWORD, currencies: ['USD'], acceptedTerms: true }, NO_CTX);
  await withTx(async (tx) => storeDocument(tx, { kind: 'KYC_ID', customerId: pend.customerId, filename: 'id.pdf', data: await sampleDocument('National identity card', ['Name: Tapiwa Marufu', 'ID number: 58-303132-T-07']), uploadedBy: pend.userId, generated: true }));

  await setSetting(pool, 'system.auto_advance', true, null);
  await query(pool, `INSERT INTO system_settings (key, value) VALUES ('demo.hints', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify({
    password: PASSWORD, pin: PIN,
    customers: [{ label: 'Tariro Mutasa (savings, loan, cards)', identifier: 'tariro@demo.tatmaq.test' }, { label: 'Blessing Ncube (savings, loan)', identifier: 'blessing@demo.tatmaq.test' }, { label: 'Tafara Zulu (hardware shop: takes QR card payments)', identifier: 'tafara@demo.tatmaq.test' }, { label: 'Kudzai Mapfumo (loan in arrears)', identifier: 'kudzai@demo.tatmaq.test' }, { label: 'Tapiwa Marufu (application pending)', identifier: 'tapiwa@demo.tatmaq.test' }],
    staff: [{ label: 'Super Administrator', identifier: 'admin@demo.tatmaq.test' }, { label: 'Banking Administrator', identifier: 'officer@demo.tatmaq.test' }, { label: 'Finance Officer', identifier: 'finance@demo.tatmaq.test' }, { label: 'Accountant (second finance officer)', identifier: 'accountant@demo.tatmaq.test' }],
  })]);
  const summary = await one<any>(pool, `SELECT (SELECT count(*) FROM journal_entries) AS entries, (SELECT count(*) FROM customers) AS customers, (SELECT count(*) FROM loans) AS loans`);
  console.log(`Demo ready: ${summary.customers} customers, ${summary.entries} journal entries, ${summary.loans} loans. Business date ${await getBusinessDate(pool)}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seedDemo({ reset: process.argv.includes('--reset') })
    .then(() => pool.end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
