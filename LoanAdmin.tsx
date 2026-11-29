import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Banknote, FileSignature, FileSearch, Gavel, Skull } from 'lucide-react';
import { get, post } from '../../lib/api';
import { docLabel, fmtDate, fmtDateTime, fmtMoney, humanize, pct, toMinor } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, DataTable, Field, KV, Modal, MoneyInput, PageHeader, Select, SimTag, Stat, StatusBadge, Textarea } from '../../components/ui';
import { Async, BackLink, FileButton, useAction } from '../../components/shared';
import { ChecksList, QuoteCard } from '../customer/LoanApply';
import { ReasonModal } from './parts';

// ------------------------------------------------------------------------------------------------ application workflow

export function LoanApplicationAdminPage() {
  const { id } = useParams();
  const { can, me } = useAuth();
  const myId = me?.user?.id;
  const q = useQuery({ queryKey: ['admin-loan-app', id], queryFn: () => get<{ application: any; documents: any[] }>(`/admin/loans/applications/${id}`) });
  const [dialog, setDialog] = useState<null | 'review' | 'decide'>(null);
  const agreement = useAction(() => post(`/admin/loans/applications/${id}/agreement`), { success: 'Agreement issued. The customer can now read and sign it.' });
  const disburse = useAction(() => post(`/admin/loans/applications/${id}/disburse`), { success: 'Loan paid out' });

  return (
    <Async q={q}>
      {({ application: a, documents }) => {
        const failed = (a.assessment?.checks ?? []).filter((c: any) => !c.pass && c.severity === 'BLOCK');
        const reviewedByMe = a.reviewerId === myId;
        const approvedByMe = a.decidedBy === myId;
        return (
          <>
            <PageHeader back={<BackLink to="/admin/loans">Loans</BackLink>} title={<span className="flex items-center gap-3">{a.reference}<StatusBadge status={a.status} />{a.simulated && <SimTag />}</span>}
              subtitle={<><Link to={`/admin/customers/${a.customerId}`} className="font-semibold text-brand-700 hover:underline">{a.customerName}</Link> · {a.productName}</>}
              actions={<>
                {a.status === 'SUBMITTED' && can('loans.review') && <Button icon={<FileSearch className="h-4 w-4" />} onClick={() => setDialog('review')}>Record review</Button>}
                {a.status === 'UNDER_REVIEW' && can('loans.approve') && <Button icon={<Gavel className="h-4 w-4" />} disabled={reviewedByMe} title={reviewedByMe ? 'You recorded the review, so someone else must decide' : undefined} onClick={() => setDialog('decide')}>Decide</Button>}
                {a.status === 'APPROVED' && (can('loans.approve') || can('loans.disburse')) && <Button icon={<FileSignature className="h-4 w-4" />} loading={agreement.busy} onClick={() => agreement.run()}>Issue agreement</Button>}
                {a.status === 'ACCEPTED' && can('loans.disburse') && <Button icon={<Banknote className="h-4 w-4" />} loading={disburse.busy} disabled={approvedByMe} title={approvedByMe ? 'You approved this loan, so someone else must pay it out' : undefined} onClick={() => disburse.run()}>Pay out the loan</Button>}
              </>} />

            {a.status === 'SUBMITTED' && failed.length > 0 && <div className="mb-4"><Banner tone="warn" title={`${failed.length} policy check${failed.length > 1 ? 's' : ''} failed`}>{failed.map((c: any) => c.label).join(' · ')}. Review whether an exception is justified before recording your review.</Banner></div>}
            {a.status === 'UNDER_REVIEW' && reviewedByMe && <div className="mb-4"><Banner tone="info" title="Separation of duties">You recorded the review of this application, so a different person must decide it.</Banner></div>}
            {a.status === 'ACCEPTED' && approvedByMe && <div className="mb-4"><Banner tone="info" title="Separation of duties">You approved this loan, so a different person must pay it out.</Banner></div>}
            {a.status === 'AGREEMENT_ISSUED' && <div className="mb-4"><Banner tone="info">Waiting for the customer to read and sign the agreement. It is valid until {fmtDate(a.quote?.validUntil)}.</Banner></div>}
            {a.status === 'ACCEPTED' && <div className="mb-4"><Banner tone="success" title="Signed by the customer">The loan can be paid out. Payout is checked against the company's own lending capacity and tops up the safeguarded account from own cash.</Banner></div>}
            {a.status === 'REJECTED' && <div className="mb-4"><Banner tone="error" title="Declined">{a.decisionNotes}</Banner></div>}

            <div className="grid gap-5 lg:grid-cols-3">
              <div className="space-y-5">
                {a.quote && <QuoteCard quote={a.quote} currency={a.currency} />}
                <Card>
                  <CardHeader title="Application" />
                  <div className="px-5 pb-3"><KV rows={[
                    ['Requested', fmtMoney(a.amount, a.currency)], ...(a.approvedAmount ? ([['Approved', fmtMoney(a.approvedAmount, a.currency)]] as Array<[string, string]>) : []),
                    ['Purpose', a.purpose], ['Paid into', a.accountNumber], ['Employer', a.employer ?? '-'], ['Months employed', a.monthsEmployed ?? '-'], ['Take-home pay', fmtMoney(a.netMonthlyIncome, a.currency)], ['Other debts a month', fmtMoney(a.existingObligations, a.currency)],
                    ['Debt-to-income with this loan', <Badge key="d" tone={a.assessment?.dtiBps > 4000 ? 'red' : 'green'}>{pct(a.assessment?.dtiBps, 1)}</Badge>], ['Maximum for this customer', fmtMoney(a.assessment?.maxAmount, a.currency)],
                    ...(a.guarantor ? ([['Guarantor', `${a.guarantor.name} (${a.guarantor.relationship}) ${a.guarantor.phone}`]] as Array<[string, string]>) : []),
                  ]} /></div>
                </Card>
                <Card>
                  <CardHeader title="Supporting documents" />
                  {documents.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-400">None attached to this application.</p> : <ul className="divide-y divide-ink-100">{documents.map((d) => <li key={d.id} className="flex items-center justify-between gap-2 px-5 py-3"><div><p className="text-sm font-bold">{docLabel(d.kind)}</p><p className="max-w-[170px] truncate text-xs text-ink-400">{d.filename}</p></div><FileButton path={`/admin/documents/${d.id}/download`} label="Open" variant="ghost" /></li>)}</ul>}
                  {a.agreementDocumentId && <div className="border-t border-ink-100 px-5 py-3"><FileButton path={`/admin/loans/applications/${a.id}/agreement`} label="Agreement (PDF)" /></div>}
                </Card>
              </div>
              <div className="space-y-5 lg:col-span-2">
                <Card><CardHeader title="Policy checks" subtitle="Run by the system when the customer applied" /><div className="p-5"><ChecksList checks={a.assessment?.checks ?? []} /></div></Card>
                {(a.reviewNotes || a.decisionNotes) && (
                  <Card><CardHeader title="Decision trail" /><div className="px-5 pb-3"><KV rows={[...(a.reviewNotes ? ([['Review notes', a.reviewNotes]] as Array<[string, string]>) : []), ...(a.decisionNotes ? ([['Decision notes', a.decisionNotes], ['Decided', fmtDateTime(a.decidedAt)]] as Array<[string, string]>) : [])]} /></div><p className="px-5 pb-4 text-xs text-ink-400">The person who reviews cannot be the person who approves.</p></Card>
                )}
                {a.quote && (
                  <Card><CardHeader title="Repayment plan" />
                    <DataTable rowKey={(r: any) => r.no} dense rows={a.quote.schedule} columns={[
                      { key: 'n', header: '#', render: (r: any) => r.no }, { key: 'd', header: 'Due', render: (r: any) => fmtDate(r.dueDate) },
                      { key: 'p', header: 'Principal', align: 'right', render: (r: any) => fmtMoney(r.principal, a.currency) }, { key: 'i', header: 'Interest', align: 'right', render: (r: any) => fmtMoney(r.interest, a.currency) },
                      { key: 't', header: 'Instalment', align: 'right', render: (r: any) => <b>{fmtMoney(r.instalment, a.currency)}</b> }, { key: 'b', header: 'Balance', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.balanceAfter, a.currency) },
                    ]} />
                  </Card>
                )}
              </div>
            </div>
            <ReasonModal open={dialog === 'review'} onClose={() => setDialog(null)} title="Record your credit review" label="What did you check? (income, employer, history)" min={3} confirmLabel="Mark as reviewed" success="Review recorded. A second person can now decide." onConfirm={(notes) => post(`/admin/loans/applications/${a.id}/review`, { notes })} />
            {dialog === 'decide' && <DecideModal a={a} onClose={() => setDialog(null)} />}
          </>
        );
      }}
    </Async>
  );
}

function DecideModal({ a, onClose }: { a: any; onClose: () => void }) {
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT'>('APPROVE');
  const [notes, setNotes] = useState('');
  const [amount, setAmount] = useState('');
  const minor = amount ? toMinor(amount) : undefined;
  const save = useAction(() => post(`/admin/loans/applications/${a.id}/decide`, { decision, notes, approvedAmount: decision === 'APPROVE' ? minor ?? undefined : undefined }), { success: decision === 'APPROVE' ? 'Approved' : 'Application declined', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Decide this application" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant={decision === 'APPROVE' ? 'primary' : 'danger'} loading={save.busy} disabled={notes.trim().length < 3 || (decision === 'APPROVE' && amount !== '' && minor === null)} onClick={() => save.run()}>{decision === 'APPROVE' ? 'Approve' : 'Decline'}</Button></>}>
      <div className="space-y-4">
        <Field label="Decision"><Select value={decision} onChange={(e) => setDecision(e.target.value as 'APPROVE' | 'REJECT')}><option value="APPROVE">Approve</option><option value="REJECT">Decline</option></Select></Field>
        {decision === 'APPROVE' && <Field label="Approved amount" optional hint={`Leave empty to approve the requested ${fmtMoney(a.amount, a.currency)}. You may approve less, never more.`}><MoneyInput value={amount} onChange={setAmount} currency={a.currency} /></Field>}
        <Field label="Reasons"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Why this decision?" /></Field>
        <p className="text-xs text-ink-400">If the loan is above your approval threshold, the system asks for a more senior approver.</p>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ one loan in the book

export function LoanAdminPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin-loan', id], queryFn: () => get<{ loan: any }>(`/admin/loans/${id}`) });
  const [writeOff, setWriteOff] = useState(false);
  return (
    <Async q={q}>
      {({ loan: l }) => (
        <>
          <PageHeader back={<BackLink to="/admin/loans">Loans</BackLink>} title={<span className="flex items-center gap-3">{l.reference}<StatusBadge status={l.status} />{l.simulated && <SimTag />}</span>}
            subtitle={<><Link to={`/admin/customers/${l.customerId}`} className="font-semibold text-brand-700 hover:underline">{l.customerName}</Link> · {l.productName}</>}
            actions={<><FileButton path={`/admin/loans/${l.id}/statement`} label="Loan statement" size="md" download />{l.status === 'ACTIVE' && can('loans.approve') && <Button variant="outline" icon={<Skull className="h-4 w-4" />} onClick={() => setWriteOff(true)}>Request write-off</Button>}</>} />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            <Stat label="Outstanding principal" value={fmtMoney(l.principalOutstanding, l.currency)} hint={`of ${fmtMoney(l.principal, l.currency)}`} />
            <Stat label="Days past due" value={l.daysPastDue} hint={humanize(l.arrearsBucket)} tone={l.daysPastDue ? 'red' : 'teal'} />
            <Stat label="Provision held" value={fmtMoney(l.provisionAmount, l.currency)} hint="Set aside for possible loss" tone="gold" />
            <Stat label="Instalment" value={fmtMoney(l.instalment, l.currency)} hint={`${pct(l.monthlyRateBps)} a month · APR ${pct(l.aprBps)}`} tone="blue" />
          </div>
          <div className="mt-5 grid gap-5 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="Schedule" />
              <DataTable rowKey={(r: any) => r.no} dense rows={l.schedule} columns={[
                { key: 'n', header: '#', render: (r: any) => r.no }, { key: 'd', header: 'Due', render: (r: any) => fmtDate(r.dueDate) },
                { key: 'p', header: 'Principal', align: 'right', render: (r: any) => `${fmtMoney(r.principalPaid, l.currency, { hideCurrency: true })} / ${fmtMoney(r.principalDue, l.currency, { hideCurrency: true })}` },
                { key: 'i', header: 'Interest', align: 'right', render: (r: any) => `${fmtMoney(r.interestPaid, l.currency, { hideCurrency: true })} / ${fmtMoney(r.interestDue, l.currency, { hideCurrency: true })}` },
                { key: 's', header: 'Status', render: (r: any) => <StatusBadge status={r.status} /> },
              ]} />
              <p className="px-5 pb-4 text-xs text-ink-400">Paid / due.</p>
            </Card>
            <div className="space-y-5">
              <Card><CardHeader title="Terms" /><div className="px-5 pb-3"><KV rows={[['Borrowed', fmtMoney(l.principal, l.currency)], ['Term', `${l.termMonths} months`], ['Total interest', fmtMoney(l.totalInterest, l.currency)], ['Admin fee', fmtMoney(l.adminFee, l.currency)], ['Paid out', fmtDate(l.disbursedOn)], ['Paid into', l.accountNumber], ['Final due', fmtDate(l.maturityDate)]]} /></div></Card>
              <Card><CardHeader title="Repayments" />{l.repayments.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-400">None yet.</p> : <ul className="divide-y divide-ink-100">{l.repayments.map((r: any) => <li key={r.id} className="flex items-center justify-between px-5 py-3 text-sm"><div><p className="font-bold">{fmtMoney(r.amount, l.currency)}</p><p className="text-xs text-ink-400">{fmtDateTime(r.paidAt)} · {humanize(r.type)}</p></div><span className="text-xs text-ink-400">{r.reference}</span></li>)}</ul>}</Card>
            </div>
          </div>
          <ReasonModal open={writeOff} onClose={() => setWriteOff(false)} title="Request a write-off" danger label="Why is this loan unrecoverable?" min={5} confirmLabel="Send for approval" success="Write-off sent for approval by a second person" intro={<Banner tone="warn">Writing off removes the loan from the book and charges the loss to the company. It does not cancel what the customer owes, and it needs a second approver.</Banner>} onConfirm={(reason) => post(`/admin/loans/${l.id}/write-off`, { reason })} />
        </>
      )}
    </Async>
  );
}
