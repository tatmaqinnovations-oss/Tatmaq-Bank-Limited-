import { Db, Tx, one, pool, query, withTx } from '../db/pool';
import { hashPassword } from '../lib/crypto';
import { Currency } from '../lib/money';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { nextCustomerNumber, normalisePhone } from '../lib/ids';
import { passwordProblem } from '../lib/secrets-policy';
import { Actor, RequestCtx } from '../types';
import { adapters } from '../adapters';
import { audit } from './audit';
import { notify, notifyStaffWith } from './notifications';
import { openAccount, setAccountStatus } from './accounts';
import { getMode, getSetting, isSimulation } from './settings';
import { generateOnboardingDocuments } from './forms';
import { currentLegal, termsHash } from './legalDocs';

export interface RegisterInput {
  type: 'INDIVIDUAL' | 'BUSINESS';
  fullName: string;
  dateOfBirth: string;
  nationalId: string;
  idDocumentType?: string;
  phone: string;
  email?: string | null;
  address: string;
  nextOfKin: { name: string; phone: string; relationship: string; address?: string };
  business?: { name: string; registrationNumber?: string; taxNumber?: string; activity?: string } | null;
  employment?: { employer?: string; jobTitle?: string; employmentType?: string; monthsEmployed?: number } | null;
  password: string;
  currencies?: Currency[];
  acceptedTerms: boolean;
}

function ageOn(dob: string, today = new Date()): number {
  const d = new Date(`${dob}T00:00:00Z`);
  let age = today.getUTCFullYear() - d.getUTCFullYear();
  const m = today.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && today.getUTCDate() < d.getUTCDate())) age--;
  return age;
}

/** Demo registration is always open. A real installation opens it deliberately, once counsel has approved the terms (or at go-live). */
export async function registrationOpen(db: Db): Promise<boolean> {
  return (await getMode(db)) === 'SIMULATION' || (await getSetting(db, 'registration.open'));
}

export async function registerCustomer(input: RegisterInput, ctx: RequestCtx): Promise<{ customerId: number; userId: number }> {
  if (!(await registrationOpen(pool))) throw forbidden('Registration is not open yet. Please check back soon.', 'REGISTRATION_CLOSED');
  if (!input.acceptedTerms) throw unprocessable('You must accept the terms and conditions to apply', 'TERMS_REQUIRED');
  if (ageOn(input.dateOfBirth) < 18) throw unprocessable('Applicants must be at least 18 years old', 'UNDERAGE');
  const phone = normalisePhone(input.phone);
  const email = input.email?.trim().toLowerCase() || null;
  if (!email && !(await adapters.messaging.channels(pool)).SMS) throw unprocessable('Add an email address: your sign-in codes are sent there.', 'EMAIL_REQUIRED');
  const problem = passwordProblem(input.password, [input.fullName, ...input.fullName.split(/\s+/), phone, (email ?? '').split('@')[0]]);
  if (problem) throw unprocessable(problem, 'WEAK_PASSWORD');
  const passwordHash = await hashPassword(input.password);
  const simulated = await isSimulation(pool);

  try {
    return await withTx(async (tx) => {
      const username = email ?? phone;
      const user = await one<{ id: number }>(
        tx,
        `INSERT INTO users (kind, username, email, phone, password_hash, status) VALUES ('CUSTOMER',$1,$2,$3,$4,'PENDING') RETURNING id`,
        [username, email, phone, passwordHash],
      );
      const customer = await one<{ id: number }>(
        tx,
        `INSERT INTO customers (user_id, type, full_name, date_of_birth, national_id, id_document_type, phone, email, address, next_of_kin, business, employment, is_simulated)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13) RETURNING id`,
        [
          user!.id, input.type, input.fullName.trim(), input.dateOfBirth, input.nationalId.trim().toUpperCase(), input.idDocumentType ?? 'NATIONAL_ID',
          phone, email, input.address.trim(), JSON.stringify(input.nextOfKin), JSON.stringify(input.business ?? null),
          JSON.stringify({ ...(input.employment ?? {}), requestedCurrencies: input.currencies?.length ? input.currencies : ['USD'] }), simulated,
        ],
      );
      const { terms } = await currentLegal(tx);
      await query(tx, `INSERT INTO signatures (subject_type, subject_id, signer_user_id, method, typed_name, doc_sha256, ip, user_agent) VALUES ($1,$2,$3,'ACCEPTANCE',$4,$5,$6,$7)`, [
        `TERMS_${terms.version}`, customer!.id, user!.id, input.fullName.trim(), termsHash(terms), ctx.ip ?? null, ctx.userAgent?.slice(0, 240) ?? null,
      ]);
      await notify(tx, { userId: user!.id, category: 'ACCOUNT', title: 'Application received', body: 'Thank you for applying. Upload your identity documents so we can verify and approve your account.' });
      await notifyStaffWith(tx, 'customers.approve', { category: 'ACCOUNT', title: 'New customer application', body: `${input.fullName.trim()} has applied to join.`, data: { customerId: customer!.id } });
      await audit(tx, { action: 'CUSTOMER_REGISTERED', entityType: 'customer', entityId: customer!.id, summary: `Application from ${input.fullName.trim()}`, ctx });
      return { customerId: customer!.id, userId: user!.id };
    });
  } catch (err: any) {
    if (err?.code === '23505') {
      if (/users_email/.test(err.constraint)) throw conflict('An account with that email already exists', 'EMAIL_TAKEN');
      if (/users_phone/.test(err.constraint)) throw conflict('An account with that phone number already exists', 'PHONE_TAKEN');
      if (/national_id/.test(err.constraint)) throw conflict('An application with that identity number already exists', 'ID_TAKEN');
      throw conflict('An account with those details already exists', 'DUPLICATE');
    }
    throw err;
  }
}

export async function getCustomer(db: Db, customerId: number) {
  const c = await one<any>(db, 'SELECT * FROM customers WHERE id = $1', [customerId]);
  if (!c) throw notFound('Customer not found');
  return c;
}

export async function customerByUser(db: Db, userId: number) {
  return one<any>(db, 'SELECT * FROM customers WHERE user_id = $1', [userId]);
}

export const publicProfile = (c: any) => ({
  id: c.id, customerNumber: c.customer_number, type: c.type, fullName: c.full_name, dateOfBirth: c.date_of_birth, nationalId: c.national_id,
  phone: c.phone, email: c.email, address: c.address, nextOfKin: c.next_of_kin, business: c.business, employment: c.employment,
  status: c.status, kycStatus: c.kyc_status, kycTier: c.kyc_tier, rejectionReason: c.rejection_reason, createdAt: c.created_at,
  approvedAt: c.approved_at, simulated: c.is_simulated, riskRating: c.risk_rating, merchant: !!c.merchant_enabled,
});

export async function searchCustomers(db: Db, f: { q?: string; status?: string; limit?: number; offset?: number }) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}`); }
  if (f.q) { params.push(`%${f.q}%`); where.push(`(c.full_name ILIKE $${params.length} OR c.customer_number ILIKE $${params.length} OR c.phone ILIKE $${params.length} OR c.national_id ILIKE $${params.length} OR c.email ILIKE $${params.length})`); }
  params.push(Math.min(f.limit ?? 50, 200), f.offset ?? 0);
  const rows = await query<any>(
    db,
    `SELECT c.*, (SELECT count(*) FROM accounts a WHERE a.customer_id = c.id AND a.status <> 'CLOSED') AS accounts,
            COALESCE((SELECT SUM(-lb.net_debit) FROM accounts a JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id
                       WHERE a.customer_id = c.id AND a.currency = 'USD'), 0)::bigint AS usd_balance
       FROM customers c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY c.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return rows.map((r) => ({ ...publicProfile(r), accounts: Number(r.accounts), usdBalance: Number(r.usd_balance) }));
}

// ----------------------------------------------------------------------------- KYC & approval

export async function verifyKyc(
  tx: Tx,
  customerId: number,
  input: { tier: 'TIER1' | 'TIER2' | 'TIER3' | 'BUSINESS'; riskRating?: 'LOW' | 'MEDIUM' | 'HIGH'; notes?: string },
  actor: Actor,
  ctx: RequestCtx,
) {
  const c = await getCustomer(tx, customerId);
  if (c.user_id === actor.userId) throw forbidden('You cannot verify your own identity record', 'SELF_APPROVAL');
  if (c.status === 'CLOSED' || c.status === 'REJECTED') throw conflict('This application is closed');
  const docs = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM documents WHERE customer_id = $1 AND kind IN ('KYC_ID','KYC_PASSPORT')`, [customerId]);
  if (!docs || docs.n === 0) throw unprocessable('Upload and review an identity document before verifying KYC', 'NO_ID_DOCUMENT');
  if (input.tier !== 'TIER1') {
    const res = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM documents WHERE customer_id = $1 AND kind = 'PROOF_OF_RESIDENCE'`, [customerId]);
    if (!res || res.n === 0) throw unprocessable('Tier 2 and above need proof of residence on file', 'NO_RESIDENCE_PROOF');
  }
  await query(
    tx,
    `UPDATE customers SET kyc_status = 'VERIFIED', kyc_tier = $2, risk_rating = COALESCE($3, risk_rating), kyc_verified_by = $4, kyc_verified_at = now() WHERE id = $1`,
    [customerId, input.tier, input.riskRating ?? null, actor.userId],
  );
  await audit(tx, { actor, ctx, action: 'KYC_VERIFIED', entityType: 'customer', entityId: customerId, summary: `KYC verified at ${input.tier}`, before: { tier: c.kyc_tier, kyc: c.kyc_status }, after: { tier: input.tier, notes: input.notes } });
}

export async function approveCustomer(tx: Tx, customerId: number, actor: Actor, ctx: RequestCtx, opts: { currencies?: Currency[] } = {}) {
  const c = await getCustomer(tx, customerId);
  if (c.status !== 'PENDING_APPROVAL') throw conflict(`Application is ${c.status.toLowerCase().replace('_', ' ')}`, 'BAD_STATE');
  if (c.user_id === actor.userId) throw forbidden('You cannot approve your own application', 'SELF_APPROVAL');
  if (c.kyc_status !== 'VERIFIED') throw unprocessable('Verify the applicant\'s identity (KYC) before approving', 'KYC_NOT_VERIFIED');
  const customerNumber = await nextCustomerNumber(tx);
  await query(tx, `UPDATE customers SET status = 'ACTIVE', customer_number = $2, approved_by = $3, approved_at = now(), rejection_reason = NULL WHERE id = $1`, [customerId, customerNumber, actor.userId]);
  await query(tx, `UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [c.user_id]);
  const requested: Currency[] = opts.currencies?.length ? opts.currencies : (c.employment?.requestedCurrencies as Currency[]) ?? ['USD'];
  const accounts: { id: number; accountNumber: string; currency: Currency }[] = [];
  for (const currency of [...new Set(requested)]) {
    const a = await openAccount(tx, { customerId, category: c.type === 'BUSINESS' ? 'BUSINESS' : 'CURRENT', currency, nickname: `${currency} main account`, status: 'ACTIVE' });
    accounts.push({ ...a, currency });
  }
  await audit(tx, { actor, ctx, action: 'CUSTOMER_APPROVED', entityType: 'customer', entityId: customerId, summary: `Approved ${c.full_name} as ${customerNumber}`, after: { customerNumber, accounts } });
  await generateOnboardingDocuments(tx, customerId, actor, accounts);
  await notify(tx, {
    userId: c.user_id, category: 'ACCOUNT', title: 'Welcome to Tatmaq',
    body: `Your application is approved. Customer ID ${customerNumber}. Account ${accounts.map((a) => `${a.accountNumber} (${a.currency})`).join(', ')}. Sign in and set your transaction PIN to start.`,
    sms: true, email: true, data: { customerNumber },
  });
  return { customerNumber, accounts };
}

export async function rejectCustomer(tx: Tx, customerId: number, reason: string, actor: Actor, ctx: RequestCtx) {
  const c = await getCustomer(tx, customerId);
  if (c.status !== 'PENDING_APPROVAL') throw conflict('Only pending applications can be rejected', 'BAD_STATE');
  await query(tx, `UPDATE customers SET status = 'REJECTED', rejection_reason = $2, kyc_status = CASE WHEN kyc_status = 'VERIFIED' THEN kyc_status ELSE 'REJECTED' END WHERE id = $1`, [customerId, reason]);
  await audit(tx, { actor, ctx, action: 'CUSTOMER_REJECTED', entityType: 'customer', entityId: customerId, summary: `Rejected application: ${reason}` });
  await notify(tx, { userId: c.user_id, category: 'ACCOUNT', title: 'Application update', body: `We could not approve your application yet: ${reason}. You can correct your details and resubmit.`, sms: true });
}

export async function resubmitApplication(userId: number, changes: Partial<Pick<RegisterInput, 'address' | 'phone' | 'nextOfKin' | 'employment'>>) {
  return withTx(async (tx) => {
    const c = await customerByUser(tx, userId);
    if (!c || c.status !== 'REJECTED') throw badRequest('There is no rejected application to resubmit');
    await query(
      tx,
      `UPDATE customers SET status = 'PENDING_APPROVAL', rejection_reason = NULL, kyc_status = 'PENDING',
              address = COALESCE($2, address), next_of_kin = COALESCE($3::jsonb, next_of_kin) WHERE id = $1`,
      [c.id, changes.address ?? null, changes.nextOfKin ? JSON.stringify(changes.nextOfKin) : null],
    );
    await notifyStaffWith(tx, 'customers.approve', { category: 'ACCOUNT', title: 'Application resubmitted', body: `${c.full_name} resubmitted an application.`, data: { customerId: c.id } });
    await audit(tx, { action: 'CUSTOMER_RESUBMITTED', entityType: 'customer', entityId: c.id, summary: 'Applicant resubmitted after rejection' });
  });
}

// ----------------------------------------------------------------------------- status & profile

export type CustomerStatus = 'ACTIVE' | 'SUSPENDED' | 'RESTRICTED' | 'CLOSED';

/** Applies a status to the customer and every one of their accounts. Protective states are immediate; reinstatement and closure go through approval. */
export async function applyCustomerStatus(tx: Tx, customerId: number, status: CustomerStatus, reason: string, actor: Actor, ctx: RequestCtx) {
  const c = await getCustomer(tx, customerId);
  if (status === 'CLOSED') {
    const open = await one<{ n: number }>(
      tx,
      `SELECT count(*) AS n FROM accounts a JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id
        WHERE a.customer_id = $1 AND a.status <> 'CLOSED' AND lb.net_debit <> 0`,
      [customerId],
    );
    if (open && open.n > 0) throw conflict('Close is only possible once every account balance is zero', 'NONZERO_BALANCE');
    const loans = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM loans WHERE customer_id = $1 AND status = 'ACTIVE'`, [customerId]);
    if (loans && loans.n > 0) throw conflict('The customer still has an active loan', 'ACTIVE_LOAN');
  }
  await query(tx, 'UPDATE customers SET status = $2, status_reason = $3 WHERE id = $1', [customerId, status, reason]);
  const accts = await query<{ id: number }>(tx, `SELECT id FROM accounts WHERE customer_id = $1 AND status <> 'CLOSED' AND status <> 'PENDING_APPROVAL'`, [customerId]);
  for (const a of accts) await setAccountStatus(tx, a.id, status);
  await audit(tx, { actor, ctx, action: `CUSTOMER_${status}`, entityType: 'customer', entityId: customerId, summary: `${c.full_name} set to ${status}: ${reason}`, before: { status: c.status }, after: { status } });
  await notify(tx, {
    userId: c.user_id, category: 'ACCOUNT', title: status === 'ACTIVE' ? 'Account reinstated' : `Account ${status.toLowerCase()}`,
    body: status === 'ACTIVE' ? 'Your account is active again.' : `Your account is now ${status.toLowerCase()}. Contact Tatmaq if you need help.`, sms: true,
  });
}

export async function updateOwnProfile(
  userId: number,
  patch: { address?: string; email?: string | null; nextOfKin?: RegisterInput['nextOfKin']; employment?: RegisterInput['employment']; notificationPrefs?: { sms?: boolean; email?: boolean } },
) {
  return withTx(async (tx) => {
    const c = await customerByUser(tx, userId);
    if (!c) throw notFound('Profile not found');
    const employment = patch.employment ? { ...(c.employment ?? {}), ...patch.employment, requestedCurrencies: c.employment?.requestedCurrencies } : null;
    try {
      await query(
        tx,
        `UPDATE customers SET address = COALESCE($2, address), email = COALESCE($3, email), next_of_kin = COALESCE($4::jsonb, next_of_kin), employment = COALESCE($5::jsonb, employment) WHERE id = $1`,
        [c.id, patch.address ?? null, patch.email?.toLowerCase() ?? null, patch.nextOfKin ? JSON.stringify(patch.nextOfKin) : null, employment ? JSON.stringify(employment) : null],
      );
      if (patch.email) await query(tx, 'UPDATE users SET email = $2 WHERE id = $1', [userId, patch.email.toLowerCase()]);
    } catch (err: any) {
      if (err?.code === '23505') throw conflict('That email is already in use', 'EMAIL_TAKEN');
      throw err;
    }
    if (patch.notificationPrefs) {
      await query(tx, `UPDATE users SET notification_prefs = notification_prefs || $2::jsonb WHERE id = $1`, [userId, JSON.stringify(patch.notificationPrefs)]);
    }
    await audit(tx, { action: 'PROFILE_UPDATED', entityType: 'customer', entityId: c.id, summary: 'Customer updated their own profile', actor: { userId, kind: 'CUSTOMER', label: c.full_name, roles: ['CUSTOMER'], permissions: new Set() } });
  });
}
