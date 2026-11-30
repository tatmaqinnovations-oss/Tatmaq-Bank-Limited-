import { Db, Tx, one, query } from '../db/pool';
import { adapterStatus } from '../adapters';
import { config } from '../config';
import { tlsPosture } from '../db/connection';
import { exposureReport } from '../db/migrate';
import { badRequest } from '../lib/errors';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { currentTermsVersion, termsApproved } from './legalDocs';
import { getMode, getSetting, SETTING_DEFAULTS, setSetting } from './settings';

export const LICENCE_TYPES = [
  { code: 'PARTNER_ONLY', label: 'Technology platform working under a licensed partner' },
  { code: 'PAYMENT_PARTNER', label: 'Payment service and card programme operated through authorised partners' },
  { code: 'CREDIT_ONLY_MFI', label: 'Credit-only microfinance institution (lending only, no deposits)' },
  { code: 'DTMFI', label: 'Deposit-taking microfinance institution' },
  { code: 'COMMERCIAL_BANK', label: 'Registered bank' },
] as const;

/** Models where a licensed partner holds the licence and Tatmaq's own evidence is the partner agreement. */
const PARTNER_MODELS: string[] = ['PARTNER_ONLY', 'PAYMENT_PARTNER'];
const DEPOSIT_TAKING: string[] = ['DTMFI', 'COMMERCIAL_BANK'];
const LENDING: string[] = ['CREDIT_ONLY_MFI', 'DTMFI', 'COMMERCIAL_BANK'];

export const ATTESTATION =
  'I confirm, on behalf of Tatmaq Bank Limited, that the authorisations, safeguarding arrangements and policies recorded on this page are true and in force, that Tatmaq may lawfully accept customer deposits under them, and that I understand customer money starts moving as soon as the second approver confirms.';

export interface GateItem {
  key: string;
  group: 'AUTHORISATION' | 'OPERATIONS' | 'PLATFORM';
  label: string;
  done: boolean;
  /** Required items must all be done before Tatmaq can go live. The others are advice. */
  required: boolean;
  detail: string;
  /** Something the person can do about it. */
  help?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BOOLEAN_FIELDS = ['amlOfficerAppointed', 'amlPolicyApproved', 'termsApprovedByLegal', 'tariffReviewed', 'taxReviewed'];
const EVIDENCE_FIELDS = Object.keys(SETTING_DEFAULTS['regulatory.gate']);
const DATE_FIELDS = ['licenceIssuedOn', 'licenceExpiresOn', 'partnerAgreementDate', 'backupDrillOn'];

const hasText = (v: string | null | undefined) => !!v && v.trim().length > 0;
const today = () => new Date().toISOString().slice(0, 10);

/**
 * The go-live gate (blueprint section 22). A new installation starts in SETUP, which is online with real records but with customer
 * money locked. Required items are the facts that make it lawful and safe to take customers' money; the rest is advice. Items marked
 * system are checked by the platform itself and cannot be typed in.
 */
export async function gateStatus(db: Db) {
  const g = await getSetting(db, 'regulatory.gate');
  const mode = await getMode(db);
  const depositTaking = DEPOSIT_TAKING.includes(g.licenceType ?? '');
  const partnerModel = PARTNER_MODELS.includes(g.licenceType ?? '');
  const status = await adapterStatus(db);
  const channels = status.messaging.channels;
  const posture = tlsPosture(config.databaseUrl);

  const staff = await query<{ id: number; super_admin: boolean; totp: boolean }>(
    db,
    `SELECT u.id,
            EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_code = 'SUPER_ADMIN') AS super_admin,
            EXISTS (SELECT 1 FROM staff_totp t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL) AS totp
       FROM users u WHERE u.kind = 'STAFF' AND u.status = 'ACTIVE'`,
  );
  const admins = staff.filter((s) => s.super_admin);
  const withoutTotp = staff.filter((s) => !s.totp);
  const backup = await one<{ started_at: string }>(db, `SELECT started_at FROM backup_runs WHERE status = 'OK' AND verified_ok AND started_at > now() - interval '48 hours' ORDER BY id DESC LIMIT 1`);
  const cardpayOn = await getSetting(db, 'cardpay.enabled');
  const contact = await getSetting(db, 'branding.contact');
  const missingContact = ([['email', 'an email address'], ['phone', 'a phone number'], ['address', 'an office address']] as const).filter(([k]) => !hasText(contact[k])).map(([, what]) => what);
  const daily = await one<{ started_at: string }>(db, `SELECT started_at FROM job_runs WHERE job = 'daily' AND ok AND started_at > now() - interval '36 hours' ORDER BY id DESC LIMIT 1`);
  const exposure = await exposureReport(db);
  const interestProducts = depositTaking
    ? []
    : await query<{ name: string }>(db, `SELECT name FROM savings_products WHERE active AND annual_rate_bps > 0 AND interest_method <> 'NONE' ORDER BY name`);

  const expired = !!g.licenceExpiresOn && g.licenceExpiresOn < today();
  const licenceDone = !!g.licenceType && hasText(g.licenceReference) && (!partnerModel || (hasText(g.partnerName) && hasText(g.partnerAgreementDate))) && !expired;
  const termsVersion = await currentTermsVersion(db);
  const termsOk = termsApproved(g, termsVersion);

  const items: GateItem[] = [
    {
      key: 'licence', group: 'AUTHORISATION', required: true, done: licenceDone,
      label: 'Licence, or a licensed partner\'s agreement, recorded',
      detail: g.licenceType ? `${g.licenceType}${g.licenceReference ? `, reference ${g.licenceReference}` : ', no reference yet'}${expired ? ' (EXPIRED)' : ''}${partnerModel ? `; partner ${g.partnerName ?? 'not named'}${g.partnerAgreementDate ? `, agreement ${g.partnerAgreementDate}` : ''}` : ''}` : 'Not recorded',
      help: 'Record the licence type and the Reserve Bank reference. If a licensed partner holds the licence, record the partner and the date of the signed agreement.',
    },
    {
      key: 'legal', group: 'AUTHORISATION', required: true, done: hasText(g.legalAdviceReference),
      label: 'Professional legal advice obtained',
      detail: g.legalAdviceReference ?? 'Not recorded',
      help: 'Record the reference of the written advice from your lawyers.',
    },
    {
      key: 'safeguarding', group: 'AUTHORISATION', required: true,
      done: hasText(g.safeguardingBank) && hasText(g.safeguardingAccountName) && hasText(g.safeguardingAccountNumber) && hasText(g.safeguardingLetterReference),
      label: 'Safeguarding account for customer money confirmed by the bank',
      detail: hasText(g.safeguardingBank) ? `${g.safeguardingBank}, ${g.safeguardingAccountName ?? 'account name missing'}, ${g.safeguardingLetterReference ? `bank letter ${g.safeguardingLetterReference}` : 'no bank letter reference'}` : 'Not recorded',
      help: 'Open a separate account at a licensed bank for customer money, and record the bank\'s letter confirming it is held for customers.',
    },
    {
      key: 'terms', group: 'AUTHORISATION', required: true, done: termsOk,
      label: 'Customer terms and privacy notice approved by legal counsel',
      detail: termsOk ? `Version ${termsVersion} approved` : /draft/i.test(termsVersion) ? `Still the built-in draft wording (${termsVersion})` : g.approvedTermsVersion === termsVersion ? 'Not approved' : `Published version is ${termsVersion}; approval recorded for ${g.approvedTermsVersion ?? 'none'}`,
      help: 'Paste counsel\'s approved wording under Customer terms and privacy notice below and publish it, then tick the approval with that same version name.',
    },
    {
      key: 'data', group: 'AUTHORISATION', required: true, done: hasText(g.dataControllerLicence) && hasText(g.dataProtectionOfficer),
      label: 'Registered with POTRAZ as a data controller, with a Data Protection Officer',
      detail: `${hasText(g.dataControllerLicence) ? `Licence ${g.dataControllerLicence}` : 'No data controller licence recorded'}; ${hasText(g.dataProtectionOfficer) ? `officer ${g.dataProtectionOfficer}` : 'no Data Protection Officer named'}`,
      help: 'The Cyber and Data Protection Act and its 2024 regulations make anyone who handles customers\' personal data a licensed data controller (Form DP1 to POTRAZ) with a named officer (Form DP2). Also tell POTRAZ that customer data is kept abroad.',
    },
    {
      key: 'payments', group: 'AUTHORISATION', required: false, done: hasText(g.paymentAuthorisationReference),
      label: 'Reserve Bank authorisation of the QR card as a payment instrument',
      detail: g.paymentAuthorisationReference ?? 'Not recorded. Card payments cannot be switched on without it.',
      help: 'The Reserve Bank\'s retail payment guidelines say no one may issue a retail payment instrument without its authorisation. Record the reference, then switch on card payments under Cards.',
    },
    {
      key: 'aml', group: 'AUTHORISATION', required: true, done: hasText(g.amlOfficerName) && g.amlOfficerAppointed && g.amlPolicyApproved,
      label: 'AML/CFT officer appointed and policy approved',
      detail: `${g.amlOfficerAppointed ? `Officer: ${g.amlOfficerName ?? 'name missing'}` : 'No officer appointed'}; ${g.amlPolicyApproved ? 'policy approved' : 'policy not approved'}`,
    },
    {
      key: 'dpc', group: 'AUTHORISATION', required: depositTaking, done: depositTaking ? hasText(g.dpcMembershipReference) : true,
      label: 'Deposit Protection Corporation membership',
      detail: depositTaking ? g.dpcMembershipReference ?? 'Not recorded' : 'Not required for this licence type',
    },
    {
      key: 'security', group: 'AUTHORISATION', required: false, done: hasText(g.securityReviewReference),
      label: 'Independent security review completed',
      detail: g.securityReviewReference ?? 'Not recorded. The regulator will expect one.',
      help: 'Have an independent firm test the deployed system and record their report reference.',
    },
    {
      key: 'tax', group: 'OPERATIONS', required: true, done: g.taxReviewed,
      label: 'Tax set-up confirmed by an accountant',
      detail: g.taxReviewed ? 'Confirmed' : 'Confirm how the transfer tax (IMTT), tax on savings interest and VAT on fees apply to Tatmaq, and that the levy and charge settings match.',
      help: 'The transfer tax (IMTT) and tax on interest are held for the Zimbabwe Revenue Authority and paid over by the 10th of the following month. They are switched off until you confirm they apply.',
    },
    {
      key: 'contact', group: 'OPERATIONS', required: true, done: missingContact.length === 0,
      label: 'Customers can reach us: contact details are published',
      detail: missingContact.length === 0 ? 'Email, phone and office address are published' : `Still to fill in: ${missingContact.join(', ')}`,
      help: 'Fill in Settings, Contact details. They appear on the home page, the complaints page and the privacy notice, and nowhere before then. The Reserve Bank expects complaints to be easy to make, and the data protection law expects the data controller to be reachable.',
    },
    {
      key: 'tariff', group: 'OPERATIONS', required: true, done: g.tariffReviewed,
      label: 'Products, charges and limits reviewed and approved',
      detail: g.tariffReviewed ? 'Reviewed' : 'The starting products, charges and limits are defaults. Review each one, then confirm.',
    },
    {
      key: 'products', group: 'OPERATIONS', required: true, done: interestProducts.length === 0,
      label: 'No deposit interest is offered without a deposit-taking licence',
      detail: interestProducts.length ? `Deactivate the interest-bearing products: ${interestProducts.map((p) => p.name).join(', ')}` : depositTaking ? 'Deposit-taking licence recorded' : 'No interest-bearing products are active',
    },
    {
      key: 'drill', group: 'OPERATIONS', required: true, done: hasText(g.backupDrillOn),
      label: 'A backup restore drill has been carried out',
      detail: g.backupDrillOn ? `Restored successfully on ${g.backupDrillOn}` : 'Not recorded',
      help: 'Restore a recent encrypted backup into an empty database (npm run backup:restore) and confirm the customers and balances match, then record the date.',
    },
    {
      key: 'settlement', group: 'OPERATIONS', required: false, done: true,
      label: 'How money is settled',
      detail: status.payments.name,
    },
    {
      key: 'cards', group: 'OPERATIONS', required: false, done: cardpayOn,
      label: 'QR card payments reviewed and switched on',
      detail: cardpayOn
        ? 'Switched on: customers can pay approved merchants with their Tatmaq QR card.'
        : "Switched off: customers can have Tatmaq QR cards but cannot pay with them. Switch payments on under Cards once counsel has confirmed the product fits Tatmaq's licence.",
    },
    {
      key: 'admins', group: 'PLATFORM', required: true, done: admins.length >= 2 && admins.every((a) => a.totp),
      label: 'At least two Super Administrators, each with an authenticator app',
      detail: `${admins.length} active, ${admins.filter((a) => a.totp).length} with an authenticator app`,
      help: 'Going live needs a second person to approve. Add another Super Administrator under Staff and roles; they enrol their authenticator at first sign-in.',
    },
    {
      key: 'staff2fa', group: 'PLATFORM', required: true, done: withoutTotp.length === 0,
      label: 'Every active staff member uses an authenticator app',
      detail: withoutTotp.length ? `${withoutTotp.length} staff account(s) have not enrolled; they must sign in once or be disabled` : 'All staff enrolled',
    },
    {
      key: 'messaging', group: 'PLATFORM', required: true, done: channels.EMAIL || channels.SMS,
      label: 'Customers can receive one-time codes (email or SMS configured)',
      detail: channels.EMAIL || channels.SMS ? [channels.SMS ? 'SMS' : null, channels.EMAIL ? 'email' : null].filter(Boolean).join(' and ') + ' configured' : 'Neither is configured. Set SMTP_URL and MAIL_FROM (or the Twilio variables).',
    },
    {
      key: 'backups', group: 'PLATFORM', required: true, done: !!backup,
      label: 'A verified encrypted backup exists from the last 48 hours',
      detail: backup ? `Latest ${new Date(backup.started_at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'None in the last 48 hours. Enable the Backups workflow in GitHub Actions, or run npm run backup.',
    },
    {
      key: 'daily', group: 'PLATFORM', required: true, done: !!daily,
      label: 'End-of-day processing ran in the last 36 hours',
      detail: daily ? `Last run ${new Date(daily.started_at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'No successful run recorded. Set CRON_SECRET so the daily job can run, or press Run end of day on the System page.',
    },
    {
      key: 'exposure', group: 'PLATFORM', required: true, done: exposure.tablesWithoutRls.length === 0 && !exposure.apiRolesCanRead,
      label: 'The database is closed to the public Data API',
      detail: exposure.tablesWithoutRls.length ? `${exposure.tablesWithoutRls.length} table(s) without row level security` : exposure.apiRolesCanRead ? 'The anon or authenticated role can read tables' : 'Row level security on every table; anon and authenticated roles have no access',
    },
    {
      key: 'tls', group: 'PLATFORM', required: true, done: posture !== 'plain',
      label: 'The database connection is encrypted',
      detail: posture === 'verified' ? 'Encrypted and the server certificate is verified' : posture === 'encrypted' ? 'Encrypted. Add DATABASE_CA_CERT to also verify the server certificate.' : posture === 'local' ? 'The database is on the same machine' : 'Not encrypted',
    },
  ];

  const pending = await one<{ id: number; reference: string; requested_by: number }>(db, `SELECT id, reference, requested_by FROM approval_requests WHERE type = 'GO_LIVE' AND status = 'PENDING' ORDER BY id DESC LIMIT 1`);
  const missing = items.filter((i) => i.required && !i.done);
  return {
    mode,
    liveAllowed: missing.length === 0,
    missing: missing.map((m) => m.key),
    items,
    licence: g,
    depositTaking,
    adapters: status,
    attestation: ATTESTATION,
    termsVersion,
    pendingRequest: pending ? { id: pending.id, reference: pending.reference, requestedBy: pending.requested_by } : null,
    goLive: await getSetting(db, 'system.go_live'),
    registrationOpen: await getSetting(db, 'registration.open'),
  };
}

export async function updateGateEvidence(tx: Tx, patch: Record<string, unknown>, actor: Actor, ctx: RequestCtx) {
  const before = await getSetting(tx, 'regulatory.gate');
  const next: Record<string, unknown> = { ...before };
  for (const [k, v] of Object.entries(patch)) {
    if (!EVIDENCE_FIELDS.includes(k)) throw badRequest(`Unknown field ${k}`, 'BAD_FIELD');
    if (BOOLEAN_FIELDS.includes(k)) {
      if (typeof v !== 'boolean') throw badRequest(`${k} must be yes or no`, 'BAD_FIELD');
      next[k] = v;
      continue;
    }
    if (v !== null && typeof v !== 'string') throw badRequest(`${k} must be text`, 'BAD_FIELD');
    const text = typeof v === 'string' ? v.trim() : '';
    if (DATE_FIELDS.includes(k) && text && !DATE.test(text)) throw badRequest(`${k} must be a date (YYYY-MM-DD)`, 'BAD_FIELD');
    next[k] = text === '' ? null : text;
  }
  if (next.licenceType && !LICENCE_TYPES.some((t) => t.code === next.licenceType)) throw badRequest('Unknown licence type', 'BAD_FIELD');
  if (next.licenceIssuedOn && next.licenceExpiresOn && String(next.licenceExpiresOn) < String(next.licenceIssuedOn)) throw badRequest('The licence cannot expire before it was issued', 'BAD_FIELD');
  await setSetting(tx, 'regulatory.gate', next as any, actor.userId);
  await audit(tx, { actor, ctx, action: 'GATE_EVIDENCE_UPDATED', entityType: 'settings', entityId: 'regulatory.gate', summary: 'Go-live evidence updated', before, after: next });
}

/** Opening registration to the public needs the terms counsel approved: customers must never accept a draft. */
export async function setRegistrationOpen(tx: Tx, open: boolean, actor: Actor, ctx: RequestCtx) {
  if (open) {
    const g = await getSetting(tx, 'regulatory.gate');
    if (!termsApproved(g, await currentTermsVersion(tx))) throw badRequest('Registration opens to the public once counsel has approved the customer terms (record the approval under Go live).', 'TERMS_NOT_APPROVED');
  }
  await setSetting(tx, 'registration.open', open, actor.userId);
  await audit(tx, { actor, ctx, action: open ? 'REGISTRATION_OPENED' : 'REGISTRATION_CLOSED', entityType: 'settings', entityId: 'registration.open', summary: open ? 'Public registration opened' : 'Public registration closed' });
}

/**
 * Deposit interest may only be offered under a deposit-taking licence. Demo mode allows it so the maths can be shown; SETUP allows
 * configuring it (nothing can be deposited yet) and the go-live gate checks the products again.
 */
export async function canOfferDepositInterest(db: Db): Promise<boolean> {
  const mode = await getMode(db);
  if (mode !== 'PRODUCTION') return true;
  const g = await getSetting(db, 'regulatory.gate');
  return DEPOSIT_TAKING.includes(g.licenceType ?? '');
}

export async function canLend(db: Db): Promise<boolean> {
  const mode = await getMode(db);
  if (mode !== 'PRODUCTION') return true;
  const g = await getSetting(db, 'regulatory.gate');
  return LENDING.includes(g.licenceType ?? '');
}
