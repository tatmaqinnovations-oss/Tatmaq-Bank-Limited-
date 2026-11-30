import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { Currency } from '../../lib/money';
import { pool, one, query, withTx } from '../../db/pool';
import { intParam, parse, requireMfa, requirePermission, requireStaff } from '../middleware';
import { AppError, badRequest, forbidden, notFound, unauthorized, unprocessable } from '../../lib/errors';
import { accountTransactions, accountView, listAccounts } from '../../services/accounts';
import { adminDashboard } from '../../services/dashboard';
import { approveCustomer, applyCustomerStatus, getCustomer, publicProfile, rejectCustomer, searchCustomers, verifyKyc } from '../../services/customers';
import { approveDeposit, getDeposit, listDeposits, recordCashDeposit, rejectDeposit, verifyDeposit } from '../../services/deposits';
import { approveWithdrawal, listWithdrawals, processCashWithdrawal, processManualPayout, rejectWithdrawal } from '../../services/withdrawals';
import { listTransfers } from '../../services/transfers';
import { decideApplication, disburseLoan, getApplication, issueAgreement, listApplications, listLoanProducts, reviewApplication } from '../../services/loans';
import { getLoan, listLoans } from '../../services/loanOps';
import { loanStatementPdf } from '../../services/loanStatement';
import { requestOverdraftChange } from '../../services/overdraft';
import { listProducts } from '../../services/products';
import { approveInterestRun, cancelInterestRun, createInterestRun, getInterestRun, interestDetail, listInterestRuns, payInterestRun } from '../../services/interest';
import { fundMovements, fundSummary } from '../../services/fund';
import { EXPENSE_CATEGORIES } from '../../services/chart';
import { cancelApproval, createApprovalRequest, decideApproval, listApprovals } from '../../services/approvals';
import { RBZ_RULES } from '../../services/fees';
import { loanPriceGuard, reviewPricing, withChanges } from '../../services/pricing';
import { approveCard, listCards, printCard, rejectCard, simulateCardAuthorisation, staffView } from '../../services/cards';
import { cardPaymentsStatus, setCardPaymentsEnabled, setMerchant } from '../../services/qrpay';
import { addComplaintUpdate, assignComplaint, COMPLAINT_CATEGORIES, COMPLAINT_CHANNELS, COMPLAINT_OUTCOMES, complaintOfficers, getComplaint, listComplaints, markEscalated, recordComplaint, resolveComplaint } from '../../services/complaints';
import { REPORT_LIST, reportToCsv, runReport } from '../../services/reports';
import { approveReconciliation, autoMatch, createReconciliationRecord, injectStatementException, listReconciliations, listStatementLines, resolveLine, settlementReport } from '../../services/recon';
import { importStatement, listImports } from '../../services/statementImport';
import { verifyTotpCode } from '../../services/totp';
import { systemHealth } from '../../services/system';
import { runDailyJobs } from '../../ops/jobs';
import { listAlerts, reviewAlert } from '../../services/compliance';
import { verifyAuditChain } from '../../services/audit';
import { createStaff, listStaff, resetStaffAuthenticator, resetStaffPassword, setStaffRoles, setStaffStatus } from '../../services/staff';
import { loadRoleDefinitions, PERMISSIONS, planRoleChange, RESERVED_PERMISSIONS, ROLES } from '../../services/rbac';
import { gateStatus, setRegistrationOpen, updateGateEvidence, LICENCE_TYPES } from '../../services/gate';
import { assertCanGoLive, requestGoLive } from '../../services/goLive';
import { legalForEditing, publishLegal } from '../../services/legalPublish';
import { getBusinessDate, getMode, getSetting, isSimulation, setSetting } from '../../services/settings';
import { advanceDays } from '../../services/eod';
import { simulateChannelConfirmation } from '../../services/deposits';
import { readDocument, storeDocument, listDocuments, DOCUMENT_KINDS } from '../../services/documents';
import { accountPeriodSummary, receiptPdf, statementCsv, statementPdf } from '../../services/statements';
import { listNotifications, markAllRead, markRead } from '../../services/notifications';
import { audit } from '../../services/audit';
import { adapterStatus } from '../../adapters';
import { Actor } from '../../types';
import { config } from '../../config';
import { backupDue, createBackup, listBackups, reverifyBackup } from '../../ops/backup';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.storage.maxUploadBytes, files: 1 } });
const money = z.number().int().positive().max(1_000_000_000_000);
const currency = z.enum(['USD', 'ZWG']);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const pinField = z.string().regex(/^\d{4,6}$/);

function sendFile(res: Response, file: { filename: string; buffer?: Buffer; data?: Buffer; mime?: string }, disposition: 'inline' | 'attachment' = 'inline') {
  res.setHeader('Content-Type', file.mime ?? (file.filename.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/pdf'));
  res.setHeader('Content-Disposition', `${disposition}; filename="${file.filename.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.buffer ?? file.data!);
}

export const adminRouter = Router();
adminRouter.use(requireStaff, requireMfa);

const cur = (req: { query: any }): Currency => (req.query.currency === 'ZWG' ? 'ZWG' : 'USD');

// ----------------------------------------------------------------------------- dashboard & notifications

adminRouter.get('/dashboard', requirePermission('reports.view'), async (req, res) => res.json(await adminDashboard(pool, cur(req))));
adminRouter.get('/notifications', async (req, res) => res.json({ notifications: await listNotifications(pool, req.auth!.actor.userId, 60, req.query.unread === '1') }));
adminRouter.post('/notifications/read-all', async (req, res) => { await markAllRead(pool, req.auth!.actor.userId); res.json({ ok: true }); });
adminRouter.post('/notifications/:id/read', async (req, res) => { await markRead(pool, req.auth!.actor.userId, intParam(req, 'id')); res.json({ ok: true }); });

// ----------------------------------------------------------------------------- customers

adminRouter.get('/customers', requirePermission('customers.view'), async (req, res) => {
  const q = parse(z.object({ q: z.string().max(60).optional(), status: z.string().max(30).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }), req.query);
  res.json({ customers: await searchCustomers(pool, q) });
});

adminRouter.get('/customers/:id', requirePermission('customers.view'), async (req, res) => {
  const id = intParam(req, 'id');
  const c = await getCustomer(pool, id);
  const [accounts, documents, loans, deposits, alerts, cards] = await Promise.all([
    listAccounts(pool, id), listDocuments(pool, { customerId: id }), listLoans(pool, { customerId: id }), listDeposits(pool, { customerId: id, limit: 10 }),
    query<any>(pool, 'SELECT id, rule_code, severity, status, created_at FROM suspicious_alerts WHERE customer_id = $1 ORDER BY id DESC LIMIT 10', [id]), listCards(pool, { customerId: id }).then((cs) => cs.map(staffView)),
  ]);
  const approver = c.approved_by ? await one<any>(pool, 'SELECT full_name FROM employees WHERE user_id = $1', [c.approved_by]) : null;
  const user = await one<any>(pool, 'SELECT status, last_login_at, mfa_required FROM users WHERE id = $1', [c.user_id]);
  res.json({ profile: publicProfile(c), approvedBy: approver?.full_name ?? null, user: { status: user.status, lastLoginAt: user.last_login_at }, accounts, documents, loans, deposits, alerts, cards, statusReason: c.status_reason });
});

adminRouter.post('/customers/:id/kyc', requirePermission('kyc.verify'), async (req, res) => {
  const b = parse(z.object({ tier: z.enum(['TIER1', 'TIER2', 'TIER3', 'BUSINESS']), riskRating: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(), notes: z.string().max(500).optional() }), req.body);
  await withTx((tx) => verifyKyc(tx, intParam(req, 'id'), b, req.auth!.actor, req.ctx));
  res.json({ ok: true });
});
adminRouter.post('/customers/:id/approve', requirePermission('customers.approve'), async (req, res) => {
  const b = parse(z.object({ currencies: z.array(currency).optional() }), req.body ?? {});
  res.json(await withTx((tx) => approveCustomer(tx, intParam(req, 'id'), req.auth!.actor, req.ctx, b)));
});
adminRouter.post('/customers/:id/reject', requirePermission('customers.approve'), async (req, res) => {
  const b = parse(z.object({ reason: z.string().min(5).max(300) }), req.body);
  await withTx((tx) => rejectCustomer(tx, intParam(req, 'id'), b.reason, req.auth!.actor, req.ctx));
  res.json({ ok: true });
});
adminRouter.post('/customers/:id/status', requirePermission('accounts.restrict'), async (req, res) => {
  const b = parse(z.object({ status: z.enum(['SUSPENDED', 'RESTRICTED', 'ACTIVE', 'CLOSED']), reason: z.string().min(5).max(300) }), req.body);
  const id = intParam(req, 'id');
  const actor = req.auth!.actor;
  if (b.status === 'SUSPENDED' || b.status === 'RESTRICTED') {
    // Protective actions take effect at once; lifting or closing needs a second person.
    await withTx((tx) => applyCustomerStatus(tx, id, b.status as 'SUSPENDED' | 'RESTRICTED', b.reason, actor, req.ctx));
    return void res.json({ applied: true });
  }
  const c = await getCustomer(pool, id);
  const r = await withTx((tx) => createApprovalRequest(tx, { type: 'CUSTOMER_STATUS', title: `${b.status === 'CLOSED' ? 'Close' : 'Reinstate'} customer ${c.full_name}`, payload: { customerId: id, status: b.status, reason: b.reason } }, actor, req.ctx));
  res.status(202).json({ applied: false, approval: r });
});
adminRouter.post('/customers/:id/documents', requirePermission('customers.manage'), upload.single('file'), async (req, res) => {
  if (!req.file) throw notFound('Choose a file to upload');
  const kind = parse(z.enum(DOCUMENT_KINDS), req.body?.kind);
  const doc = await withTx((tx) => storeDocument(tx, { kind, customerId: intParam(req, 'id'), filename: req.file!.originalname, data: req.file!.buffer, uploadedBy: req.auth!.actor.userId }));
  res.status(201).json(doc);
});
adminRouter.get('/documents/:id/download', requirePermission('customers.view', 'loans.view', 'deposits.view', 'kyc.verify'), async (req, res) => {
  const d = await readDocument(intParam(req, 'id'), req.auth!.actor, req.ctx);
  sendFile(res, { filename: d.filename, data: d.data, mime: d.mime });
});

// ----------------------------------------------------------------------------- accounts & statements

adminRouter.get('/accounts/:id', requirePermission('accounts.view'), async (req, res) => {
  const id = intParam(req, 'id');
  res.json({ account: await accountView(pool, id), transactions: await accountTransactions(pool, id, { limit: 100 }) });
});
adminRouter.get('/accounts/:id/summary', requirePermission('accounts.view', 'reports.view'), async (req, res) => {
  const q = parse(z.object({ from: date, to: date }), req.query);
  res.json(await accountPeriodSummary(pool, intParam(req, 'id'), q.from, q.to));
});
adminRouter.get('/accounts/:id/interest', requirePermission('accounts.view', 'reports.view'), async (req, res) => res.json(await interestDetail(pool, intParam(req, 'id'))));
adminRouter.post('/accounts/:id/overdraft', requirePermission('overdrafts.manage'), async (req, res) => {
  const b = parse(z.object({ limit: z.number().int().min(0).max(1_000_000_000), reason: z.string().trim().min(10).max(300) }), req.body);
  res.status(202).json(await withTx((tx) => requestOverdraftChange(tx, { accountId: intParam(req, 'id'), ...b }, req.auth!.actor, req.ctx)));
});
adminRouter.get('/accounts/:id/statement', requirePermission('accounts.view', 'reports.view'), async (req, res) => {
  const q = parse(z.object({ from: date, to: date, format: z.enum(['pdf', 'csv']).default('pdf') }), req.query);
  const id = intParam(req, 'id');
  if (q.format === 'csv') {
    const f = await statementCsv(id, q.from, q.to, req.auth!.actor, req.ctx);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    return void res.send(f.text);
  }
  sendFile(res, await statementPdf(id, q.from, q.to, req.auth!.actor, req.ctx), 'attachment');
});

adminRouter.get('/journal', requirePermission('reports.view', 'transfers.view'), async (req, res) => {
  const q = parse(z.object({ type: z.string().max(40).optional(), q: z.string().max(60).optional(), from: date.optional(), to: date.optional(), currency: currency.optional(), limit: z.coerce.number().int().min(1).max(300).default(100), offset: z.coerce.number().int().min(0).default(0) }), req.query);
  const params: unknown[] = [];
  const where: string[] = [];
  if (q.type) { params.push(q.type); where.push(`je.entry_type = $${params.length}`); }
  if (q.currency) { params.push(q.currency); where.push(`je.currency = $${params.length}`); }
  if (q.from) { params.push(q.from); where.push(`je.business_date >= $${params.length}`); }
  if (q.to) { params.push(q.to); where.push(`je.business_date <= $${params.length}`); }
  if (q.q) { params.push(`%${q.q}%`); where.push(`(je.reference ILIKE $${params.length} OR je.description ILIKE $${params.length})`); }
  params.push(q.limit, q.offset);
  const rows = await query<any>(
    pool,
    `SELECT je.id, je.reference, je.entry_type, je.description, je.currency, je.business_date, je.posted_at, je.is_simulated, je.reverses_entry_id,
            (SELECT COALESCE(SUM(credit),0) FROM ledger_lines WHERE entry_id = je.id)::bigint AS amount,
            EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_entry_id = je.id) AS reversed
       FROM journal_entries je ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY je.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const types = await query<{ entry_type: string }>(pool, 'SELECT DISTINCT entry_type FROM journal_entries ORDER BY 1');
  res.json({ entries: rows.map((r) => ({ id: r.id, reference: r.reference, type: r.entry_type, description: r.description, currency: r.currency, date: r.business_date, postedAt: r.posted_at, simulated: r.is_simulated, amount: Number(r.amount), isReversal: !!r.reverses_entry_id, reversed: r.reversed })), types: types.map((t) => t.entry_type) });
});
adminRouter.get('/chart', requirePermission('reports.view', 'adjustments.create'), async (req, res) => {
  const rows = await query<{ code: string; name: string; class: string }>(pool, `SELECT regexp_replace(code, '-(USD|ZWG)$', '') AS code, name, class FROM ledger_accounts WHERE kind = 'SYSTEM' AND currency = $1 ORDER BY code`, [cur(req)]);
  res.json({ accounts: rows });
});
adminRouter.get('/journal/:id', requirePermission('reports.view', 'transfers.view'), async (req, res) => {
  const id = intParam(req, 'id');
  const je = await one<any>(pool, 'SELECT * FROM journal_entries WHERE id = $1', [id]);
  if (!je) throw notFound('Journal entry not found');
  const lines = await query<any>(pool, `SELECT l.line_no, l.debit, l.credit, l.memo, la.code, la.name FROM ledger_lines l JOIN ledger_accounts la ON la.id = l.ledger_account_id WHERE l.entry_id = $1 ORDER BY l.line_no`, [id]);
  const names = await query<any>(pool, 'SELECT u.id, e.full_name FROM users u LEFT JOIN employees e ON e.user_id = u.id WHERE u.id = ANY($1::bigint[])', [[je.created_by ?? 0, je.approved_by ?? 0]]);
  const nm = (uid: number | null) => names.find((n) => n.id === uid)?.full_name ?? null;
  res.json({ entry: { id: je.id, reference: je.reference, type: je.entry_type, description: je.description, currency: je.currency, date: je.business_date, postedAt: je.posted_at, simulated: je.is_simulated, createdBy: nm(je.created_by), approvedBy: nm(je.approved_by), reversesEntryId: je.reverses_entry_id, metadata: je.metadata }, lines: lines.map((l) => ({ no: l.line_no, code: l.code.replace(/-(USD|ZWG)$/, ''), name: l.name, debit: l.debit, credit: l.credit, memo: l.memo })) });
});

// ----------------------------------------------------------------------------- deposits

adminRouter.get('/deposits', requirePermission('deposits.view'), async (req, res) => res.json({ deposits: await listDeposits(pool, { status: req.query.status as string | undefined, limit: 150 }) }));
adminRouter.post('/deposits/cash', requirePermission('deposits.record_cash'), async (req, res) => {
  const b = parse(z.object({ accountNumber: z.string().regex(/^\d{10}$/), amount: money, payerName: z.string().max(120).optional(), notes: z.string().max(300).optional() }), req.body);
  res.status(201).json(await recordCashDeposit(b, req.auth!.actor, req.ctx));
});
adminRouter.post('/deposits/:id/verify', requirePermission('deposits.verify'), async (req, res) => {
  const b = parse(z.object({ notes: z.string().max(300).optional() }), req.body ?? {});
  res.json(await verifyDeposit(intParam(req, 'id'), req.auth!.actor, req.ctx, b.notes));
});
adminRouter.post('/deposits/:id/approve', requirePermission('deposits.approve'), async (req, res) => { await approveDeposit(intParam(req, 'id'), req.auth!.actor, req.ctx); res.json({ ok: true }); });
adminRouter.post('/deposits/:id/reject', requirePermission('deposits.verify', 'deposits.approve'), async (req, res) => {
  const b = parse(z.object({ reason: z.string().min(5).max(300) }), req.body);
  await rejectDeposit(intParam(req, 'id'), b.reason, req.auth!.actor, req.ctx);
  res.json({ ok: true });
});
adminRouter.get('/deposits/:id/receipt', requirePermission('deposits.view'), async (req, res) => sendFile(res, await receiptPdf('deposit', intParam(req, 'id'), req.auth!.actor, req.ctx)));
adminRouter.get('/deposits/:id', requirePermission('deposits.view'), async (req, res) => res.json({ deposit: await getDeposit(pool, intParam(req, 'id')) }));

// ----------------------------------------------------------------------------- withdrawals & transfers

adminRouter.get('/withdrawals', requirePermission('withdrawals.view'), async (req, res) => res.json({ withdrawals: await listWithdrawals(pool, { status: req.query.status as string | undefined, limit: 150 }) }));
adminRouter.post('/withdrawals/:id/approve', requirePermission('withdrawals.approve'), async (req, res) => res.json(await approveWithdrawal(intParam(req, 'id'), req.auth!.actor, req.ctx)));
adminRouter.post('/withdrawals/:id/reject', requirePermission('withdrawals.approve'), async (req, res) => {
  const b = parse(z.object({ reason: z.string().min(5).max(300) }), req.body);
  await rejectWithdrawal(intParam(req, 'id'), b.reason, req.auth!.actor, req.ctx);
  res.json({ ok: true });
});
adminRouter.post('/withdrawals/:id/process', requirePermission('withdrawals.process'), async (req, res) => {
  const b = parse(z.object({ customerTypedName: z.string().min(3).max(120), officerPin: pinField }), req.body);
  res.json(await processCashWithdrawal(intParam(req, 'id'), b, req.auth!.actor, req.ctx));
});
adminRouter.post('/withdrawals/:id/manual-payout', requirePermission('withdrawals.process'), async (req, res) => {
  const b = parse(z.object({ channelReference: z.string().trim().min(3).max(80), pin: pinField }), req.body);
  res.json(await processManualPayout(intParam(req, 'id'), b, req.auth!.actor, req.ctx));
});
adminRouter.get('/withdrawals/:id/receipt', requirePermission('withdrawals.view'), async (req, res) => sendFile(res, await receiptPdf('withdrawal', intParam(req, 'id'), req.auth!.actor, req.ctx)));
adminRouter.get('/transfers', requirePermission('transfers.view'), async (_req, res) => res.json({ transfers: await listTransfers(pool, { limit: 150 }) }));
adminRouter.get('/transfers/:id/receipt', requirePermission('transfers.view'), async (req, res) => sendFile(res, await receiptPdf('transfer', intParam(req, 'id'), req.auth!.actor, req.ctx)));

// ----------------------------------------------------------------------------- loans

adminRouter.get('/loans/products', requirePermission('loans.view'), async (_req, res) => res.json({ products: await listLoanProducts(pool, false) }));
adminRouter.get('/loans/applications', requirePermission('loans.view'), async (req, res) => res.json({ applications: await listApplications(pool, { status: req.query.status as string | undefined, limit: 150 }) }));
adminRouter.get('/loans/applications/:id', requirePermission('loans.view'), async (req, res) => {
  const a = await getApplication(pool, intParam(req, 'id'));
  const docs = a.documentIds?.length ? await query<any>(pool, 'SELECT id, reference, kind, filename FROM documents WHERE id = ANY($1::bigint[])', [a.documentIds]) : [];
  res.json({ application: a, documents: docs });
});
adminRouter.post('/loans/applications/:id/review', requirePermission('loans.review'), async (req, res) => {
  const b = parse(z.object({ notes: z.string().min(3).max(500) }), req.body);
  res.json(await reviewApplication(intParam(req, 'id'), b.notes, req.auth!.actor, req.ctx));
});
adminRouter.post('/loans/applications/:id/decide', requirePermission('loans.approve'), async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['APPROVE', 'REJECT']), notes: z.string().min(3).max(500), approvedAmount: money.optional() }), req.body);
  res.json(await decideApplication(intParam(req, 'id'), b.decision, { notes: b.notes, approvedAmount: b.approvedAmount }, req.auth!.actor, req.ctx));
});
adminRouter.post('/loans/applications/:id/agreement', requirePermission('loans.approve', 'loans.disburse'), async (req, res) => res.json(await issueAgreement(intParam(req, 'id'), req.auth!.actor, req.ctx)));
adminRouter.get('/loans/applications/:id/agreement', requirePermission('loans.view'), async (req, res) => {
  const a = await getApplication(pool, intParam(req, 'id'));
  if (!a.agreementDocumentId) throw notFound('No agreement issued yet');
  const d = await readDocument(a.agreementDocumentId, req.auth!.actor, req.ctx);
  sendFile(res, { filename: d.filename, data: d.data, mime: d.mime });
});
adminRouter.post('/loans/applications/:id/disburse', requirePermission('loans.disburse'), async (req, res) => res.json(await disburseLoan(intParam(req, 'id'), req.auth!.actor, req.ctx)));
adminRouter.get('/loans', requirePermission('loans.view'), async (req, res) => res.json({ loans: await listLoans(pool, { status: req.query.status as string | undefined, arrearsOnly: req.query.arrears === '1', limit: 300 }) }));
adminRouter.get('/loans/:id/statement', requirePermission('loans.view'), async (req, res) => sendFile(res, await loanStatementPdf(intParam(req, 'id'), req.auth!.actor, req.ctx), 'attachment'));
adminRouter.get('/loans/:id', requirePermission('loans.view'), async (req, res) => res.json({ loan: await getLoan(pool, intParam(req, 'id')) }));
adminRouter.post('/loans/:id/write-off', requirePermission('loans.approve'), async (req, res) => {
  const b = parse(z.object({ reason: z.string().min(5).max(300) }), req.body);
  const loan = await getLoan(pool, intParam(req, 'id'));
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'LOAN_WRITE_OFF', title: `Write off loan ${loan.reference}`, amount: loan.principalOutstanding, currency: loan.currency, payload: { loanId: loan.id, reason: b.reason } }, req.auth!.actor, req.ctx)));
});

// ----------------------------------------------------------------------------- savings products & interest

adminRouter.get('/products', requirePermission('savings.products', 'accounts.view', 'reports.view'), async (_req, res) => res.json({ products: await listProducts(pool, {}) }));
adminRouter.post('/products/propose', requirePermission('savings.products'), async (req, res) => {
  const b = parse(z.object({
    id: z.number().int().positive().optional(), code: z.string().min(3).max(30), name: z.string().min(3).max(80), category: z.enum(['CURRENT', 'SAVINGS', 'FIXED_TERM', 'BUSINESS']), currency,
    annualRateBps: z.number().int().min(0).max(10_000), payoutFrequency: z.enum(['MONTHLY', 'QUARTERLY', 'AT_MATURITY']), minOpeningDeposit: z.number().int().min(0), minBalance: z.number().int().min(0),
    minBalanceForInterest: z.number().int().min(0), termDays: z.number().int().positive().nullable(), earlyWithdrawalPenaltyBps: z.number().int().min(0).max(10_000), withdrawalNoticeDays: z.number().int().min(0),
    freeWithdrawalsPerMonth: z.number().int().min(0).nullable(), active: z.boolean(), description: z.string().max(200).nullish(),
    interestMethod: z.enum(['DAILY_BALANCE', 'MINIMUM_BALANCE', 'NONE']).optional(), dayCount: z.union([z.literal(360), z.literal(365)]).optional(),
  }), req.body);
  const { validateProduct } = await import('../../services/products');
  validateProduct(b);
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'PRODUCT_CHANGE', title: `${b.id ? 'Change' : 'Create'} savings product ${b.code} at ${b.annualRateBps / 100}%`, payload: b }, req.auth!.actor, req.ctx)));
});
adminRouter.get('/interest/runs', requirePermission('interest.create_run', 'interest.approve_run', 'reports.view'), async (_req, res) => res.json({ runs: await listInterestRuns(pool) }));
adminRouter.get('/interest/runs/:id', requirePermission('interest.create_run', 'interest.approve_run', 'reports.view'), async (req, res) => res.json({ run: await getInterestRun(pool, intParam(req, 'id')) }));
adminRouter.post('/interest/runs', requirePermission('interest.create_run'), async (req, res) => {
  const b = parse(z.object({ periodStart: date, periodEnd: date, currency, notes: z.string().max(200).optional() }), req.body);
  res.status(201).json(await withTx((tx) => createInterestRun(tx, b, req.auth!.actor, req.ctx)));
});
adminRouter.post('/interest/runs/:id/approve', requirePermission('interest.approve_run'), async (req, res) => { await withTx((tx) => approveInterestRun(tx, intParam(req, 'id'), req.auth!.actor, req.ctx)); res.json({ ok: true }); });
adminRouter.post('/interest/runs/:id/pay', requirePermission('interest.approve_run'), async (req, res) => {
  const b = parse(z.object({ pin: pinField }), req.body);
  const { verifyTxnPin } = await import('../../services/auth');
  await verifyTxnPin(req.auth!.actor.userId, b.pin);
  res.json(await withTx((tx) => payInterestRun(tx, intParam(req, 'id'), req.auth!.actor, req.ctx)));
});
adminRouter.post('/interest/runs/:id/cancel', requirePermission('interest.create_run', 'interest.approve_run'), async (req, res) => { await withTx((tx) => cancelInterestRun(tx, intParam(req, 'id'), req.auth!.actor, req.ctx)); res.json({ ok: true }); });

// ----------------------------------------------------------------------------- common fund & approvals

adminRouter.get('/fund/summary', requirePermission('fund.view'), async (req, res) => res.json({ summary: await fundSummary(pool, cur(req)), movements: await fundMovements(pool, cur(req), 40), categories: EXPENSE_CATEGORIES }));
adminRouter.post('/fund/contribute', requirePermission('fund.contribute'), async (req, res) => {
  const b = parse(z.object({ kind: z.enum(['CAPITAL', 'MEMBER_CONTRIBUTION', 'BORROWING']), amount: money, currency, source: z.string().min(2).max(120), evidenceRef: z.string().min(2).max(120) }), req.body);
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'FUND_CONTRIBUTION', title: `${b.kind.replace('_', ' ').toLowerCase()} of ${b.amount / 100} ${b.currency} from ${b.source}`, amount: b.amount, currency: b.currency, payload: b }, req.auth!.actor, req.ctx)));
});
adminRouter.post('/fund/expense', requirePermission('fund.expense'), async (req, res) => {
  const b = parse(z.object({ category: z.string().regex(/^53\d\d$/), amount: money, currency, payee: z.string().min(2).max(120), description: z.string().min(3).max(200) }), req.body);
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'FUND_EXPENSE', title: `Expense ${b.amount / 100} ${b.currency}: ${b.description}`, amount: b.amount, currency: b.currency, payload: b }, req.auth!.actor, req.ctx)));
});
adminRouter.get('/approvals', requirePermission('approvals.view', 'fund.approve', 'settings.manage', 'adjustments.approve', 'accounts.close'), async (req, res) => res.json({ approvals: await listApprovals(pool, { status: req.query.status as string | undefined }), me: req.auth!.actor.userId }));
adminRouter.post('/approvals/:id/decide', async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().max(300).default(''), pin: pinField, code: z.string().regex(/^\d{6}$/).optional() }), req.body);
  const { verifyTxnPin } = await import('../../services/auth');
  await verifyTxnPin(req.auth!.actor.userId, b.pin); // step-up: sensitive approvals need the approver's own PIN
  const id = intParam(req, 'id');
  const pending = await one<{ type: string }>(pool, 'SELECT type FROM approval_requests WHERE id = $1', [id]);
  // Letting customer money move is the one decision that also needs a fresh code from the approver's authenticator app.
  if (pending?.type === 'GO_LIVE' && b.decision === 'APPROVE' && !(b.code && (await verifyTotpCode(req.auth!.actor.userId, b.code)))) {
    throw unauthorized('Enter a current code from your authenticator app to approve going live', 'BAD_OTP');
  }
  res.json(await decideApproval(id, b.decision, b.note, req.auth!.actor, req.ctx));
});
adminRouter.post('/approvals/:id/cancel', async (req, res) => { await cancelApproval(intParam(req, 'id'), req.auth!.actor, req.ctx); res.json({ ok: true }); });
adminRouter.post('/adjustments', requirePermission('adjustments.create'), async (req, res) => {
  const b = parse(z.object({ currency, description: z.string().min(5).max(200), reason: z.string().min(10).max(300), lines: z.array(z.object({ code: z.string().min(4).max(20), side: z.enum(['DEBIT', 'CREDIT']), amount: money })).min(2).max(10) }), req.body);
  const d = b.lines.filter((l) => l.side === 'DEBIT').reduce((s, l) => s + l.amount, 0);
  const c = b.lines.filter((l) => l.side === 'CREDIT').reduce((s, l) => s + l.amount, 0);
  if (d !== c) throw forbidden('Debits and credits of an adjustment must be equal', 'UNBALANCED_ENTRY');
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'MANUAL_ADJUSTMENT', title: `Adjustment: ${b.description}`, amount: d, currency: b.currency, payload: b }, req.auth!.actor, req.ctx)));
});
adminRouter.post('/adjustments/reverse', requirePermission('adjustments.create'), async (req, res) => {
  const b = parse(z.object({ entryId: z.number().int().positive(), reason: z.string().min(10).max(300) }), req.body);
  const je = await one<any>(pool, 'SELECT reference FROM journal_entries WHERE id = $1', [b.entryId]);
  if (!je) throw notFound('Journal entry not found');
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'JOURNAL_REVERSAL', title: `Reverse ${je.reference}`, payload: b }, req.auth!.actor, req.ctx)));
});

// ----------------------------------------------------------------------------- fees, levies and limits

adminRouter.get('/tariff', requirePermission('fees.manage', 'limits.manage', 'reports.view', 'settings.manage'), async (_req, res) => {
  const [fees, levies, limits] = await Promise.all([
    query<any>(pool, `SELECT * FROM fee_schedule ORDER BY currency, applies_to, code`),
    query<any>(pool, `SELECT * FROM levies ORDER BY currency, code`),
    query<any>(pool, `SELECT * FROM limit_policies ORDER BY currency, tier`),
  ]);
  res.json({ fees, levies, limits, rules: RBZ_RULES, thresholds: await getSetting(pool, 'approval.thresholds') });
});
adminRouter.post('/fees/propose', requirePermission('fees.manage'), async (req, res) => {
  const b = parse(z.object({ code: z.string().min(2).max(40), currency, changes: z.object({ calc: z.enum(['FLAT', 'PERCENT']).optional(), flat_amount: z.number().int().min(0).optional(), percent_bps: z.number().int().min(0).max(10_000).optional(), min_amount: z.number().int().min(0).optional(), max_amount: z.number().int().min(0).nullable().optional(), free_per_month: z.number().int().min(0).optional(), exempt_amount_up_to: z.number().int().min(0).optional(), exempt_balance_up_to: z.number().int().min(0).optional(), active: z.boolean().optional() }) }), req.body);
  const { validateFeeConfig } = await import('../../services/fees');
  const before = await one<any>(pool, 'SELECT * FROM fee_schedule WHERE code = $1 AND currency = $2', [b.code, b.currency]);
  if (!before) throw notFound('Fee not found');
  await validateFeeConfig(pool, { ...before, ...b.changes }); // refuse tariffs that break an RBZ rule before anyone is asked to approve them
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'FEE_CHANGE', title: `Change fee ${b.code} (${b.currency})`, payload: b }, req.auth!.actor, req.ctx)));
});
adminRouter.post('/levies/propose', requirePermission('fees.manage'), async (req, res) => {
  const b = parse(z.object({ code: z.string().min(2).max(20), currency, enabled: z.boolean(), percentBps: z.number().int().min(0).max(10_000).optional(), capAmount: z.number().int().min(0).nullable().optional(), exemptAmountUpTo: z.number().int().min(0).optional() }), req.body);
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'LEVY_CHANGE', title: `${b.enabled ? 'Enable' : 'Disable'} levy ${b.code} (${b.currency})`, payload: b }, req.auth!.actor, req.ctx)));
});
// ----------------------------------------------------------------------------- complaints

adminRouter.get('/complaints', requirePermission('complaints.view', 'complaints.manage'), async (req, res) => {
  const mine = req.query.mine === '1' ? req.auth!.actor.userId : undefined;
  res.json({ complaints: await listComplaints(pool, { status: req.query.status as string | undefined, overdue: req.query.overdue === '1', mine }), officers: await complaintOfficers(pool) });
});
adminRouter.get('/complaints/:id', requirePermission('complaints.view', 'complaints.manage'), async (req, res) => res.json({ complaint: await getComplaint(pool, intParam(req, 'id')) }));
adminRouter.post('/complaints', requirePermission('complaints.manage'), async (req, res) => {
  const b = parse(z.object({ customerId: z.number().int().positive(), channel: z.enum(COMPLAINT_CHANNELS), category: z.enum(COMPLAINT_CATEGORIES), subject: z.string().trim().min(3).max(120), details: z.string().trim().min(10).max(4000), relatedReference: z.string().trim().max(60).optional() }), req.body);
  res.status(201).json(await recordComplaint(b, req.auth!.actor, req.ctx));
});
adminRouter.post('/complaints/:id/assign', requirePermission('complaints.manage'), async (req, res) => {
  const b = parse(z.object({ userId: z.number().int().positive().optional() }), req.body);
  await assignComplaint(intParam(req, 'id'), b.userId ?? req.auth!.actor.userId, req.auth!.actor, req.ctx);
  res.json({ complaint: await getComplaint(pool, intParam(req, 'id')) });
});
adminRouter.post('/complaints/:id/update', requirePermission('complaints.manage'), async (req, res) => {
  const b = parse(z.object({ message: z.string().trim().min(3).max(2000), visibleToCustomer: z.boolean() }), req.body);
  await addComplaintUpdate(intParam(req, 'id'), b, req.auth!.actor, req.ctx);
  res.json({ complaint: await getComplaint(pool, intParam(req, 'id')) });
});
adminRouter.post('/complaints/:id/resolve', requirePermission('complaints.manage'), async (req, res) => {
  const b = parse(z.object({ outcome: z.enum(COMPLAINT_OUTCOMES), resolution: z.string().trim().min(10).max(3000) }), req.body);
  await resolveComplaint(intParam(req, 'id'), b, req.auth!.actor, req.ctx);
  res.json({ complaint: await getComplaint(pool, intParam(req, 'id')) });
});
adminRouter.post('/complaints/:id/escalated', requirePermission('complaints.manage'), async (req, res) => {
  const b = parse(z.object({ note: z.string().trim().min(5).max(500) }), req.body);
  await markEscalated(intParam(req, 'id'), b.note, req.auth!.actor, req.ctx);
  res.json({ complaint: await getComplaint(pool, intParam(req, 'id')) });
});

// Pricing: what every price earns, the cost assumptions behind it, and the guarded way to change a loan product's price.
adminRouter.get('/pricing/review', requirePermission('fees.manage', 'reports.view', 'settings.manage'), async (_req, res) => res.json(await reviewPricing(pool)));
adminRouter.put('/pricing/costs', requirePermission('fees.manage'), async (req, res) => {
  const cost = z.number().int().min(0).max(100_000);
  const bps = z.number().int().min(0).max(10_000);
  const b = parse(z.object({ smsCode: cost, platformPerTransaction: cost, staffVerifyDeposit: cost, staffPayout: cost, physicalCard: cost, loanOrigination: cost, loanServicingPerMonth: cost, costOfFundsAnnualBps: bps, expectedLossBps: bps, minProfitPerLoan: cost }), req.body);
  const before = await getSetting(pool, 'pricing.costs');
  await withTx(async (tx) => {
    await setSetting(tx, 'pricing.costs', b, req.auth!.actor.userId);
    await audit(tx, { actor: req.auth!.actor, ctx: req.ctx, action: 'PRICING_COSTS_CHANGED', entityType: 'settings', entityId: 'pricing.costs', summary: 'Cost assumptions behind the pricing review were changed', before, after: b });
  });
  res.json(await reviewPricing(pool));
});
adminRouter.post('/loans/products/propose', requirePermission('loans.products'), async (req, res) => {
  const b = parse(z.object({
    code: z.string().min(3).max(40),
    changes: z.object({
      monthlyRateBps: z.number().int().min(1).max(2000).optional(), adminFeeBps: z.number().int().min(0).max(1000).optional(), minAmount: z.number().int().positive().optional(),
      maxFirstAmount: z.number().int().positive().optional(), minTermMonths: z.number().int().min(1).max(60).optional(), maxTermMonths: z.number().int().min(1).max(60).optional(), active: z.boolean().optional(),
    }).refine((c) => Object.keys(c).length > 0, 'Change at least one thing'),
  }), req.body);
  const before = await one<any>(pool, 'SELECT * FROM loan_products WHERE code = $1', [b.code]);
  if (!before) throw notFound('Loan product not found');
  const next = withChanges(before, b.changes);
  const problems = next.active ? await loanPriceGuard(pool, next) : []; // refuse a price over the ceiling, or one that loses money, before anyone is asked to approve it
  if (problems.length) throw unprocessable(problems.join(' '), 'PRICING_GUARD');
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'LOAN_PRODUCT_CHANGE', title: `Change loan product ${b.code}: ${next.monthlyRateBps / 100}% a month plus ${next.adminFeeBps / 100}% admin fee`, payload: b }, req.auth!.actor, req.ctx)));
});
adminRouter.get('/settings/contact', requirePermission('settings.manage', 'reports.view'), async (_req, res) => res.json({ contact: await getSetting(pool, 'branding.contact') }));
adminRouter.put('/settings/contact', requirePermission('settings.manage'), async (req, res) => {
  const text = (n: number) => z.string().trim().max(n).transform((v) => (v === '' ? null : v)).nullable();
  const b = parse(z.object({ email: z.union([z.string().trim().email().max(120), z.literal('')]).transform((v) => (v === '' ? null : v)).nullable(), phone: text(40), whatsapp: text(40), address: text(250), hours: text(120) }), req.body);
  await withTx(async (tx) => {
    const before = await getSetting(tx, 'branding.contact');
    await setSetting(tx, 'branding.contact', b, req.auth!.actor.userId);
    await audit(tx, { actor: req.auth!.actor, ctx: req.ctx, action: 'CONTACT_DETAILS_CHANGED', entityType: 'settings', entityId: 'branding.contact', summary: 'The contact details shown to the public were changed', before, after: b });
  });
  res.json({ contact: b });
});
adminRouter.get('/tax/interest', requirePermission('fees.manage', 'settings.manage', 'reports.view'), async (_req, res) => res.json({ withholding: await getSetting(pool, 'tax.interest_withholding') }));
adminRouter.post('/tax/interest/propose', requirePermission('fees.manage'), async (req, res) => {
  const b = parse(z.object({ enabled: z.boolean(), rateBps: z.number().int().min(0).max(5000), individualsOnly: z.boolean() }), req.body);
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'INTEREST_TAX_CHANGE', title: `${b.enabled ? `Hold ${b.rateBps / 100}% tax back from savings interest${b.individualsOnly ? ' (individuals)' : ''}` : 'Stop holding tax back from savings interest'}`, payload: b }, req.auth!.actor, req.ctx)));
});
adminRouter.post('/limits/propose', requirePermission('limits.manage'), async (req, res) => {
  const b = parse(z.object({ tier: z.enum(['TIER1', 'TIER2', 'TIER3', 'BUSINESS']), currency, values: z.record(z.string(), z.number().int().min(0)) }), req.body);
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, { type: 'LIMIT_CHANGE', title: `Change ${b.tier} limits (${b.currency})`, payload: b }, req.auth!.actor, req.ctx)));
});

// ----------------------------------------------------------------------------- cards

adminRouter.get('/cards', requirePermission('cards.view'), async (req, res) => res.json({ cards: (await listCards(pool, { status: req.query.status as string | undefined })).map(staffView) }));
adminRouter.get('/cards/:id/print', requirePermission('cards.manage'), async (req, res) => {
  const origin = config.deployment.publicUrl ?? `${req.protocol}://${req.get("host")}`;
  sendFile(res, await printCard(intParam(req, 'id'), origin, req.auth!.actor, req.ctx), 'inline');
});
// Letting customers pay with QR cards is a Super Administrator decision: the whole facility, and each merchant, start off.
adminRouter.get('/card-payments', requirePermission('cards.view'), async (_req, res) => res.json(await cardPaymentsStatus(pool)));
adminRouter.post('/card-payments', requirePermission('cards.merchants'), async (req, res) => {
  const b = parse(z.object({ enabled: z.boolean(), confirmed: z.boolean().default(false) }), req.body);
  await setCardPaymentsEnabled(b.enabled, b.confirmed, req.auth!.actor, req.ctx);
  res.json(await cardPaymentsStatus(pool));
});
adminRouter.post('/customers/:id/merchant', requirePermission('cards.merchants'), async (req, res) => {
  const b = parse(z.object({ enabled: z.boolean(), reason: z.string().trim().min(5).max(200) }), req.body);
  await setMerchant(intParam(req, 'id'), b.enabled, b.reason, req.auth!.actor, req.ctx);
  res.json({ ok: true });
});
adminRouter.post('/cards/:id/approve', requirePermission('cards.manage'), async (req, res) => { await approveCard(intParam(req, 'id'), req.auth!.actor, req.ctx); res.json({ ok: true }); });
adminRouter.post('/cards/:id/reject', requirePermission('cards.manage'), async (req, res) => {
  const b = parse(z.object({ reason: z.string().min(5).max(200) }), req.body);
  await rejectCard(intParam(req, 'id'), b.reason, req.auth!.actor, req.ctx);
  res.json({ ok: true });
});

// ----------------------------------------------------------------------------- reports & reconciliation

adminRouter.get('/reports', requirePermission('reports.view'), async (_req, res) => res.json({ reports: REPORT_LIST, businessDate: await getBusinessDate(pool) }));
adminRouter.get('/reports/:name', requirePermission('reports.view'), async (req, res) => {
  const p = parse(z.object({ currency: currency.optional(), asOf: date.optional(), from: date.optional(), to: date.optional(), date: date.optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), account: z.string().max(30).optional(), format: z.enum(['json', 'csv']).default('json') }), req.query);
  const name = String(req.params.name);
  const report = await runReport(pool, name, p);
  await withTx((tx) => audit(tx, { actor: req.auth!.actor, ctx: req.ctx, action: 'REPORT_RUN', entityType: 'report', entityId: name, summary: `${req.auth!.actor.label} ran ${report.title} (${report.subtitle})` }));
  if (p.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}-${(p.currency ?? 'USD')}.csv"`);
    return void res.send(reportToCsv(report));
  }
  res.json({ report });
});

adminRouter.get('/recon/lines', requirePermission('reconciliation.manage', 'reports.view'), async (req, res) => res.json({ lines: await listStatementLines(pool, { currency: cur(req), status: req.query.status as string | undefined }) }));
adminRouter.get('/recon/imports', requirePermission('reconciliation.manage', 'reports.view'), async (_req, res) => res.json({ imports: await listImports(pool) }));
adminRouter.post('/recon/import', requirePermission('reconciliation.manage'), upload.single('file'), async (req, res) => {
  const b = parse(z.object({ currency, channel: z.string().trim().min(2).max(40).default('PARTNER_BANK') }), req.body);
  if (!req.file) throw badRequest('Attach the bank statement as a CSV file', 'NO_FILE');
  const file = req.file;
  res.status(201).json(await withTx((tx) => importStatement(tx, { ...b, fileName: file.originalname, data: file.buffer }, req.auth!.actor, req.ctx)));
});
adminRouter.post('/recon/automatch', requirePermission('reconciliation.manage'), async (req, res) => {
  const b = parse(z.object({ currency }), req.body);
  res.json(await withTx((tx) => autoMatch(tx, b.currency, req.auth!.actor, req.ctx)));
});
adminRouter.post('/recon/lines/:id/resolve', requirePermission('reconciliation.manage'), async (req, res) => {
  const b = parse(z.object({ action: z.enum(['POST_BANK_CHARGE', 'POST_UNALLOCATED_RECEIPT', 'MARK_EXCEPTION']), note: z.string().min(3).max(300) }), req.body);
  await withTx((tx) => resolveLine(tx, intParam(req, 'id'), b.action, b.note, req.auth!.actor, req.ctx));
  res.json({ ok: true });
});
adminRouter.get('/settlement', requirePermission('reconciliation.manage', 'reports.view'), async (req, res) => res.json(await settlementReport(pool, cur(req))));
adminRouter.get('/recon/records', requirePermission('reconciliation.manage', 'reports.view'), async (_req, res) => res.json({ records: await listReconciliations(pool) }));
adminRouter.post('/recon/records', requirePermission('reconciliation.manage'), async (req, res) => {
  const b = parse(z.object({ currency, from: date, to: date, notes: z.string().max(300).optional() }), req.body);
  res.status(201).json(await withTx((tx) => createReconciliationRecord(tx, b, req.auth!.actor, req.ctx)));
});
adminRouter.post('/recon/records/:id/approve', requirePermission('reconciliation.manage'), async (req, res) => { await withTx((tx) => approveReconciliation(tx, intParam(req, 'id'), req.auth!.actor, req.ctx)); res.json({ ok: true }); });

// ----------------------------------------------------------------------------- compliance & audit

adminRouter.get('/alerts', requirePermission('compliance.view'), async (req, res) => res.json({ alerts: await listAlerts(pool, { status: req.query.status as string | undefined }) }));
adminRouter.post('/alerts/:id/review', requirePermission('compliance.review'), async (req, res) => {
  const b = parse(z.object({ status: z.enum(['UNDER_REVIEW', 'CLEARED', 'ESCALATED']), notes: z.string().min(3).max(500) }), req.body);
  await withTx((tx) => reviewAlert(tx, intParam(req, 'id'), b.status, b.notes, req.auth!.actor, req.ctx));
  res.json({ ok: true });
});
adminRouter.get('/audit', requirePermission('audit.view'), async (req, res) => {
  const q = parse(z.object({ q: z.string().max(80).optional(), action: z.string().max(60).optional(), entity: z.string().max(40).optional(), actor: z.coerce.number().int().optional(), from: date.optional(), to: date.optional(), limit: z.coerce.number().int().min(1).max(300).default(100), offset: z.coerce.number().int().min(0).default(0) }), req.query);
  const params: unknown[] = [];
  const where: string[] = [];
  if (q.q) { params.push(`%${q.q}%`); where.push(`(summary ILIKE $${params.length} OR entity_id ILIKE $${params.length})`); }
  if (q.action) { params.push(q.action); where.push(`action = $${params.length}`); }
  if (q.entity) { params.push(q.entity); where.push(`entity_type = $${params.length}`); }
  if (q.actor) { params.push(q.actor); where.push(`actor_user_id = $${params.length}`); }
  if (q.from) { params.push(q.from); where.push(`ts::date >= $${params.length}`); }
  if (q.to) { params.push(q.to); where.push(`ts::date <= $${params.length}`); }
  params.push(q.limit, q.offset);
  const rows = await query<any>(pool, `SELECT id, ts, actor_user_id, actor_label, actor_role, action, entity_type, entity_id, summary, before, after, ip, hash FROM audit_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  const actions = await query<{ action: string }>(pool, 'SELECT DISTINCT action FROM audit_logs ORDER BY 1');
  res.json({ entries: rows, actions: actions.map((a) => a.action) });
});
adminRouter.get('/audit/verify', requirePermission('audit.view'), async (_req, res) => res.json(await verifyAuditChain(pool)));

// ----------------------------------------------------------------------------- staff, roles and settings

adminRouter.get('/staff', requirePermission('staff.manage'), async (_req, res) => res.json({ staff: await listStaff(pool), roles: await loadRoleDefinitions(pool), permissions: PERMISSIONS, reserved: RESERVED_PERMISSIONS }));
adminRouter.post('/roles/:code/propose', requirePermission('staff.manage'), async (req, res) => {
  const b = parse(z.object({ permissions: z.array(z.string().max(60)).min(1).max(100), reason: z.string().trim().min(10).max(300) }), req.body);
  const code = String(req.params.code);
  const plan = await planRoleChange(pool, code, b.permissions);
  if (!plan.added.length && !plan.removed.length) throw forbidden('That is already what this role can do', 'NO_CHANGE');
  const summary = (list: string[]) => (list.length ? list.join(', ') : 'none');
  res.status(202).json(await withTx((tx) => createApprovalRequest(tx, {
    type: 'ROLE_PERMISSIONS_CHANGE', title: `Change what ${ROLES[code]!.name} can do (${plan.added.length} added, ${plan.removed.length} removed)`,
    payload: { role: code, roleName: ROLES[code]!.name, added: summary(plan.added), removed: summary(plan.removed), permissions: plan.wanted, reason: b.reason },
  }, req.auth!.actor, req.ctx)));
});
adminRouter.post('/staff', requirePermission('staff.manage'), async (req, res) => {
  const b = parse(z.object({ fullName: z.string().min(3).max(120), email: z.string().email(), phone: z.string().min(9).max(20), jobTitle: z.string().max(80).optional(), department: z.string().max(80).optional(), roles: z.array(z.string()).min(1) }), req.body);
  res.status(201).json(await withTx((tx) => createStaff(tx, b, req.auth!.actor, req.ctx)));
});
adminRouter.post('/staff/:id/roles', requirePermission('staff.manage'), async (req, res) => {
  const b = parse(z.object({ roles: z.array(z.string()).min(1) }), req.body);
  await withTx((tx) => setStaffRoles(tx, intParam(req, 'id'), b.roles, req.auth!.actor, req.ctx));
  res.json({ ok: true });
});
adminRouter.post('/staff/:id/status', requirePermission('staff.manage'), async (req, res) => {
  const b = parse(z.object({ status: z.enum(['ACTIVE', 'DISABLED']) }), req.body);
  await withTx((tx) => setStaffStatus(tx, intParam(req, 'id'), b.status, req.auth!.actor, req.ctx));
  res.json({ ok: true });
});
adminRouter.post('/staff/:id/reset-mfa', requirePermission('staff.manage'), async (req, res) => {
  const b = parse(z.object({ pin: pinField }), req.body);
  const { verifyTxnPin } = await import('../../services/auth');
  await verifyTxnPin(req.auth!.actor.userId, b.pin);
  await withTx((tx) => resetStaffAuthenticator(tx, intParam(req, 'id'), req.auth!.actor, req.ctx));
  res.json({ ok: true });
});
adminRouter.post('/staff/:id/reset-password', requirePermission('staff.manage'), async (req, res) => {
  res.json({ temporaryPassword: await withTx((tx) => resetStaffPassword(tx, intParam(req, 'id'), req.auth!.actor, req.ctx)) });
});

adminRouter.get('/settings', requirePermission('settings.manage', 'fund.view', 'reports.view'), async (_req, res) => {
  res.json({
    gate: await gateStatus(pool), licenceTypes: LICENCE_TYPES, adapters: await adapterStatus(pool), mode: await getMode(pool), businessDate: await getBusinessDate(pool), autoAdvance: await getSetting(pool, 'system.auto_advance'),
    thresholds: await getSetting(pool, 'approval.thresholds'), fund: { maxLoansToOwnFundsX100: await getSetting(pool, 'fund.max_loans_to_own_funds_x100'), allowDepositFundedLending: await getSetting(pool, 'fund.allow_deposit_funded_lending'), liquidityLegalBps: await getSetting(pool, 'fund.liquidity_legal_bps'), liquidityInternalBps: await getSetting(pool, 'fund.liquidity_internal_bps'), liquidityStopBps: await getSetting(pool, 'fund.liquidity_stop_bps') },
    referenceRate: await getSetting(pool, 'system.reference_rate_zwg_per_usd'),
  });
});
adminRouter.put('/settings/gate', requirePermission('settings.manage'), async (req, res) => {
  const b = parse(z.record(z.string(), z.union([z.string().max(200), z.boolean(), z.null()])), req.body);
  await withTx((tx) => updateGateEvidence(tx, b, req.auth!.actor, req.ctx));
  res.json({ gate: await gateStatus(pool) });
});

// ----------------------------------------------------------------------------- going live and system health

const stepUp = z.object({ pin: pinField, code: z.string().regex(/^\d{6}$/, 'Enter the 6 digit code from your authenticator app') });

/** PIN plus a fresh authenticator code: the two things a borrowed, unlocked session does not have. */
async function confirmStepUp(req: Request, b: { pin: string; code: string }) {
  const { verifyTxnPin } = await import('../../services/auth');
  await verifyTxnPin(req.auth!.actor.userId, b.pin);
  if (!(await verifyTotpCode(req.auth!.actor.userId, b.code))) throw unauthorized('That authenticator code is not correct', 'BAD_OTP');
}

/** Raises the go-live request. A different Super Administrator approves it from the approvals queue. */
adminRouter.post('/go-live/request', requirePermission('system.golive'), async (req, res) => {
  const b = parse(stepUp.extend({ typedName: z.string().trim().min(3).max(120), attestation: z.string().max(1000) }), req.body);
  await assertCanGoLive(pool);
  await confirmStepUp(req, b);
  res.status(202).json(await withTx((tx) => requestGoLive(tx, b, req.auth!.actor, req.ctx)));
});
adminRouter.get('/legal', requirePermission('settings.manage'), async (_req, res) => res.json(await legalForEditing(pool)));
adminRouter.put('/legal', requirePermission('settings.manage'), async (req, res) => {
  const b = parse(z.object({ version: z.string().max(40), terms: z.string().min(20).max(80_000), privacy: z.string().min(20).max(80_000), pin: pinField }), req.body);
  const { verifyTxnPin } = await import('../../services/auth');
  await verifyTxnPin(req.auth!.actor.userId, b.pin);
  res.json(await withTx((tx) => publishLegal(tx, b, req.auth!.actor, req.ctx)));
});
adminRouter.post('/registration', requirePermission('settings.manage'), async (req, res) => {
  const b = parse(z.object({ open: z.boolean() }), req.body);
  await withTx((tx) => setRegistrationOpen(tx, b.open, req.auth!.actor, req.ctx));
  res.json({ ok: true });
});
adminRouter.get('/system/health', requirePermission('system.operate'), async (_req, res) => res.json(await systemHealth()));
adminRouter.post('/system/run-daily', requirePermission('system.operate'), async (req, res) => {
  const result = await runDailyJobs('MANUAL');
  await withTx((tx) => audit(tx, { actor: req.auth!.actor, ctx: req.ctx, action: 'DAILY_JOBS_RUN', entityType: 'system', entityId: 'daily', summary: `${req.auth!.actor.label} ran the daily jobs by hand: ${result.rolledDays} day(s) closed`, after: result }));
  res.json(result);
});

adminRouter.put('/settings/thresholds', requirePermission('settings.manage'), async (req, res) => {
  const b = parse(z.object({ currency, deposit: z.number().int().min(0), withdrawal: z.number().int().min(0), loan: z.number().int().min(0) }), req.body);
  await withTx(async (tx) => {
    const before = await getSetting(tx, 'approval.thresholds');
    const next = { ...before, [b.currency]: { ...before[b.currency], deposit: b.deposit, withdrawal: b.withdrawal, loan: b.loan } };
    await setSetting(tx, 'approval.thresholds', next, req.auth!.actor.userId);
    await audit(tx, { actor: req.auth!.actor, ctx: req.ctx, action: 'THRESHOLDS_CHANGED', entityType: 'settings', entityId: 'approval.thresholds', summary: `Approval thresholds changed for ${b.currency}`, before: before[b.currency], after: next[b.currency] });
  });
  res.json({ ok: true });
});
adminRouter.put('/settings/fund', requirePermission('settings.manage'), async (req, res) => {
  const b = parse(z.object({ maxLoansToOwnFundsX100: z.number().int().min(0).max(1000), liquidityInternalBps: z.number().int().min(0).max(10_000), liquidityStopBps: z.number().int().min(0).max(10_000) }), req.body);
  await withTx(async (tx) => {
    const before = { ratio: await getSetting(tx, 'fund.max_loans_to_own_funds_x100'), internal: await getSetting(tx, 'fund.liquidity_internal_bps'), stop: await getSetting(tx, 'fund.liquidity_stop_bps') };
    await setSetting(tx, 'fund.max_loans_to_own_funds_x100', b.maxLoansToOwnFundsX100, req.auth!.actor.userId);
    await setSetting(tx, 'fund.liquidity_internal_bps', b.liquidityInternalBps, req.auth!.actor.userId);
    await setSetting(tx, 'fund.liquidity_stop_bps', b.liquidityStopBps, req.auth!.actor.userId);
    await audit(tx, { actor: req.auth!.actor, ctx: req.ctx, action: 'FUND_POLICY_CHANGED', entityType: 'settings', entityId: 'fund', summary: 'Fund and liquidity policy changed', before, after: b });
  });
  res.json({ ok: true });
});

// ----------------------------------------------------------------------------- encrypted backups

const backupFailure = (e: any) => (e instanceof AppError ? e : new AppError(500, 'BACKUP_FAILED', String(e?.message ?? e).slice(0, 300)));

adminRouter.get('/backups', requirePermission('settings.manage'), async (_req, res) => {
  res.json({ runs: await listBackups(), schedule: { everyHours: config.backup.everyHours, keep: config.backup.keep, directory: config.backup.dir }, due: await backupDue(), external: config.deployment.vercel || config.deployment.bundled });
});
adminRouter.post('/backups', requirePermission('settings.manage'), async (req, res) => {
  try { res.status(201).json({ run: await createBackup({ trigger: 'MANUAL', actor: req.auth!.actor }) }); } catch (e) { throw backupFailure(e); }
});
adminRouter.post('/backups/:id/verify', requirePermission('settings.manage'), async (req, res) => {
  try { res.json({ run: await reverifyBackup(intParam(req, 'id'), req.auth!.actor) }); } catch (e) { throw backupFailure(e); }
});

// ----------------------------------------------------------------------------- simulation tools

const sim = Router();
sim.use(requirePermission('simulation.use'));
if (config.deployment.allowSimulation) adminRouter.use('/sim', sim);

sim.post('/advance', async (req, res) => {
  const b = parse(z.object({ days: z.number().int().min(1).max(120) }), req.body);
  res.json(await advanceDays(b.days, req.auth!.actor, req.ctx));
});
sim.put('/auto-advance', async (req, res) => {
  const b = parse(z.object({ enabled: z.boolean() }), req.body);
  await setSetting(pool, 'system.auto_advance', b.enabled, req.auth!.actor.userId);
  res.json({ ok: true });
});
sim.post('/deposits/:id/confirm', async (req, res) => res.json(await simulateChannelConfirmation(intParam(req, 'id'), req.auth!.actor, req.ctx)));
sim.post('/card-authorise', async (req, res) => {
  const b = parse(z.object({ cardId: z.number().int().positive(), amount: money, merchant: z.string().min(2).max(60), kind: z.enum(['PURCHASE', 'ATM', 'ONLINE']) }), req.body);
  res.json(await simulateCardAuthorisation(b, req.auth!.actor as Actor));
});
sim.post('/statement-exception', async (req, res) => {
  const b = parse(z.object({ currency, direction: z.enum(['CREDIT', 'DEBIT']), amount: money, description: z.string().min(3).max(120) }), req.body);
  res.json(await injectStatementException(pool, b, req.auth!.actor));
});
sim.get('/outbox', async (_req, res) => {
  if (!(await isSimulation(pool))) throw forbidden('Only in simulation mode', 'NOT_SIMULATION');
  res.json({ messages: await query<any>(pool, `SELECT m.*, u.username FROM outbox_messages m LEFT JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 60`) });
});
