import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query } from '../src/db/pool';
import { createApp } from '../src/app';
import { Actor, NO_CTX } from '../src/types';
import {
  addComplaintUpdate, addWorkingDays, assignComplaint, complaintReminders, complaintsSummary, getComplaint, listComplaints, lodgeComplaint, markEscalated, myComplaint, myComplaints, recordComplaint,
  resolveComplaint,
} from '../src/services/complaints';
import { getBusinessDate } from '../src/services/settings';
import { runReport } from '../src/services/reports';
import { Client } from './client';
import { bootstrap, makeCustomer, makeStaff } from './helpers';

let banker: Actor, finance: Actor, superAdmin: Actor;
let amai: Awaited<ReturnType<typeof makeCustomer>>;
let babu: Awaited<ReturnType<typeof makeCustomer>>;
let server: Server;
let base: string;

const make = (who = amai, over: Record<string, unknown> = {}) =>
  lodgeComplaint({ category: 'WITHDRAWAL', subject: 'Payout never arrived', details: 'I asked for my money to be sent to EcoCash on Monday and nothing came.', ...over } as any, who.actor, NO_CTX);

describe('complaints', () => {
  beforeAll(async () => {
    await bootstrap();
    banker = await makeStaff('Chipo Banker', ['BANKING_ADMIN']);
    finance = await makeStaff('Farai Finance', ['FINANCE_OFFICER']);
    superAdmin = await makeStaff('Super One', ['SUPER_ADMIN']);
    amai = await makeCustomer('Amai Moyo', banker, { tier: 'TIER2' });
    babu = await makeCustomer('Babu Dube', banker, { tier: 'TIER2' });
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  describe('the ten working days', () => {
    it('counts weekdays only', () => {
      expect(addWorkingDays('2026-12-04', 10)).toBe('2026-12-18'); // a Friday, two weeks on
      expect(addWorkingDays('2026-12-02', 10)).toBe('2026-12-16'); // a Wednesday
      expect(addWorkingDays('2026-12-05', 1)).toBe('2026-12-07'); // from a Saturday, the next working day is Monday
      expect(addWorkingDays('2026-12-03', 3)).toBe('2026-12-08'); // Thursday + Friday, Monday, Tuesday
    });
  });

  describe('making a complaint', () => {
    it('is acknowledged at once, in writing, with a reference, the date the answer is due and a record of it', async () => {
      const made = await make();
      expect(made.reference).toMatch(/^CMP-\d{8}-\d{6}$/);
      const today = await getBusinessDate(pool);
      expect(made.dueOn).toBe(addWorkingDays(today, 10));
      const mine = await myComplaint(pool, amai.customerId, made.id);
      expect(mine).toMatchObject({ status: 'OPEN', channel: 'APP', category: 'WITHDRAWAL', officer: null, overdue: false });
      expect(mine.acknowledgedAt).toBeTruthy();
      expect(mine.updates).toHaveLength(1);
      expect(mine.updates[0]).toMatchObject({ kind: 'RECEIVED' });
      expect(mine.updates[0]!.message).toContain(made.reference);
      expect(mine.updates[0]!.message).toContain('ten working days');
      expect(await one<any>(pool, `SELECT title, body FROM notifications WHERE user_id = $1 AND category = 'COMPLAINT' ORDER BY id DESC LIMIT 1`, [amai.userId])).toMatchObject({ title: 'We have received your complaint' });
      expect(await one<any>(pool, `SELECT title FROM notifications WHERE user_id = $1 AND category = 'COMPLAINT' ORDER BY id DESC LIMIT 1`, [banker.userId])).toMatchObject({ title: 'New complaint' });
      expect(await one(pool, `SELECT count(*) AS n FROM audit_logs WHERE action = 'COMPLAINT_RECEIVED'`)).toMatchObject({ n: expect.any(Number) });
    });

    it('is checked: a category, a title and enough said to be understood', async () => {
      await expect(make(amai, { category: 'NONSENSE' })).rejects.toMatchObject({ code: 'BAD_CATEGORY' });
      await expect(make(amai, { subject: 'no' })).rejects.toMatchObject({ code: 'BAD_SUBJECT' });
      await expect(make(amai, { details: 'bad' })).rejects.toMatchObject({ code: 'BAD_DETAILS' });
      await expect(lodgeComplaint({ category: 'LOAN', subject: 'Staff', details: 'Long enough text here.' }, banker, NO_CTX)).rejects.toMatchObject({ status: 403 });
    });

    it('is limited to ten open at a time on one profile, so the line stays usable', async () => {
      const c = await makeCustomer('Cara Many', banker, { tier: 'TIER2' });
      for (let i = 0; i < 10; i++) await make(c, { subject: `Problem number ${i + 1}` });
      await expect(make(c)).rejects.toMatchObject({ code: 'TOO_MANY_OPEN' });
    });

    it('is open to a customer whose account is restricted, who may need it most', async () => {
      const r = await makeCustomer('Rudo Restricted', banker, { tier: 'TIER2' });
      await query(pool, `UPDATE customers SET status = 'RESTRICTED' WHERE id = $1`, [r.customerId]);
      const c = new Client(base);
      await c.signIn((await one<any>(pool, 'SELECT email FROM users WHERE id = $1', [r.userId]))!.email, r.userId);
      const sent = await c.call('POST', '/api/me/complaints', { category: 'ACCOUNT', subject: 'My account was restricted', details: 'Nobody has told me why my account was restricted.' });
      expect(sent.status).toBe(201);
      expect(sent.data.reference).toMatch(/^CMP-/);
      const listed = await c.call('GET', '/api/me/complaints');
      expect(listed.data.complaints.map((x: any) => x.reference)).toContain(sent.data.reference);
    });

    it('is private: a customer sees only their own', async () => {
      const mineMade = await make(babu, { subject: 'Babu only' });
      expect((await myComplaints(pool, babu.customerId)).map((c) => c.id)).toContain(mineMade.id);
      expect((await myComplaints(pool, amai.customerId)).map((c) => c.id)).not.toContain(mineMade.id);
      await expect(myComplaint(pool, amai.customerId, mineMade.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('handling it', () => {
    let id: number;
    let reference: string;
    beforeAll(async () => {
      const m = await make(amai, { category: 'CHARGES', subject: 'A charge I did not expect', details: 'I was charged on a transfer of five dollars.' });
      id = m.id;
      reference = m.reference;
    });

    it('names the officer to the customer, and only someone who handles complaints can be named', async () => {
      await expect(assignComplaint(id, finance.userId, banker, NO_CTX)).rejects.toMatchObject({ code: 'NOT_AN_OFFICER' });
      await assignComplaint(id, banker.userId, banker, NO_CTX);
      const mine = await myComplaint(pool, amai.customerId, id);
      expect(mine).toMatchObject({ status: 'IN_PROGRESS', officer: 'Chipo Banker' });
      expect(mine.updates.map((u) => u.kind)).toEqual(['RECEIVED', 'ASSIGNED']);
      expect(mine.updates[1]!.message).toContain('Chipo Banker');
      expect(await one<any>(pool, `SELECT body FROM notifications WHERE user_id = $1 AND title = 'Your complaint has an officer'`, [amai.userId])).toMatchObject({ body: expect.stringContaining('Chipo Banker') });
    });

    it('keeps internal notes from the customer and sends them the updates meant for them', async () => {
      await addComplaintUpdate(id, { message: 'Checked the ledger: the fee was applied by mistake on a US$5 transfer.', visibleToCustomer: false }, banker, NO_CTX);
      await addComplaintUpdate(id, { message: 'We are looking at the charge and will refund it if it was wrong.', visibleToCustomer: true }, banker, NO_CTX);
      const mine = await myComplaint(pool, amai.customerId, id);
      expect(mine.updates.map((u) => u.message).join(' ')).not.toContain('Checked the ledger');
      expect(mine.updates.map((u) => u.message).join(' ')).toContain('looking at the charge');
      const staff = await getComplaint(pool, id);
      expect(staff.updates.map((u) => u.kind)).toEqual(['RECEIVED', 'ASSIGNED', 'NOTE', 'UPDATE']);
      expect(staff.updates.find((u) => u.kind === 'NOTE')).toMatchObject({ visibleToCustomer: false, by: 'Chipo Banker' });
    });

    it('is answered in writing with the outcome and the way to take it further, once', async () => {
      await expect(resolveComplaint(id, { outcome: 'UPHELD', resolution: 'short' }, banker, NO_CTX)).rejects.toMatchObject({ code: 'BAD_RESOLUTION' });
      await resolveComplaint(id, { outcome: 'UPHELD', resolution: 'The fee was charged by mistake and US$0.05 has been refunded to your account.' }, banker, NO_CTX);
      const mine = await myComplaint(pool, amai.customerId, id);
      expect(mine).toMatchObject({ status: 'RESOLVED', outcome: 'UPHELD', daysLeft: null, overdue: false });
      const last = mine.updates[mine.updates.length - 1]!;
      expect(last.kind).toBe('RESOLVED');
      expect(last.message).toContain('Upheld');
      expect(last.message).toContain('Reserve Bank of Zimbabwe');
      expect(last.message).toContain('Bank Supervision Division');
      expect(await one<any>(pool, `SELECT title FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [amai.userId])).toMatchObject({ title: `Our answer to complaint ${reference}` });
      await expect(resolveComplaint(id, { outcome: 'NOT_UPHELD', resolution: 'Changed my mind about the answer.' }, banker, NO_CTX)).rejects.toMatchObject({ code: 'BAD_STATE' });
      await expect(addComplaintUpdate(id, { message: 'One more thing for the customer', visibleToCustomer: true }, banker, NO_CTX)).rejects.toMatchObject({ code: 'BAD_STATE' });
      await addComplaintUpdate(id, { message: 'Refund confirmed on the ledger.', visibleToCustomer: false }, banker, NO_CTX); // an internal note is still fine
    });

    it('is kept for good: the record cannot be rewritten or deleted, and neither can any response', async () => {
      await expect(query(pool, `UPDATE complaints SET resolution = 'rewritten' WHERE id = $1`, [id])).rejects.toThrow(/cannot be rewritten/);
      await expect(query(pool, `UPDATE complaints SET subject = 'new title here' WHERE id = $1`, [id])).rejects.toThrow(/cannot be rewritten/);
      await expect(query(pool, `DELETE FROM complaints WHERE id = $1`, [id])).rejects.toThrow(/cannot be deleted/);
      await expect(query(pool, `UPDATE complaint_updates SET message = 'edited' WHERE complaint_id = $1`, [id])).rejects.toThrow(/cannot be changed/);
      await expect(query(pool, `DELETE FROM complaint_updates WHERE complaint_id = $1`, [id])).rejects.toThrow(/cannot be changed/);
    });

    it('can record that the customer took it to the Reserve Bank, and a complaint made in person is taken on by whoever wrote it down', async () => {
      await markEscalated(id, 'Customer told us on 2 December that she has written to the RBZ.', banker, NO_CTX);
      expect(await getComplaint(pool, id)).toMatchObject({ escalated: true, status: 'RESOLVED' });
      const office = await recordComplaint({ customerId: babu.customerId, channel: 'OFFICE', category: 'STAFF_CONDUCT', subject: 'Rude at the counter', details: 'The officer at the counter was rude to me when I asked about my balance.' }, banker, NO_CTX);
      const got = await getComplaint(pool, office.id);
      expect(got).toMatchObject({ channel: 'OFFICE', officer: 'Chipo Banker', status: 'IN_PROGRESS' });
    });
  });

  describe('keeping to the deadlines', () => {
    it('warns staff, and tells a customer who has heard nothing for a week that it is still being worked on', async () => {
      const m = await make(babu, { subject: 'Overdue one', details: 'This has been going on a long time already.' });
      await query(pool, `UPDATE complaints SET due_on = (now() - interval '5 days')::date, last_update_at = now() - interval '8 days' WHERE id = $1`, [m.id]);
      const r = await complaintReminders(pool);
      expect(r.overdue).toBeGreaterThanOrEqual(1);
      expect(r.holdingUpdates).toBeGreaterThanOrEqual(1);
      const mine = await myComplaint(pool, babu.customerId, m.id);
      expect(mine.overdue).toBe(true);
      expect(mine.updates[mine.updates.length - 1]!.message).toContain('still being worked on');
      expect(await one<any>(pool, `SELECT title FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [banker.userId])).toMatchObject({ title: 'Complaints need attention' });
      const again = await complaintReminders(pool); // the same day: no second holding message
      expect(again.holdingUpdates).toBe(0);
      expect((await listComplaints(pool, { overdue: true })).map((c) => c.id)).toContain(m.id);
    });
  });

  describe('the quarterly return', () => {
    it('counts what the Reserve Bank asks for: what, how many, how many answered, how many in time', async () => {
      const today = await getBusinessDate(pool);
      const s = await complaintsSummary(pool, '2000-01-01', today);
      expect(s.totals.received).toBeGreaterThanOrEqual(5);
      expect(s.totals.resolved).toBeGreaterThanOrEqual(1);
      expect(s.totals.escalatedToRbz).toBe(1);
      expect(s.byCategory.find((c) => c.category === 'CHARGES')).toMatchObject({ received: 1, resolved: 1, withinTime: 1, upheld: 1, open: 0 });
      const report = await runReport(pool, 'complaints', { from: '2000-01-01', to: today });
      expect(report.rows[report.rows.length - 1]).toMatchObject({ category: 'All complaints', received: s.totals.received });
    });
  });

  describe('over HTTP', () => {
    it('lets staff who handle complaints work the queue, and keeps others out', async () => {
      const staffEmail = async (a: Actor) => (await one<any>(pool, 'SELECT email FROM users WHERE id = $1', [a.userId]))!.email;
      const desk = new Client(base);
      await desk.signIn(await staffEmail(banker), banker.userId);
      const list = await desk.call('GET', '/api/admin/complaints?status=OPEN');
      expect(list.status).toBe(200);
      expect(list.data.officers.map((o: any) => o.name)).toContain('Chipo Banker');
      const target = list.data.complaints[0];
      const assigned = await desk.call('POST', `/api/admin/complaints/${target.id}/assign`, {});
      expect(assigned.status).toBe(200);
      expect(assigned.data.complaint.officer).toBe('Chipo Banker');
      const resolved = await desk.call('POST', `/api/admin/complaints/${target.id}/resolve`, { outcome: 'NOT_UPHELD', resolution: 'We checked and the payout was made to the number you gave us on Tuesday.' });
      expect(resolved.status).toBe(200);
      expect(resolved.data.complaint.status).toBe('RESOLVED');
      const finDesk = new Client(base);
      await finDesk.signIn(await staffEmail(finance), finance.userId);
      expect((await finDesk.call('GET', '/api/admin/complaints')).status).toBe(403);
    });
  });
});
