import { Db, one, query } from '../db/pool';
import { Currency, formatMinor } from '../lib/money';
import { LoanQuote, quoteLoan } from '../lib/loanMath';
import { computeCharges, FeeKind, RBZ_RULES } from './fees';
import { getSetting, SETTING_DEFAULTS } from './settings';

/**
 * What every price earns. A price is only worth setting if it covers what it costs to deliver, so this works out the profit on each loan
 * product and on each transaction Tatmaq charges for, from the cost assumptions held in settings (US$ cents). Two things are enforced when a
 * loan product is saved: the price may never exceed the Reserve Bank's ceiling on what a microfinance lender can charge (interest plus every
 * fee, as one rate per month), and no loan the product allows may lose money. Fees are held to the Reserve Bank's own caps (see fees.ts).
 *
 * Where the law makes a transaction free (deposits, anything of US$5 or less, balance enquiries) or limits the price to cost (cards), the
 * review shows what that transaction costs, so it is plain which services are paid for by the ones that earn.
 */
export type PricingCosts = (typeof SETTING_DEFAULTS)['pricing.costs'];

const SCHEDULE_BASIS = { repaymentDay: 25, disbursementDate: '2026-01-01' };

export interface LoanPricingInput { monthlyRateBps: number; adminFeeBps: number; minAmount: number; minTermMonths: number; maxTermMonths: number; currency: Currency }

export interface LoanProductChanges { monthlyRateBps?: number; adminFeeBps?: number; minAmount?: number; maxFirstAmount?: number; minTermMonths?: number; maxTermMonths?: number; active?: boolean }

/** A loan product row with a proposed change laid over it. */
export function withChanges(row: any, c: LoanProductChanges) {
  return {
    monthlyRateBps: c.monthlyRateBps ?? (row.monthly_rate_bps as number), adminFeeBps: c.adminFeeBps ?? (row.admin_fee_bps as number), minAmount: c.minAmount ?? (row.min_amount as number),
    maxFirstAmount: c.maxFirstAmount ?? (row.max_first_amount as number), minTermMonths: c.minTermMonths ?? (row.min_term_months as number), maxTermMonths: c.maxTermMonths ?? (row.max_term_months as number),
    active: c.active ?? (row.active as boolean), currency: row.currency as Currency,
  };
}

export interface LoanEconomics {
  principal: number;
  termMonths: number;
  allInMonthlyBps: number;
  aprBps: number;
  interest: number;
  adminFee: number;
  revenue: number;
  costOfFunds: number;
  expectedLoss: number;
  servicing: number;
  origination: number;
  costs: number;
  profit: number;
  profitBps: number;
}

const scaled = (usdMinor: number, currency: Currency, rate: number) => (currency === 'USD' ? usdMinor : Math.round((usdMinor * rate) / 100) * 100);

/** The cost assumptions in the currency being priced. */
export function costsIn(costs: PricingCosts, currency: Currency, rate: number) {
  const money = (n: number) => scaled(n, currency, rate);
  return {
    smsCode: money(costs.smsCode), platformPerTransaction: money(costs.platformPerTransaction), staffVerifyDeposit: money(costs.staffVerifyDeposit), staffPayout: money(costs.staffPayout),
    physicalCard: money(costs.physicalCard), loanOrigination: money(costs.loanOrigination), loanServicingPerMonth: money(costs.loanServicingPerMonth), minProfitPerLoan: money(costs.minProfitPerLoan),
    costOfFundsAnnualBps: costs.costOfFundsAnnualBps, expectedLossBps: costs.expectedLossBps,
  };
}

/** What one loan earns once the money it ties up, the loans that are not repaid and the work of making and collecting it are paid for. */
export function loanEconomics(p: Pick<LoanPricingInput, 'monthlyRateBps' | 'adminFeeBps'>, principal: number, termMonths: number, c: ReturnType<typeof costsIn>): LoanEconomics {
  const q: LoanQuote = quoteLoan({ principal, termMonths, monthlyRateBps: p.monthlyRateBps, adminFeeBps: p.adminFeeBps, ...SCHEDULE_BASIS });
  const monthlyFunds = c.costOfFundsAnnualBps / 12 / 10_000;
  let balance = principal;
  let funds = 0;
  for (const row of q.schedule) {
    funds += balance * monthlyFunds; // the money is tied up for the month on whatever has not yet been repaid
    balance -= row.principal;
  }
  const costOfFunds = Math.round(funds);
  const expectedLoss = Math.round((principal * c.expectedLossBps) / 10_000);
  const servicing = c.loanServicingPerMonth * termMonths;
  const origination = c.loanOrigination;
  const revenue = q.totalInterest + q.adminFee;
  const costs = costOfFunds + expectedLoss + servicing + origination;
  const profit = revenue - costs;
  return {
    principal, termMonths, allInMonthlyBps: q.allInMonthlyBps, aprBps: q.aprBps, interest: q.totalInterest, adminFee: q.adminFee, revenue, costOfFunds, expectedLoss, servicing, origination, costs, profit,
    profitBps: Math.round((profit * 10_000) / principal),
  };
}

/** The smallest loan, in whole US$1 steps, that earns at least `minProfit` at the shortest and longest terms offered. */
export function breakEvenPrincipal(p: Pick<LoanPricingInput, 'monthlyRateBps' | 'adminFeeBps' | 'minTermMonths' | 'maxTermMonths'>, c: ReturnType<typeof costsIn>, step: number, minProfit: number): number | null {
  for (let principal = step; principal <= 5_000_000; principal += step) {
    let ok = true;
    for (let t = p.minTermMonths; t <= p.maxTermMonths; t++) if (loanEconomics(p, principal, t, c).profit < minProfit) { ok = false; break; }
    if (ok) return principal;
  }
  return null;
}

/** Everything wrong with a loan price, in words a person can act on. An empty list means the price is lawful and every loan it allows earns a profit. */
export function loanPriceProblems(p: LoanPricingInput, capBps: number, costs: PricingCosts, rate: number): string[] {
  const problems: string[] = [];
  const c = costsIn(costs, p.currency, rate);
  if (p.minTermMonths < 1 || p.maxTermMonths < p.minTermMonths) return ['The shortest term must be at least one month and no longer than the longest term.'];
  if (p.monthlyRateBps < 0 || p.adminFeeBps < 0) return ['A rate or fee cannot be negative.'];
  const probe = Math.max(p.minAmount, scaled(10_000, p.currency, rate));
  let worst = 0;
  let worstTerm = p.minTermMonths;
  for (let t = p.minTermMonths; t <= p.maxTermMonths; t++) {
    const all = quoteLoan({ principal: probe, termMonths: t, monthlyRateBps: p.monthlyRateBps, adminFeeBps: p.adminFeeBps, ...SCHEDULE_BASIS }).allInMonthlyBps;
    if (all > worst) { worst = all; worstTerm = t; }
  }
  if (worst > capBps) {
    problems.push(`With the interest and the admin fee together, a ${worstTerm}-month loan would cost ${(worst / 100).toFixed(2)}% a month. The Reserve Bank's ceiling is ${(capBps / 100).toFixed(2)}% a month, so lower the rate or the fee, or raise the shortest term.`);
  }
  for (let t = p.minTermMonths; t <= p.maxTermMonths; t++) {
    const e = loanEconomics(p, p.minAmount, t, c);
    if (e.profit < c.minProfitPerLoan) {
      const needed = breakEvenPrincipal(p, c, scaled(1000, p.currency, rate), c.minProfitPerLoan);
      problems.push(`The smallest loan, ${formatMinor(p.minAmount, p.currency)} over ${t} month${t === 1 ? '' : 's'}, would earn ${formatMinor(e.profit, p.currency)} after costs, below the ${formatMinor(c.minProfitPerLoan, p.currency)} every loan must earn.${needed ? ` Set the smallest loan to at least ${formatMinor(needed, p.currency)}.` : ' Raise the rate or the fee.'}`);
      break;
    }
  }
  return problems;
}

const SAMPLE_AMOUNTS_USD = [600, 1000, 2500, 5000, 10_000, 25_000];

/** What it costs Tatmaq to carry out one transaction of each kind. Deliberately generous, so that a transaction priced above its cost really does earn. */
export function transactionCost(kind: FeeKind, code: string, c: ReturnType<typeof costsIn>): number {
  switch (kind) {
    case 'WITHDRAWAL': return c.staffPayout + c.platformPerTransaction + c.smsCode;
    case 'DEPOSIT': return c.staffVerifyDeposit + c.platformPerTransaction;
    case 'TRANSFER': case 'QR_PAYMENT': return c.platformPerTransaction + c.smsCode;
    case 'CARD_ISSUE': case 'CARD_REPLACE': return code.includes('VIRTUAL') ? c.platformPerTransaction : c.physicalCard;
    default: return c.platformPerTransaction;
  }
}

export interface FeeReviewRow {
  code: string;
  name: string;
  /** The price in plain words, for the page. */
  price: string;
  kind: FeeKind;
  currency: Currency;
  /** priced: the charge is above what the transaction costs. free: the law or our own choice makes it free, and it costs something. at-cost: the law limits the charge to cost. */
  status: 'PROFIT' | 'LOSS' | 'FREE_BY_LAW' | 'FREE_BY_CHOICE' | 'AT_COST';
  note: string;
  samples: Array<{ amount: number; fee: number; levy: number; cost: number; profit: number }>;
  breakEvenAmount: number | null;
  /** The smallest amount a customer can transact (withdrawals have one), where it is not just the smallest sample. */
  smallestAmount: number | null;
}

const FREE_BY_LAW: FeeKind[] = RBZ_RULES.zeroFeeKinds;

/** "1.00% of the amount, never more than US$10.00, free up to US$5.00" */
function priceWords(f: any): string {
  const cur: Currency = f.currency;
  const base = f.calc === 'FLAT' ? (f.flat_amount === 0 ? 'Free' : formatMinor(f.flat_amount, cur)) : `${(f.percent_bps / 100).toFixed(2)}% of the amount`;
  const extras = [f.free_per_month > 0 && `first ${f.free_per_month} each month free`, f.max_amount && `never more than ${formatMinor(f.max_amount, cur)}`, f.exempt_amount_up_to > 0 && `free up to ${formatMinor(f.exempt_amount_up_to, cur)}`].filter(Boolean);
  return extras.length ? `${base}, ${extras.join(', ')}` : base;
}

async function reviewFees(db: Db, costs: PricingCosts, rate: number): Promise<FeeReviewRow[]> {
  const rows = await query<any>(db, `SELECT * FROM fee_schedule WHERE currency = 'USD' AND active ORDER BY applies_to, code`);
  const c = costsIn(costs, 'USD', rate);
  // The smallest withdrawal any tier allows: a smaller one is refused (unless it takes everything in an account), so it is not a size we can lose on.
  const smallest = Number((await one<{ m: string }>(db, `SELECT COALESCE(MIN(min_withdrawal), 0) AS m FROM limit_policies WHERE currency = 'USD'`))?.m ?? 0);
  const out: FeeReviewRow[] = [];
  for (const f of rows) {
    const kind = f.applies_to as FeeKind;
    const cost = transactionCost(kind, f.code, c);
    const chargeable = ['TRANSFER', 'WITHDRAWAL', 'QR_PAYMENT'].includes(kind);
    const floor = kind === 'WITHDRAWAL' ? smallest : 0;
    const amounts = chargeable ? [...new Set([...SAMPLE_AMOUNTS_USD.filter((a) => a >= floor), ...(floor > 0 ? [floor] : [])])].sort((a, b) => a - b) : [0];
    const samples = [];
    for (const amount of amounts) {
      const ch = await computeCharges(db, { kind, currency: 'USD', amount, code: f.code });
      samples.push({ amount, fee: ch.fees, levy: ch.levies, cost, profit: ch.fees - cost });
    }
    const bps = f.calc === 'PERCENT' ? Math.min(f.percent_bps, kind === 'WITHDRAWAL' ? RBZ_RULES.withdrawalFeeMaxBps : kind === 'QR_PAYMENT' ? RBZ_RULES.retailPaymentFeeMaxBps : f.percent_bps) : 0;
    const breakEven = chargeable && bps > 0 ? Math.ceil((cost * 10_000) / bps) : null;
    let status: FeeReviewRow['status'];
    let note = '';
    if (FREE_BY_LAW.includes(kind)) { status = 'FREE_BY_LAW'; note = 'The law makes this free. It is paid for by the transactions and loans that earn.'; }
    else if (kind === 'CARD_ISSUE' || kind === 'CARD_REPLACE') {
      const fee = samples[0]!.fee;
      status = fee > cost ? 'LOSS' : 'AT_COST';
      note = fee > cost ? `The charge is above the cost of ${formatMinor(cost, 'USD')}, which the law does not allow.` : 'The law limits this charge to what the card costs. Update the card cost under Cost assumptions if it changes.';
    } else if (!chargeable) { status = samples[0]!.fee > 0 ? 'PROFIT' : 'FREE_BY_CHOICE'; note = status === 'FREE_BY_CHOICE' ? 'No charge is set.' : ''; }
    else {
      const paid = samples.filter((s) => s.fee > 0);
      const lossy = paid.filter((s) => s.profit < 0);
      status = paid.length === 0 ? 'FREE_BY_CHOICE' : lossy.length ? 'LOSS' : 'PROFIT';
      note = paid.length === 0 ? 'No charge is set, so each one costs us money.'
        : lossy.length ? (kind === 'WITHDRAWAL'
          ? `The law caps this charge, so a withdrawal under ${formatMinor(breakEven ?? 0, 'USD')} costs more to pay out than it earns. Set the smallest withdrawal to at least ${formatMinor(breakEven ?? 0, 'USD')} under Charges and limits (the Limits tab).`
          : 'Some sizes of this transaction cost more than they earn. The law caps the charge, so the smallest ones are paid for by the larger ones.')
        : kind === 'WITHDRAWAL' ? `Every withdrawal earns a profit: the smallest allowed is ${formatMinor(floor, 'USD')}, and the charge covers the cost from ${formatMinor(breakEven ?? 0, 'USD')}. A customer can always take out everything in an account.` : 'Every chargeable size earns a profit. Payments of US$5 or less are free by law.';
    }
    out.push({ code: f.code, name: f.name, price: priceWords(f), kind, currency: 'USD', status, note, samples, breakEvenAmount: breakEven, smallestAmount: kind === 'WITHDRAWAL' && floor > 0 ? floor : null });
  }
  // What the law makes free still costs something to do. It has no row in the charge schedule, so it is shown here, as a cost the earning prices carry.
  for (const [kind, code, name] of [['DEPOSIT', 'DEPOSIT_FREE', 'Deposits'], ['BALANCE_ENQUIRY', 'BALANCE_FREE', 'Balance enquiries']] as Array<[FeeKind, string, string]>) {
    if (out.some((r) => r.kind === kind)) continue;
    const cost = transactionCost(kind, code, c);
    out.push({
      code, name, price: 'Free', kind, currency: 'USD', status: 'FREE_BY_LAW', note: 'The law makes this free. It is paid for by the transactions and loans that earn.',
      samples: [{ amount: 0, fee: 0, levy: 0, cost, profit: -cost }], breakEvenAmount: null, smallestAmount: null,
    });
  }
  return out;
}

export interface Finding { level: 'ERROR' | 'WARN' | 'INFO'; text: string }

/** The whole picture for the Pricing and profit page. */
export async function reviewPricing(db: Db) {
  const costs = await getSetting(db, 'pricing.costs');
  const capBps = await getSetting(db, 'lending.max_effective_monthly_bps');
  const rate = await getSetting(db, 'system.reference_rate_zwg_per_usd');
  const products = await query<any>(db, `SELECT * FROM loan_products ORDER BY currency, monthly_rate_bps`);
  const findings: Finding[] = [];
  const loans = products.map((r) => {
    const p: LoanPricingInput = { monthlyRateBps: r.monthly_rate_bps, adminFeeBps: r.admin_fee_bps, minAmount: r.min_amount, minTermMonths: r.min_term_months, maxTermMonths: r.max_term_months, currency: r.currency };
    const c = costsIn(costs, p.currency, rate);
    const reps = [r.min_amount, scaled(10_000, p.currency, rate), scaled(30_000, p.currency, rate)];
    const terms = [...new Set([p.minTermMonths, Math.min(6, p.maxTermMonths), p.maxTermMonths].filter((t) => t >= p.minTermMonths))];
    const examples = [];
    for (const principal of [...new Set(reps)]) for (const t of terms) examples.push(loanEconomics(p, principal, t, c));
    const allIn = examples.map((e) => e.allInMonthlyBps);
    const problems = loanPriceProblems(p, capBps, costs, rate);
    for (const text of problems) findings.push({ level: r.active ? 'ERROR' : 'WARN', text: `${r.name}: ${text}` });
    return {
      id: r.id, code: r.code, name: r.name, currency: p.currency, active: r.active, monthlyRateBps: p.monthlyRateBps, adminFeeBps: p.adminFeeBps, minAmount: p.minAmount, maxFirstAmount: r.max_first_amount,
      minTermMonths: p.minTermMonths, maxTermMonths: p.maxTermMonths, allInFromBps: Math.min(...allIn), allInToBps: Math.max(...allIn), headroomBps: capBps - Math.max(...allIn),
      breakEvenPrincipal: breakEvenPrincipal(p, c, scaled(1000, p.currency, rate), c.minProfitPerLoan), examples, problems,
    };
  });
  const fees = await reviewFees(db, costs, rate);
  for (const f of fees) {
    if (f.status === 'LOSS' && f.kind !== 'CARD_ISSUE' && f.kind !== 'CARD_REPLACE') findings.push({ level: 'WARN', text: `${f.name}: ${f.note}` });
    if (f.status === 'LOSS' && (f.kind === 'CARD_ISSUE' || f.kind === 'CARD_REPLACE')) findings.push({ level: 'ERROR', text: `${f.name}: ${f.note}` });
    if (f.status === 'FREE_BY_CHOICE' && ['TRANSFER', 'WITHDRAWAL', 'QR_PAYMENT'].includes(f.kind)) findings.push({ level: 'WARN', text: `${f.name}: no charge is set, so every one of these costs Tatmaq money.` });
  }
  const savings = await query<any>(db, `SELECT code, name, category, currency, annual_rate_bps FROM savings_products WHERE active AND annual_rate_bps > 0 ORDER BY currency, annual_rate_bps`);
  const best = loans.filter((l) => l.active && l.currency === 'USD').reduce((m, l) => Math.max(m, l.monthlyRateBps), 0);
  const depositRates = savings.filter((s) => s.currency === 'USD').map((s) => s.annual_rate_bps);
  const dearest = depositRates.length ? Math.max(...depositRates) : 0;
  const lending = await getSetting(db, 'fund.allow_deposit_funded_lending');
  if (dearest > 0 && !lending) findings.push({ level: 'INFO', text: `Savings pay up to ${(dearest / 100).toFixed(2)}% a year. While deposits are not used for lending, that interest is paid out of the profit on loans, charges and merchant fees. Once your deposit-taking licence is recorded you can switch on deposit-funded lending, which puts customers' deposits to work at the loan rates above.` });
  if (!findings.some((f) => f.level === 'ERROR')) findings.unshift({ level: 'INFO', text: 'Every loan product is within the Reserve Bank ceiling and earns a profit on every loan it allows.' });
  return {
    capBps, costs, referenceRate: rate, loans, fees,
    savings: savings.map((s) => ({ code: s.code, name: s.name, category: s.category, currency: s.currency as Currency, annualRateBps: s.annual_rate_bps })),
    spread: { bestLoanMonthlyBps: best, dearestDepositAnnualBps: dearest, depositFundedLending: lending },
    findings, ok: !findings.some((f) => f.level === 'ERROR'),
  };
}

/** The guard used when a loan product is proposed or approved: refuses a price that is over the ceiling or that loses money. */
export async function loanPriceGuard(db: Db, p: LoanPricingInput): Promise<string[]> {
  const costs = await getSetting(db, 'pricing.costs');
  const capBps = await getSetting(db, 'lending.max_effective_monthly_bps');
  const rate = await getSetting(db, 'system.reference_rate_zwg_per_usd');
  return loanPriceProblems(p, capBps, costs, rate);
}
