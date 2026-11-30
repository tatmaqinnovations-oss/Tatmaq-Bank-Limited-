import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Paperclip, TriangleAlert } from 'lucide-react';
import { get, newIdempotencyKey, post, upload } from '../../lib/api';
import { fmtDate, fmtMoney, humanize, pct, toMinor } from '../../lib/format';
import { Banner, Button, Card, Field, Input, KV, MoneyInput, PageHeader, Select, Stepper, cx, useDebounced } from '../../components/ui';
import { Async, AccountSelect, BackLink, errMsg, useAction } from '../../components/shared';
import { useAuth } from '../../state/auth';

export function ChecksList({ checks }: { checks: Array<{ code: string; label: string; pass: boolean; severity: string; detail: string }> }) {
  return (
    <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100">
      {checks.map((c) => {
        const Icon = c.pass ? CircleCheck : c.severity === 'BLOCK' ? CircleAlert : TriangleAlert;
        return (
          <li key={c.code} className="flex items-start gap-3 px-4 py-3 text-sm">
            <Icon className={cx('mt-0.5 h-4 w-4 shrink-0', c.pass ? 'text-emerald-500' : c.severity === 'BLOCK' ? 'text-red-500' : 'text-amber-500')} />
            <div><p className="font-semibold">{c.label}</p><p className="text-xs text-ink-400">{c.detail}</p></div>
          </li>
        );
      })}
    </ul>
  );
}

export function QuoteCard({ quote, currency }: { quote: any; currency: 'USD' | 'ZWG' }) {
  return (
    <div className="rounded-2xl bg-gradient-to-br from-brand-700 to-brand-900 p-5 text-white">
      <p className="text-xs font-semibold text-brand-100">You pay each month</p>
      <p className="font-display text-4xl font-bold tabular-nums tracking-tight">{fmtMoney(quote.instalment, currency)}</p>
      <p className="mt-0.5 text-xs text-brand-100">for {quote.termMonths} months, first payment {fmtDate(quote.firstDueDate)}</p>
      <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/15 pt-4 text-sm">
        <div><p className="text-xs text-brand-100">Interest</p><b className="tabular-nums">{fmtMoney(quote.totalInterest, currency)}</b></div>
        <div><p className="text-xs text-brand-100">Admin fee</p><b className="tabular-nums">{fmtMoney(quote.adminFee, currency)}</b></div>
        {quote.totalCost !== undefined ? <div><p className="text-xs text-brand-100">Cost of credit</p><b className="tabular-nums">{fmtMoney(quote.totalCost, currency)}</b><p className="text-[11px] text-brand-100/80">interest and fee together</p></div> : null}
        <div><p className="text-xs text-brand-100">Total you repay</p><b className="tabular-nums">{fmtMoney(quote.totalRepayable, currency)}</b></div>
        {quote.allInMonthlyBps ? <div><p className="text-xs text-brand-100">Full cost each month</p><b className="tabular-nums" data-testid="all-in-monthly">{pct(quote.allInMonthlyBps)}</b><p className="text-[11px] text-brand-100/80">interest and fee together</p></div> : null}
        <div><p className="text-xs text-brand-100">Yearly cost (APR)</p><b className="tabular-nums">{pct(quote.aprBps)}</b></div>
      </div>
    </div>
  );
}

const EMPLOYMENT = ['PERMANENT', 'CONTRACT', 'SELF_EMPLOYED', 'CIVIL_SERVANT'];

export function LoanApplyPage() {
  const { config } = useAuth();
  const nav = useNavigate();
  const products = useQuery({ queryKey: ['loan-products'], queryFn: () => get<{ products: any[] }>('/me/loans/products') });
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  const profile = useQuery({ queryKey: ['profile'], queryFn: () => get<any>('/me/profile') });
  const [step, setStep] = useState(0);
  const [productId, setProductId] = useState<number | null>(null);
  const [accountId, setAccountId] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [term, setTerm] = useState(6);
  const [day, setDay] = useState(25);
  const [purpose, setPurpose] = useState('');
  const [work, setWork] = useState({ employer: '', employmentType: 'PERMANENT', monthsEmployed: '', income: '', obligations: '' });
  const [guarantor, setGuarantor] = useState({ name: '', phone: '', relationship: '' });
  const [docs, setDocs] = useState<Array<{ id: number; name: string }>>([]);
  const [quote, setQuote] = useState<any | null>(null);
  const [review, setReview] = useState<any | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const kind = useRef('PAYSLIP');
  const key = useRef(newIdempotencyKey());

  const list = products.data?.products ?? [];
  useEffect(() => { if (productId === null && list.length) setProductId(list[0].id); }, [list, productId]);
  const product = list.find((p) => p.id === productId);
  const targets = (accounts.data?.accounts ?? []).filter((a) => a.currency === product?.currency && a.status === 'ACTIVE' && ['CURRENT', 'BUSINESS'].includes(a.category));
  useEffect(() => { if (targets.length && !targets.some((a) => a.id === accountId)) setAccountId(targets[0].id); }, [targets, accountId]);
  useEffect(() => {
    const e = profile.data?.profile?.employment;
    if (e) setWork((w) => (w.employer || w.monthsEmployed ? w : { ...w, employer: e.employer ?? '', employmentType: e.employmentType ?? 'PERMANENT', monthsEmployed: e.monthsEmployed !== undefined ? String(e.monthsEmployed) : '' }));
  }, [profile.data]);

  const minor = toMinor(amount);
  const income = toMinor(work.income);
  const obligations = work.obligations ? toMinor(work.obligations) : 0;
  const base = { productId, accountId, amount: minor, termMonths: term, repaymentDay: day };

  // The server owns all loan maths. A throwaway call with nominal income gives the indicative quote; income only affects the eligibility checks.
  const debounced = useDebounced(JSON.stringify(base), 400);
  useEffect(() => {
    const b = JSON.parse(debounced);
    if (!b.productId || !b.accountId || !b.amount) { setQuote(null); return; }
    let live = true;
    post('/me/loans/preview', { ...b, purpose: 'indicative quote', netMonthlyIncome: 100, existingObligations: 0 })
      .then((r) => { if (live) { setQuote(r.quote); setError(''); } })
      .catch((e) => { if (live) { setQuote(null); setError(errMsg(e)); } });
    return () => { live = false; };
  }, [debounced]);

  const fullBody = {
    ...base, purpose: purpose.trim(), employer: work.employer || undefined, employmentType: work.employmentType, monthsEmployed: work.monthsEmployed ? Number(work.monthsEmployed) : 0,
    netMonthlyIncome: income, existingObligations: obligations ?? 0,
    guarantor: guarantor.name ? guarantor : null, documentIds: docs.map((d) => d.id),
  };

  const goReview = async () => {
    setBusy(true);
    setError('');
    try { setReview(await post('/me/loans/preview', fullBody)); setStep(3); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  const submit = useAction(() => post<{ id: number }>('/me/loans/apply', fullBody, key.current), { success: 'Application submitted', onSuccess: (r) => nav(`/app/loans/applications/${r.id}`) });

  const attach = async (f: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('kind', kind.current);
      form.append('file', f);
      const r = await upload<{ id: number }>('/me/documents', form);
      setDocs((d) => [...d, { id: r.id, name: f.name }]);
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };

  const step0ok = !!minor && !!quote && purpose.trim().length >= 3 && !!accountId;
  const step1ok = !!income && work.monthsEmployed !== '' && obligations !== null;

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader back={<BackLink to="/app/loans">Loans</BackLink>} title="Apply for a loan" subtitle="Tell us what you need. You see the full cost before you apply, and nothing is charged until you sign." />
      <Card className="p-5 sm:p-7">
        <Stepper steps={['The loan', 'Your income', 'Documents', 'Review']} current={step} />
        <Async q={products}>
          {() => (
            <>
              {step === 0 && (
                <div className="space-y-4">
                  <Field label="Loan type">
                    <div className="grid gap-2">
                      {list.map((p) => (
                        <button key={p.id} type="button" onClick={() => setProductId(p.id)} className={cx('rounded-xl border p-3.5 text-left transition', productId === p.id ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600' : 'border-ink-200 hover:border-ink-300')}>
                          <p className="flex items-center justify-between text-sm font-bold">{p.name}<span className="text-brand-700">{pct(p.monthlyRateBps)} a month</span></p>
                          <p className="text-xs text-ink-400">{p.description} {p.currency} {fmtMoney(p.minAmount, p.currency, { hideCurrency: true })} to {fmtMoney(p.maxFirstAmount, p.currency, { hideCurrency: true })} for a first loan, {p.minTermMonths} to {p.maxTermMonths} months.</p>
                        </button>
                      ))}
                    </div>
                  </Field>
                  <Field label="Amount you need"><MoneyInput value={amount} onChange={setAmount} currency={product?.currency ?? 'USD'} invalid={!!amount && minor === null} /></Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Repay over"><Select value={term} onChange={(e) => setTerm(Number(e.target.value))}>{Array.from({ length: (product?.maxTermMonths ?? 12) - (product?.minTermMonths ?? 1) + 1 }, (_, i) => i + (product?.minTermMonths ?? 1)).map((m) => <option key={m} value={m}>{m} month{m > 1 ? 's' : ''}</option>)}</Select></Field>
                    <Field label="Pay on the"><Select value={day} onChange={(e) => setDay(Number(e.target.value))}>{Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}{[11, 12, 13].includes(d) ? 'th' : ['th', 'st', 'nd', 'rd'][d % 10 > 3 ? 0 : d % 10]} of each month</option>)}</Select></Field>
                  </div>
                  <Field label="Receive the money in"><AccountSelect accounts={targets} value={accountId} onChange={setAccountId} /></Field>
                  <Field label="What is the loan for?"><Input maxLength={200} value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="School fees, stock for my shop, medical bills..." /></Field>
                  {quote && product && <QuoteCard quote={quote} currency={product.currency} />}
                  {error && !quote && !!amount && <Banner tone="warn">{error}</Banner>}
                  <div className="flex justify-end"><Button onClick={() => setStep(1)} disabled={!step0ok}>Continue</Button></div>
                </div>
              )}

              {step === 1 && product && (
                <div className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Employer"><Input value={work.employer} onChange={(e) => setWork({ ...work, employer: e.target.value })} /></Field>
                    <Field label="Type of work"><Select value={work.employmentType} onChange={(e) => setWork({ ...work, employmentType: e.target.value })}>{EMPLOYMENT.map((t) => <option key={t} value={t}>{humanize(t)}</option>)}</Select></Field>
                  </div>
                  <Field label="Months in this job" hint="We usually need at least 6 months"><Input inputMode="numeric" value={work.monthsEmployed} onChange={(e) => setWork({ ...work, monthsEmployed: e.target.value.replace(/\D/g, '') })} /></Field>
                  <Field label="Take-home pay each month (after deductions)"><MoneyInput value={work.income} onChange={(v) => setWork({ ...work, income: v })} currency={product.currency} /></Field>
                  <Field label="Other loan or debt payments each month" optional hint="Rent is not needed. Include other loans and hire purchase."><MoneyInput value={work.obligations} onChange={(v) => setWork({ ...work, obligations: v })} currency={product.currency} /></Field>
                  <details className="rounded-xl border border-ink-100 p-3 text-sm"><summary className="cursor-pointer font-semibold">Add a guarantor (optional)</summary>
                    <div className="mt-3 grid gap-3 sm:grid-cols-3">
                      <Field label="Name"><Input value={guarantor.name} onChange={(e) => setGuarantor({ ...guarantor, name: e.target.value })} /></Field>
                      <Field label="Phone"><Input value={guarantor.phone} onChange={(e) => setGuarantor({ ...guarantor, phone: e.target.value })} /></Field>
                      <Field label="Relationship"><Input value={guarantor.relationship} onChange={(e) => setGuarantor({ ...guarantor, relationship: e.target.value })} /></Field>
                    </div>
                  </details>
                  <div className="flex justify-between"><Button variant="ghost" onClick={() => setStep(0)}>Back</Button><Button onClick={() => setStep(2)} disabled={!step1ok}>Continue</Button></div>
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4">
                  <p className="text-sm text-ink-500">A recent payslip or a letter from your employer helps us approve you faster. Photos or PDFs up to 4 MB.</p>
                  <input ref={file} type="file" accept="image/jpeg,image/png,application/pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f); e.target.value = ''; }} />
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" icon={<Paperclip className="h-4 w-4" />} loading={busy} onClick={() => { kind.current = 'PAYSLIP'; file.current?.click(); }}>Add payslip or employer letter</Button>
                    <Button variant="outline" icon={<Paperclip className="h-4 w-4" />} loading={busy} onClick={() => { kind.current = 'LOAN_SUPPORT'; file.current?.click(); }}>Add another document</Button>
                  </div>
                  {docs.length > 0 && <ul className="space-y-1.5">{docs.map((d) => <li key={d.id} className="flex items-center gap-2 rounded-lg bg-ink-50 px-3 py-2 text-sm"><CircleCheck className="h-4 w-4 text-emerald-500" />{d.name}</li>)}</ul>}
                  {error && <Banner tone="error">{error}</Banner>}
                  <div className="flex justify-between"><Button variant="ghost" onClick={() => setStep(1)}>Back</Button><Button onClick={goReview} loading={busy}>{docs.length ? 'Review application' : 'Skip and review'}</Button></div>
                </div>
              )}

              {step === 3 && review && product && (
                <div className="space-y-4">
                  <QuoteCard quote={review.quote} currency={product.currency} />
                  <KV rows={[['Loan', product.name], ['Amount', fmtMoney(review.quote.principal, product.currency)], ['Purpose', purpose], ['Paid into', targets.find((a) => a.id === accountId)?.accountNumber ?? ''], ['Maturity', fmtDate(review.quote.maturityDate)], ['Maximum for you now', fmtMoney(review.maxAmount, product.currency)]]} />
                  <div>
                    <p className="mb-2 text-sm font-bold">How we check your application</p>
                    <ChecksList checks={review.checks} />
                  </div>
                  {!review.eligible && <Banner tone="warn" title="This application would not pass our checks yet">You can still submit it for a person to review, but a failed check marked red usually means it will be declined. Changing the amount, term or documents may help.</Banner>}
                  <p className="text-xs text-ink-400">Submitting is not a commitment. If we approve, you read and sign an agreement before any money moves.{config?.simulation ? ' Simulated loans carry no real obligation.' : ''}</p>
                  {error && <Banner tone="error">{error}</Banner>}
                  <div className="flex justify-between"><Button variant="ghost" onClick={() => setStep(2)}>Back</Button><Button size="lg" loading={submit.busy} onClick={() => submit.run()}>Submit application</Button></div>
                </div>
              )}
            </>
          )}
        </Async>
      </Card>
      <p className="mt-4 text-center text-xs text-ink-400">Questions about cost? <Link to="/tariff" className="font-semibold text-brand-700">See every rate and charge</Link></p>
    </div>
  );
}
