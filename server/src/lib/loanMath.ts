import { mulDivRound } from './money';
import { addMonths, daysBetween } from './dates';

export interface ScheduleRow {
  no: number;
  dueDate: string;
  principal: number;
  interest: number;
  instalment: number;
  balanceAfter: number;
}

/** Level monthly payment on a reducing balance, rounded to the nearest cent. */
export function instalmentAmount(principal: number, monthlyRateBps: number, months: number): number {
  const r = monthlyRateBps / 10_000;
  if (months <= 0) throw new Error('term must be at least one month');
  if (r === 0) return Math.ceil(principal / months);
  return Math.round((principal * r) / (1 - Math.pow(1 + r, -months)));
}

/** First due date: the borrower's repayment day, at least 15 days after disbursement. */
export function firstDueDate(disbursementDate: string, repaymentDay: number): string {
  let due = addMonths(disbursementDate, 0, repaymentDay);
  if (daysBetween(disbursementDate, due) < 15) due = addMonths(disbursementDate, 1, repaymentDay);
  if (daysBetween(disbursementDate, due) < 15) due = addMonths(disbursementDate, 2, repaymentDay);
  return due;
}

/**
 * Reducing-balance schedule. Interest each month is balance x monthly rate rounded to the cent; the last instalment
 * clears whatever remains so the schedule always ends at exactly zero.
 */
export function buildSchedule(principal: number, monthlyRateBps: number, months: number, firstDue: string, repaymentDay: number): ScheduleRow[] {
  const inst = instalmentAmount(principal, monthlyRateBps, months);
  const rows: ScheduleRow[] = [];
  let balance = principal;
  for (let i = 1; i <= months; i++) {
    const interest = mulDivRound(balance, monthlyRateBps, 10_000);
    const last = i === months;
    const princ = last ? balance : Math.min(balance, inst - interest);
    if (princ < 0) throw new Error('rate too high for this term: instalment does not cover interest');
    balance -= princ;
    rows.push({ no: i, dueDate: addMonths(firstDue, i - 1, repaymentDay), principal: princ, interest, instalment: princ + interest, balanceAfter: balance });
  }
  return rows;
}

/**
 * The monthly internal rate of return of a loan, fee included: the borrower receives the principal minus the fee today and repays the
 * instalments monthly, and this is the monthly rate at which those instalments are worth exactly what was received. It is the "all-in"
 * figure the Reserve Bank's ceiling on microfinance lending is measured against (interest plus every fee, per month). Solved by bisection.
 */
export function effectiveMonthlyRateOf(netReceived: number, instalments: number[]): number {
  const f = (r: number) => instalments.reduce((s, c, i) => s + c / Math.pow(1 + r, i + 1), 0) - netReceived;
  let lo = 0;
  let hi = 5;
  if (f(lo) < 0) return 0;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Effective annual rate (APR) including the admin fee: the monthly rate above, compounded over twelve months. */
export function effectiveAnnualRate(netReceived: number, instalments: number[]): number {
  return Math.pow(1 + effectiveMonthlyRateOf(netReceived, instalments), 12) - 1;
}

export interface LoanQuote {
  principal: number;
  termMonths: number;
  monthlyRateBps: number;
  adminFee: number;
  instalment: number;
  totalInterest: number;
  totalRepayable: number;
  totalCost: number;
  /** The stated monthly interest rate, as a fraction. */
  effectiveMonthlyRate: number;
  /** Interest and the admin fee together, as one monthly rate in basis points. This is what the lending ceiling applies to. */
  allInMonthlyBps: number;
  aprBps: number;
  firstDueDate: string;
  maturityDate: string;
  schedule: ScheduleRow[];
}

export function quoteLoan(p: { principal: number; termMonths: number; monthlyRateBps: number; adminFeeBps: number; repaymentDay: number; disbursementDate: string }): LoanQuote {
  const adminFee = mulDivRound(p.principal, p.adminFeeBps, 10_000);
  const first = firstDueDate(p.disbursementDate, p.repaymentDay);
  const schedule = buildSchedule(p.principal, p.monthlyRateBps, p.termMonths, first, p.repaymentDay);
  const totalInterest = schedule.reduce((s, r) => s + r.interest, 0);
  const instalments = schedule.map((r) => r.instalment);
  const apr = effectiveAnnualRate(p.principal - adminFee, instalments);
  const allIn = effectiveMonthlyRateOf(p.principal - adminFee, instalments);
  return {
    principal: p.principal, termMonths: p.termMonths, monthlyRateBps: p.monthlyRateBps, adminFee, instalment: schedule[0].instalment, totalInterest,
    totalRepayable: p.principal + totalInterest, totalCost: totalInterest + adminFee, effectiveMonthlyRate: p.monthlyRateBps / 10_000, allInMonthlyBps: Math.round(allIn * 10_000),
    aprBps: Math.round(apr * 10_000), firstDueDate: first, maturityDate: schedule[schedule.length - 1].dueDate, schedule,
  };
}

export type ArrearsBucket = 'CURRENT' | 'WATCH' | 'SUBSTANDARD' | 'DOUBTFUL' | 'LOSS';

export const bucketFor = (daysPastDue: number): ArrearsBucket =>
  daysPastDue <= 0 ? 'CURRENT' : daysPastDue <= 30 ? 'WATCH' : daysPastDue <= 60 ? 'SUBSTANDARD' : daysPastDue <= 90 ? 'DOUBTFUL' : 'LOSS';

/** Provisioning rates by arrears bucket, in basis points of the outstanding principal (current 1%, then 5%, 20%, 50%, 100%). */
export const PROVISION_BPS: Record<ArrearsBucket, number> = { CURRENT: 100, WATCH: 500, SUBSTANDARD: 2000, DOUBTFUL: 5000, LOSS: 10_000 };

