import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Clock, LifeBuoy, MessageSquarePlus, UserRound } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDate, fmtDateTime } from '../../lib/format';
import { Badge, Banner, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Textarea } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { OUTCOME_WORDS, STATUS_WORDS, TOPICS, statusTone } from '../shared/complaintWords';

const HOW = `We acknowledge your complaint at once, tell you who is handling it, and aim to answer within 10 working days. If it takes longer we tell you why and update you at least every 7 days. If you are not satisfied you can take it to the Reserve Bank of Zimbabwe.`;

/** A customer's own complaints: make one, follow it, and read the answer. Open to every signed-in customer, whatever the state of their account. */
export function ComplaintsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['my-complaints'], queryFn: () => get<{ complaints: any[] }>('/me/complaints') });
  const [making, setMaking] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <PageHeader title="Help and complaints" subtitle="If something is wrong, or you are unhappy about anything, tell us. A complaint never counts against you." actions={<Button icon={<MessageSquarePlus className="h-4 w-4" />} onClick={() => setMaking(true)}>Make a complaint</Button>} />
      <div className="mb-4"><Banner tone="info" title="What to expect">{HOW} <Link to="/complaints" className="font-bold underline">How complaints are handled</Link></Banner></div>
      <Async q={q}>
        {({ complaints }) => complaints.length === 0 ? (
          <Card><Empty icon={<LifeBuoy className="h-5 w-5" />} title="No complaints" action={<Button onClick={() => setMaking(true)}>Make a complaint</Button>}>If you have a problem with a payment, a loan, a card or how you were treated, tell us here and we will deal with it.</Empty></Card>
        ) : (
          <div className="space-y-3">
            {complaints.map((c: any) => (
              <button key={c.id} type="button" onClick={() => setOpen(c.id)} className="block w-full text-left">
                <Card className="p-4 transition hover:shadow-pop">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0"><p className="truncate font-bold">{c.subject}</p><p className="text-xs text-ink-400">{TOPICS[c.category]} · {c.reference} · sent {fmtDate(c.receivedOn)}</p></div>
                    <Badge tone={statusTone(c)}>{STATUS_WORDS[c.status] ?? c.status}</Badge>
                  </div>
                  <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-500">
                    {c.status === 'RESOLVED' ? <span className="flex items-center gap-1"><CircleCheck className="h-3.5 w-3.5 text-emerald-600" /> {OUTCOME_WORDS[c.outcome] ?? 'Answered'}</span> : <span className="flex items-center gap-1"><Clock className="h-3.5 w-3.5" /> {c.overdue ? 'Answer overdue. We are sorry' : `Answer due by ${fmtDate(c.dueOn)}`}</span>}
                    {c.officer && <span className="flex items-center gap-1"><UserRound className="h-3.5 w-3.5" /> Handled by {c.officer}</span>}
                  </p>
                </Card>
              </button>
            ))}
          </div>
        )}
      </Async>
      <MakeModal open={making} onClose={() => setMaking(false)} onDone={() => qc.invalidateQueries({ queryKey: ['my-complaints'] })} />
      {open !== null && <DetailModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function MakeModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [category, setCategory] = useState('OTHER');
  const [subject, setSubject] = useState('');
  const [details, setDetails] = useState('');
  const [reference, setReference] = useState('');
  const send = useAction(() => post<{ reference: string; dueOn: string }>('/me/complaints', { category, subject, details, ...(reference.trim() ? { relatedReference: reference.trim() } : {}) }), {
    success: (r) => `Complaint ${r.reference} received. We will answer by ${fmtDate(r.dueOn)}`,
    onSuccess: () => { setSubject(''); setDetails(''); setReference(''); setCategory('OTHER'); onDone(); onClose(); },
  });
  const ready = subject.trim().length >= 3 && details.trim().length >= 10;
  return (
    <Modal open={open} onClose={onClose} title="Make a complaint" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={send.busy} disabled={!ready} onClick={() => send.run()}>Send complaint</Button></>}>
      <div className="space-y-4">
        <Field label="What is it about?"><Select value={category} onChange={(e) => setCategory(e.target.value)}>{Object.entries(TOPICS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="A short title"><Input value={subject} maxLength={120} onChange={(e) => setSubject(e.target.value)} placeholder="For example: My withdrawal has not arrived" /></Field>
        <Field label="What happened?" hint="Say what you expected, what happened, and when. Please never write your PIN or password here."><Textarea value={details} maxLength={4000} onChange={(e) => setDetails(e.target.value)} rows={5} /></Field>
        <Field label="A reference, if you have one" optional hint="For example the reference of the payment or loan"><Input value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} /></Field>
        <p className="text-xs text-ink-400">{HOW}</p>
      </div>
    </Modal>
  );
}

function DetailModal({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useQuery({ queryKey: ['my-complaint', id], queryFn: () => get<{ complaint: any }>(`/me/complaints/${id}`) });
  return (
    <Modal open onClose={onClose} wide title="Your complaint" footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <Async q={q}>
        {({ complaint: c }) => (
          <div className="space-y-4">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-lg font-extrabold">{c.subject}</p><Badge tone={statusTone(c)}>{STATUS_WORDS[c.status] ?? c.status}</Badge></div>
              <p className="text-xs text-ink-400">{TOPICS[c.category]} · reference {c.reference} · sent {fmtDateTime(c.receivedAt)}{c.relatedReference ? ` · about ${c.relatedReference}` : ''}</p>
              <p className="mt-3 whitespace-pre-wrap text-sm text-ink-600">{c.details}</p>
              <p className="mt-2 text-xs text-ink-500">{c.status === 'RESOLVED' ? `Answered ${fmtDateTime(c.resolvedAt)}.` : c.overdue ? 'Our answer is overdue. We are sorry, and we are still working on it.' : `We aim to answer by ${fmtDate(c.dueOn)}.`}{c.officer ? ` Handled by ${c.officer}.` : ''}</p>
            </div>
            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-widest text-ink-400">What has happened so far</p>
              <ol className="space-y-3 border-l-2 border-ink-100 pl-4">
                {c.updates.map((u: any) => (
                  <li key={u.id} className="relative">
                    <span className="absolute -left-[1.4rem] top-1.5 h-2.5 w-2.5 rounded-full bg-brand-600" />
                    <p className="text-xs text-ink-400">{fmtDateTime(u.at)} · {u.by}</p>
                    <p className={u.kind === 'RESOLVED' ? 'mt-0.5 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900' : 'mt-0.5 text-sm text-ink-700'}>{u.message}</p>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </Async>
    </Modal>
  );
}
