import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Banknote, Check, X } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize, toMinor } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, DataTable, Field, Input, Modal, MoneyInput, PageHeader, SimTag, StatusBadge, Tabs, Textarea } from '../../components/ui';
import { Async, FileButton, useAction } from '../../components/shared';
import { ReasonModal } from './parts';

type Tab = 'VERIFY' | 'APPROVE' | 'ALL';

export function DepositsPage() {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin-deposits'], queryFn: () => get<{ deposits: any[] }>('/admin/deposits'), refetchInterval: 15_000 });
  const [tab, setTab] = useState<Tab>('VERIFY');
  const [verifying, setVerifying] = useState<any | null>(null);
  const [rejecting, setRejecting] = useState<any | null>(null);
  const [cash, setCash] = useState(false);
  const approve = useAction((id: number) => post(`/admin/deposits/${id}/approve`), { success: 'Deposit approved and credited' });

  return (
    <>
      <PageHeader title="Deposits" subtitle="Money is only credited after it is verified. Large deposits need two different people." actions={can('deposits.record_cash') && <Button icon={<Banknote className="h-4 w-4" />} onClick={() => setCash(true)}>Record cash received</Button>} />
      <Async q={q}>
        {({ deposits }) => {
          const verify = deposits.filter((d) => d.status === 'PENDING_VERIFICATION');
          const second = deposits.filter((d) => d.status === 'VERIFIED');
          const list = tab === 'VERIFY' ? verify : tab === 'APPROVE' ? second : deposits;
          return (
            <>
              <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'VERIFY', label: 'To verify', count: verify.length }, { id: 'APPROVE', label: 'Second approval', count: second.length }, { id: 'ALL', label: 'All deposits' }]} />
              <Card>
                <DataTable rowKey={(d: any) => d.id} rows={list} columns={[
                  { key: 'r', header: 'Deposit', render: (d: any) => <div><p className="flex items-center gap-2 font-bold">{d.reference}{d.simulated && <SimTag />}</p><p className="text-xs text-ink-400">{fmtDateTime(d.submittedAt)}</p></div> },
                  { key: 'c', header: 'Customer', render: (d: any) => <div><p className="font-semibold">{d.customerName}</p><p className="text-xs text-ink-400">{d.accountNumber}</p></div> },
                  { key: 'h', header: 'Channel', hideOnMobile: true, render: (d: any) => <div><p>{humanize(d.channel)}</p><p className="text-xs text-ink-400">{d.channelReference ?? 'No reference'}{d.payerName ? ` · ${d.payerName}` : ''}</p></div> },
                  { key: 'a', header: 'Amount', align: 'right', render: (d: any) => <b>{fmtMoney(d.amount, d.currency)}</b> },
                  { key: 's', header: 'Status', render: (d: any) => <div className="space-y-1"><StatusBadge status={d.status} />{d.channelConfirmed && <p className="text-[11px] font-semibold text-emerald-600">Channel confirmed</p>}{d.rejectionReason && <p className="max-w-[160px] text-[11px] text-red-600">{d.rejectionReason}</p>}</div> },
                  { key: 'x', header: '', align: 'right', render: (d: any) => (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {d.proofDocumentId && <FileButton path={`/admin/documents/${d.proofDocumentId}/download`} label="Proof" variant="ghost" />}
                      {d.status === 'PENDING_VERIFICATION' && can('deposits.verify') && <><Button size="sm" variant="outline" icon={<X className="h-4 w-4" />} onClick={() => setRejecting(d)}>Reject</Button><Button size="sm" icon={<Check className="h-4 w-4" />} onClick={() => setVerifying(d)}>Verify</Button></>}
                      {d.status === 'VERIFIED' && can('deposits.approve') && <><Button size="sm" variant="outline" onClick={() => setRejecting(d)}>Reject</Button><Button size="sm" loading={approve.busy} onClick={() => approve.run(d.id)}>Approve</Button></>}
                      {d.status === 'POSTED' && <FileButton path={`/admin/deposits/${d.id}/receipt`} label="Receipt" variant="ghost" />}
                    </div>
                  ) },
                ]} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">{tab === 'ALL' ? 'No deposits yet.' : 'Nothing to do here.'}</p>} />
              </Card>
            </>
          );
        }}
      </Async>
      {verifying && <VerifyModal d={verifying} onClose={() => setVerifying(null)} />}
      <ReasonModal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject deposit" intro={rejecting && <p className="text-sm text-ink-600">{rejecting.reference}: {fmtMoney(rejecting.amount, rejecting.currency)} from {rejecting.customerName}</p>} label="Reason, shown to the customer" danger confirmLabel="Reject deposit" success="Deposit rejected" onConfirm={(reason) => post(`/admin/deposits/${rejecting.id}/reject`, { reason })} />
      {cash && <CashModal onClose={() => setCash(false)} />}
    </>
  );
}

function VerifyModal({ d, onClose }: { d: any; onClose: () => void }) {
  const [notes, setNotes] = useState('');
  const save = useAction(() => post<{ status: string }>(`/admin/deposits/${d.id}/verify`, { notes: notes || undefined }), { success: (r) => (r.status === 'POSTED' ? 'Verified and credited' : 'Verified. A second person must approve it because of the amount.'), onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Verify this deposit" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} onClick={() => save.run()}>Confirm money received</Button></>}>
      <div className="space-y-4">
        <div className="rounded-xl bg-ink-50 p-4"><p className="text-2xl font-extrabold tabular-nums">{fmtMoney(d.amount, d.currency)}</p><p className="text-sm text-ink-500">{d.customerName} · {d.accountNumber}</p><p className="mt-1 text-xs text-ink-400">{humanize(d.channel)} · reference {d.channelReference ?? 'none given'}</p></div>
        {d.channelConfirmed ? <Banner tone="success">The payment channel has confirmed this payment.</Banner> : <Banner tone="warn">Only confirm after you have seen the money arrive in the safeguarded account or in your cash. A customer's claim is not proof.</Banner>}
        <Field label="Verification notes" optional><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Statement line, receipt number..." /></Field>
      </div>
    </Modal>
  );
}

function CashModal({ onClose }: { onClose: () => void }) {
  const [acc, setAcc] = useState('');
  const [amount, setAmount] = useState('');
  const [payer, setPayer] = useState('');
  const [notes, setNotes] = useState('');
  const minor = toMinor(amount);
  const save = useAction(() => post('/admin/deposits/cash', { accountNumber: acc, amount: minor, payerName: payer || undefined, notes: notes || undefined }), { success: 'Cash recorded. A different staff member must now verify it.', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Record cash received" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={acc.length !== 10 || !minor} onClick={() => save.run()}>Record</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">Count the cash with the customer present, then record it here. It is not credited until someone else verifies it.</Banner>
        <Field label="Customer account number"><Input inputMode="numeric" maxLength={10} value={acc} onChange={(e) => setAcc(e.target.value.replace(/\D/g, ''))} placeholder="3010000036" /></Field>
        <Field label="Amount received"><MoneyInput value={amount} onChange={setAmount} currency="USD" /></Field>
        <Field label="Paid in by" optional><Input value={payer} onChange={(e) => setPayer(e.target.value)} /></Field>
        <Field label="Notes" optional><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <p className="text-xs text-ink-400">The amount is taken in the currency of the account number you enter.</p>
      </div>
    </Modal>
  );
}
