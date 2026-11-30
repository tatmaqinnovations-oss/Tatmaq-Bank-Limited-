import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleX, Keyboard, QrCode, ScanLine } from 'lucide-react';
import { ApiError, get, newIdempotencyKey, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, pct, toMinor } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, Checkbox, Empty, Field, Input, MoneyInput, PageHeader, PinInput, cx } from '../../components/ui';
import { Async, errMsg, useAction } from '../../components/shared';
import { QrScanner } from '../../components/QrScanner';

type Currency = 'USD' | 'ZWG';
type Quote = { amount: number; fee: number; levy: number; total: number; net: number };
type Looked = { code: string; holder: string; currency: Currency; last4: string; quote: Quote | null };
type Outcome = { approved: true; reference: string; amount: number; fee: number; levy: number; net: number; total: number; currency: Currency; holder: string; at: string } | { approved: false; reason: string };

/**
 * Taking a QR card payment: the amount, the card (scanned or typed), then the customer's own PIN. The key sent with the payment stays the same
 * until the server has answered, so a dropped connection followed by a retry can never charge the customer twice.
 */
export function AcceptPage() {
  const { config } = useAuth();
  const qc = useQueryClient();
  const overview = useQuery({ queryKey: ['merchant'], queryFn: () => get<any>('/me/merchant') });
  const currencies: Currency[] = [...new Set<Currency>((overview.data?.accounts ?? []).map((a: any) => a.currency))];
  const [currency, setCurrency] = useState<Currency | null>(null);
  const cur: Currency = currency ?? currencies[0] ?? 'USD';
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [step, setStep] = useState<'amount' | 'card' | 'pin' | 'done'>('amount');
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const [scanKey, setScanKey] = useState(0);
  const [card, setCard] = useState<Looked | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const key = useRef(newIdempotencyKey());
  const minor = amount ? toMinor(amount) : null;

  const reset = () => {
    setStep('amount'); setAmount(''); setReference(''); setCard(null); setPin(''); setTyped(''); setTyping(false); setProblem(null); setOutcome(null); setScanKey((k) => k + 1);
    key.current = newIdempotencyKey();
  };

  const lookup = async (text: string) => {
    setBusy(true);
    setProblem(null);
    try {
      const found = await post<Looked>('/me/qr/lookup', { code: text, ...(minor ? { amount: minor } : {}) });
      setCard(found);
      setStep('pin');
    } catch (e) {
      setProblem(errMsg(e));
      setScanKey((k) => k + 1); // start the camera again
    } finally {
      setBusy(false);
    }
  };

  const charge = async () => {
    if (!card || !minor) return;
    setBusy(true);
    setProblem(null);
    try {
      const out = await post<Outcome>('/me/qr/pay', { code: card.code, amount: minor, pin, ...(reference.trim() ? { reference: reference.trim() } : {}) }, key.current);
      key.current = newIdempotencyKey();
      setOutcome(out);
      setStep('done');
      setPin('');
      await Promise.all([qc.invalidateQueries({ queryKey: ['merchant'] }), qc.invalidateQueries({ queryKey: ['accounts'] })]);
    } catch (e) {
      if (e instanceof ApiError) key.current = newIdempotencyKey(); // the server answered: a new attempt is a new payment
      setProblem(errMsg(e));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Accept card payments" subtitle="Scan the customer's Tatmaq QR card, then they enter their own PIN." />
      <Async q={overview}>
        {(o) => !o.merchant ? (
          <Card><Empty icon={<QrCode className="h-5 w-5" />} title="Your account is not set up to accept card payments">If you run a shop or a stall and want customers to pay with their Tatmaq QR card, ask Tatmaq to switch this on for you.</Empty></Card>
        ) : !o.termsAccepted ? (
          <MerchantTerms onDone={() => qc.invalidateQueries({ queryKey: ['merchant'] })} />
        ) : (
          <div className="grid gap-5 lg:grid-cols-5">
            <div className="space-y-4 lg:col-span-3">
              {!o.open && <Banner tone="warn" title="Card payments are not open yet">{config && !config.features.moneyMovement ? 'They open when Tatmaq goes live.' : 'QR card payments have not been switched on yet. Tatmaq will tell you when they are.'}</Banner>}
              <Card className="p-5">
                {step === 'amount' && (
                  <div className="space-y-4">
                    {currencies.length > 1 && (
                      <div className="flex gap-2">{currencies.map((c) => <button key={c} type="button" onClick={() => setCurrency(c)} className={cx('rounded-lg border px-4 py-2 text-sm font-bold', cur === c ? 'border-brand-700 bg-brand-50 text-brand-800' : 'border-ink-200 text-ink-500')}>{c === 'USD' ? 'US dollars' : 'ZiG'}</button>)}</div>
                    )}
                    <Field label="Amount to charge"><MoneyInput value={amount} onChange={setAmount} currency={cur} autoFocus /></Field>
                    <Field label="Your note" optional hint="For example a receipt number"><Input value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} /></Field>
                    <Button full size="lg" disabled={!minor || !o.open} icon={<ScanLine className="h-4 w-4" />} onClick={() => setStep('card')}>Next: the customer's card</Button>
                  </div>
                )}

                {step === 'card' && (
                  <div className="space-y-4">
                    <p className="text-sm text-ink-600">Charging <b>{fmtMoney(minor ?? 0, cur)}</b>. {typing ? 'Type the code printed on the card.' : 'Point the camera at the QR on the card.'}</p>
                    {typing ? (
                      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void lookup(typed); }}>
                        <Field label="Card code"><Input autoCapitalize="characters" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value.toUpperCase())} placeholder="XXXX-XXXX-XXXX" className="text-center font-mono text-xl font-bold tracking-[0.12em]" /></Field>
                        <Button type="submit" full loading={busy} disabled={typed.replace(/[\s-]/g, '').length < 12}>Check this card</Button>
                      </form>
                    ) : (
                      <QrScanner key={scanKey} onCode={(text) => void lookup(text)} />
                    )}
                    {problem && <Banner tone="error">{problem}</Banner>}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Button variant="ghost" size="sm" onClick={() => { setStep('amount'); setProblem(null); }}>Change the amount</Button>
                      <Button variant="ghost" size="sm" icon={typing ? <ScanLine className="h-4 w-4" /> : <Keyboard className="h-4 w-4" />} onClick={() => { setTyping((t) => !t); setProblem(null); setScanKey((k) => k + 1); }}>{typing ? 'Scan instead' : 'Type the code instead'}</Button>
                    </div>
                  </div>
                )}

                {step === 'pin' && card && (
                  <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (pin.length >= 4) void charge(); }}>
                    <div className="rounded-xl bg-ink-50 p-4 text-center">
                      <p className="text-xs font-semibold text-ink-400">Card holder</p>
                      <p className="font-display text-xl font-bold">{card.holder}</p>
                      <p className="mt-2 font-display text-4xl font-bold tabular-nums">{fmtMoney(minor ?? 0, cur)}</p>
                      {reference.trim() && <p className="mt-1 text-xs text-ink-500">{reference.trim()}</p>}
                    </div>
                    {card.currency !== cur && <Banner tone="warn" title={`This card pays in ${card.currency}`}>Go back, choose {card.currency === 'USD' ? 'US dollars' : 'ZiG'} and enter the amount again.</Banner>}
                    {card.quote && (
                      <dl className="space-y-1 rounded-xl border border-ink-100 p-3 text-sm">
                        <div className="flex justify-between gap-3"><dt className="text-ink-500">Customer pays</dt><dd className="font-bold tabular-nums">{fmtMoney(card.quote.total, cur)}</dd></div>
                        {card.quote.levy > 0 && <div className="flex justify-between gap-3 text-xs text-ink-400"><dt>including government transfer tax</dt><dd className="tabular-nums">{fmtMoney(card.quote.levy, cur)}</dd></div>}
                        <div className="flex justify-between gap-3"><dt className="text-ink-500">You receive</dt><dd className="font-bold tabular-nums">{fmtMoney(card.quote.net, cur)}</dd></div>
                        {card.quote.fee > 0 && <div className="flex justify-between gap-3 text-xs text-ink-400"><dt>after Tatmaq's merchant charge</dt><dd className="tabular-nums">{fmtMoney(card.quote.fee, cur)}</dd></div>}
                      </dl>
                    )}
                    <PinInput value={pin} onChange={setPin} label="Customer: enter your Tatmaq PIN" autoFocus />
                    {problem && <Banner tone="error">{problem}</Banner>}
                    <Button type="submit" full size="lg" loading={busy} disabled={pin.length < 4 || card.currency !== cur}>Take payment</Button>
                    <Button type="button" full variant="ghost" onClick={() => { setStep('card'); setCard(null); setPin(''); setProblem(null); setScanKey((k) => k + 1); }}>Use a different card</Button>
                  </form>
                )}

                {step === 'done' && outcome && (
                  <div className="space-y-4 text-center">
                    {outcome.approved ? (
                      <>
                        <CircleCheck className="mx-auto h-14 w-14 text-emerald-600" />
                        <p className="font-display text-3xl font-bold tabular-nums">{fmtMoney(outcome.amount, outcome.currency)}</p>
                        <p className="text-sm text-ink-600">Paid by <b>{outcome.holder}</b></p>
                        {outcome.fee > 0 && <p className="text-sm text-ink-600">You receive <b>{fmtMoney(outcome.net, outcome.currency)}</b> <span className="text-ink-400">after the {fmtMoney(outcome.fee, outcome.currency)} merchant charge</span></p>}
                        <p className="text-xs text-ink-500">Reference <b>{outcome.reference}</b></p>
                      </>
                    ) : (
                      <>
                        <CircleX className="mx-auto h-14 w-14 text-red-600" />
                        <p className="font-display text-2xl font-bold">Declined</p>
                        <p className="text-sm text-ink-600">{outcome.reason}</p>
                        <p className="text-xs text-ink-400">Nothing was taken from the customer.</p>
                      </>
                    )}
                    <Button full size="lg" onClick={reset}>New payment</Button>
                  </div>
                )}
              </Card>
            </div>

            <Card className="lg:col-span-2">
              <CardHeader title="Today" subtitle="Card payments you have taken" />
              <div className="px-5 pb-4">
                {o.today.length === 0 ? <p className="text-sm text-ink-400">Nothing yet today.</p> : o.today.map((t: any) => <p key={t.currency} className="text-sm"><b className="font-display text-2xl tabular-nums">{fmtMoney(t.net, t.currency)}</b> <span className="text-ink-500">kept from {t.count} payment{t.count === 1 ? '' : 's'}</span>{t.fees > 0 && <span className="block text-xs text-ink-400">{fmtMoney(t.total, t.currency)} paid, less {fmtMoney(t.fees, t.currency)} merchant charges</span>}</p>)}
              </div>
              <ul className="divide-y divide-ink-100 border-t border-ink-100">
                {o.recent.length === 0 && <li className="px-5 py-4 text-sm text-ink-400">No payments yet.</li>}
                {o.recent.map((r: any) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0"><p className="truncate text-sm font-semibold">{r.holder}</p><p className="text-xs text-ink-400">{fmtDateTime(r.at)}{r.reason ? ` · ${r.reason}` : ''}</p></div>
                    <div className="text-right"><p className={cx('text-sm font-bold tabular-nums', r.status === 'DECLINED' && 'text-ink-400 line-through')}>{fmtMoney(r.amount, r.currency)}</p>{r.status === 'DECLINED' && <Badge tone="red">Declined</Badge>}</div>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        )}
      </Async>
    </>
  );
}

/**
 * The Reserve Bank's guidelines say a merchant takes part in a card scheme only after acknowledging its terms, never automatically. Approval by
 * Tatmaq is not enough: the merchant reads the main points here and confirms with their PIN, and the version of the terms is kept.
 */
function MerchantTerms({ onDone }: { onDone: () => void }) {
  const tariff = useQuery({ queryKey: ['tariff'], queryFn: () => get<any>('/public/tariff') });
  const fee = (tariff.data?.fees ?? []).find((f: any) => f.code === 'QR_MERCHANT' && f.currency === 'USD');
  const [read, setRead] = useState(false);
  const [pin, setPin] = useState('');
  const confirm = useAction(() => post('/me/merchant/accept', { pin }), { success: 'Thank you. You can now take card payments', onSuccess: onDone });
  const charge = fee ? `at most ${pct(fee.percent_bps)} of the payment${fee.max_amount ? `, never more than ${fmtMoney(fee.max_amount, 'USD')}` : ''}, with no minimum${fee.exempt_amount_up_to ? ` and nothing on a payment of ${fmtMoney(fee.exempt_amount_up_to, 'USD')} or less` : ''}` : 'a small charge that is always shown before the customer pays';
  return (
    <Card className="mx-auto max-w-2xl p-6">
      <div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-700"><QrCode className="h-5 w-5" /></span><h2 className="text-xl font-extrabold">Before you take card payments</h2></div>
      <p className="mt-3 text-sm text-ink-600">Tatmaq has approved your account to accept QR card payments. Please read what that means for you, and confirm.</p>
      <ul className="mt-4 space-y-2 text-sm text-ink-700">
        <li className="flex gap-2"><span className="text-brand-700">1.</span> The customer enters their own PIN on your phone. You never see it, keep it or ask for it.</li>
        <li className="flex gap-2"><span className="text-brand-700">2.</span> Tatmaq takes a charge from each payment: {charge}. The charge, and what you will receive, are shown before the customer enters their PIN.</li>
        <li className="flex gap-2"><span className="text-brand-700">3.</span> The money reaches your account at once. You cannot reverse a payment on your own: a refund is a new payment from you to the customer.</li>
        <li className="flex gap-2"><span className="text-brand-700">4.</span> Never take a payment the customer has not agreed to, or use card payments for anything unlawful. Tatmaq may stop a merchant who does.</li>
        <li className="flex gap-2"><span className="text-brand-700">5.</span> Taxes on your own sales are yours to pay.</li>
      </ul>
      <p className="mt-4 text-xs text-ink-400">These are the main points of the merchant section of the <Link to="/terms#accepting-card-payments-merchants" target="_blank" className="font-semibold underline">terms and conditions</Link>.</p>
      <div className="mt-5 space-y-4">
        <Checkbox checked={read} onChange={setRead}>I have read the merchant terms and I accept them for my account.</Checkbox>
        <PinInput value={pin} onChange={setPin} label="Your transaction PIN, to confirm" />
        <Button full size="lg" loading={confirm.busy} disabled={!read || pin.length < 4} onClick={() => confirm.run()}>Confirm and start taking payments</Button>
      </div>
    </Card>
  );
}
