import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Printer, QrCode, X } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, Checkbox, DataTable, Modal, PageHeader, Select, SimTag, StatusBadge } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { ReasonModal } from './parts';

/** The switch for QR card payments. Starting them is a Super Administrator's decision about Tatmaq's licence, so it asks for a confirmation that is kept in the audit trail. */
function PaymentsSwitch() {
  const { can, config } = useAuth();
  const status = useQuery({ queryKey: ['card-payments'], queryFn: () => get<{ enabled: boolean; open: boolean; mode: string; simulation: boolean }>('/admin/card-payments') });
  const [asking, setAsking] = useState(false);
  const [sure, setSure] = useState(false);
  const change = useAction((enabled: boolean) => post('/admin/card-payments', { enabled, confirmed: enabled && sure }), { success: (r: any) => (r.enabled ? 'QR card payments are switched on' : 'QR card payments are switched off'), onSuccess: () => { setAsking(false); setSure(false); void status.refetch(); } });
  const s = status.data;
  if (!s) return null;
  const editable = can('cards.merchants') && !s.simulation;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-ink-100 bg-white p-4 shadow-card">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><QrCode className="h-5 w-5" /></span>
        <div>
          <p className="font-bold">QR card payments are {s.simulation ? 'on in this demo' : s.enabled ? 'switched on' : 'switched off'}</p>
          <p className="text-sm text-ink-500">{s.simulation ? 'Pretend money, pretend merchants.' : s.enabled ? (config?.features.moneyMovement ? 'Customers can pay approved merchants with their QR card.' : 'Switched on, but nothing can be paid until Tatmaq goes live.') : 'Customers can have cards, but cannot pay with them until a Super Administrator switches payments on.'}</p>
        </div>
      </div>
      {editable ? (s.enabled ? <Button variant="outline" size="sm" loading={change.busy} onClick={() => change.run(false)}>Switch off</Button> : <Button size="sm" onClick={() => setAsking(true)}>Switch on</Button>) : !s.simulation && <p className="text-xs text-ink-400">Only a Super Administrator can change this.</p>}
      <Modal open={asking} onClose={() => setAsking(false)} title="Switch on QR card payments" footer={<><Button variant="ghost" onClick={() => setAsking(false)}>Cancel</Button><Button loading={change.busy} disabled={!sure} onClick={() => change.run(true)}>Switch on</Button></>}>
        <div className="space-y-4">
          <Banner tone="warn">This lets customers pay approved merchants with their Tatmaq QR card. Each merchant still has to be approved one by one on their customer page.</Banner>
          <Checkbox checked={sure} onChange={setSure}>I confirm that QR card payments are permitted under Tatmaq's licence, that Tatmaq's lawyers have reviewed this product, and that the Reserve Bank has authorised the card as a payment instrument (its reference is recorded under Go live).</Checkbox>
          <p className="text-xs text-ink-400">Your name and this confirmation are recorded in the audit trail.</p>
        </div>
      </Modal>
    </div>
  );
}

export function CardsAdminPage() {
  const { can, config } = useAuth();
  const [status, setStatus] = useState('REQUESTED');
  const q = useQuery({ queryKey: ['admin-cards', status], queryFn: () => get<{ cards: any[] }>(`/admin/cards${status ? `?status=${status}` : ''}`) });
  const [rejecting, setRejecting] = useState<any | null>(null);
  const approve = useAction((id: number) => post(`/admin/cards/${id}/approve`), { success: 'Card approved. It is ready to print.' });

  return (
    <>
      <PageHeader title="Cards" subtitle="Tatmaq QR cards are Tatmaq's own. A card has a code instead of a card number, and every payment needs the customer's PIN. Approve a physical card, then print it." />
      {config?.simulation && <div className="mb-4"><Banner tone="info">This is a demo: the cards and the money are pretend. Printed demo cards carry a SIMULATED mark.</Banner></div>}
      <PaymentsSwitch />
      <Card>
        <div className="border-b border-ink-100 p-4"><Select className="!w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="REQUESTED">Waiting for approval</option><option value="ISSUED">Issued, not activated</option><option value="ACTIVE">Active</option><option value="FROZEN">Frozen</option><option value="LOST">Lost or stolen</option><option value="REJECTED">Declined</option><option value="">All cards</option></Select></div>
        <Async q={q}>
          {({ cards }) => (
            <DataTable rowKey={(c: any) => c.id} rows={cards} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">No cards in this state.</p>} columns={[
              { key: 'r', header: 'Card', render: (c: any) => <div><p className="flex items-center gap-2 font-bold">{c.reference}{c.simulated && <SimTag />}</p><p className="text-xs text-ink-400">{humanize(c.cardType)}{c.last4 ? ` · code ends ${c.last4}` : ''}{c.printCount ? ` · printed ${c.printCount} time${c.printCount === 1 ? '' : 's'}` : ''}</p></div> },
              { key: 'c', header: 'Customer', render: (c: any) => <div><p className="font-semibold">{c.customerName}</p><p className="text-xs text-ink-400">{c.accountNumber} · {c.currency}</p></div> },
              { key: 'f', header: 'Issue fee', align: 'right', hideOnMobile: true, render: (c: any) => (c.feeAmount ? fmtMoney(c.feeAmount, c.currency) : 'Free') },
              { key: 'd', header: 'Requested', hideOnMobile: true, render: (c: any) => fmtDateTime(c.requestedAt) },
              { key: 's', header: 'Status', render: (c: any) => <StatusBadge status={c.status} /> },
              { key: 'a', header: '', align: 'right', render: (c: any) => (c.cardType === 'PHYSICAL' && ['ISSUED', 'ACTIVE', 'FROZEN'].includes(c.status) && can('cards.manage')) ? <a href={`/api/admin/cards/${c.id}/print`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-xl border border-ink-200 bg-white px-3 py-1.5 text-sm font-semibold text-ink hover:bg-ink-50"><Printer className="h-4 w-4" />{c.printCount ? 'Print again' : 'Print card'}</a> : c.status === 'REQUESTED' && can('cards.manage') && <div className="flex justify-end gap-1.5"><Button size="sm" variant="outline" icon={<X className="h-4 w-4" />} onClick={() => setRejecting(c)}>Decline</Button><Button size="sm" icon={<Check className="h-4 w-4" />} loading={approve.busy} onClick={() => approve.run(c.id)}>Approve</Button></div> },
            ]} />
          )}
        </Async>
      </Card>
      <ReasonModal open={!!rejecting} onClose={() => setRejecting(null)} title="Decline card request" label="Reason, shown to the customer" danger confirmLabel="Decline" success="Card request declined" onConfirm={(reason) => post(`/admin/cards/${rejecting.id}/reject`, { reason })} />
    </>
  );
}
