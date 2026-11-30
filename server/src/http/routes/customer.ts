import { Router, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { pool, one, query } from '../../db/pool';
import { config } from '../../config';
import { idempotent } from '../idempotency';
import { COMPLAINT_CATEGORIES, lodgeComplaint, myComplaint, myComplaints } from '../../services/complaints';
import { limiter } from '../ratelimit';
import { intParam, parse, requireActiveCustomer, requireCustomer } from '../middleware';
import { forbidden, notFound, unprocessable } from '../../lib/errors';
import { addDays } from '../../lib/dates';
import { accountTransactions, accountView, assertOwnsAccount, listAccounts, lookupRecipient } from '../../services/accounts';
import { customerByUser, publicProfile, updateOwnProfile } from '../../services/customers';
import { cancelOwnDeposit, listDeposits, simulateChannelConfirmation, submitDeposit } from '../../services/deposits';
import { cancelWithdrawal, listWithdrawals, previewWithdrawal, requestWithdrawal } from '../../services/withdrawals';
import { createTransfer, listTransfers, previewTransfer } from '../../services/transfers';
import { earlyCloseFixedDeposit, openSavingsAccount, savingsOverview } from '../../services/savings';
import { listProducts } from '../../services/products';
import { acceptAgreement, cancelApplication, getApplication, listApplications, listLoanProducts, previewApplication, submitApplication } from '../../services/loans';
import { assertOwnsLoan, getLoan, listLoans, repayLoan, settleLoan, settlementQuote } from '../../services/loanOps';
import { activateCard, listCards, ownedCardTransactions, REPLACEMENT_REASONS, replaceCard, reportCardLost, requestCard, setCardFrozen, setCardLimits, simulateCardAuthorisation } from '../../services/cards';
import { acceptMerchantTerms, acceptPayment, lookupCard, merchantOverview, withQrLimits } from '../../services/qrpay';
import { currentLegal, termsHash } from '../../services/legalDocs';
import { loanStatementPdf } from '../../services/loanStatement';
import { listNotifications, markAllRead, markRead } from '../../services/notifications';
import { DOCUMENT_KINDS, listDocuments, readDocument, storeDocument } from '../../services/documents';
import { accountPeriodSummary, receiptPdf, statementCsv, statementPdf } from '../../services/statements';
import { interestDetail } from '../../services/interest';
import { getLimitPolicy, limitTierFor, outflowUsage } from '../../services/limits';
import { adapters, outboxFor } from '../../adapters';
import { getBusinessDate, getSetting, isSimulation } from '../../services/settings';
import { withTx } from '../../db/pool';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.storage.maxUploadBytes, files: 1 } });
const lookupLimiter = limiter('lookup', 40, 10 * 60_000, 'Too many account look-ups. Please wait a few minutes.');
const complaintLimiter = limiter('complaint', 10, 24 * 60 * 60_000, 'You have sent several complaints today. Please wait, or call us if it is urgent.');
const qrLimiter = limiter('qr', 60, 10 * 60_000, 'Too many card checks. Please wait a few minutes.');

const money = z.number().int().positive().max(1_000_000_000_000);
const pin = z.string().regex(/^\d{4,6}$/, 'Enter your 4 to 6 digit PIN');
const otp = z.string().regex(/^\d{6}$/, 'Enter the 6 digit code').optional();
const CUSTOMER_DOC_KINDS = ['KYC_ID', 'KYC_PASSPORT', 'KYC_PHOTO', 'PROOF_OF_RESIDENCE', 'PAYSLIP', 'DEPOSIT_PROOF', 'LOAN_SUPPORT', 'BUSINESS_REG'] as const;

function sendFile(res: Response, file: { filename: string; buffer?: Buffer; data?: Buffer; mime?: string }, disposition: 'inline' | 'attachment' = 'inline') {
  const body = file.buffer ?? file.data!;
  res.setHeader('Content-Type', file.mime ?? (file.filename.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/pdf'));
  res.setHeader('Content-Disposition', `${disposition}; filename="${file.filename.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(body);
}

export const customerRouter = Router();
customerRouter.use(requireCustomer);

// ----------------------------------------------------------------------------- applicant-safe routes

customerRouter.get('/profile', async (req, res) => {
  const c = await customerByUser(pool, req.auth!.actor.userId);
  const docs = await listDocuments(pool, { customerId: c.id });
  res.json({ profile: publicProfile(c), documents: docs, notificationPrefs: (await one<any>(pool, 'SELECT notification_prefs FROM users WHERE id = $1', [req.auth!.actor.userId]))!.notification_prefs });
});

customerRouter.patch('/profile', async (req, res) => {
  const b = parse(
    z.object({
      address: z.string().min(5).max(250).optional(),
      email: z.string().email().max(120).optional(),
      nextOfKin: z.object({ name: z.string().min(2), phone: z.string().min(7), relationship: z.string().min(2), address: z.string().optional() }).optional(),
      employment: z.object({ employer: z.string().max(120).optional(), jobTitle: z.string().max(120).optional(), employmentType: z.string().max(40).optional(), monthsEmployed: z.number().int().min(0).max(720).optional() }).optional(),
      notificationPrefs: z.object({ sms: z.boolean().optional(), email: z.boolean().optional() }).optional(),
    }),
    req.body,
  );
  await updateOwnProfile(req.auth!.actor.userId, b);
  res.json({ ok: true });
});

// Complaints are open to every signed-in customer, whatever the state of their account: a customer whose account was restricted needs them most.
customerRouter.get('/complaints', async (req, res) => res.json({ complaints: await myComplaints(pool, req.auth!.actor.customerId!) }));
customerRouter.get('/complaints/:id', async (req, res) => res.json({ complaint: await myComplaint(pool, req.auth!.actor.customerId!, intParam(req, 'id')) }));
customerRouter.post('/complaints', complaintLimiter, async (req, res) => {
  const b = parse(z.object({ category: z.enum(COMPLAINT_CATEGORIES), subject: z.string().trim().min(3).max(120), details: z.string().trim().min(10).max(4000), relatedReference: z.string().trim().max(60).optional() }), req.body);
  res.status(201).json(await lodgeComplaint(b, req.auth!.actor, req.ctx));
});

customerRouter.get('/notifications', async (req, res) => {
  res.json({ notifications: await listNotifications(pool, req.auth!.actor.userId, 60, req.query.unread === '1') });
});
customerRouter.post('/notifications/read-all', async (req, res) => {
  await markAllRead(pool, req.auth!.actor.userId);
  res.json({ ok: true });
});
customerRouter.post('/notifications/:id/read', async (req, res) => {
  await markRead(pool, req.auth!.actor.userId, intParam(req, 'id'));
  res.json({ ok: true });
});

customerRouter.post('/documents', upload.single('file'), async (req, res) => {
  if (!req.file) throw unprocessable('Choose a file to upload', 'NO_FILE');
  const kind = parse(z.enum(CUSTOMER_DOC_KINDS), req.body?.kind);
  const doc = await withTx((tx) => storeDocument(tx, { kind, customerId: req.auth!.actor.customerId!, filename: req.file!.originalname, data: req.file!.buffer, uploadedBy: req.auth!.actor.userId }));
  res.status(201).json({ id: doc.id, reference: doc.reference });
});
customerRouter.get('/documents', async (req, res) => {
  res.json({ documents: await listDocuments(pool, { customerId: req.auth!.actor.customerId! }), kinds: DOCUMENT_KINDS.filter((k) => (CUSTOMER_DOC_KINDS as readonly string[]).includes(k)) });
});
customerRouter.get('/documents/:id/download', async (req, res) => {
  const d = await readDocument(intParam(req, 'id'), req.auth!.actor, req.ctx);
  sendFile(res, { filename: d.filename, data: d.data, mime: d.mime });
});

// Demo tools. They are not registered at all where simulation is not allowed, and each one still checks the mode when it runs.
if (config.deployment.allowSimulation) {
  customerRouter.get('/sim/outbox', async (req, res) => {
    if (!(await isSimulation(pool))) throw forbidden('Only available in simulation mode', 'NOT_SIMULATION');
    res.json({ messages: await outboxFor(pool, req.auth!.actor.userId, 25) });
  });
}

// ----------------------------------------------------------------------------- banking routes (approved customers)

const bank = Router();
bank.use(requireActiveCustomer);
customerRouter.use(bank);

bank.get('/overview', async (req, res) => {
  const customerId = req.auth!.actor.customerId!;
  const accounts = await listAccounts(pool, customerId);
  const ledgerIds = accounts.map((a) => a.ledgerAccountId);
  const recent = ledgerIds.length
    ? await query<any>(
        pool,
        `SELECT je.reference, je.entry_type, je.description, je.business_date, je.is_simulated, a.account_number, a.currency, (l.credit - l.debit) AS amount, je.metadata
           FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN accounts a ON a.ledger_account_id = l.ledger_account_id
          WHERE l.ledger_account_id = ANY($1::bigint[]) ORDER BY l.id DESC LIMIT 8`,
        [ledgerIds],
      )
    : [];
  const flows = ledgerIds.length
    ? await query<any>(
        pool,
        `SELECT a.currency, COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type <> 'INTEREST_PAYMENT'), 0)::bigint AS received, COALESCE(SUM(l.debit), 0)::bigint AS sent, COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type = 'INTEREST_PAYMENT'), 0)::bigint AS interest
           FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN accounts a ON a.ledger_account_id = l.ledger_account_id
          WHERE l.ledger_account_id = ANY($1::bigint[]) AND je.business_date > $2 AND je.entry_type NOT IN ('SAVINGS_FUNDING','EARLY_CLOSURE') GROUP BY a.currency`,
        [ledgerIds, addDays(await getBusinessDate(pool), -30)],
      )
    : [];
  const pending = await one<any>(
    pool,
    `SELECT (SELECT count(*) FROM deposits WHERE customer_id = $1 AND status IN ('PENDING_VERIFICATION','VERIFIED')) AS deposits,
            (SELECT count(*) FROM withdrawals WHERE customer_id = $1 AND status IN ('PENDING_APPROVAL','APPROVED')) AS withdrawals,
            (SELECT count(*) FROM loan_applications WHERE customer_id = $1 AND status IN ('SUBMITTED','UNDER_REVIEW','APPROVED','AGREEMENT_ISSUED','ACCEPTED')) AS loan_applications`,
    [customerId],
  );
  const loans = await listLoans(pool, { customerId, status: 'ACTIVE' });
  const customer = await customerByUser(pool, req.auth!.actor.userId);
  res.json({
    accounts, recent: recent.map((r) => ({ reference: r.reference, type: r.entry_type, description: r.description, date: r.business_date, simulated: r.is_simulated, accountNumber: r.account_number, currency: r.currency, amount: Number(r.amount), counterparty: r.metadata?.transfer ? (Number(r.amount) > 0 ? r.metadata.transfer.from : r.metadata.transfer.to) : null })),
    flows30: flows.map((f) => ({ currency: f.currency, received: Number(f.received), sent: Number(f.sent), interest: Number(f.interest) })),
    pending: { deposits: Number(pending.deposits), withdrawals: Number(pending.withdrawals), loanApplications: Number(pending.loan_applications) },
    loans, cards: await listCards(pool, { customerId }), kycTier: customer.kyc_tier,
  });
});

bank.get('/accounts', async (req, res) => {
  res.json({ accounts: await listAccounts(pool, req.auth!.actor.customerId!) });
});
bank.get('/accounts/:id', async (req, res) => {
  const id = intParam(req, 'id');
  await assertOwnsAccount(pool, req.auth!.actor.customerId!, id);
  res.json({ account: await accountView(pool, id) });
});
bank.get('/accounts/:id/transactions', async (req, res) => {
  const id = intParam(req, 'id');
  await assertOwnsAccount(pool, req.auth!.actor.customerId!, id);
  const q = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), type: z.string().max(40).optional(), q: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }), req.query);
  res.json({ transactions: await accountTransactions(pool, id, q) });
});
bank.get('/accounts/:id/summary', async (req, res) => {
  const id = intParam(req, 'id');
  await assertOwnsAccount(pool, req.auth!.actor.customerId!, id);
  const q = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query);
  res.json(await accountPeriodSummary(pool, id, q.from, q.to));
});
bank.get('/accounts/:id/statement', async (req, res) => {
  const id = intParam(req, 'id');
  const q = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), format: z.enum(['pdf', 'csv']).default('pdf') }), req.query);
  if (q.format === 'csv') {
    const f = await statementCsv(id, q.from, q.to, req.auth!.actor, req.ctx);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    return void res.send(f.text);
  }
  const f = await statementPdf(id, q.from, q.to, req.auth!.actor, req.ctx);
  sendFile(res, f, 'attachment');
});

bank.get('/limits', async (req, res) => {
  const customer = await customerByUser(pool, req.auth!.actor.userId);
  const out = [];
  for (const currency of ['USD', 'ZWG'] as const) {
    const policy = await getLimitPolicy(pool, limitTierFor(customer), currency);
    out.push({ ...policy, usedWithdrawal: await outflowUsage(pool, customer.id, currency, 'WITHDRAWAL'), usedTransfer: await outflowUsage(pool, customer.id, currency, 'TRANSFER') });
  }
  res.json({ tier: limitTierFor(customer), limits: out });
});

// deposits
bank.post('/deposits', idempotent(async (req) => {
  const b = parse(z.object({ accountId: z.number().int().positive(), amount: money, channel: z.enum(['BANK_TRANSFER', 'MOBILE_MONEY', 'PARTNER_BANK', 'CASH_OFFICE', 'OTHER']), channelReference: z.string().max(80).optional(), payerName: z.string().max(120).optional(), proofDocumentId: z.number().int().positive().nullish() }), req.body);
  return { status: 201, body: await submitDeposit(b, req.auth!.actor, req.ctx) };
}));
bank.get('/deposits', async (req, res) => {
  res.json({ deposits: await listDeposits(pool, { customerId: req.auth!.actor.customerId!, limit: 60 }) });
});
bank.post('/deposits/:id/cancel', async (req, res) => {
  await cancelOwnDeposit(intParam(req, 'id'), req.auth!.actor, req.ctx);
  res.json({ ok: true });
});
/** Where to send money when there is no payment partner: the safeguarding account recorded at go-live. */
bank.get('/deposit-instructions', async (_req, res) => {
  const settlement = await adapters.payments.settlement(pool);
  const g = await getSetting(pool, 'regulatory.gate');
  const bank = settlement === 'MANUAL' && g.safeguardingBank && g.safeguardingAccountNumber ? { bankName: g.safeguardingBank, accountName: g.safeguardingAccountName, accountNumber: g.safeguardingAccountNumber } : null;
  res.json({ settlement, bank });
});

if (config.deployment.allowSimulation) {
  bank.post('/deposits/:id/simulate-confirm', async (req, res) => {
    const id = intParam(req, 'id');
    const own = await one(pool, 'SELECT 1 FROM deposits WHERE id = $1 AND customer_id = $2', [id, req.auth!.actor.customerId]);
    if (!own) throw notFound('Deposit not found');
    res.json(await simulateChannelConfirmation(id, req.auth!.actor, req.ctx));
  });
}
bank.get('/deposits/:id/receipt', async (req, res) => sendFile(res, await receiptPdf('deposit', intParam(req, 'id'), req.auth!.actor, req.ctx)));

// withdrawals
const withdrawalBody = z.object({
  accountId: z.number().int().positive(), amount: money, method: z.enum(['CASH_OFFICE', 'BANK_TRANSFER', 'MOBILE_MONEY']),
  destination: z.record(z.string(), z.string().max(80)).optional(),
});
bank.post('/withdrawals/preview', async (req, res) => {
  const b = parse(withdrawalBody, req.body);
  res.json(await previewWithdrawal(b, req.auth!.actor));
});
bank.post('/withdrawals', idempotent(async (req) => {
  const b = parse(withdrawalBody.extend({ pin, otp }), req.body);
  return { status: 201, body: await requestWithdrawal(b, req.auth!.actor, req.ctx) };
}));
bank.get('/withdrawals', async (req, res) => {
  res.json({ withdrawals: await listWithdrawals(pool, { customerId: req.auth!.actor.customerId!, limit: 60 }) });
});
bank.post('/withdrawals/:id/cancel', async (req, res) => {
  await cancelWithdrawal(intParam(req, 'id'), req.auth!.actor, req.ctx);
  res.json({ ok: true });
});
bank.get('/withdrawals/:id/receipt', async (req, res) => sendFile(res, await receiptPdf('withdrawal', intParam(req, 'id'), req.auth!.actor, req.ctx)));

// transfers
bank.post('/transfers/lookup', lookupLimiter, async (req, res) => {
  const b = parse(z.object({ accountNumber: z.string().regex(/^\d{10}$/, 'Account numbers have 10 digits'), currency: z.enum(['USD', 'ZWG']).optional() }), req.body);
  const r = await lookupRecipient(pool, b.accountNumber, b.currency);
  res.json({ accountName: r.accountName, accountNumber: r.accountNumber, currency: r.currency });
});
const transferBody = z.object({ fromAccountId: z.number().int().positive(), toAccountNumber: z.string().regex(/^\d{10}$/), amount: money, narrative: z.string().max(80).optional() });
bank.post('/transfers/preview', async (req, res) => {
  const b = parse(transferBody, req.body);
  res.json(await previewTransfer(b, req.auth!.actor));
});
bank.post('/transfers', idempotent(async (req) => {
  const b = parse(transferBody.extend({ pin, otp }), req.body);
  return { status: 201, body: await createTransfer(b, req.auth!.actor, req.ctx) };
}));
bank.get('/transfers', async (req, res) => {
  res.json({ transfers: await listTransfers(pool, { customerId: req.auth!.actor.customerId!, limit: 60 }) });
});
bank.get('/transfers/:id/receipt', async (req, res) => sendFile(res, await receiptPdf('transfer', intParam(req, 'id'), req.auth!.actor, req.ctx)));

// savings
bank.get('/savings/products', async (_req, res) => {
  res.json({ products: (await listProducts(pool, { activeOnly: true })).filter((p) => p.category === 'SAVINGS' || p.category === 'FIXED_TERM') });
});
bank.get('/savings', async (req, res) => {
  res.json({ accounts: await savingsOverview(pool, req.auth!.actor.customerId!) });
});
bank.get('/savings/:id/interest', async (req, res) => {
  const id = intParam(req, 'id');
  await assertOwnsAccount(pool, req.auth!.actor.customerId!, id);
  res.json(await interestDetail(pool, id));
});
bank.post('/savings/open', idempotent(async (req) => {
  const b = parse(z.object({ productId: z.number().int().positive(), fromAccountId: z.number().int().positive().optional(), amount: money.optional(), nickname: z.string().max(60).optional(), pin: pin.optional(), otp }), req.body);
  return { status: 201, body: await openSavingsAccount(b, req.auth!.actor, req.ctx) };
}));
bank.post('/savings/:id/early-close', idempotent(async (req) => {
  const b = parse(z.object({ toAccountId: z.number().int().positive(), pin, otp }), req.body);
  return { body: await earlyCloseFixedDeposit({ accountId: intParam(req, 'id'), ...b }, req.auth!.actor, req.ctx) };
}));

// loans
const applicationBody = z.object({
  productId: z.number().int().positive(), accountId: z.number().int().positive(), amount: money, termMonths: z.number().int().min(1).max(60), repaymentDay: z.number().int().min(1).max(28),
  purpose: z.string().trim().min(3).max(200), employer: z.string().max(120).optional(), employmentType: z.string().max(40).optional(), monthsEmployed: z.number().int().min(0).max(720).optional(),
  netMonthlyIncome: money, existingObligations: z.number().int().min(0).max(1_000_000_000).default(0),
  guarantor: z.object({ name: z.string().min(2), phone: z.string().min(7), relationship: z.string().min(2) }).nullish(), documentIds: z.array(z.number().int().positive()).max(10).default([]),
});
bank.get('/loans/products', async (_req, res) => res.json({ products: await listLoanProducts(pool, true) }));
bank.post('/loans/preview', async (req, res) => res.json(await previewApplication(parse(applicationBody, req.body), req.auth!.actor)));
bank.post('/loans/apply', idempotent(async (req) => ({ status: 201, body: await submitApplication(parse(applicationBody, req.body), req.auth!.actor, req.ctx) })));
bank.get('/loans/applications', async (req, res) => res.json({ applications: await listApplications(pool, { customerId: req.auth!.actor.customerId!, limit: 50 }) }));
bank.get('/loans/applications/:id', async (req, res) => {
  const a = await getApplication(pool, intParam(req, 'id'));
  if (a.customerId !== req.auth!.actor.customerId) throw notFound('Application not found');
  res.json({ application: a });
});
bank.post('/loans/applications/:id/cancel', async (req, res) => {
  await cancelApplication(intParam(req, 'id'), req.auth!.actor, req.ctx);
  res.json({ ok: true });
});
bank.get('/loans/applications/:id/agreement', async (req, res) => {
  const a = await getApplication(pool, intParam(req, 'id'));
  if (a.customerId !== req.auth!.actor.customerId || !a.agreementDocumentId) throw notFound('No agreement is available yet');
  const d = await readDocument(a.agreementDocumentId, req.auth!.actor, req.ctx);
  sendFile(res, { filename: d.filename, data: d.data, mime: d.mime });
});
bank.post('/loans/applications/:id/accept', async (req, res) => {
  const b = parse(z.object({ typedName: z.string().min(3).max(120), pin }), req.body);
  res.json(await acceptAgreement(intParam(req, 'id'), b, req.auth!.actor, req.ctx));
});
bank.get('/loans', async (req, res) => res.json({ loans: await listLoans(pool, { customerId: req.auth!.actor.customerId!, limit: 50 }) }));
bank.get('/loans/:id', async (req, res) => {
  const id = intParam(req, 'id');
  await assertOwnsLoan(pool, req.auth!.actor.customerId!, id);
  const loan = await getLoan(pool, id);
  res.json({ loan, settlement: loan.status === 'ACTIVE' ? await settlementQuote(pool, id) : null });
});
bank.post('/loans/:id/repay', idempotent(async (req) => {
  const b = parse(z.object({ amount: money, pin }), req.body);
  return { body: await repayLoan({ loanId: intParam(req, 'id'), ...b }, req.auth!.actor, req.ctx) };
}));
bank.post('/loans/:id/settle', idempotent(async (req) => {
  const b = parse(z.object({ pin }), req.body);
  return { body: await settleLoan({ loanId: intParam(req, 'id'), ...b }, req.auth!.actor, req.ctx) };
}));
bank.get('/loans/:id/statement', async (req, res) => {
  const id = intParam(req, 'id');
  await assertOwnsLoan(pool, req.auth!.actor.customerId!, id);
  sendFile(res, await loanStatementPdf(id, req.auth!.actor, req.ctx), 'attachment');
});
bank.get('/loans/repayments/:id/receipt', async (req, res) => sendFile(res, await receiptPdf('repayment', intParam(req, 'id'), req.auth!.actor, req.ctx)));

// cards
bank.get('/cards', async (req, res) => {
  const customerId = req.auth!.actor.customerId!;
  res.json({ cards: await withQrLimits(pool, customerId, await listCards(pool, { customerId })) });
});
bank.post('/cards', idempotent(async (req) => {
  // The Reserve Bank's guidelines: no one is enrolled in a card scheme automatically. The customer asks, and confirms they have read the terms.
  const b = parse(z.object({ accountId: z.number().int().positive(), type: z.enum(['PHYSICAL', 'VIRTUAL']), acceptedTerms: z.literal(true, { error: 'Please confirm that you have read the card terms' }) }), req.body);
  const terms = (await currentLegal(pool)).terms;
  return { status: 201, body: await requestCard({ accountId: b.accountId, type: b.type }, req.auth!.actor, req.ctx, undefined, { version: terms.version, hash: termsHash(terms) }) };
}));
bank.post('/cards/:id/activate', async (req, res) => {
  const b = parse(z.object({ last4: z.string().trim().regex(/^[0-9A-Za-z]{4}$/, 'Enter the last 4 characters of the code on your card'), pin }), req.body);
  await activateCard(intParam(req, 'id'), b, req.auth!.actor, req.ctx);
  res.json({ ok: true });
});
bank.post('/cards/:id/freeze', async (req, res) => { await setCardFrozen(intParam(req, 'id'), true, req.auth!.actor, req.ctx); res.json({ ok: true }); });
bank.post('/cards/:id/unfreeze', async (req, res) => { await setCardFrozen(intParam(req, 'id'), false, req.auth!.actor, req.ctx); res.json({ ok: true }); });
bank.post('/cards/:id/lost', async (req, res) => {
  const b = parse(z.object({ orderReplacement: z.boolean().default(false) }), req.body);
  res.json(await reportCardLost(intParam(req, 'id'), b.orderReplacement, req.auth!.actor, req.ctx));
});
bank.post('/cards/:id/replace', async (req, res) => {
  const b = parse(z.object({ reason: z.enum(REPLACEMENT_REASONS) }), req.body);
  res.json(await replaceCard(intParam(req, 'id'), b.reason, req.auth!.actor, req.ctx));
});
bank.post('/cards/:id/limits', async (req, res) => {
  const b = parse(z.object({ dailyPurchase: z.number().int().min(0).nullable(), dailyAtm: z.number().int().min(0).nullable(), onlineEnabled: z.boolean() }), req.body);
  await setCardLimits(intParam(req, 'id'), b, req.auth!.actor, req.ctx);
  res.json({ ok: true });
});
// accepting QR card payments (customers whom staff have allowed to do so)
bank.get('/merchant', async (req, res) => res.json(await merchantOverview(req.auth!.actor)));
bank.post('/merchant/accept', async (req, res) => {
  const b = parse(z.object({ pin }), req.body);
  res.json(await acceptMerchantTerms(b.pin, req.auth!.actor, req.ctx));
});
bank.post('/qr/lookup', qrLimiter, async (req, res) => {
  const b = parse(z.object({ code: z.string().min(8).max(300), amount: money.optional() }), req.body);
  res.json(await lookupCard(b.code, req.auth!.actor, b.amount));
});
bank.post('/qr/pay', qrLimiter, idempotent(async (req) => {
  const b = parse(z.object({ code: z.string().min(8).max(300), amount: money, reference: z.string().trim().max(60).optional(), receivingAccountId: z.number().int().positive().optional(), pin }), req.body);
  return { body: await acceptPayment(b, req.auth!.actor, req.ctx) };
}));
bank.get('/cards/:id/transactions', async (req, res) => res.json({ transactions: await ownedCardTransactions(pool, req.auth!.actor, intParam(req, 'id')) }));
if (config.deployment.allowSimulation) {
  bank.post('/cards/:id/simulate-payment', async (req, res) => {
    const b = parse(z.object({ amount: money, merchant: z.string().min(2).max(60), kind: z.enum(['PURCHASE', 'ATM', 'ONLINE']) }), req.body);
    const cardId = intParam(req, 'id');
    const own = await one(pool, 'SELECT 1 FROM cards WHERE id = $1 AND customer_id = $2', [cardId, req.auth!.actor.customerId]);
    if (!own) throw notFound('Card not found');
    res.json(await simulateCardAuthorisation({ cardId, ...b }, null));
  });
}
