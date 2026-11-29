import { Db, one, query } from '../db/pool';
import { adapters } from '../adapters';

export interface NotifyInput {
  userId: number;
  category: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** Also send an SMS / email (subject to the user's preferences, except for security notices). */
  sms?: boolean;
  email?: boolean;
}

const SECURITY = new Set(['SECURITY']);

export async function notify(db: Db, n: NotifyInput): Promise<void> {
  await query(db, `INSERT INTO notifications (user_id, category, title, body, data) VALUES ($1,$2,$3,$4,$5::jsonb)`, [
    n.userId, n.category, n.title, n.body, JSON.stringify(n.data ?? {}),
  ]);
  if (!n.sms && !n.email) return;
  const user = await one<{ phone: string | null; email: string | null; notification_prefs: { sms?: boolean; email?: boolean } }>(
    db,
    'SELECT phone, email, notification_prefs FROM users WHERE id = $1',
    [n.userId],
  );
  if (!user) return;
  const forced = SECURITY.has(n.category);
  if (n.sms && user.phone && (forced || user.notification_prefs?.sms !== false)) {
    await adapters.messaging.send(db, { userId: n.userId, channel: 'SMS', to: user.phone, body: `Tatmaq: ${n.title}. ${n.body}`, kind: n.category });
  }
  if (n.email && user.email && (forced || user.notification_prefs?.email !== false)) {
    await adapters.messaging.send(db, { userId: n.userId, channel: 'EMAIL', to: user.email, subject: n.title, body: n.body, kind: n.category });
  }
}

/** In-app notice to every active staff member who holds the given permission (e.g. a new application to approve). */
export async function notifyStaffWith(db: Db, permission: string, n: Omit<NotifyInput, 'userId'>): Promise<void> {
  const staff = await query<{ id: number }>(
    db,
    `SELECT DISTINCT u.id FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN role_permissions rp ON rp.role_code = ur.role_code
      WHERE u.kind = 'STAFF' AND u.status = 'ACTIVE' AND rp.permission_code = $1`,
    [permission],
  );
  for (const s of staff) await notify(db, { ...n, userId: s.id, sms: false, email: false });
}

export async function listNotifications(db: Db, userId: number, limit = 50, unreadOnly = false) {
  return query(
    db,
    `SELECT id, category, title, body, data, read_at, created_at FROM notifications
      WHERE user_id = $1 ${unreadOnly ? 'AND read_at IS NULL' : ''} ORDER BY id DESC LIMIT $2`,
    [userId, limit],
  );
}

export async function unreadCount(db: Db, userId: number): Promise<number> {
  const row = await one<{ n: number }>(db, 'SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [userId]);
  return row?.n ?? 0;
}

export async function markRead(db: Db, userId: number, id: number) {
  await query(db, 'UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL', [id, userId]);
}

export async function markAllRead(db: Db, userId: number) {
  await query(db, 'UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [userId]);
}
