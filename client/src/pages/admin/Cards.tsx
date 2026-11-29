import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, DataTable, PageHeader, Select, SimTag, StatusBadge } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { ReasonModal } from './parts';

export function CardsAdminPage() {
  const { can, config } = useAuth();
  const [status, setStatus] = useState('REQUESTED');
  const q = useQuery({ queryKey: ['admin-cards', status], queryFn: () => get<{ cards: any[] }>(`/admin/cards${status ? `?status=${status}` : ''}`) });
  const [rejecting, setRejecting] = useState<any | null>(null);
  const approve = useAction((id: number) => post(`/admin/cards/${id}/approve`), { success: 'Card approved and sent to the issuer' });

  return (
    <>
      <PageHeader title="Cards" subtitle="Cards are issued by an authorised card partner. Tatmaq stores only the last four digits and never the full number, expiry code or PIN." />
      {config?.simulation && <div className="mb-4"><Banner tone="info">No card network is connected yet. These are simulated cards that show how requests, approval and activation will work once a licensed issuer is contracted.</Banner></div>}
      {!config?.simulation && !config?.features.cards && <div className="mb-4"><Banner tone="info" title="Cards are switched off">No authorised card issuer is connected, so customers cannot request cards. They open once an issuer is integrated.</Banner></div>}
      <Card>
        <div className="border-b border-ink-100 p-4"><Select className="!w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="REQUESTED">Waiting for approval</option><option value="ISSUED">Issued, not activated</option><option value="ACTIVE">Active</option><option value="FROZEN">Frozen</option><option value="LOST">Lost or stolen</option><option value="REJECTED">Declined</option><option value="">All cards</option></Select></div>
        <Async q={q}>
          {({ cards }) => (
            <DataTable rowKey={(c: any) => c.id} rows={cards} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">No cards in this state.</p>} columns={[
              { key: 'r', header: 'Card', render: (c: any) => <div><p className="flex items-center gap-2 font-bold">{c.reference}{c.simulated && <SimTag />}</p><p className="text-xs text-ink-400">{humanize(c.cardType)}{c.last4 ? ` · ending ${c.last4}` : ''}</p></div> },
              { key: 'c', header: 'Customer', render: (c: any) => <div><p className="font-semibold">{c.customerName}</p><p className="text-xs text-ink-400">{c.accountNumber} · {c.currency}</p></div> },
              { key: 'f', header: 'Issue fee', align: 'right', hideOnMobile: true, render: (c: any) => (c.feeAmount ? fmtMoney(c.feeAmount, c.currency) : 'Free') },
              { key: 'd', header: 'Requested', hideOnMobile: true, render: (c: any) => fmtDateTime(c.requestedAt) },
              { key: 's', header: 'Status', render: (c: any) => <StatusBadge status={c.status} /> },
              { key: 'a', header: '', align: 'right', render: (c: any) => c.status === 'REQUESTED' && can('cards.manage') && <div className="flex justify-end gap-1.5"><Button size="sm" variant="outline" icon={<X className="h-4 w-4" />} onClick={() => setRejecting(c)}>Decline</Button><Button size="sm" icon={<Check className="h-4 w-4" />} loading={approve.busy} onClick={() => approve.run(c.id)}>Approve</Button></div> },
            ]} />
          )}
        </Async>
      </Card>
      <ReasonModal open={!!rejecting} onClose={() => setRejecting(null)} title="Decline card request" label="Reason, shown to the customer" danger confirmLabel="Decline" success="Card request declined" onConfirm={(reason) => post(`/admin/cards/${rejecting.id}/reject`, { reason })} />
    </>
  );
}
