import { Db, one, pool, query, Tx, withTx } from '../db/pool';
import { addDays, daysBetween } from '../lib/dates';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { notify, notifyStaffWith } from './notifications';
import { getBusinessDate, isSimulation } from './settings';

/**
 * Complaints, handled the way the Reserve Bank's Consumer Protection Framework (No. 1-2017/BSD) says a regulated institution must:
 *   - acknowledge in writing within 48 hours (here, at once, in the app and by SMS or email where the customer has them);
 *   - tell the customer the name of the officer who is handling it;
 *   - investigate and resolve within 10 working days;
 *   - if that cannot be done, say so and update the customer at least every 7 days;
 *   - give the outcome in writing, with the customer's right to go to the Reserve Bank, an alternative dispute process or the courts;
 *   - keep a record of every complaint and every response, with dates (the database refuses to rewrite or delete it).
 * The Microfinance Act's code of conduct (grievance mechanism) requires the same kind of channel, and the customer terms promise it.
 */
export const COMPLAINT_CATEGORIES = ['ACCOUNT', 'DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'LOAN', 'CARD', 'CHARGES', 'STAFF_CONDUCT', 'SECURITY', 'OTHER'] as const;
export const COMPLAINT_CHANNELS = ['APP', 'OFFICE', 'PHONE', 'EMAIL', 'OTHER'] as const;
export const COMPLAINT_OUTCOMES = ['UPHELD', 'PARTLY_UPHELD', 'NOT_UPHELD', 'WITHDRAWN'] as const;
export type ComplaintCategory = (typeof COMPLAINT_CATEGORIES)[number];
export type ComplaintChannel = (typeof COMPLAINT_CHANNELS)[number];
export type ComplaintOutcome = (typeof COMPLAINT_OUTCOMES)[number];

export const WORKING_DAYS_TO_RESOLVE = 10;
export const UPDATE_EVERY_DAYS = 7;
const MAX_OPEN_PER_CUSTOMER = 10;

const OUTCOME_WORDS: Record<ComplaintOutcome, string> = { UPHELD: 'Upheld: we agree with you', PARTLY_UPHELD: 'Partly upheld', NOT_UPHELD: 'Not upheld', WITHDRAWN: 'Withdrawn at your request' };
const ESCALATION = 'If you are not satisfied with this answer you may take the complaint to the Reserve Bank of Zimbabwe (the Director, Bank Supervision Division) for an out-of-court settlement, or to the courts.';

/**
 * Ten working days from the day a complaint arrives. Only weekends are skipped, never public holidays, so the date shown is never later
 * than the law allows.
 */
export function addWorkingDays(date: string, days: number): string {
  let d = date;
  let left = days;
  while (left > 0) {
    d = addDays(d, 1);
    const day = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (day !== 0 && day !== 6) left--;
  }
  return d;
}

export interface LodgeInput { customerId: number; channel: ComplaintChannel; category: ComplaintCategory; subject: string; details: string; relatedReference?: string | null }

function checkInput(i: Pick<LodgeInput, 'category' | 'subject' | 'details' | 'channel'>) {
  if (!COMPLAINT_CATEGORIES.includes(i.category)) throw badRequest('Choose what the complaint is about', 'BAD_CATEGORY');
  if (!COMPLAINT_CHANNELS.includes(i.channel)) throw badRequest('Unknown channel', 'BAD_CHANNEL');
  const subject = i.subject.trim();
  const details = i.details.trim();
  if (subject.length < 3 || subject.length > 120) throw badRequest('Give the complaint a short title (3 to 120 characters)', 'BAD_SUBJECT');
  if (details.length < 10 || details.length > 4000) throw badRequest('Tell us what happened (10 to 4,000 characters)', 'BAD_DETAILS');
  return { subject, details };
}

const customerName = async (db: Db, id: number) => (await one<{ full_name: string }>(db, 'SELECT full_name FROM customers WHERE id = $1', [id]))?.full_name ?? 'A customer';

async function lodge(tx: Tx, input: LodgeInput, actor: Actor, ctx: RequestCtx) {
  const { subject, details } = checkInput(input);
  const customer = await one<{ id: number; user_id: number; full_name: string }>(tx, 'SELECT id, user_id, full_name FROM customers WHERE id = $1', [input.customerId]);
  if (!customer) throw notFound('Customer not found');
  const open = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM complaints WHERE customer_id = $1 AND status IN ('OPEN', 'IN_PROGRESS', 'ESCALATED')`, [customer.id]);
  if ((open?.n ?? 0) >= MAX_OPEN_PER_CUSTOMER) throw conflict('There are already several open complaints on this profile. Please wait for them to be answered, or add to one of them.', 'TOO_MANY_OPEN');
  const today = await getBusinessDate(tx);
  const due = addWorkingDays(today, WORKING_DAYS_TO_RESOLVE);
  const reference = await nextRef(tx, 'CMP');
  const row = await one<{ id: number }>(
    tx,
    `INSERT INTO complaints (reference, customer_id, channel, category, subject, details, related_reference, received_on, acknowledged_at, due_on, is_simulated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9,$10) RETURNING id`,
    [reference, customer.id, input.channel, input.category, subject, details, input.relatedReference?.trim() || null, today, due, await isSimulation(tx)],
  );
  await query(tx, `INSERT INTO complaint_updates (complaint_id, kind, message, visible_to_customer, created_by) VALUES ($1,'RECEIVED',$2,TRUE,$3)`, [
    row!.id, `We received your complaint on ${today} and this is our written acknowledgement. Reference ${reference}. A named officer will be assigned to it, and you will have our answer by ${due} (ten working days).`, actor.userId,
  ]);
  await audit(tx, { actor, ctx, action: 'COMPLAINT_RECEIVED', entityType: 'complaint', entityId: row!.id, summary: `Complaint ${reference} (${input.category}) from ${customer.full_name} by ${input.channel.toLowerCase()}: ${subject}` });
  await notify(tx, {
    userId: customer.user_id, category: 'COMPLAINT', title: 'We have received your complaint',
    body: `Reference ${reference}. We will tell you who is handling it, and you will have our answer by ${due}.`, data: { complaintId: row!.id }, sms: true, email: true,
  });
  await notifyStaffWith(tx, 'complaints.manage', { category: 'COMPLAINT', title: 'New complaint', body: `${customer.full_name}: ${subject}. Answer due ${due}.`, data: { complaintId: row!.id } });
  return { id: row!.id, reference, dueOn: due };
}

/** A customer complains in the app. */
export async function lodgeComplaint(input: Omit<LodgeInput, 'customerId' | 'channel'>, actor: Actor, ctx: RequestCtx) {
  if (!actor.customerId) throw forbidden('Only customers can make a complaint here');
  return withTx((tx) => lodge(tx, { ...input, customerId: actor.customerId!, channel: 'APP' }, actor, ctx));
}

/** Staff write down a complaint made in person, by phone or in a letter or email, and take it on themselves. */
export async function recordComplaint(input: LodgeInput, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const made = await lodge(tx, input, actor, ctx);
    await assignInTx(tx, made.id, actor.userId, actor, ctx);
    return made;
  });
}

async function assignInTx(tx: Tx, id: number, assigneeUserId: number, actor: Actor, ctx: RequestCtx) {
  const c = await one<any>(tx, 'SELECT c.*, cu.user_id AS customer_user FROM complaints c JOIN customers cu ON cu.id = c.customer_id WHERE c.id = $1 FOR UPDATE OF c', [id]);
  if (!c) throw notFound('Complaint not found');
  if (c.status === 'RESOLVED') throw conflict('This complaint has already been answered', 'BAD_STATE');
  const officer = await one<{ full_name: string }>(
    tx,
    `SELECT e.full_name FROM employees e JOIN users u ON u.id = e.user_id JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_code = ur.role_code
      WHERE e.user_id = $1 AND u.status = 'ACTIVE' AND rp.permission_code = 'complaints.manage' LIMIT 1`,
    [assigneeUserId],
  );
  if (!officer) throw badRequest('That person cannot handle complaints', 'NOT_AN_OFFICER');
  await query(tx, `UPDATE complaints SET assigned_to = $2, assigned_at = now(), status = CASE WHEN status = 'OPEN' THEN 'IN_PROGRESS' ELSE status END, last_update_at = now() WHERE id = $1`, [id, assigneeUserId]);
  await query(tx, `INSERT INTO complaint_updates (complaint_id, kind, message, visible_to_customer, created_by) VALUES ($1,'ASSIGNED',$2,TRUE,$3)`, [
    id, `Your complaint is being handled by ${officer.full_name}. Quote reference ${c.reference} when you contact us, and ask for ${officer.full_name.split(' ')[0]} by name.`, actor.userId,
  ]);
  await audit(tx, { actor, ctx, action: 'COMPLAINT_ASSIGNED', entityType: 'complaint', entityId: id, summary: `Complaint ${c.reference} assigned to ${officer.full_name}` });
  await notify(tx, { userId: c.customer_user, category: 'COMPLAINT', title: 'Your complaint has an officer', body: `${officer.full_name} is handling complaint ${c.reference}.`, data: { complaintId: id } });
}

export async function assignComplaint(id: number, assigneeUserId: number, actor: Actor, ctx: RequestCtx) {
  return withTx((tx) => assignInTx(tx, id, assigneeUserId, actor, ctx));
}

/** A response on the record. Messages marked visible are shown to the customer and sent to them; the others are internal notes. */
export async function addComplaintUpdate(id: number, input: { message: string; visibleToCustomer: boolean }, actor: Actor, ctx: RequestCtx) {
  const message = input.message.trim();
  if (message.length < 3 || message.length > 2000) throw badRequest('Write the update (3 to 2,000 characters)', 'BAD_MESSAGE');
  return withTx(async (tx) => {
    const c = await one<any>(tx, 'SELECT c.*, cu.user_id AS customer_user FROM complaints c JOIN customers cu ON cu.id = c.customer_id WHERE c.id = $1 FOR UPDATE OF c', [id]);
    if (!c) throw notFound('Complaint not found');
    if (c.status === 'RESOLVED' && input.visibleToCustomer) throw conflict('This complaint has been answered. Add an internal note instead, or record a new complaint.', 'BAD_STATE');
    await query(tx, `INSERT INTO complaint_updates (complaint_id, kind, message, visible_to_customer, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, input.visibleToCustomer ? 'UPDATE' : 'NOTE', message, input.visibleToCustomer, actor.userId]);
    if (input.visibleToCustomer) {
      await query(tx, 'UPDATE complaints SET last_update_at = now() WHERE id = $1', [id]);
      await notify(tx, { userId: c.customer_user, category: 'COMPLAINT', title: `Update on complaint ${c.reference}`, body: message.slice(0, 240), data: { complaintId: id } });
    }
    await audit(tx, { actor, ctx, action: input.visibleToCustomer ? 'COMPLAINT_UPDATED' : 'COMPLAINT_NOTE', entityType: 'complaint', entityId: id, summary: `Complaint ${c.reference}: ${input.visibleToCustomer ? 'update sent to the customer' : 'internal note'}` });
  });
}

/** The answer. It is given to the customer in writing, with the way to take the matter further. */
export async function resolveComplaint(id: number, input: { outcome: ComplaintOutcome; resolution: string }, actor: Actor, ctx: RequestCtx) {
  if (!COMPLAINT_OUTCOMES.includes(input.outcome)) throw badRequest('Choose the outcome', 'BAD_OUTCOME');
  const resolution = input.resolution.trim();
  if (resolution.length < 10 || resolution.length > 3000) throw badRequest('Explain the outcome and what was done (10 to 3,000 characters)', 'BAD_RESOLUTION');
  return withTx(async (tx) => {
    const c = await one<any>(tx, 'SELECT c.*, cu.user_id AS customer_user FROM complaints c JOIN customers cu ON cu.id = c.customer_id WHERE c.id = $1 FOR UPDATE OF c', [id]);
    if (!c) throw notFound('Complaint not found');
    if (c.status === 'RESOLVED') throw conflict('This complaint has already been answered', 'BAD_STATE');
    await query(tx, `UPDATE complaints SET status = 'RESOLVED', outcome = $2, resolution = $3, resolved_at = now(), resolved_by = $4, last_update_at = now(), assigned_to = COALESCE(assigned_to, $4) WHERE id = $1`, [id, input.outcome, resolution, actor.userId]);
    await query(tx, `INSERT INTO complaint_updates (complaint_id, kind, message, visible_to_customer, created_by) VALUES ($1,'RESOLVED',$2,TRUE,$3)`, [id, `${OUTCOME_WORDS[input.outcome]}. ${resolution} ${ESCALATION}`, actor.userId]);
    await audit(tx, { actor, ctx, action: 'COMPLAINT_RESOLVED', entityType: 'complaint', entityId: id, summary: `Complaint ${c.reference} answered: ${input.outcome}` });
    await notify(tx, { userId: c.customer_user, category: 'COMPLAINT', title: `Our answer to complaint ${c.reference}`, body: `${OUTCOME_WORDS[input.outcome]}. ${resolution.slice(0, 200)} Open the app for the full answer.`, data: { complaintId: id }, sms: true, email: true });
  });
}

/** Recorded when the customer says they have taken the matter to the Reserve Bank, or Tatmaq refers it up. It stays on the register until it is answered. */
export async function markEscalated(id: number, note: string, actor: Actor, ctx: RequestCtx) {
  const text = note.trim();
  if (text.length < 5) throw badRequest('Say who it was escalated to and when', 'BAD_NOTE');
  return withTx(async (tx) => {
    const c = await one<any>(tx, 'SELECT * FROM complaints WHERE id = $1 FOR UPDATE', [id]);
    if (!c) throw notFound('Complaint not found');
    await query(tx, `UPDATE complaints SET escalated_to_rbz = TRUE, status = CASE WHEN status = 'RESOLVED' THEN status ELSE 'ESCALATED' END WHERE id = $1`, [id]);
    await query(tx, `INSERT INTO complaint_updates (complaint_id, kind, message, visible_to_customer, created_by) VALUES ($1,'ESCALATED',$2,FALSE,$3)`, [id, text, actor.userId]);
    await audit(tx, { actor, ctx, action: 'COMPLAINT_ESCALATED', entityType: 'complaint', entityId: id, summary: `Complaint ${c.reference} escalated: ${text.slice(0, 120)}` });
  });
}

// ---------------------------------------------------------------------------------------------------------------- reading

const SELECT = `SELECT c.*, cu.full_name AS customer_name, cu.user_id AS customer_user, o.full_name AS officer_name
                  FROM complaints c JOIN customers cu ON cu.id = c.customer_id LEFT JOIN employees o ON o.user_id = c.assigned_to`;

const view = (c: any, today: string) => ({
  id: c.id as number, reference: c.reference as string, category: c.category as ComplaintCategory, channel: c.channel as ComplaintChannel, subject: c.subject as string, details: c.details as string,
  relatedReference: c.related_reference as string | null, status: c.status as string, receivedAt: c.received_at as string, receivedOn: c.received_on as string, dueOn: c.due_on as string,
  acknowledgedAt: c.acknowledged_at as string | null, officer: (c.officer_name as string | null) ?? null, officerId: (c.assigned_to as number | null) ?? null, outcome: c.outcome as ComplaintOutcome | null, resolution: c.resolution as string | null,
  resolvedAt: c.resolved_at as string | null, escalated: c.escalated_to_rbz as boolean, simulated: c.is_simulated as boolean,
  overdue: c.status !== 'RESOLVED' && c.due_on < today, daysLeft: c.status === 'RESOLVED' ? null : daysBetween(today, c.due_on),
});

async function updatesOf(db: Db, id: number, customerOnly: boolean) {
  return (await query<any>(
    db,
    `SELECT u.id, u.kind, u.message, u.visible_to_customer, u.created_at, COALESCE(e.full_name, 'Tatmaq') AS by_name
       FROM complaint_updates u LEFT JOIN employees e ON e.user_id = u.created_by
      WHERE u.complaint_id = $1 ${customerOnly ? 'AND u.visible_to_customer' : ''} ORDER BY u.id`,
    [id],
  )).map((u) => ({ id: u.id as number, kind: u.kind as string, message: u.message as string, at: u.created_at as string, by: u.by_name as string, visibleToCustomer: u.visible_to_customer as boolean }));
}

export async function myComplaints(db: Db, customerId: number) {
  const today = await getBusinessDate(db);
  return (await query<any>(db, `${SELECT} WHERE c.customer_id = $1 ORDER BY c.id DESC`, [customerId])).map((c) => view(c, today));
}

export async function myComplaint(db: Db, customerId: number, id: number) {
  const c = await one<any>(db, `${SELECT} WHERE c.id = $1 AND c.customer_id = $2`, [id, customerId]);
  if (!c) throw notFound('Complaint not found');
  return { ...view(c, await getBusinessDate(db)), updates: await updatesOf(db, id, true) };
}

export async function listComplaints(db: Db, f: { status?: string; overdue?: boolean; mine?: number } = {}) {
  const today = await getBusinessDate(db);
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}`); }
  if (f.overdue) { params.push(today); where.push(`c.status <> 'RESOLVED' AND c.due_on < $${params.length}`); }
  if (f.mine) { params.push(f.mine); where.push(`c.assigned_to = $${params.length}`); }
  const rows = await query<any>(db, `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY (c.status = 'RESOLVED'), c.due_on, c.id DESC LIMIT 300`, params);
  return rows.map((c) => ({ ...view(c, today), customerName: c.customer_name as string, customerId: c.customer_id as number }));
}

export async function getComplaint(db: Db, id: number) {
  const c = await one<any>(db, `${SELECT} WHERE c.id = $1`, [id]);
  if (!c) throw notFound('Complaint not found');
  return { ...view(c, await getBusinessDate(db)), customerName: c.customer_name as string, customerId: c.customer_id as number, updates: await updatesOf(db, id, false) };
}

/** The staff who can take a complaint, for the "assign to" list. */
export async function complaintOfficers(db: Db) {
  return query<{ userId: number; name: string }>(
    db,
    `SELECT DISTINCT u.id AS "userId", e.full_name AS name FROM users u JOIN employees e ON e.user_id = u.id JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_code = ur.role_code
      WHERE u.status = 'ACTIVE' AND rp.permission_code = 'complaints.manage' ORDER BY e.full_name`,
  );
}

// ---------------------------------------------------------------------------------------------------------------- the daily check

/**
 * Run with the daily jobs. Tells staff what is due or overdue, and, where a complaint has gone past its ten days with no word to the customer
 * for a week, sends the customer the holding update the Framework requires so that silence never lasts longer than seven days.
 */
export async function complaintReminders(db: Db = pool) {
  const today = await getBusinessDate(db);
  const open = await query<any>(db, `${SELECT} WHERE c.status <> 'RESOLVED' ORDER BY c.due_on`);
  const overdue = open.filter((c) => c.due_on < today);
  const soon = open.filter((c) => c.due_on >= today && daysBetween(today, c.due_on) <= 2);
  const unassigned = open.filter((c) => !c.assigned_to);
  let holding = 0;
  for (const c of overdue) {
    const quietDays = (Date.now() - new Date(c.last_update_at).getTime()) / 86_400_000;
    if (quietDays < UPDATE_EVERY_DAYS - 1) continue;
    await withTx(async (tx) => {
      await query(tx, `INSERT INTO complaint_updates (complaint_id, kind, message, visible_to_customer) VALUES ($1,'UPDATE',$2,TRUE)`, [
        c.id, `We have not finished looking into your complaint yet, and we are sorry it is taking longer than ten working days. It is still being worked on, and we will update you again within seven days. Reference ${c.reference}.`,
      ]);
      await query(tx, 'UPDATE complaints SET last_update_at = now() WHERE id = $1', [c.id]);
      await notify(tx, { userId: c.customer_user, category: 'COMPLAINT', title: `Update on complaint ${c.reference}`, body: 'It is still being worked on. We will update you again within seven days.', data: { complaintId: c.id }, sms: true });
    });
    holding++;
  }
  if (overdue.length || soon.length || unassigned.length) {
    await notifyStaffWith(db, 'complaints.manage', {
      category: 'COMPLAINT', title: 'Complaints need attention',
      body: `${overdue.length} overdue, ${soon.length} due within two days, ${unassigned.length} with nobody assigned. The Reserve Bank expects an answer within ten working days.`,
    });
  }
  return { open: open.length, overdue: overdue.length, dueSoon: soon.length, unassigned: unassigned.length, holdingUpdates: holding };
}

// ---------------------------------------------------------------------------------------------------------------- the quarterly return

/** What the Reserve Bank asks for each quarter: the type, number and resolution of complaints. */
export async function complaintsSummary(db: Db, from: string, to: string) {
  const rows = await query<any>(
    db,
    `SELECT category, status, outcome, received_on, due_on, resolved_at, escalated_to_rbz FROM complaints WHERE received_on BETWEEN $1 AND $2`,
    [from, to],
  );
  const byCategory = new Map<string, { received: number; resolved: number; withinTime: number; upheld: number; open: number }>();
  for (const r of rows) {
    const t = byCategory.get(r.category) ?? { received: 0, resolved: 0, withinTime: 0, upheld: 0, open: 0 };
    t.received++;
    if (r.status === 'RESOLVED') {
      t.resolved++;
      if (new Date(r.resolved_at).toISOString().slice(0, 10) <= r.due_on) t.withinTime++;
      if (r.outcome === 'UPHELD' || r.outcome === 'PARTLY_UPHELD') t.upheld++;
    } else t.open++;
    byCategory.set(r.category, t);
  }
  const days = rows.filter((r) => r.status === 'RESOLVED').map((r) => daysBetween(r.received_on, new Date(r.resolved_at).toISOString().slice(0, 10)));
  return {
    byCategory: [...byCategory.entries()].map(([category, t]) => ({ category, ...t })).sort((a, b) => b.received - a.received),
    totals: {
      received: rows.length, resolved: rows.filter((r) => r.status === 'RESOLVED').length, open: rows.filter((r) => r.status !== 'RESOLVED').length, escalatedToRbz: rows.filter((r) => r.escalated_to_rbz).length,
      withinTime: [...byCategory.values()].reduce((s, t) => s + t.withinTime, 0), averageDaysToResolve: days.length ? Math.round((days.reduce((s, d) => s + d, 0) / days.length) * 10) / 10 : null,
    },
  };
}
