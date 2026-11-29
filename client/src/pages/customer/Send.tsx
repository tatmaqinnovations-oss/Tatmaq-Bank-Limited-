import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Search, UserRound } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtMoney, toMinor, type Currency } from '../../lib/format';
import { Avatar, Banner, Button, Card, Field, Input, KV, MoneyInput, PageHeader, Stepper, cx } from '../../components/ui';
import { Async, AccountSelect, FileButton, StepUpModal, errMsg } from '../../components/shared';

interface Recipient { accountName: string; accountNumber: string; currency: Currency }

export function SendPage() {
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  const transfers = useQuery({ queryKey: ['transfers'], queryFn: () => get<{ transfers: any[] }>('/me/transfers') });
  const [step, setStep] = useState(0);
  const [number, setNumber] = useState('');
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [fromId, setFromId] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [narrative, setNarrative] = useState('');
  const [preview, setPreview] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<any | null>(null);

  const mine = accounts.data?.accounts ?? [];
  const sources = mine.filter((a) => a.status === 'ACTIVE' && a.category !== 'FIXED_TERM' && (!recipient || a.currency === recipient.currency));
  useEffect(() => { if (recipient && (fromId === null || !sources.some((a) => a.id === fromId)) && sources.length) setFromId(sources[0].id); }, [recipient, sources, fromId]);
  const from = sources.find((a) => a.id === fromId);
  const minor = toMinor(amount);

  const recents = useMemo(() => {
    const own = new Set(mine.map((a) => a.accountNumber));
    const seen = new Map<string, Recipient>();
    for (const t of transfers.data?.transfers ?? []) {
      if (own.has(t.fromAccountNumber) && !own.has(t.toAccountNumber) && !seen.has(t.toAccountNumber)) seen.set(t.toAccountNumber, { accountName: t.toName, accountNumber: t.toAccountNumber, currency: t.currency });
    }
    return [...seen.values()].slice(0, 6);
  }, [transfers.data, mine]);

  const lookup = async (n: string) => {
    setBusy(true);
    setError('');
    try {
      const r = await post<Recipient>('/me/transfers/lookup', { accountNumber: n });
      if (mine.some((a) => a.accountNumber === n)) throw new Error('That is one of your own accounts. Choose someone else to pay.');
      setRecipient(r);
      setStep(1);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const review = async () => {
    if (!recipient || !from || !minor) return;
    setBusy(true);
    setError('');
    try {
      setPreview(await post('/me/transfers/preview', { fromAccountId: from.id, toAccountNumber: recipient.accountNumber, amount: minor, narrative: narrative || undefined }));
      setStep(2);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const reset = () => { setStep(0); setNumber(''); setRecipient(null); setAmount(''); setNarrative(''); setPreview(null); setDone(null); setError(''); };

  if (done) {
    return (
      <div className="mx-auto max-w-md">
        <Card className="p-8 text-center">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50"><CheckCircle2 className="h-9 w-9 text-emerald-500" /></span>
          <h1 className="mt-4 text-2xl font-extrabold tracking-tight">Money sent</h1>
          <p className="mt-1 font-display text-3xl font-bold tabular-nums">{fmtMoney(done.amount, done.currency)}</p>
          <p className="mt-1 text-sm text-ink-400">to <b className="text-ink">{done.recipientName}</b></p>
          <p className="mt-4 text-xs text-ink-400">Reference {done.reference}</p>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <FileButton path={`/me/transfers/${done.id}/receipt`} label="Download receipt" variant="outline" size="md" />
            <Button onClick={reset}>Send again</Button>
            <Link to="/app"><Button variant="ghost">Back home</Button></Link>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title="Send money" subtitle="Instant and free between Tatmaq accounts. We confirm the account holder's name before you pay." />
      <Card className="p-5 sm:p-7">
        <Stepper steps={['Recipient', 'Amount', 'Confirm']} current={step} />
        <Async q={accounts}>
          {() => (
            <>
              {step === 0 && (
                <div className="space-y-5">
                  <Field label="Recipient's account number" hint="The 10 digit number on their Tatmaq account">
                    <div className="flex gap-2">
                      <Input inputMode="numeric" maxLength={10} value={number} onChange={(e) => { setNumber(e.target.value.replace(/\D/g, '')); setError(''); }} placeholder="3010000036" className="tabular-nums" />
                      <Button onClick={() => lookup(number)} loading={busy} disabled={number.length !== 10} icon={<Search className="h-4 w-4" />}>Find</Button>
                    </div>
                  </Field>
                  {recents.length > 0 && (
                    <div>
                      <p className="mb-2 text-sm font-semibold text-ink-700">Recent</p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {recents.map((r) => (
                          <button key={r.accountNumber} onClick={() => lookup(r.accountNumber)} className="flex items-center gap-3 rounded-xl border border-ink-100 p-3 text-left transition hover:border-brand-300 hover:bg-brand-50/40">
                            <Avatar name={r.accountName} /><span className="min-w-0"><span className="block truncate text-sm font-bold">{r.accountName}</span><span className="text-xs text-ink-400">{r.accountNumber} · {r.currency}</span></span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {error && <Banner tone="error">{error}</Banner>}
                </div>
              )}

              {step === 1 && recipient && (
                <div className="space-y-4">
                  <div className="flex items-center gap-3 rounded-2xl bg-brand-50 p-4">
                    <Avatar name={recipient.accountName} size={44} />
                    <div className="flex-1"><p className="text-xs font-semibold text-brand-700">Sending to</p><p className="font-extrabold">{recipient.accountName}</p><p className="text-xs text-ink-400">{recipient.accountNumber} · {recipient.currency}</p></div>
                    <button onClick={() => { setStep(0); setRecipient(null); }} className="text-xs font-bold text-brand-700">Change</button>
                  </div>
                  <Field label="From"><AccountSelect accounts={sources} value={fromId} onChange={setFromId} /></Field>
                  {from && <p className="-mt-2 text-xs text-ink-400">Available <b className="text-ink">{fmtMoney(from.available, from.currency)}</b></p>}
                  <Field label="Amount"><MoneyInput value={amount} onChange={setAmount} currency={recipient.currency} autoFocus invalid={!!amount && minor === null} /></Field>
                  <Field label="Reference" optional hint="Shown to the recipient"><Input maxLength={80} value={narrative} onChange={(e) => setNarrative(e.target.value)} placeholder="School fees, rent, groceries..." /></Field>
                  {error && <Banner tone="error">{error}</Banner>}
                  <div className="flex justify-between"><Button variant="ghost" onClick={() => setStep(0)}>Back</Button><Button onClick={review} loading={busy} disabled={!minor || !from}>Review</Button></div>
                </div>
              )}

              {step === 2 && preview && recipient && (
                <div className="space-y-4">
                  <div className="rounded-2xl bg-ink-50 p-5 text-center">
                    <p className="text-xs font-semibold text-ink-400">You are sending</p>
                    <p className="font-display text-4xl font-bold tabular-nums tracking-tight">{fmtMoney(preview.amount, preview.currency)}</p>
                    <p className="mt-1 flex items-center justify-center gap-1.5 text-sm text-ink-500"><UserRound className="h-4 w-4" />{recipient.accountName}</p>
                  </div>
                  <KV rows={[
                    ['To account', recipient.accountNumber], ['From account', from?.accountNumber ?? ''],
                    ['Charges', preview.charges.total === 0 ? <span key="c" className="text-emerald-600">Free</span> : fmtMoney(preview.charges.total, preview.currency)],
                    ['Total', <b key="t">{fmtMoney(preview.total, preview.currency)}</b>],
                    ...(narrative ? ([['Reference', narrative]] as Array<[string, string]>) : []),
                  ]} />
                  {preview.newBeneficiary && <Banner tone="warn" title="First payment to this person">Check the name above matches who you mean to pay. Payments between Tatmaq accounts cannot be recalled by us.</Banner>}
                  {!preview.enough && <Banner tone="error">Your available balance is too low for this payment.</Banner>}
                  <div className={cx('flex justify-between gap-3')}><Button variant="ghost" onClick={() => setStep(1)}>Back</Button><Button size="lg" disabled={!preview.enough} onClick={() => setConfirming(true)}>Confirm with PIN</Button></div>
                </div>
              )}
            </>
          )}
        </Async>
      </Card>

      <StepUpModal
        open={confirming} onClose={() => setConfirming(false)} title="Confirm payment" confirmLabel="Send money"
        summary={preview && recipient && <p className="rounded-xl bg-ink-50 p-4 text-center text-sm">Send <b>{fmtMoney(preview.amount, preview.currency)}</b> to <b>{recipient.accountName}</b></p>}
        run={(auth, key) => post('/me/transfers', { fromAccountId: from!.id, toAccountNumber: recipient!.accountNumber, amount: minor, narrative: narrative || undefined, ...auth }, key)}
        onDone={(r) => { setConfirming(false); setDone(r); }}
      />
    </div>
  );
}
