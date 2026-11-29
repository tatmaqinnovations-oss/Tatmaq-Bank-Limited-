import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ClipboardCheck, X } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize, timeAgo } from '../../lib/format';
import { Badge, Banner, Button, Card, Empty, Field, KV, Modal, OtpInput, PageHeader, PinInput, StatusBadge, Tabs, Textarea, toast } from '../../components/ui';
import { Async, errMsg, useAction } from '../../components/shared';

type Tab = 'PENDING' | 'DECIDED';

/** Readable key/value rows for the payload an approval would execute, so approvers see exactly what they are agreeing to. */
function payloadRows(a: any): Array<[string, string]> {
  return Object.entries(a.payload ?? {}).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object').map(([k, v]) => {
    const isMoney = typeof v === 'number' && /amount|fee|flat|min|max|limit|threshold|balance|deposit|withdrawal|price/i.test(k);
    return [humanize(k.replace(/([A-Z])/g, '_$1')), isMoney && a.currency ? fmtMoney(v as number, a.currency) : String(v)];
  });
}

export function ApprovalsPage() {
  const [tab, setTab] = useState<Tab>('PENDING');
  const q = useQuery({ queryKey: ['approvals'], queryFn: () => get<{ approvals: any[]; me: number }>('/admin/approvals'), refetchInterval: 20_000 });
  const [deciding, setDeciding] = useState<{ a: any; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const cancel = useAction((id: number) => post(`/admin/approvals/${id}/cancel`), { success: 'Request withdrawn' });

  return (
    <>
      <PageHeader title="Approvals" subtitle="Sensitive changes need a second person. You can never approve something you requested yourself." />
      <Async q={q}>
        {({ approvals, me }) => {
          const pending = approvals.filter((a) => a.status === 'PENDING');
          const decided = approvals.filter((a) => a.status !== 'PENDING');
          const list = tab === 'PENDING' ? pending : decided;
          return (
            <>
              <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'PENDING', label: 'Waiting for a decision', count: pending.length }, { id: 'DECIDED', label: 'Decided' }]} />
              {list.length === 0 ? <Card><Empty icon={<ClipboardCheck className="h-5 w-5" />} title={tab === 'PENDING' ? 'Nothing is waiting' : 'No decisions yet'} /></Card> : (
                <div className="space-y-4">
                  {list.map((a) => {
                    const mine = a.requestedBy === me;
                    return (
                      <Card key={a.id} className="p-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="mb-1 flex flex-wrap items-center gap-2"><Badge tone="blue">{humanize(a.type)}</Badge><StatusBadge status={a.status} /><span className="text-xs text-ink-400">{a.reference}</span></div>
                            <h3 className="text-base font-extrabold">{a.title}</h3>
                            <p className="mt-0.5 text-xs text-ink-400">Requested by <b className="text-ink-600">{a.requester}</b> {timeAgo(a.createdAt)}{a.decider && <> · decided by <b className="text-ink-600">{a.decider}</b> {fmtDateTime(a.decidedAt)}</>}</p>
                          </div>
                          {a.amount ? <p className="text-2xl font-extrabold tabular-nums">{fmtMoney(a.amount, a.currency)}</p> : null}
                        </div>
                        {a.type === 'GO_LIVE' && <GoLiveDetails a={a} />}
                        {payloadRows(a).length > 0 && a.type !== 'GO_LIVE' && <details className="mt-3 rounded-xl bg-ink-50 px-4 py-2 text-sm"><summary className="cursor-pointer font-semibold text-ink-600">What will happen</summary><div className="py-1"><KV rows={payloadRows(a)} /></div></details>}
                        {a.decisionNote && <p className="mt-3 rounded-lg bg-ink-50 px-3 py-2 text-sm text-ink-600">Note: {a.decisionNote}</p>}
                        {a.status === 'FAILED' && a.result?.error && <div className="mt-3"><Banner tone="error">{String(a.result.error)}</Banner></div>}
                        {a.status === 'PENDING' && (
                          <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 pt-4">
                            {mine ? (
                              <><span className="mr-auto text-sm text-ink-400">You requested this. A different person has to decide.</span><Button size="sm" variant="ghost" loading={cancel.busy} onClick={() => cancel.run(a.id)}>Withdraw request</Button></>
                            ) : (
                              <><Button size="sm" variant="outline" icon={<X className="h-4 w-4" />} onClick={() => setDeciding({ a, decision: 'REJECT' })}>Reject</Button><Button size="sm" icon={<Check className="h-4 w-4" />} onClick={() => setDeciding({ a, decision: 'APPROVE' })}>Approve</Button></>
                            )}
                          </div>
                        )}
                      </Card>
                    );
                  })}
                </div>
              )}
              {deciding && <DecideModal a={deciding.a} decision={deciding.decision} onClose={() => setDeciding(null)} />}
            </>
          );
        }}
      </Async>
    </>
  );
}

/** What a go-live approver is asked to rely on: the signed statement, and each requirement with what was recorded at the time of the request. */
function GoLiveDetails({ a }: { a: any }) {
  const p = a.payload ?? {};
  return (
    <div className="mt-3 space-y-3 rounded-xl bg-ink-50 p-4 text-sm">
      <blockquote className="border-l-4 border-brand-600 pl-3 italic text-ink-700">{p.attestation}</blockquote>
      <p className="text-xs text-ink-500">Signed by <b>{p.typedName}</b>. Customer money moves the moment this is approved, and the database will not let it be switched back.</p>
      <ul className="divide-y divide-ink-100 rounded-lg border border-ink-100 bg-white">
        {(p.items ?? []).map((i: any) => (
          <li key={i.key} className="flex items-start gap-2 px-3 py-2 text-xs"><span className={i.done ? 'font-bold text-emerald-600' : 'font-bold text-gold-600'}>{i.done ? 'Done' : i.required ? 'Missing' : 'Advised'}</span><span className="text-ink-600">{i.detail}</span></li>
        ))}
      </ul>
      <p className="text-xs text-ink-400">Check the licence, legal advice, safeguarding letter and approved terms against the documents themselves before you approve. The system checks them again when you press approve.</p>
    </div>
  );
}

function DecideModal({ a, decision, onClose }: { a: any; decision: 'APPROVE' | 'REJECT'; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [pin, setPin] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const approve = decision === 'APPROVE';
  const needsCode = approve && a.type === 'GO_LIVE';
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await post(`/admin/approvals/${a.id}/decide`, { decision, note, pin, ...(needsCode ? { code } : {}) });
      toast.success(approve ? 'Approved and carried out' : 'Request rejected');
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      setError(errMsg(e));
      setPin('');
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={approve ? 'Approve this request' : 'Reject this request'}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant={approve ? 'primary' : 'danger'} loading={busy} disabled={pin.length < 4 || (needsCode && code.length !== 6) || (!approve && note.trim().length < 3)} onClick={go}>{approve ? 'Approve' : 'Reject'}</Button></>}>
      <div className="space-y-4">
        <div className="rounded-xl bg-ink-50 p-4"><p className="font-bold">{a.title}</p>{a.amount ? <p className="text-lg font-extrabold tabular-nums">{fmtMoney(a.amount, a.currency)}</p> : null}<p className="text-xs text-ink-400">Requested by {a.requester}</p></div>
        {approve && <Banner tone="warn">Approving carries it out straight away and it is recorded against your name.</Banner>}
        <Field label={approve ? 'Note' : 'Why are you rejecting it?'} optional={approve}><Textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <PinInput value={pin} onChange={setPin} label="Your PIN" />
        {needsCode && <OtpInput value={code} onChange={setCode} label="Authenticator code" hint="A fresh code from your authenticator app. Going live also needs this." />}
        {error && <Banner tone="error">{error}</Banner>}
      </div>
    </Modal>
  );
}
