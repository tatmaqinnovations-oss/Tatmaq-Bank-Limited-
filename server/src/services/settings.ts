import { Db, one, query } from '../db/pool';
import { todayCAT } from '../lib/dates';
import { AppError } from '../lib/errors';

/**
 * SIMULATION  demo data and simulated services. Only ever runs on a developer machine or in the sandbox.
 * SETUP       online with real records, but customer money is locked. Registration, KYC and configuration work; nothing moves.
 * PRODUCTION  live. Reached only from SETUP, through an approved go-live request (see services/gate.ts).
 */
export type SystemMode = 'SIMULATION' | 'SETUP' | 'PRODUCTION';

/** Defaults are the policy numbers agreed in the planning model; every one is editable by authorised staff. */
export const SETTING_DEFAULTS = {
  // Not a real default: an installation has no mode until it is initialised (see getMode). Present so the key is typed.
  'system.mode': 'SETUP' as SystemMode,
  'registration.open': false,
  // Tatmaq QR card payments between cardholders and merchants. Off until a Super Administrator confirms they are permitted under Tatmaq's licence.
  'cardpay.enabled': false,
  'legal.published': null as null | { version: string; terms: { intro: string; sections: Array<{ heading: string; paragraphs: string[] }> }; privacy: { intro: string; sections: Array<{ heading: string; paragraphs: string[] }> }; publishedAt: string; publishedBy: string },
  'system.go_live': null as null | { at: string; approvalReference: string; requestedBy: string; approvedBy: string; attestation: string },
  'system.auto_advance': true,
  // Indicative ZiG per US$, only used to derive default ZiG thresholds and limits from the US$ ones.
  'system.reference_rate_zwg_per_usd': 26.7,
  // Maker-checker thresholds in minor units. Above these a second, different person must approve.
  'approval.thresholds': {
    USD: { deposit: 100_000, withdrawal: 50_000, loan: 100_000, adjustment: 0, fund: 0 },
    ZWG: { deposit: 2_670_000, withdrawal: 1_335_000, loan: 2_670_000, adjustment: 0, fund: 0 },
  } as Record<string, Record<string, number>>,
  // Lending is funded from the institution's own funds. Customer deposits are never lending capital by default.
  'fund.max_loans_to_own_funds_x100': 100,
  'fund.allow_deposit_funded_lending': false,
  // The Reserve Bank's ceiling on what a microfinance lender may charge: the interest and every fee together, as one rate per month.
  'lending.max_effective_monthly_bps': 1000,
  // What it costs Tatmaq to serve customers, in US$ minor units (cents), and the lending assumptions. Every price is checked against these, so
  // replace the starting figures with your own. Costs in other currencies follow the reference rate.
  'pricing.costs': {
    smsCode: 4, platformPerTransaction: 1, staffVerifyDeposit: 40, staffPayout: 60, physicalCard: 300,
    loanOrigination: 300, loanServicingPerMonth: 75,
    costOfFundsAnnualBps: 1200, expectedLossBps: 500, minProfitPerLoan: 50,
  },
  // Tax held back from savings interest before it is paid, for the Zimbabwe Revenue Authority (the Income Tax Act's resident tax on interest, a final tax).
  // Off until an accountant confirms how it applies to Tatmaq, and whether to hold it on business accounts too.
  'tax.interest_withholding': { enabled: false, rateBps: 1500, individualsOnly: true },
  'fund.liquidity_legal_bps': 3000,
  'fund.liquidity_internal_bps': 4000,
  'fund.liquidity_stop_bps': 3500,
  'fund.reporting_threshold_usd': 100_000,
  'security.otp_ttl_minutes': 5,
  'regulatory.gate': {
    licenceType: null as string | null,
    licenceReference: null as string | null,
    licenceIssuedOn: null as string | null,
    licenceExpiresOn: null as string | null,
    legalAdviceReference: null as string | null,
    partnerName: null as string | null,
    partnerAgreementDate: null as string | null,
    dpcMembershipReference: null as string | null,
    // POTRAZ: the Cyber and Data Protection Act makes a licensed data controller (with a named Data Protection Officer) of anyone who handles customers' data.
    dataControllerLicence: null as string | null,
    dataProtectionOfficer: null as string | null,
    // The Reserve Bank's authorisation of Tatmaq's QR card as a retail payment instrument (RBZ retail payment guidelines, section 3). Needed to switch card payments on.
    paymentAuthorisationReference: null as string | null,
    safeguardingBank: null as string | null,
    safeguardingAccountName: null as string | null,
    safeguardingAccountNumber: null as string | null,
    safeguardingLetterReference: null as string | null,
    amlOfficerName: null as string | null,
    amlOfficerAppointed: false,
    amlPolicyApproved: false,
    termsApprovedByLegal: false,
    approvedTermsVersion: null as string | null,
    tariffReviewed: false,
    // An accountant has confirmed how IMTT, tax on interest and VAT on fees apply, and the tax settings match.
    taxReviewed: false,
    securityReviewReference: null as string | null,
    backupDrillOn: null as string | null,
  },
  'branding.name': 'Tatmaq',
  // How customers reach Tatmaq: shown on the home page, the complaints page and the privacy notice once filled in. Nothing is invented here.
  'branding.contact': { email: null as string | null, phone: null as string | null, address: null as string | null, hours: null as string | null, whatsapp: null as string | null },
};

export type SettingKey = keyof typeof SETTING_DEFAULTS;
type SettingValue<K extends SettingKey> = (typeof SETTING_DEFAULTS)[K];

export async function getSetting<K extends SettingKey>(db: Db, key: K): Promise<SettingValue<K>> {
  const row = await one<{ value: SettingValue<K> }>(db, 'SELECT value FROM system_settings WHERE key = $1', [key]);
  if (!row) return SETTING_DEFAULTS[key];
  const def = SETTING_DEFAULTS[key];
  // Merge object defaults so newly introduced fields never come back undefined.
  if (def && typeof def === 'object' && !Array.isArray(def)) return { ...(def as object), ...(row.value as object) } as SettingValue<K>;
  return row.value;
}

export async function setSetting<K extends SettingKey>(
  db: Db,
  key: K,
  value: SettingValue<K>,
  userId: number | null,
): Promise<void> {
  await query(
    db,
    `INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, JSON.stringify(value), userId && userId > 0 ? userId : null],
  );
}

export async function getBusinessDate(db: Db): Promise<string> {
  const row = await one<{ value: string }>(db, "SELECT value FROM system_settings WHERE key = 'system.business_date'");
  return row?.value ?? todayCAT();
}

export async function setBusinessDate(db: Db, date: string): Promise<void> {
  await query(
    db,
    `INSERT INTO system_settings (key, value, updated_at) VALUES ('system.business_date', to_jsonb($1::text), now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [date],
  );
}

/** The mode this installation is in, or UNINITIALISED when nobody has run the setup yet. */
export async function getMode(db: Db): Promise<SystemMode | 'UNINITIALISED'> {
  const row = await one<{ value: SystemMode }>(db, "SELECT value FROM system_settings WHERE key = 'system.mode'");
  return row?.value ?? 'UNINITIALISED';
}

export const isSimulation = async (db: Db) => (await getMode(db)) === 'SIMULATION';

/** Customer money moves only in SIMULATION (demo) and PRODUCTION. The database enforces the same rule on the ledger itself. */
export async function assertMoneyOpen(db: Db): Promise<void> {
  const mode = await getMode(db);
  if (mode === 'SETUP' || mode === 'UNINITIALISED') {
    throw new AppError(423, 'MONEY_LOCKED', 'Deposits, withdrawals, transfers and loans open when Tatmaq goes live. Until then you can register, complete verification and set up your profile.');
  }
}
