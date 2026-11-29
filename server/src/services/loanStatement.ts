import { pool, withTx } from '../db/pool';
import { forbidden } from '../lib/errors';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { getLoan, settlementQuote } from './loanOps';
import { renderLoanStatement } from './pdf';
import { getBusinessDate, isSimulation } from './settings';

/**
 * A statement for one loan: the terms, where it stands, every instalment with what has been paid, and every payment received.
 * Customers can open their own; staff with loan access can open any. Each one is logged.
 */
export async function loanStatementPdf(loanId: number, actor: Actor, ctx: RequestCtx) {
  const loan = await getLoan(pool, loanId);
  const staffOk = actor.kind === 'STAFF' && (actor.permissions.has('*') || actor.permissions.has('loans.view'));
  const ownerOk = actor.kind === 'CUSTOMER' && actor.customerId === loan.customerId;
  if (!staffOk && !ownerOk) throw forbidden('You cannot open that statement');

  const asOf = await getBusinessDate(pool);
  const generatedAt = new Date();
  const repaid = loan.repayments.reduce((s: number, r: any) => s + r.amount, 0);
  const principalRepaid = loan.repayments.reduce((s: number, r: any) => s + r.principalPart, 0);
  const interestPaid = loan.repayments.reduce((s: number, r: any) => s + r.interestPart, 0);
  const settlement = loan.status === 'ACTIVE' ? (await settlementQuote(pool, loanId)).total : null;
  const reference = `LST-${loan.reference}-${asOf.replace(/-/g, '')}-${generatedAt.getTime().toString(36).toUpperCase()}`;

  const buffer = await renderLoanStatement({
    reference, asOf, customerName: loan.customerName, customerNumber: loan.customerNumber, loanReference: loan.reference, productName: loan.productName, accountNumber: loan.accountNumber,
    currency: loan.currency, status: loan.status, principal: loan.principal, adminFee: loan.adminFee, monthlyRateBps: loan.monthlyRateBps, termMonths: loan.termMonths, instalment: loan.instalment,
    aprBps: loan.aprBps, disbursedOn: loan.disbursedOn, maturityDate: loan.maturityDate, principalOutstanding: loan.principalOutstanding, daysPastDue: loan.daysPastDue, arrearsBucket: loan.arrearsBucket,
    totalRepaid: repaid, principalRepaid, interestPaid, settlementToday: settlement, schedule: loan.schedule, repayments: loan.repayments, simulated: await isSimulation(pool), generatedAt,
  });
  await withTx((tx) => audit(tx, { actor, ctx, action: 'LOAN_STATEMENT_GENERATED', entityType: 'loan', entityId: loanId, summary: `Loan statement ${reference} generated for ${loan.reference}` }));
  return { filename: `${reference}.pdf`, buffer };
}
