import { Db, one, pool, query, withTx } from '../db/pool';
import { Currency, formatMinor } from '../lib/money';
import { conflict, forbidden, notFound, unprocessable, AppError } from '../lib/errors';
import { nextLoanReference, nextRef } from '../lib/ids';
import { addDays, daysBetween } from '../lib/dates';
import { LoanQuote, quoteLoan } from '../lib/loanMath';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { assertUsable, assertOwnsAccount } from './accounts';
import { credit, debit, lockAccounts, postEntry, accountSnapshot } from './ledger';
import { lendingCapacity } from './fund';
import { notify, notifyStaffWith } from './notifications';
import { canLend } from './gate';
import { assertMoneyOpen, getBusinessDate, getSetting, isSimulation } from './settings';
import { renderLoanAgreement } from './pdf';
import { ownDocumentIds, storeDocument } from './documents';
import { verifyTxnPin } from './auth';

const TIER_RANK: Record<string, number> = { TIER1: 1, TIER2: 2, TIER3: 3, BUSINESS: 3 };

export const loanProductView = (r: any) => ({
  id: r.id, code: r.code, name: r.name, segment: r.segment as 'PRIVATE' | 'CIVIL', currency: r.currency as Currency, monthlyRateBps: r.monthly_rate_bps,
  adminFeeBps: r.admin_fee_bps, minAmount: r.min_amount, maxFirstAmount: r.max_first_amount, firstMultipleX100: r.first_multiple_x100, repeatMultipleX100: r.repeat_multiple_x100,
  minTermMonths: r.min_term_months, maxTermMonths: r.max_term_months, maxDtiBps: r.max_dti_bps, legalDtiCapBps: r.legal_dti_cap_bps,
  minRepaidBpsBeforeNew: r.min_repaid_bps_before_new, minOntimeBeforeNew: r.min_ontime_before_new, maxActiveLoans: r.max_active_loans, lateFeeFlat: r.late_fee_flat,
  requiredKycTier: r.required_kyc_tier, active: r.active, description: r.description,
});

export async function listLoanProducts(db: Db, activeOnly = true) {
  const rows = await query<any>(db, `SELECT * FROM loan_products ${activeOnly ? 'WHERE active' : ''} ORDER BY currency, monthly_rate_bps`);
  return rows.map(loanProductView);
}

async function getProduct(db: Db, id: number) {
  const r = await one<any>(db, 'SELECT * FROM loan_products WHERE id = $1', [id]);
  if (!r) throw notFound('Loan product not found');
  return loanProductView(r);
}

export interface Check {
  code: string;
  label: string;
  pass: boolean;
  severity: 'BLOCK' | 'WARN';
  detail: string;
}

export interface ApplicationInput {
  productId: number;
  accountId: number;
  amount: number;
  termMonths: number;
  repaymentDay: number;
  purpose: string;
  employer?: string;
  employmentType?: string;
  monthsEmployed?: number;
  netMonthlyIncome: number;
  existingObligations: number;
  guarantor?: { name: string; phone: string; relationship: string } | null;
  documentIds?: number[];
}

const usd = (n: number, c: Currency) => formatMinor(n, c);

/** The customer's lending history: what is active, how much is repaid and whether the last instalments were on time. */
export async function loanHistory(db: Db, customerId: number) {
  const loans = await query<any>(db, `SELECT * FROM loans WHERE customer_id = $1 ORDER BY id DESC`, [customerId]);
  const active = loans.find((l) => l.status === 'ACTIVE') ?? null;
  let repaidBps = 0;
  let recentOnTime = 0;
  let overdue = 0;
  if (active) {
    repaidBps = Math.round(((active.principal - active.principal_outstanding) * 10_000) / active.principal);
    const paid = await query<any>(db, `SELECT due_date, paid_on FROM loan_schedule WHERE loan_id = $1 AND status = 'PAID' ORDER BY no DESC LIMIT 12`, [active.id]);
    for (const r of paid) {
      if (r.paid_on && r.paid_on <= r.due_date) recentOnTime++;
      else break;
    }
    overdue = (await one<{ n: number }>(db, `SELECT count(*) AS n FROM loan_schedule WHERE loan_id = $1 AND status = 'OVERDUE'`, [active.id]))!.n;
  }
  return { loans, active, repaidBps, recentOnTime, overdue, writtenOff: loans.filter((l) => l.status === 'WRITTEN_OFF').length, everBorrowed: loans.length > 0 };
}

export async function assessApplication(db: Db, customerId: number, input: ApplicationInput, excludeApplicationId?: number) {
  const customer = await one<any>(db, 'SELECT * FROM customers WHERE id = $1', [customerId]);
  const product = await getProduct(db, input.productId);
  const account = await accountSnapshot(db, input.accountId);
  const history = await loanHistory(db, customerId);
  const today = await getBusinessDate(db);
  const quote = quoteLoan({ principal: input.amount, termMonths: input.termMonths, monthlyRateBps: product.monthlyRateBps, adminFeeBps: product.adminFeeBps, repaymentDay: input.repaymentDay, disbursementDate: today });
  const cur = product.currency;
  const checks: Check[] = [];
  const add = (code: string, label: string, pass: boolean, detail: string, severity: 'BLOCK' | 'WARN' = 'BLOCK') => checks.push({ code, label, pass, severity, detail });

  add('CUSTOMER_ACTIVE', 'Customer is active', customer.status === 'ACTIVE', `Customer status is ${customer.status}`);
  add('ACCOUNT_ACTIVE', 'Account can receive the loan', account.status === 'ACTIVE' && account.currency === cur, account.currency !== cur ? `Account is in ${account.currency}, product is in ${cur}` : `Account status ${account.status}`);
  add('KYC_TIER', `Verification level is ${product.requiredKycTier} or higher`, (TIER_RANK[customer.kyc_tier] ?? 0) >= (TIER_RANK[product.requiredKycTier] ?? 9) && customer.kyc_status === 'VERIFIED', `Customer is ${customer.kyc_tier} (${customer.kyc_status})`);
  add('EMPLOYMENT', 'In current job for at least 6 months', (input.monthsEmployed ?? 0) >= 6, `${input.monthsEmployed ?? 0} months declared`);
  add('AMOUNT_MIN', 'Amount meets the product minimum', input.amount >= product.minAmount, `Minimum is ${usd(product.minAmount, cur)}`);
  const ceiling = await getSetting(db, 'lending.max_effective_monthly_bps');
  add('PRICE_CEILING', `Cost is within the Reserve Bank ceiling of ${(ceiling / 100).toFixed(0)}% a month`, quote.allInMonthlyBps <= ceiling, `Interest and the admin fee together come to ${(quote.allInMonthlyBps / 100).toFixed(2)}% a month`);

  const first = !history.everBorrowed;
  const byMultiple = Math.floor((input.netMonthlyIncome * (first ? product.firstMultipleX100 : product.repeatMultipleX100)) / 100);
  const cap = first ? Math.min(byMultiple, product.maxFirstAmount) : byMultiple;
  add('AMOUNT_CAP', first ? 'First loan is within 1x net pay and the product cap' : 'Repeat loan is within 2x net pay', input.amount <= cap, `Maximum for this customer is ${usd(cap, cur)}`);
  add('TERM', 'Term is within product limits', input.termMonths >= product.minTermMonths && input.termMonths <= product.maxTermMonths, `Allowed ${product.minTermMonths} to ${product.maxTermMonths} months`);

  const monthly = quote.instalment;
  const dti = input.netMonthlyIncome > 0 ? Math.round(((monthly + input.existingObligations) * 10_000) / input.netMonthlyIncome) : 99_999;
  add('AFFORDABILITY', `Total repayments stay within ${product.maxDtiBps / 100}% of net pay`, dti <= product.maxDtiBps, `Instalment ${usd(monthly, cur)} plus existing ${usd(input.existingObligations, cur)} is ${(dti / 100).toFixed(1)}% of net pay`);
  add('LEGAL_CAP', `Below the legal ${product.legalDtiCapBps / 100}% deduction cap`, dti <= product.legalDtiCapBps, `Deductions would be ${(dti / 100).toFixed(1)}% of net pay`);

  let topUpOf: number | null = null;
  if (history.active) {
    const eligible = history.repaidBps >= product.minRepaidBpsBeforeNew && history.recentOnTime >= Math.min(product.minOntimeBeforeNew, history.active.term_months) && history.overdue === 0;
    add('ACTIVE_LOAN', 'Existing loan is at least half repaid with recent instalments on time', eligible, `${(history.repaidBps / 100).toFixed(0)}% repaid, ${history.recentOnTime} recent instalments on time, ${history.overdue} overdue`);
    if (eligible) topUpOf = history.active.id;
  }
  add('ARREARS', 'No overdue instalments', history.overdue === 0, history.overdue ? `${history.overdue} instalment(s) overdue` : 'None overdue');
  add('HISTORY', 'No previous write-offs', history.writtenOff === 0, history.writtenOff ? 'A previous loan was written off' : 'Clean history');
  add('PAYSLIP', 'Proof of income uploaded', (input.documentIds ?? []).length > 0, 'Attach a recent payslip or employer letter', 'WARN');
  add('RISK', 'Customer risk rating is not high', customer.risk_rating !== 'HIGH', `Risk rating ${customer.risk_rating}`, 'WARN');
  const capacity = await lendingCapacity(db, cur, excludeApplicationId);
  add('CAPACITY', 'Within the institution\'s own-funds lending capacity', input.amount <= capacity.available, `Available lending capacity ${capacity.available === Number.MAX_SAFE_INTEGER ? 'not capped' : usd(capacity.available, cur)}`, 'WARN');

  return { customer, product, quote, checks, blocks: checks.filter((c) => !c.pass && c.severity === 'BLOCK'), warnings: checks.filter((c) => !c.pass && c.severity === 'WARN'), maxAmount: cap, dtiBps: dti, topUpOf };
}

const publicQuote = (q: LoanQuote) => ({ ...q, schedule: q.schedule });

/** Loans are offered only while money can move and only under an authorisation that allows lending. */
async function assertLendingOpen() {
  await assertMoneyOpen(pool);
  if (!(await canLend(pool))) throw forbidden('Tatmaq does not offer loans under its current authorisation.', 'LENDING_NOT_AUTHORISED');
}

export async function previewApplication(input: ApplicationInput, actor: Actor) {
  if (!actor.customerId) throw forbidden('Only customers can apply for loans');
  await assertLendingOpen();
  await assertOwnsAccount(pool, actor.customerId, input.accountId);
  const a = await assessApplication(pool, actor.customerId, input);
  return { quote: publicQuote(a.quote), checks: a.checks, eligible: a.blocks.length === 0, maxAmount: a.maxAmount, dtiBps: a.dtiBps, topUp: !!a.topUpOf };
}

export async function submitApplication(input: ApplicationInput, actor: Actor, ctx: RequestCtx) {
  if (!actor.customerId) throw forbidden('Only customers can apply for loans');
  await assertLendingOpen();
  await assertOwnsAccount(pool, actor.customerId, input.accountId);
  const docs = await ownDocumentIds(pool, actor.customerId, input.documentIds ?? []);
  const a = await assessApplication(pool, actor.customerId, { ...input, documentIds: docs });
  if (a.blocks.length) throw new AppError(422, 'LOAN_NOT_ELIGIBLE', `This application does not meet our lending policy: ${a.blocks.map((b) => b.label).join('; ')}.`, { checks: a.checks });
  return withTx(async (tx) => {
    const reference = await nextRef(tx, 'LNA');
    const row = await one<{ id: number }>(
      tx,
      `INSERT INTO loan_applications (reference, customer_id, account_id, product_id, amount, currency, term_months, repayment_day, purpose, employer, employment_type, months_employed,
                                     net_monthly_income, existing_obligations, guarantor, document_ids, assessment, quote, is_simulated)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17::jsonb,$18::jsonb,$19) RETURNING id`,
      [
        reference, actor.customerId, input.accountId, input.productId, input.amount, a.product.currency, input.termMonths, input.repaymentDay, input.purpose, input.employer ?? null,
        input.employmentType ?? null, input.monthsEmployed ?? null, input.netMonthlyIncome, input.existingObligations, JSON.stringify(input.guarantor ?? null), docs,
        JSON.stringify({ checks: a.checks, dtiBps: a.dtiBps, topUpOf: a.topUpOf, maxAmount: a.maxAmount }), JSON.stringify(a.quote), await isSimulation(tx),
      ],
    );
    await audit(tx, { actor, ctx, action: 'LOAN_APPLIED', entityType: 'loan_application', entityId: row!.id, summary: `Loan application ${reference} for ${usd(input.amount, a.product.currency)} over ${input.termMonths} months` });
    await notify(tx, { userId: actor.userId, category: 'LOAN', title: 'Loan application received', body: `Reference ${reference}. We will review it and update you.`, data: { applicationId: row!.id } });
    await notifyStaffWith(tx, 'loans.review', { category: 'LOAN', title: 'New loan application', body: `${a.customer.full_name} applied for ${usd(input.amount, a.product.currency)} (${reference})`, data: { applicationId: row!.id } });
    return { id: row!.id, reference };
  });
}

const appView = (r: any) => ({
  id: r.id, reference: r.reference, customerId: r.customer_id, customerName: r.full_name, customerNumber: r.customer_number, accountId: r.account_id, accountNumber: r.account_number,
  productId: r.product_id, productName: r.product_name, amount: r.amount, approvedAmount: r.approved_amount, currency: r.currency as Currency, termMonths: r.term_months,
  repaymentDay: r.repayment_day, purpose: r.purpose, employer: r.employer, employmentType: r.employment_type, monthsEmployed: r.months_employed, netMonthlyIncome: r.net_monthly_income,
  existingObligations: r.existing_obligations, guarantor: r.guarantor, documentIds: r.document_ids, status: r.status as string, assessment: r.assessment, quote: r.quote,
  reviewerId: r.reviewer_id, reviewNotes: r.review_notes, decidedBy: r.decided_by, decisionNotes: r.decision_notes, decidedAt: r.decided_at, submittedAt: r.submitted_at,
  agreementDocumentId: r.agreement_document_id, acceptedAt: r.accepted_at, simulated: r.is_simulated, loanReference: r.loan_reference ?? null,
});

const APP_SELECT = `SELECT la.*, c.full_name, c.customer_number, a.account_number, p.name AS product_name, l.reference AS loan_reference
                      FROM loan_applications la JOIN customers c ON c.id = la.customer_id JOIN accounts a ON a.id = la.account_id JOIN loan_products p ON p.id = la.product_id
                      LEFT JOIN loans l ON l.application_id = la.id`;

export async function listApplications(db: Db, f: { status?: string; customerId?: number; limit?: number } = {}) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (f.status) { params.push(f.status); where.push(`la.status = $${params.length}`); }
  if (f.customerId) { params.push(f.customerId); where.push(`la.customer_id = $${params.length}`); }
  params.push(Math.min(f.limit ?? 100, 300));
  return (await query<any>(db, `${APP_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY la.id DESC LIMIT $${params.length}`, params)).map(appView);
}

export async function getApplication(db: Db, id: number) {
  const r = await one<any>(db, `${APP_SELECT} WHERE la.id = $1`, [id]);
  if (!r) throw notFound('Application not found');
  return appView(r);
}

export async function reviewApplication(id: number, notes: string, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const app = await one<any>(tx, 'SELECT * FROM loan_applications WHERE id = $1 FOR UPDATE', [id]);
    if (!app) throw notFound('Application not found');
    if (!['SUBMITTED', 'UNDER_REVIEW'].includes(app.status)) throw conflict('This application is no longer in review', 'BAD_STATE');
    const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [app.customer_id]);
    if (customer.user_id === actor.userId) throw forbidden('You cannot review your own loan application', 'SELF_APPROVAL');
    const input: ApplicationInput = {
      productId: app.product_id, accountId: app.account_id, amount: app.amount, termMonths: app.term_months, repaymentDay: app.repayment_day, purpose: app.purpose, employer: app.employer,
      monthsEmployed: app.months_employed, netMonthlyIncome: app.net_monthly_income, existingObligations: app.existing_obligations, documentIds: app.document_ids,
    };
    const a = await assessApplication(tx, app.customer_id, input, id);
    await query(tx, `UPDATE loan_applications SET status = 'UNDER_REVIEW', reviewer_id = $2, reviewed_at = now(), review_notes = $3, assessment = $4::jsonb WHERE id = $1`, [id, actor.userId, notes, JSON.stringify({ checks: a.checks, dtiBps: a.dtiBps, topUpOf: a.topUpOf, maxAmount: a.maxAmount })]);
    await audit(tx, { actor, ctx, action: 'LOAN_REVIEWED', entityType: 'loan_application', entityId: id, summary: `Reviewed ${app.reference}: ${a.blocks.length} blocking issue(s), ${a.warnings.length} warning(s)`, after: { notes } });
    return { blocks: a.blocks, warnings: a.warnings };
  });
}

export async function decideApplication(id: number, decision: 'APPROVE' | 'REJECT', input: { notes: string; approvedAmount?: number }, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const app = await one<any>(tx, 'SELECT * FROM loan_applications WHERE id = $1 FOR UPDATE', [id]);
    if (!app) throw notFound('Application not found');
    if (app.status !== 'UNDER_REVIEW') throw conflict('The application must be reviewed before a decision', 'BAD_STATE');
    const customer = await one<any>(tx, 'SELECT user_id, full_name FROM customers WHERE id = $1', [app.customer_id]);
    if (customer.user_id === actor.userId) throw forbidden('You cannot decide your own loan application', 'SELF_APPROVAL');
    if (app.reviewer_id === actor.userId) throw forbidden('A different person from the reviewer must make the decision (four-eyes rule)', 'SELF_APPROVAL');
    if (decision === 'REJECT') {
      await query(tx, `UPDATE loan_applications SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_notes = $3 WHERE id = $1`, [id, actor.userId, input.notes]);
      await audit(tx, { actor, ctx, action: 'LOAN_REJECTED', entityType: 'loan_application', entityId: id, summary: `Rejected ${app.reference}: ${input.notes}` });
      await notify(tx, { userId: customer.user_id, category: 'LOAN', title: 'Loan application update', body: `We could not approve ${app.reference}: ${input.notes}.`, sms: true, data: { applicationId: id } });
      return { status: 'REJECTED' as const };
    }
    const amount = input.approvedAmount ?? app.amount;
    if (amount > app.amount || amount <= 0) throw unprocessable('The approved amount cannot exceed the amount requested', 'BAD_AMOUNT');
    const thresholds = (await getSetting(tx, 'approval.thresholds'))[app.currency];
    if (amount > thresholds.loan && !actor.permissions.has('*') && !actor.permissions.has('loans.approve_large')) {
      throw forbidden(`Loans above ${usd(thresholds.loan, app.currency)} need the Super Administrator`, 'NEEDS_SENIOR_APPROVAL');
    }
    const blocks = (app.assessment?.checks ?? []).filter((c: Check) => !c.pass && c.severity === 'BLOCK');
    if (blocks.length) throw unprocessable(`Resolve the blocking checks first: ${blocks.map((b: Check) => b.label).join('; ')}`, 'BLOCKING_CHECKS');
    await query(tx, `UPDATE loan_applications SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_notes = $3, approved_amount = $4 WHERE id = $1`, [id, actor.userId, input.notes, amount]);
    await audit(tx, { actor, ctx, action: 'LOAN_APPROVED', entityType: 'loan_application', entityId: id, summary: `Approved ${app.reference} for ${usd(amount, app.currency)}` });
    await notify(tx, { userId: customer.user_id, category: 'LOAN', title: 'Loan approved', body: `Good news: ${app.reference} is approved for ${usd(amount, app.currency)}. Your agreement will be ready to sign shortly.`, sms: true, data: { applicationId: id } });
    return { status: 'APPROVED' as const };
  });
}

async function agreementFor(tx: Db, app: any, signature: { typedName: string; signedAt: Date; ip?: string | null } | null, loanReference: string | null) {
  const customer = await one<any>(tx, 'SELECT * FROM customers WHERE id = $1', [app.customer_id]);
  const product = await getProduct(tx, app.product_id);
  const q: LoanQuote = app.quote;
  return renderLoanAgreement({
    reference: `AGR-${app.reference}`, loanReference, customerName: customer.full_name, customerNumber: customer.customer_number, nationalId: customer.national_id, address: customer.address,
    productName: product.name, currency: app.currency, principal: q.principal, termMonths: q.termMonths, monthlyRateBps: q.monthlyRateBps, adminFee: q.adminFee, instalment: q.instalment,
    totalInterest: q.totalInterest, totalRepayable: q.totalRepayable, totalCost: q.totalCost, aprBps: q.aprBps, allInMonthlyBps: q.allInMonthlyBps, firstDueDate: q.firstDueDate, maturityDate: q.maturityDate,
    repaymentDay: app.repayment_day, schedule: q.schedule, signature, simulated: app.is_simulated, generatedAt: new Date(),
  });
}

/** Locks the approved amount and schedule into an agreement the customer can read and sign. Valid for 7 days. */
export async function issueAgreement(id: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const app = await one<any>(tx, 'SELECT * FROM loan_applications WHERE id = $1 FOR UPDATE', [id]);
    if (!app) throw notFound('Application not found');
    if (!['APPROVED', 'AGREEMENT_ISSUED'].includes(app.status)) throw conflict('Only approved applications can have an agreement issued', 'BAD_STATE');
    const product = await getProduct(tx, app.product_id);
    const today = await getBusinessDate(tx);
    const principal = app.approved_amount ?? app.amount;
    const quote = quoteLoan({ principal, termMonths: app.term_months, monthlyRateBps: product.monthlyRateBps, adminFeeBps: product.adminFeeBps, repaymentDay: app.repayment_day, disbursementDate: today });
    const withQuote = { ...app, quote: { ...quote, issuedOn: today, validUntil: addDays(today, 7) } };
    const pdf = await agreementFor(tx, withQuote, null, null);
    const doc = await storeDocument(tx, { kind: 'AGREEMENT', customerId: app.customer_id, relatedType: 'loan_application', relatedId: id, filename: `agreement-${app.reference}.pdf`, data: pdf, uploadedBy: actor.userId, generated: true });
    await query(tx, `UPDATE loan_applications SET status = 'AGREEMENT_ISSUED', quote = $2::jsonb, agreement_document_id = $3 WHERE id = $1`, [id, JSON.stringify(withQuote.quote), doc.id]);
    const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [app.customer_id]);
    await audit(tx, { actor, ctx, action: 'LOAN_AGREEMENT_ISSUED', entityType: 'loan_application', entityId: id, summary: `Agreement ${doc.reference} issued for ${app.reference}` });
    await notify(tx, { userId: customer.user_id, category: 'LOAN', title: 'Your loan agreement is ready', body: `Read the key facts and sign ${app.reference} in the app within 7 days.`, sms: true, data: { applicationId: id } });
    return { documentId: doc.id };
  });
}

export async function acceptAgreement(id: number, input: { typedName: string; pin: string }, actor: Actor, ctx: RequestCtx) {
  if (!actor.customerId) throw forbidden('Only the borrower can sign');
  await verifyTxnPin(actor.userId, input.pin);
  return withTx(async (tx) => {
    const app = await one<any>(tx, 'SELECT * FROM loan_applications WHERE id = $1 AND customer_id = $2 FOR UPDATE', [id, actor.customerId]);
    if (!app) throw notFound('Application not found');
    if (app.status !== 'AGREEMENT_ISSUED') throw conflict('There is no agreement waiting for your signature', 'BAD_STATE');
    const today = await getBusinessDate(tx);
    if (app.quote.validUntil < today) throw conflict('This agreement has expired. Ask us to issue a new one.', 'AGREEMENT_EXPIRED');
    const customer = await one<any>(tx, 'SELECT full_name FROM customers WHERE id = $1', [actor.customerId]);
    const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
    if (norm(input.typedName) !== norm(customer.full_name)) throw unprocessable('Type your full name exactly as it appears on the agreement', 'NAME_MISMATCH');
    const unsigned = await one<any>(tx, 'SELECT sha256 FROM documents WHERE id = $1', [app.agreement_document_id]);
    const signedAt = new Date();
    await query(
      tx,
      `INSERT INTO signatures (document_id, subject_type, subject_id, signer_user_id, method, typed_name, doc_sha256, ip, user_agent) VALUES ($1,'LOAN_AGREEMENT',$2,$3,'PIN_CONFIRMATION',$4,$5,$6,$7)`,
      [app.agreement_document_id, id, actor.userId, input.typedName.trim(), unsigned.sha256, ctx.ip ?? null, ctx.userAgent?.slice(0, 240) ?? null],
    );
    const pdf = await agreementFor(tx, app, { typedName: input.typedName.trim(), signedAt, ip: ctx.ip }, null);
    const signedDoc = await storeDocument(tx, { kind: 'AGREEMENT', customerId: actor.customerId ?? null, relatedType: 'loan_application', relatedId: id, filename: `agreement-${app.reference}-signed.pdf`, data: pdf, uploadedBy: actor.userId, generated: true });
    await query(tx, `UPDATE loan_applications SET status = 'ACCEPTED', accepted_at = now(), agreement_document_id = $2 WHERE id = $1`, [id, signedDoc.id]);
    await audit(tx, { actor, ctx, action: 'LOAN_AGREEMENT_SIGNED', entityType: 'loan_application', entityId: id, summary: `${app.reference} agreement signed electronically (document hash ${unsigned.sha256.slice(0, 12)})` });
    await notifyStaffWith(tx, 'loans.disburse', { category: 'LOAN', title: 'Loan ready to disburse', body: `${app.reference} has been signed by the borrower.`, data: { applicationId: id } });
    return { documentId: signedDoc.id };
  });
}

/**
 * Pays the loan out. Funded from the institution's own money: the loan is checked against own-funds lending capacity and
 * the safeguarded customer account is topped up from operating cash so the new balance is backed by the lender's funds,
 * never by other customers' deposits.
 */
export async function disburseLoan(id: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const app = await one<any>(tx, 'SELECT * FROM loan_applications WHERE id = $1 FOR UPDATE', [id]);
    if (!app) throw notFound('Application not found');
    if (app.status !== 'ACCEPTED') throw conflict('Only signed applications can be disbursed', 'BAD_STATE');
    const customer = await one<any>(tx, 'SELECT * FROM customers WHERE id = $1', [app.customer_id]);
    if (customer.user_id === actor.userId) throw forbidden('You cannot disburse your own loan', 'SELF_APPROVAL');
    if (app.decided_by === actor.userId && !actor.permissions.has('*')) throw forbidden('A different person from the approver should disburse the loan', 'SELF_APPROVAL');
    const today = await getBusinessDate(tx);
    const q: LoanQuote & { validUntil: string } = app.quote;
    if (q.validUntil < today) throw conflict('The agreement has expired. Issue a new one.', 'AGREEMENT_EXPIRED');
    if (daysBetween(today, q.firstDueDate) < 7) throw conflict('The first due date is now too close. Issue a new agreement.', 'AGREEMENT_EXPIRED');
    const principal = app.approved_amount ?? app.amount;
    const cur: Currency = app.currency;

    const locked = await lockAccounts(tx, [app.account_id]);
    const acc = locked.get(app.account_id)!;
    assertUsable(acc, 'CREDIT');
    const cap = await lendingCapacity(tx, cur, id);
    if (principal > cap.available) throw conflict(`Lending capacity is ${usd(cap.available, cur)}, below this loan. Add capital before disbursing.`, 'NO_CAPACITY');
    if (principal > cap.ownCash && !cap.depositFunded) throw conflict(`Operating cash is ${usd(cap.ownCash, cur)}, below this loan.`, 'INSUFFICIENT_LIQUIDITY');

    const reference = await nextLoanReference(tx);
    const loan = await one<any>(
      tx,
      `INSERT INTO loans (reference, application_id, customer_id, account_id, product_id, currency, principal, monthly_rate_bps, term_months, admin_fee, instalment, repayment_day,
                          total_interest, apr_bps, first_due_date, maturity_date, principal_outstanding, disbursed_on, is_simulated)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$7,$17,$18) RETURNING id`,
      [reference, id, app.customer_id, app.account_id, app.product_id, cur, principal, q.monthlyRateBps, q.termMonths, q.adminFee, q.instalment, app.repayment_day, q.totalInterest, q.aprBps, q.firstDueDate, q.maturityDate, today, app.is_simulated],
    );
    for (const r of q.schedule) {
      await query(tx, `INSERT INTO loan_schedule (loan_id, no, due_date, principal_due, interest_due) VALUES ($1,$2,$3,$4,$5)`, [loan.id, r.no, r.dueDate, r.principal, r.interest]);
    }
    const receivable = await sys(tx, '1100', cur);
    const disb = await postEntry(tx, {
      entryType: 'LOAN_DISBURSEMENT', description: `Loan ${reference} disbursed to ${customer.full_name}`, currency: cur, refPrefix: 'LDB', createdBy: actor.userId, approvedBy: app.decided_by,
      sourceType: 'LOAN', sourceId: loan.id, idempotencyKey: `loan-disbursement:${loan.id}`,
      lines: [debit(receivable, principal, `Principal ${reference}`), credit(acc.ledgerAccountId, principal, `Loan proceeds ${reference}`)], metadata: { loanReference: reference, principal },
    });
    // The new deposit balance must be backed by the lender's own money, not other customers' funds.
    await postEntry(tx, {
      entryType: 'SAFEGUARD_TOPUP', description: `Own funds placed in safeguarded account to back loan ${reference}`, currency: cur, refPrefix: 'SGT', createdBy: actor.userId,
      lines: [debit(await sys(tx, '1010', cur), principal), credit(await sys(tx, '1020', cur), principal)], metadata: { loanReference: reference },
    });
    if (q.adminFee > 0) {
      await postEntry(tx, {
        entryType: 'LOAN_FEE', description: `Admin fee for loan ${reference}`, currency: cur, refPrefix: 'FEE', createdBy: actor.userId, sourceType: 'LOAN', sourceId: loan.id,
        lines: [debit(acc.ledgerAccountId, q.adminFee), credit(await sys(tx, '4230', cur), q.adminFee)], metadata: { loanReference: reference },
      });
    }
    await query(tx, 'UPDATE loans SET disbursement_entry_id = $2 WHERE id = $1', [loan.id, disb.id]);
    await query(tx, `UPDATE loan_applications SET status = 'DISBURSED' WHERE id = $1`, [id]);
    if (app.assessment?.topUpOf) {
      const { settleLoanInTx } = await import('./loanOps');
      await settleLoanInTx(tx, app.assessment.topUpOf, acc.id, actor.userId, 'Settled from the proceeds of a new loan (top-up)');
    }
    await audit(tx, { actor, ctx, action: 'LOAN_DISBURSED', entityType: 'loan', entityId: loan.id, summary: `${reference} disbursed: ${usd(principal, cur)} to account ${acc.accountNumber}` });
    await notify(tx, { userId: customer.user_id, category: 'LOAN', title: 'Loan paid out', body: `${usd(principal, cur)} was added to account ${acc.accountNumber}. First instalment of ${usd(q.instalment, cur)} is due ${q.firstDueDate}.`, sms: true, data: { loanId: loan.id } });
    return { loanId: loan.id as number, reference };
  });
}

export async function cancelApplication(id: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const app = await one<any>(tx, 'SELECT * FROM loan_applications WHERE id = $1 FOR UPDATE', [id]);
    if (!app || app.customer_id !== actor.customerId) throw notFound('Application not found');
    if (!['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'AGREEMENT_ISSUED'].includes(app.status)) throw conflict('This application can no longer be cancelled', 'BAD_STATE');
    await query(tx, `UPDATE loan_applications SET status = 'CANCELLED' WHERE id = $1`, [id]);
    await audit(tx, { actor, ctx, action: 'LOAN_APPLICATION_CANCELLED', entityType: 'loan_application', entityId: id, summary: `Customer cancelled ${app.reference}` });
  });
}
