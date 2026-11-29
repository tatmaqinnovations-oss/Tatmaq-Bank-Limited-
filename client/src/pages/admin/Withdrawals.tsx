import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, HandCoins, Landmark, X } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, DataTable, Field, Input, PageHeader, SimTag, StatusBadge, Tabs } from '../../components/ui';
import { Async, FileButton, useAction } from '../../components/shared';
import { PinModal, ReasonModal } from './parts';

type Tab = 'APPROVE' | 'PAYOUT' | 'ALL';

export function WithdrawalsPage() {
  const { can, config } = useAuth();
  const manual = config?.adapters.payments.settlement === 'MANUAL';
  const [reference, setReference] = useState('');
  const [paidOut, setPaidOut] = useState<any | null>(null);
  const q = useQuery({ queryKey: ['admin-withdrawals'], queryFn: () => get<{ withdrawals: any[] }>('/admin/withdrawals'), refetchInterval: 15_000 });
  const [tab, setTab] = useState<Tab>('APPROVE');
  const [rejecting, setRejecting] = useState<any | null>(null);
  const [paying, setPaying] = useState<any | null>(null);
  const [typed, setTyped] = useState('');
  const approve = useAction((id: number) => post<{ status: string }>(`/admin/withdrawals/${id}/approve`), { success: (r) => (r.status === 'PAID' ? 'Approved and paid out' : 'Approved. It is ready to be paid out.') });

  return (
    <>
      <PageHeader title="Withdrawals" subtitle="Large withdrawals are approved by a second person. Cash is only handed over against the customer's written acknowledgement." />
      <Async q={q}>
        {({ withdrawals }) => {
          const toApprove = withdrawals.filter((w) => w.status === 'PENDING_APPROVAL');
          const toPay = withdrawals.filter((w) => w.status === 'APPROVED' && (w.method === 'CASH_OFFICE' || manual));
          const list = tab === 'APPROVE' ? toApprove : tab === 'PAYOUT' ? toPay : withdrawals;
          return (
            <>
              <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'APPROVE', label: 'Awaiting approval', count: toApprove.length }, { id: 'PAYOUT', label: manual ? 'To pay out' : 'Cash to pay out', count: toPay.length }, { id: 'ALL', label: 'All withdrawals' }]} />
              <Card>
                <DataTable rowKey={(w: any) => w.id} rows={list} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">Nothing to do here.</p>} columns={[
                  { key: 'r', header: 'Withdrawal', render: (w: any) => <div><p className="flex items-center gap-2 font-bold">{w.reference}{w.simulated && <SimTag />}</p><p className="text-xs text-ink-400">{fmtDateTime(w.requestedAt)}</p></div> },
                  { key: 'c', header: 'Customer', render: (w: any) => <div><p className="font-semibold">{w.customerName}</p><p className="text-xs text-ink-400">{w.accountNumber}</p></div> },
                  { key: 'm', header: 'Paid as', hideOnMobile: true, render: (w: any) => <div><p>{humanize(w.method)}</p><p className="text-xs text-ink-400">{w.destination?.number ? `${w.destination.provider} ${w.destination.number}` : w.destination?.bankName ? `${w.destination.bankName} ${w.destination.accountNumber}` : 'At the office'}</p></div> },
                  { key: 'a', header: 'Amount', align: 'right', render: (w: any) => <div><b>{fmtMoney(w.amount, w.currency)}</b>{w.feeAmount + w.levyAmount > 0 && <p className="text-xs font-normal text-ink-400">+ {fmtMoney(w.feeAmount + w.levyAmount, w.currency)} charges</p>}</div> },
                  { key: 's', header: 'Status', render: (w: any) => <div className="space-y-1"><StatusBadge status={w.status} />{w.rejectionReason && <p className="max-w-[160px] text-[11px] text-red-600">{w.rejectionReason}</p>}</div> },
                  { key: 'x', header: '', align: 'right', render: (w: any) => (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {w.status === 'PENDING_APPROVAL' && can('withdrawals.approve') && <><Button size="sm" variant="outline" icon={<X className="h-4 w-4" />} onClick={() => setRejecting(w)}>Reject</Button><Button size="sm" icon={<Check className="h-4 w-4" />} loading={approve.busy} onClick={() => approve.run(w.id)}>Approve</Button></>}
                      {w.status === 'APPROVED' && w.method === 'CASH_OFFICE' && can('withdrawals.process') && <Button size="sm" icon={<HandCoins className="h-4 w-4" />} onClick={() => { setTyped(''); setPaying(w); }}>Pay out cash</Button>}
                      {w.status === 'APPROVED' && w.method !== 'CASH_OFFICE' && manual && can('withdrawals.process') && <Button size="sm" icon={<Landmark className="h-4 w-4" />} onClick={() => { setReference(''); setPaidOut(w); }}>Record payout</Button>}
                      {w.status === 'PAID' && <FileButton path={`/admin/withdrawals/${w.id}/receipt`} label="Receipt" variant="ghost" />}
                    </div>
                  ) },
                ]} />
              </Card>
            </>
          );
        }}
      </Async>
      <ReasonModal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject withdrawal" intro={rejecting && <p className="text-sm text-ink-600">{rejecting.reference}: {fmtMoney(rejecting.amount, rejecting.currency)} for {rejecting.customerName}. The held funds are released.</p>} label="Reason, shown to the customer" danger confirmLabel="Reject withdrawal" success="Withdrawal rejected and funds released" onConfirm={(reason) => post(`/admin/withdrawals/${rejecting.id}/reject`, { reason })} />
      {paidOut && (
        <PinModal open onClose={() => setPaidOut(null)} title="Record the payout" confirmLabel="I have paid it" success="Payout recorded and posted to the ledger" canConfirm={reference.trim().length >= 3} onConfirm={(pin) => post(`/admin/withdrawals/${paidOut.id}/manual-payout`, { channelReference: reference.trim(), pin })}>
          <div className="rounded-xl bg-ink-50 p-4 text-center"><p className="text-xs font-semibold text-ink-400">Pay</p><p className="font-display text-3xl font-bold tabular-nums">{fmtMoney(paidOut.amount, paidOut.currency)}</p><p className="text-sm text-ink-500">to {paidOut.customerName}, by {humanize(paidOut.method)}</p></div>
          <div className="rounded-xl border border-ink-100 p-3 text-sm"><p className="mb-1 text-xs font-bold uppercase tracking-wide text-ink-400">Pay it to</p><p className="font-semibold">{paidOut.destination?.number ? `${paidOut.destination.provider} wallet ${paidOut.destination.number}` : `${paidOut.destination?.bankName} · ${paidOut.destination?.accountName} · ${paidOut.destination?.accountNumber}`}</p></div>
          <Banner tone="warn">Make the payment from the safeguarding account first, writing <b>{paidOut.reference}</b> in the payment reference. Only then record it here: it posts to the ledger and cannot be undone.</Banner>
          <Field label="The bank's own reference for this payment" hint="From the payment confirmation. It is what the bank statement is matched against."><Input value={reference} onChange={(e) => setReference(e.target.value)} autoComplete="off" /></Field>
        </PinModal>
      )}
      {paying && (
        <PinModal open onClose={() => setPaying(null)} title="Pay out cash" confirmLabel="Cash handed over" success="Cash payout recorded" canConfirm={typed.trim().length >= 3} onConfirm={(pin) => post(`/admin/withdrawals/${paying.id}/process`, { customerTypedName: typed, officerPin: pin })}>
          <div className="rounded-xl bg-ink-50 p-4 text-center"><p className="text-xs font-semibold text-ink-400">Hand over</p><p className="font-display text-3xl font-bold tabular-nums">{fmtMoney(paying.amount, paying.currency)}</p><p className="text-sm text-ink-500">to {paying.customerName}</p></div>
          <Banner tone="warn">Check the customer's original ID first. Then ask them to type their full name below to acknowledge receipt.</Banner>
          <Field label="Customer types their full name"><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
        </PinModal>
      )}
    </>
  );
}
