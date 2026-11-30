import { Router, type RequestHandler } from 'express';
import { pool, one, query } from '../../db/pool';
import { adapterStatus } from '../../adapters';
import { config } from '../../config';
import { runtimeState } from '../../runtime';
import { registrationOpen } from '../../services/customers';
import { cardPaymentsOpen } from '../../services/qrpay';
import { canLend } from '../../services/gate';
import { currentLegal } from '../../services/legalDocs';
import { hasAdmin } from '../../services/setup';
import { listLoanProducts } from '../../services/loans';
import { listProducts } from '../../services/products';
import { RBZ_RULES } from '../../services/fees';
import { getBusinessDate, getSetting, isSimulation } from '../../services/settings';
import { institutionInfo } from '../../services/institution';
import { quoteLoan } from '../../lib/loanMath';
import { challengeUserId } from '../../services/auth';
import { legalPdf } from '../../services/forms';
import { notFound } from '../../lib/errors';

export const publicRouter = Router();

/**
 * What the sign-in and landing pages need before anyone is signed in. Until the deployment is ready it says why instead, so the web app
 * can show the setup page or a status screen. Demo hints appear only in simulation mode.
 */
export const publicConfig: RequestHandler = async (_req, res) => {
  const rt = await runtimeState();
  if (rt.state !== 'READY') return void res.json({ name: 'Tatmaq', ready: false, state: rt.state, message: rt.message });
  const mode = rt.mode!;
  const sim = mode === 'SIMULATION';
  const adapters = await adapterStatus(pool);
  const hints = sim ? await one<{ value: unknown }>(pool, `SELECT value FROM system_settings WHERE key = 'demo.hints'`) : undefined;
  res.json({
    name: 'Tatmaq',
    ready: true,
    state: rt.state,
    // No administrator yet: the web app shows the setup page instead of the site.
    setupRequired: !(await hasAdmin()),
    mode,
    simulation: sim,
    businessDate: await getBusinessDate(pool),
    adapters,
    registrationOpen: await registrationOpen(pool),
    // Without an SMS provider the one-time codes arrive by email, so registration must collect one.
    emailRequired: !adapters.messaging.channels.SMS,
    institution: await institutionInfo(pool),
    features: { moneyMovement: mode !== 'SETUP', cards: adapters.cards.available, qrPayments: await cardPaymentsOpen(pool), loans: mode === 'SETUP' ? false : await canLend(pool) },
    notice: sim
      ? 'SIMULATION MODE: balances, deposits, loans, interest and cards in this system are simulated. No real money moves and no real deposits are taken. Real banking starts only through an authorised structure or licensed partners.'
      : mode === 'SETUP'
        ? 'Tatmaq is online but not yet taking money. You can apply for an account and have your identity verified. Deposits, withdrawals, transfers and loans open when Tatmaq goes live. Please do not send money to Tatmaq yet.'
        : null,
    demo: hints?.value ?? null,
  });
};

/** Every charge, rate and limit published openly, so customers see them before they transact. */
publicRouter.get('/tariff', async (_req, res) => {
  const [savings, loans, fees, levies, limits] = await Promise.all([
    listProducts(pool, { activeOnly: true }),
    listLoanProducts(pool, true),
    query<any>(pool, `SELECT code, name, applies_to, currency, calc, flat_amount, percent_bps, max_amount, free_per_month, exempt_amount_up_to, basis_note FROM fee_schedule WHERE active ORDER BY currency, applies_to, code`),
    query<any>(pool, `SELECT code, name, currency, percent_bps, enabled, basis_note FROM levies ORDER BY currency, code`),
    query<any>(pool, `SELECT tier, currency, max_balance, per_txn_limit, daily_withdrawal, monthly_withdrawal, min_withdrawal, otp_threshold FROM limit_policies ORDER BY currency, tier`),
  ]);
  const ceiling = await getSetting(pool, 'lending.max_effective_monthly_bps');
  // The all-in cost: interest and the admin fee together as one monthly rate, which is what the Reserve Bank's ceiling applies to.
  const loansWithCost = loans.map((l) => {
    const probe = Math.max(l.minAmount, 10_000);
    const cost = [l.minTermMonths, l.maxTermMonths].map((t) => quoteLoan({ principal: probe, termMonths: t, monthlyRateBps: l.monthlyRateBps, adminFeeBps: l.adminFeeBps, repaymentDay: 25, disbursementDate: '2026-01-01' }).allInMonthlyBps);
    return { ...l, allInFromBps: Math.min(...cost), allInToBps: Math.max(...cost) };
  });
  res.json({
    savings, loans: loansWithCost, fees, levies, limits, lendingCeilingBps: ceiling, interestTax: await getSetting(pool, 'tax.interest_withholding'),
    rules: {
      withdrawalFeeMaxBps: RBZ_RULES.withdrawalFeeMaxBps, retailPaymentFeeMaxBps: RBZ_RULES.retailPaymentFeeMaxBps,
      note: 'Cash deposits and balance enquiries are free. Withdrawals cost at most 2%, and card payments at a merchant at most 1.5% (never more than US$20). Transactions of US$5 or less are free (RBZ 2026 directive). On a loan, interest and every fee together never exceed 10% a month.',
    },
  });
});

/**
 * Simulation only, and only where simulation is allowed at all (never on a deployed instance). A real deployment sends the one-time code to
 * the customer's phone or email. With no phone in a demo, the sign-in page shows the "SMS" instead. Anyone who already passed the password
 * step holds the challenge token.
 */
if (config.deployment.allowSimulation) {
  publicRouter.get('/sim/code', async (req, res) => {
    if (!(await isSimulation(pool))) return void res.json({ code: null });
    const userId = challengeUserId(String(req.query.challenge ?? ''));
    const row = await one<{ body: string }>(pool, `SELECT body FROM outbox_messages WHERE user_id = $1 AND kind = 'OTP' ORDER BY id DESC LIMIT 1`, [userId]);
    res.json({ code: row?.body.match(/code is (\d{6})/)?.[1] ?? null });
  });

  /** Only for the seeded demo identifiers: shows the "SMS" carrying a password-reset code so the forgot-password screen can be tried without a phone. */
  publicRouter.get('/sim/reset-code', async (req, res) => {
    const identifier = String(req.query.identifier ?? '').trim().toLowerCase();
    const hints = (await isSimulation(pool)) ? await one<{ value: any }>(pool, `SELECT value FROM system_settings WHERE key = 'demo.hints'`) : undefined;
    const isDemo = [...(hints?.value?.customers ?? []), ...(hints?.value?.staff ?? [])].some((d: { identifier: string }) => d.identifier === identifier);
    if (!isDemo) return void res.json({ code: null });
    const row = await one<{ body: string }>(pool, `SELECT m.body FROM outbox_messages m JOIN users u ON u.id = m.user_id WHERE lower(u.username) = $1 AND m.kind = 'OTP' ORDER BY m.id DESC LIMIT 1`, [identifier]);
    res.json({ code: row?.body.match(/(\d{6})/)?.[1] ?? null });
  });
}

/** The customer terms and the privacy notice, public so that people can read them before they register. */
publicRouter.get('/legal/:slug', async (req, res) => {
  const slug = req.params.slug;
  if (slug !== 'terms' && slug !== 'privacy') throw notFound('Document not found');
  const doc = (await currentLegal(pool))[slug];
  res.json({ slug: doc.slug, title: doc.title, version: doc.version, status: doc.status, intro: doc.intro, sections: doc.sections });
});
publicRouter.get('/legal/:slug/pdf', async (req, res) => {
  const slug = req.params.slug;
  if (slug !== 'terms' && slug !== 'privacy') throw notFound('Document not found');
  const f = await legalPdf(slug);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${f.filename}"`);
  res.send(f.buffer);
});
