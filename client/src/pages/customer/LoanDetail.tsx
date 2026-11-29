import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, FileSignature } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDate, fmtDateTime, fmtMoney, humanize, pct, toMinor } from '../../lib/format';
import { Amount, Badge, Banner, Button, Card, CardHeader, DataTable, Field, Input, KV, Modal, MoneyInput, PageHeader, PinInput, SimTag, Stat, StatusBadge, cx, toast } from '../../components/ui';
import { Async, BackLink, FileButton, StepUpModal, errMsg, useAction } from '../../components/shared';
import { ChecksList, QuoteCard } from './LoanApply';

// ------------------------------------------------------------------------------------------------ one loan

export function LoanDetailPage() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['loan', id], queryFn: () => get<{ loan: any; settlement: any | null }>(`/me/loans/${id}`) });
  const [paying, setPaying] = useState(false);
  const [settling, setSettling] = useState(false);
  const [amount, setAmount] = useState('');

  return (
    <Async q={q}>
      {({ loan: l, settlement }) => {
        const next = l.schedule.find((s: any) => s.status !== 'PAID' && s.status !== 'CANCELLED');
        const repaid = Math.min(100, Math.round((1 - l.principalOutstanding / l.principal) * 100));
        const minor = toMinor(amount);
        const openPay = () => { setAmount(next ? (next.outstanding / 100).toFixed(2) : ''); setPaying(true); };
        return (
          <>
            <PageHeader back={<BackLink to="/app/loans">Loans</BackLink>} title={l.productName} subtitle={<>{l.reference} {l.simulated && <SimTag />}</>}
              actions={<><FileButton path={`/me/loans/${l.id}/statement`} label="Loan statement" size="md" download />{l.status === 'ACTIVE' ? <><Button variant="outline" onClick={() => setSettling(true)}>Settle in full</Button><Button onClick={openPay}>Make a payment</Button></> : <StatusBadge status={l.status} />}</>} />
            {l.daysPastDue > 0 && <div className="mb-4"><Banner tone="error" title={`${l.daysPastDue} days overdue`}>Pay what is due as soon as you can. Overdue loans stop you borrowing again. If money is tight, tell us early so we can help.</Banner></div>}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
              <Stat label="Still to repay" value={fmtMoney(l.principalOutstanding, l.currency)} hint={`${repaid}% of ${fmtMoney(l.principal, l.currency)} repaid`} />
              <Stat label="Next payment" value={next ? fmtMoney(next.outstanding, l.currency) : 'None due'} hint={next ? `due ${fmtDate(next.dueDate)}` : undefined} tone="gold" />
              <Stat label="Monthly instalment" value={fmtMoney(l.instalment, l.currency)} hint={`every ${l.repaymentDay}th`} tone="blue" />
              <Stat label="Yearly cost (APR)" value={pct(l.aprBps)} hint={`${pct(l.monthlyRateBps)} a month`} tone="slate" />
            </div>
            <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-ink-100"><div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${repaid}%` }} /></div>

            <div className="mt-5 grid gap-5 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader title="Repayment schedule" />
                <DataTable rowKey={(r: any) => r.no} dense rows={l.schedule} columns={[
                  { key: 'no', header: '#', render: (r: any) => r.no },
                  { key: 'due', header: 'Due', render: (r: any) => fmtDate(r.dueDate) },
                  { key: 'p', header: 'Principal', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.principalDue, l.currency) },
                  { key: 'i', header: 'Interest', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.interestDue, l.currency) },
                  { key: 't', header: 'Instalment', align: 'right', render: (r: any) => <b>{fmtMoney(r.principalDue + r.interestDue, l.currency)}</b> },
                  { key: 's', header: 'Status', render: (r: any) => <StatusBadge status={r.status} /> },
                ]} />
              </Card>
              <div className="space-y-5">
                <Card><CardHeader title="Loan terms" /><div className="px-5 pb-3"><KV rows={[['Borrowed', fmtMoney(l.principal, l.currency)], ['Term', `${l.termMonths} months`], ['Interest in total', fmtMoney(l.totalInterest, l.currency)], ['Admin fee', fmtMoney(l.adminFee, l.currency)], ['Paid out', fmtDate(l.disbursedOn)], ['Final payment', fmtDate(l.maturityDate)], ['Paid into', l.accountNumber]]} /></div></Card>
                <Card><CardHeader title="Payments made" />
                  {l.repayments.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-400">No payments yet.</p> : (
                    <ul className="divide-y divide-ink-100">{l.repayments.map((r: any) => (
                      <li key={r.id} className="flex items-center justify-between gap-2 px-5 py-3">
                        <div><Amount minor={r.amount} currency={l.currency} className="text-sm font-bold" /><p className="text-xs text-ink-400">{fmtDateTime(r.paidAt)} · {humanize(r.type)}</p></div>
                        <FileButton path={`/me/loans/repayments/${r.id}/receipt`} label="Receipt" variant="ghost" />
                      </li>))}
                    </ul>
                  )}
                </Card>
              </div>
            </div>

            <PayModal open={paying} onClose={() => setPaying(false)} loan={l} amount={amount} setAmount={setAmount} minor={minor} />
            <SettleModal open={settling} onClose={() => setSettling(false)} loan={l} settlement={settlement} />
          </>
        );
      }}
    </Async>
  );
}

function PayModal({ open, onClose, loan, amount, setAmount, minor }: { open: boolean; onClose: () => void; loan: any; amount: string; setAmount: (v: string) => void; minor: number | null }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <Modal open={open && !confirm} onClose={onClose} title="Make a loan payment" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!minor} onClick={() => setConfirm(true)}>Continue</Button></>}>
        <div className="space-y-4">
          <Field label="How much would you like to pay?" hint={`Paid from your account ${loan.accountNumber}. Money goes first to what is overdue, then to the next instalments.`}><MoneyInput value={amount} onChange={setAmount} currency={loan.currency} autoFocus /></Field>
        </div>
      </Modal>
      <StepUpModal open={open && confirm} onClose={() => setConfirm(false)} title="Confirm payment" confirmLabel="Pay now"
        summary={<p className="rounded-xl bg-ink-50 p-4 text-center text-sm">Pay <b>{fmtMoney(minor ?? 0, loan.currency)}</b> towards {loan.reference}</p>}
        run={(auth, key) => post(`/me/loans/${loan.id}/repay`, { amount: minor, pin: auth.pin }, key)}
        onDone={() => { setConfirm(false); onClose(); }} />
    </>
  );
}

function SettleModal({ open, onClose, loan, settlement }: { open: boolean; onClose: () => void; loan: any; settlement: any | null }) {
  const [confirm, setConfirm] = useState(false);
  if (!settlement) return null;
  return (
    <>
      <Modal open={open && !confirm} onClose={onClose} title="Settle this loan in full" footer={<><Button variant="ghost" onClick={onClose}>Not now</Button><Button onClick={() => setConfirm(true)}>Continue</Button></>}>
        <div className="space-y-4">
          <Banner tone="success">Paying off early means you only pay interest up to today. You save the interest that would have built up on later instalments.</Banner>
          <KV rows={[['Principal still owed', fmtMoney(settlement.principal, loan.currency)], ['Interest due to date', fmtMoney(settlement.interestDue + settlement.interestAccrued, loan.currency)], ['Total to pay today', <b key="t">{fmtMoney(settlement.total, loan.currency)}</b>], ['As at', fmtDate(settlement.asOf)]]} />
          <p className="text-xs text-ink-400">The exact figure is confirmed again when you pay, so a payment made on a later day may be slightly higher.</p>
        </div>
      </Modal>
      <StepUpModal open={open && confirm} onClose={() => setConfirm(false)} title="Confirm settlement" confirmLabel="Settle loan"
        summary={<p className="rounded-xl bg-ink-50 p-4 text-center text-sm">Pay <b>{fmtMoney(settlement.total, loan.currency)}</b> to close {loan.reference}</p>}
        run={(auth, key) => post(`/me/loans/${loan.id}/settle`, { pin: auth.pin }, key)}
        onDone={() => { setConfirm(false); onClose(); }} />
    </>
  );
}

// ------------------------------------------------------------------------------------------------ one application

const FLOW = [
  { key: 'SUBMITTED', label: 'Submitted' }, { key: 'UNDER_REVIEW', label: 'Being reviewed' }, { key: 'APPROVED', label: 'Approved' },
  { key: 'AGREEMENT_ISSUED', label: 'Agreement ready' }, { key: 'ACCEPTED', label: 'Signed' }, { key: 'DISBURSED', label: 'Paid out' },
];

export function ApplicationDetailPage() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['loan-app', id], queryFn: () => get<{ application: any }>(`/me/loans/applications/${id}`) });
  const [signing, setSigning] = useState(false);
  const cancel = useAction(() => post(`/me/loans/applications/${id}/cancel`), { success: 'Application cancelled' });

  return (
    <Async q={q}>
      {({ application: a }) => {
        const at = FLOW.findIndex((f) => f.key === a.status);
        const ended = ['REJECTED', 'CANCELLED', 'EXPIRED'].includes(a.status);
        return (
          <>
            <PageHeader back={<BackLink to="/app/loans">Loans</BackLink>} title={`Application ${a.reference}`} subtitle={`${a.productName} · ${fmtMoney(a.approvedAmount ?? a.amount, a.currency)} over ${a.termMonths} months`} actions={<StatusBadge status={a.status} />} />
            {a.status === 'AGREEMENT_ISSUED' && (
              <div className="mb-5"><Banner tone="success" title="Your agreement is ready" action={<Button size="sm" onClick={() => setSigning(true)} icon={<FileSignature className="h-4 w-4" />}>Sign now</Button>}>Read the agreement, then sign with your name and PIN. It is valid until {fmtDate(a.quote.validUntil)}. Money is paid out after you sign.</Banner></div>
            )}
            {a.status === 'REJECTED' && <div className="mb-5"><Banner tone="error" title="This application was declined">{a.decisionNotes || 'It did not meet our lending policy.'} You can apply again when your situation changes.</Banner></div>}
            {a.status === 'DISBURSED' && a.loanReference && <div className="mb-5"><Banner tone="success" title="Your loan has been paid out">Reference {a.loanReference}. Find it under Loans.</Banner></div>}

            {!ended && (
              <Card className="mb-5 p-5">
                <ol className="grid grid-cols-3 gap-y-4 sm:grid-cols-6">
                  {FLOW.map((f, i) => (
                    <li key={f.key} className="flex flex-col items-center gap-1.5 text-center">
                      <span className={cx('flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold', i < at ? 'bg-brand-700 text-white' : i === at ? 'bg-gold-400 text-ink ring-4 ring-gold-100' : 'bg-ink-100 text-ink-400')}>{i < at ? <Check className="h-4 w-4" /> : i + 1}</span>
                      <span className={cx('text-[11px] font-semibold', i <= at ? 'text-ink' : 'text-ink-400')}>{f.label}</span>
                    </li>
                  ))}
                </ol>
              </Card>
            )}

            <div className="grid gap-5 lg:grid-cols-5">
              <div className="space-y-5 lg:col-span-2">
                {a.quote && <QuoteCard quote={a.quote} currency={a.currency} />}
                <Card><CardHeader title="Your application" /><div className="px-5 pb-3"><KV rows={[['Requested', fmtMoney(a.amount, a.currency)], ...(a.approvedAmount && a.approvedAmount !== a.amount ? ([['Approved', fmtMoney(a.approvedAmount, a.currency)]] as Array<[string, string]>) : []), ['Purpose', a.purpose], ['Paid into', a.accountNumber], ['Payment day', `${a.repaymentDay}th`], ['Submitted', fmtDateTime(a.submittedAt)]]} /></div></Card>
                {['SUBMITTED', 'UNDER_REVIEW'].includes(a.status) && <Button variant="outline" full loading={cancel.busy} onClick={() => cancel.run()}>Cancel application</Button>}
                {a.agreementDocumentId && <FileButton path={`/me/loans/applications/${a.id}/agreement`} label={a.status === 'AGREEMENT_ISSUED' ? 'Read the agreement (PDF)' : 'Agreement (PDF)'} size="md" />}
              </div>
              <div className="space-y-5 lg:col-span-3">
                {a.quote && (
                  <Card><CardHeader title="Repayment plan" />
                    <DataTable rowKey={(r: any) => r.no} dense rows={a.quote.schedule} columns={[
                      { key: 'no', header: '#', render: (r: any) => r.no }, { key: 'd', header: 'Due', render: (r: any) => fmtDate(r.dueDate) },
                      { key: 'p', header: 'Principal', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.principal, a.currency) },
                      { key: 'i', header: 'Interest', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.interest, a.currency) },
                      { key: 't', header: 'Pay', align: 'right', render: (r: any) => <b>{fmtMoney(r.instalment, a.currency)}</b> },
                      { key: 'b', header: 'Balance after', align: 'right', render: (r: any) => fmtMoney(r.balanceAfter, a.currency) },
                    ]} />
                  </Card>
                )}
                {a.assessment?.checks && <Card><CardHeader title="How we assessed it" subtitle={<>Debt payments would be <Badge tone="blue">{pct(a.assessment.dtiBps, 1)}</Badge> of your take-home pay</>} /><div className="p-5"><ChecksList checks={a.assessment.checks} /></div></Card>}
              </div>
            </div>
            <SignModal open={signing} onClose={() => setSigning(false)} app={a} />
          </>
        );
      }}
    </Async>
  );
}

function SignModal({ open, onClose, app }: { open: boolean; onClose: () => void; app: any }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await post(`/me/loans/applications/${app.id}/accept`, { typedName: name, pin });
      toast.success('Agreement signed. We will now pay out your loan.');
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      setError(errMsg(e));
      setPin('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Sign your loan agreement" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={go} loading={busy} disabled={name.trim().length < 3 || pin.length < 4}>Sign agreement</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">By signing you agree to repay <b>{fmtMoney(app.quote.totalRepayable, app.currency)}</b> in {app.termMonths} monthly payments of <b>{fmtMoney(app.quote.instalment, app.currency)}</b>, as set out in the agreement you have read.</Banner>
        <Field label="Type your full name" hint="Exactly as it appears on your account"><Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></Field>
        <PinInput value={pin} onChange={setPin} label="Confirm with your PIN" />
        {error && <Banner tone="error">{error}</Banner>}
      </div>
    </Modal>
  );
}
