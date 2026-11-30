import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, FilePlus2, UserCheck } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDate, fmtDateTime } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, Tabs, Textarea, useDebounced } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { CHANNEL_WORDS, OUTCOME_WORDS, STATUS_WORDS, TOPICS, statusTone } from '../shared/complaintWords';

type Tab = 'OPEN' | 'OVERDUE' | 'MINE' | 'ANSWERED' | 'ALL';

/** The complaints desk. The Reserve Bank's rules shape it: acknowledged at once, a named officer, answered within 10 working days, updates every 7 days. */
export function ComplaintsAdminPage() {
  const { can, me } = useAuth();
  const manage = can('complaints.manage');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-complaints'], queryFn: () => get<{ complaints: any[]; officers: Array<{ userId: number; name: string }> }>('/admin/complaints') });
  const [tab, setTab] = useState<Tab>('OPEN');
  const [open, setOpen] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin-complaints'] });
  return (
    <>
      <PageHeader title="Complaints" subtitle="Every complaint is acknowledged at once and needs a named officer and an answer within 10 working days. The Reserve Bank expects a quarterly return." actions={manage && <Button icon={<FilePlus2 className="h-4 w-4" />} onClick={() => setRecording(true)}>Record a complaint</Button>} />
      <Async q={q}>
        {({ complaints, officers }) => {
          const unresolved = complaints.filter((c) => c.status !== 'RESOLVED');
          const rows = complaints.filter((c) => (tab === 'OPEN' ? c.status !== 'RESOLVED' : tab === 'OVERDUE' ? c.overdue : tab === 'MINE' ? c.officerId === me?.user?.id : tab === 'ANSWERED' ? c.status === 'RESOLVED' : true));
          const unassigned = unresolved.filter((c) => !c.officer).length;
          return (
            <>
              {(unassigned > 0 || complaints.some((c) => c.overdue)) && (
                <div className="mb-4"><Banner tone="warn" title="Needs attention">{unassigned > 0 ? `${unassigned} complaint${unassigned === 1 ? ' has' : 's have'} nobody handling ${unassigned === 1 ? 'it' : 'them'}. ` : ''}{complaints.filter((c) => c.overdue).length > 0 ? `${complaints.filter((c) => c.overdue).length} ${complaints.filter((c) => c.overdue).length === 1 ? 'is' : 'are'} past the 10 working days and ${complaints.filter((c) => c.overdue).length === 1 ? 'needs' : 'need'} an update to the customer at least every 7 days.` : ''}</Banner></div>
              )}
              <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'OPEN', label: 'Open', count: unresolved.length }, { id: 'OVERDUE', label: 'Overdue', count: complaints.filter((c) => c.overdue).length }, { id: 'MINE', label: 'Mine' }, { id: 'ANSWERED', label: 'Answered' }, { id: 'ALL', label: 'All' }]} />
              <Card>
                <DataTable rowKey={(c: any) => c.id} rows={rows} onRowClick={(c: any) => setOpen(c.id)} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">Nothing here.</p>} columns={[
                  { key: 's', header: 'Complaint', render: (c: any) => <div><p className="font-bold">{c.subject}</p><p className="text-xs text-ink-400">{c.reference} · {TOPICS[c.category]} · {CHANNEL_WORDS[c.channel]}</p></div> },
                  { key: 'c', header: 'Customer', hideOnMobile: true, render: (c: any) => c.customerName },
                  { key: 'd', header: 'Answer due', render: (c: any) => (c.status === 'RESOLVED' ? <span className="text-xs text-ink-400">Answered</span> : <span className={c.overdue ? 'flex items-center gap-1 text-xs font-bold text-red-600' : 'flex items-center gap-1 text-xs text-ink-500'}><Clock className="h-3.5 w-3.5" /> {c.overdue ? `${Math.abs(c.daysLeft)} day${Math.abs(c.daysLeft) === 1 ? '' : 's'} overdue` : c.daysLeft === 0 ? 'Today' : `${fmtDate(c.dueOn)} (${c.daysLeft} days)`}</span>) },
                  { key: 'o', header: 'Officer', hideOnMobile: true, render: (c: any) => c.officer ?? <span className="text-xs text-amber-700">Nobody yet</span> },
                  { key: 't', header: 'Status', render: (c: any) => <Badge tone={statusTone(c)}>{STATUS_WORDS[c.status] ?? c.status}{c.escalated ? ' · Reserve Bank' : ''}</Badge> },
                ]} />
              </Card>
              <p className="mt-3 text-xs text-ink-400">The quarterly return for the Reserve Bank (what the complaints were about, how many were answered and how many in time) is under <Link to="/admin/reports" className="font-semibold underline">Reports</Link>.</p>
              {open !== null && <Detail id={open} officers={officers} manage={manage} onClose={() => setOpen(null)} onChanged={refresh} />}
              {recording && <RecordModal onClose={() => setRecording(false)} onDone={refresh} />}
            </>
          );
        }}
      </Async>
    </>
  );
}

function Detail({ id, officers, manage, onClose, onChanged }: { id: number; officers: Array<{ userId: number; name: string }>; manage: boolean; onClose: () => void; onChanged: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-complaint', id], queryFn: () => get<{ complaint: any }>(`/admin/complaints/${id}`) });
  const reload = () => { void qc.invalidateQueries({ queryKey: ['admin-complaint', id] }); onChanged(); };
  const [officer, setOfficer] = useState('');
  const [message, setMessage] = useState('');
  const [visible, setVisible] = useState(true);
  const [outcome, setOutcome] = useState('UPHELD');
  const [resolution, setResolution] = useState('');
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<null | 'answer' | 'escalated'>(null);
  const assign = useAction((userId?: number) => post(`/admin/complaints/${id}/assign`, userId ? { userId } : {}), { success: 'Assigned. The customer has been told who is handling it', onSuccess: reload });
  // The box is cleared the moment the server has it, not after the page refreshes, so nothing typed straight afterwards is lost.
  const update = useAction(async () => { const r = await post(`/admin/complaints/${id}/update`, { message, visibleToCustomer: visible }); setMessage(''); return r; }, { success: visible ? 'Update sent to the customer' : 'Note saved', onSuccess: reload });
  const resolve = useAction(() => post(`/admin/complaints/${id}/resolve`, { outcome, resolution }), { success: 'The answer has been sent to the customer', onSuccess: () => { setMode(null); setResolution(''); reload(); } });
  const escalate = useAction(() => post(`/admin/complaints/${id}/escalated`, { note }), { success: 'Recorded', onSuccess: () => { setMode(null); setNote(''); reload(); } });
  return (
    <Modal open onClose={onClose} wide title="Complaint" footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <Async q={q}>
        {({ complaint: c }) => (
          <div className="space-y-5">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-lg font-extrabold">{c.subject}</p><Badge tone={statusTone(c)}>{STATUS_WORDS[c.status] ?? c.status}</Badge></div>
              <p className="text-xs text-ink-400">{c.reference} · {TOPICS[c.category]} · {CHANNEL_WORDS[c.channel]} · {c.customerName} · received {fmtDateTime(c.receivedAt)}{c.relatedReference ? ` · about ${c.relatedReference}` : ''}</p>
              <p className="mt-3 whitespace-pre-wrap rounded-xl bg-ink-50 p-3 text-sm text-ink-700">{c.details}</p>
              <p className="mt-2 text-xs text-ink-500">{c.status === 'RESOLVED' ? `Answered ${fmtDateTime(c.resolvedAt)}: ${OUTCOME_WORDS[c.outcome]}.` : `Answer due ${fmtDate(c.dueOn)}${c.overdue ? ' (overdue)' : ''}.`} Officer: {c.officer ?? 'nobody yet'}.{c.escalated ? ' Escalated to the Reserve Bank.' : ''}</p>
            </div>

            {manage && c.status !== 'RESOLVED' && (
              <div className="flex flex-wrap items-end gap-3 rounded-xl border border-ink-100 p-3">
                <Button size="sm" variant={c.officer ? 'outline' : 'primary'} icon={<UserCheck className="h-4 w-4" />} loading={assign.busy} onClick={() => assign.run()}>{c.officer ? 'Take it over' : 'I will handle this'}</Button>
                {officers.length > 1 && (
                  <div className="flex items-end gap-2"><Field label="Or hand it to"><Select value={officer} onChange={(e) => setOfficer(e.target.value)}><option value="">Choose a colleague</option>{officers.map((o) => <option key={o.userId} value={o.userId}>{o.name}</option>)}</Select></Field><Button size="sm" variant="outline" disabled={!officer} onClick={() => assign.run(Number(officer))}>Assign</Button></div>
                )}
              </div>
            )}

            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-widest text-ink-400">The record</p>
              <ol className="space-y-3 border-l-2 border-ink-100 pl-4">
                {c.updates.map((u: any) => (
                  <li key={u.id} className="relative">
                    <span className={u.visibleToCustomer ? 'absolute -left-[1.4rem] top-1.5 h-2.5 w-2.5 rounded-full bg-brand-600' : 'absolute -left-[1.4rem] top-1.5 h-2.5 w-2.5 rounded-full bg-ink-300'} />
                    <p className="text-xs text-ink-400">{fmtDateTime(u.at)} · {u.by} · {u.visibleToCustomer ? 'the customer sees this' : 'internal'}</p>
                    <p className="mt-0.5 text-sm text-ink-700">{u.message}</p>
                  </li>
                ))}
              </ol>
            </div>

            {manage && (
              <div className="space-y-3 rounded-xl border border-ink-100 p-3">
                <Field label={c.status === 'RESOLVED' ? 'Add an internal note' : 'Add an update'}><Textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} /></Field>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {c.status !== 'RESOLVED' ? <Checkbox checked={visible} onChange={setVisible}>Send this to the customer</Checkbox> : <span />}
                  <Button size="sm" variant="outline" loading={update.busy} disabled={message.trim().length < 3} onClick={() => update.run()}>{c.status === 'RESOLVED' ? 'Save note' : visible ? 'Send update' : 'Save note'}</Button>
                </div>
                {c.status !== 'RESOLVED' && (
                  <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-3">
                    <Button size="sm" onClick={() => setMode(mode === 'answer' ? null : 'answer')}>Give the answer</Button>
                    <Button size="sm" variant="ghost" onClick={() => setMode(mode === 'escalated' ? null : 'escalated')}>Record escalation</Button>
                  </div>
                )}
                {mode === 'answer' && (
                  <div className="space-y-3 border-t border-ink-100 pt-3">
                    <Banner tone="info">The answer goes to the customer in writing, with their right to take the matter to the Reserve Bank or the courts. It cannot be changed afterwards.</Banner>
                    <Field label="Outcome"><Select value={outcome} onChange={(e) => setOutcome(e.target.value)}>{Object.entries(OUTCOME_WORDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                    <Field label="What we found and what we did" hint="Write it so the customer can understand it, in plain words."><Textarea rows={4} value={resolution} onChange={(e) => setResolution(e.target.value)} /></Field>
                    <Button loading={resolve.busy} disabled={resolution.trim().length < 10} onClick={() => resolve.run()}>Send the answer</Button>
                  </div>
                )}
                {mode === 'escalated' && (
                  <div className="space-y-3 border-t border-ink-100 pt-3">
                    <Field label="Who was it escalated to, and when?"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: customer wrote to the Reserve Bank on 2 December" /></Field>
                    <Button loading={escalate.busy} disabled={note.trim().length < 5} onClick={() => escalate.run()}>Record</Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Async>
    </Modal>
  );
}

function RecordModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [search, setSearch] = useState('');
  const term = useDebounced(search.trim(), 300);
  const found = useQuery({ queryKey: ['complaint-customer-search', term], queryFn: () => get<{ customers: any[] }>(`/admin/customers?q=${encodeURIComponent(term)}`), enabled: term.length >= 2 });
  const [customer, setCustomer] = useState<any | null>(null);
  const [channel, setChannel] = useState('OFFICE');
  const [category, setCategory] = useState('OTHER');
  const [subject, setSubject] = useState('');
  const [details, setDetails] = useState('');
  const save = useAction(() => post<{ reference: string }>('/admin/complaints', { customerId: customer.id, channel, category, subject, details }), { success: (r) => `Recorded as ${r.reference}. It is assigned to you`, onSuccess: () => { onDone(); onClose(); } });
  return (
    <Modal open onClose={onClose} wide title="Record a complaint" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={!customer || subject.trim().length < 3 || details.trim().length < 10} onClick={() => save.run()}>Record it</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">For a complaint made in person, by phone or in a letter or email. The customer is sent a written acknowledgement, and it is assigned to you.</Banner>
        {customer ? (
          <div className="flex items-center justify-between rounded-xl bg-ink-50 p-3 text-sm"><span><b>{customer.fullName ?? customer.full_name}</b> · {customer.customerNumber ?? customer.customer_number}</span><Button size="sm" variant="ghost" onClick={() => setCustomer(null)}>Change</Button></div>
        ) : (
          <Field label="Who is complaining?" hint="Search by name, phone, ID number or customer number">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Start typing" />
            {term.length >= 2 && (found.data?.customers ?? []).length > 0 && <ul className="mt-2 divide-y divide-ink-100 rounded-xl border border-ink-100">{(found.data?.customers ?? []).slice(0, 6).map((c: any) => <li key={c.id}><button type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-ink-50" onClick={() => setCustomer(c)}><b>{c.fullName ?? c.full_name}</b> <span className="text-ink-400">· {c.customerNumber ?? c.customer_number}</span></button></li>)}</ul>}
          </Field>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="How did it reach us?"><Select value={channel} onChange={(e) => setChannel(e.target.value)}>{Object.entries(CHANNEL_WORDS).filter(([k]) => k !== 'APP').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="What is it about?"><Select value={category} onChange={(e) => setCategory(e.target.value)}>{Object.entries(TOPICS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        </div>
        <Field label="A short title"><Input value={subject} maxLength={120} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label="What the customer said" hint="In their words as far as you can, and what they want done."><Textarea rows={4} value={details} onChange={(e) => setDetails(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
