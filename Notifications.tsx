import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck, CircleDollarSign, FileText, HandCoins, ShieldAlert, Siren, UserRound } from 'lucide-react';
import { get, post } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import { Button, Card, Empty, PageHeader, cx } from '../../components/ui';
import { Async, useAction } from '../../components/shared';

const ICON: Record<string, [typeof Bell, string]> = {
  SECURITY: [ShieldAlert, 'bg-red-50 text-red-600'], LOAN: [HandCoins, 'bg-brand-50 text-brand-700'], REPAYMENT_REMINDER: [HandCoins, 'bg-amber-50 text-amber-600'],
  DEPOSIT: [CircleDollarSign, 'bg-emerald-50 text-emerald-600'], WITHDRAWAL: [CircleDollarSign, 'bg-blue-50 text-blue-600'], ACCOUNT: [UserRound, 'bg-ink-50 text-ink-500'],
  COMPLIANCE: [Siren, 'bg-red-50 text-red-600'], DOCUMENT: [FileText, 'bg-ink-50 text-ink-500'],
};

/** In-app notification centre, shared by customers (`/me`) and staff (`/admin`). */
export function NotificationsPage({ base }: { base: '/me' | '/admin' }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notifications', base], queryFn: () => get<{ notifications: any[] }>(`${base}/notifications`) });
  const readAll = useAction(() => post(`${base}/notifications/read-all`), { success: 'All caught up' });
  const read = async (id: number) => { await post(`${base}/notifications/${id}/read`); await qc.invalidateQueries({ queryKey: ['notifications', base] }); await qc.invalidateQueries({ queryKey: ['unread'] }); };

  return (
    <>
      <PageHeader title="Notifications" subtitle="Alerts about your money, loans and security." actions={<Button variant="outline" size="sm" icon={<CheckCheck className="h-4 w-4" />} loading={readAll.busy} onClick={() => readAll.run()}>Mark all as read</Button>} />
      <Async q={q}>
        {({ notifications }) => (
          <Card>
            {notifications.length === 0 ? <Empty icon={<Bell className="h-5 w-5" />} title="Nothing yet">Important updates will show up here.</Empty> : (
              <ul className="divide-y divide-ink-100">
                {notifications.map((n) => {
                  const [Icon, tone] = ICON[n.category] ?? [Bell, 'bg-ink-50 text-ink-500'];
                  return (
                    <li key={n.id}>
                      <button onClick={() => !n.read_at && read(n.id)} className={cx('flex w-full items-start gap-3 px-5 py-4 text-left transition hover:bg-ink-50/60', !n.read_at && 'bg-brand-50/40')}>
                        <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', tone)}><Icon className="h-[18px] w-[18px]" /></span>
                        <span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><span className={cx('text-sm', n.read_at ? 'font-semibold' : 'font-extrabold')}>{n.title}</span><span className="shrink-0 text-xs text-ink-400">{timeAgo(n.created_at)}</span></span><span className="mt-0.5 block text-sm text-ink-500">{n.body}</span></span>
                        {!n.read_at && <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-gold-400" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        )}
      </Async>
    </>
  );
}
