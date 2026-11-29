import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Banknote, Building2, CheckCircle2, FlaskConical, Landmark, Paperclip, Smartphone, X } from 'lucide-react';
import { get, newIdempotencyKey, post, upload } from '../../lib/api';
import { fmtDateTime, humanize, toMinor } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Amount, Badge, Banner, Button, Card, CardHeader, Field, Input, MoneyInput, PageHeader, SimTag, StatusBadge, cx } from '../../components/ui';
import { Async, AccountSelect, FileButton, useAction } from '../../components/shared';

const CHANNELS = [
  { id: 'MOBILE_MONEY', label: 'Mobile money', hint: 'EcoCash, OneMoney, InnBucks', icon: Smartphone },
  { id: 'BANK_TRANSFER', label: 'Bank transfer', hint: 'From any bank account', icon: Building2 },
  { id: 'PARTNER_BANK', label: 'Partner bank', hint: 'Paid in at the partner bank', icon: Landmark },
  { id: 'CASH_OFFICE', label: 'Cash at our office', hint: 'Hand cash to a teller', icon: Banknote },
] as const;

const STATUS_HELP: Record<string, string> = {
  PENDING_VERIFICATION: 'We are confirming the money arrived. Your balance updates as soon as it is verified.',
  VERIFIED: 'Confirmed. A second officer is approving it because the amount is large.',
};

/** Where to send a bank payment when staff settle by hand, and what to write in the payment reference. */
function PayInto({ bank, reference }: { bank: { bankName: string; accountName: string; accountNumber: string }; reference?: string }) {
  return (
    <div className="space-y-2 rounded-xl border border-brand-100 bg-brand-50 p-4 text-sm">
      <p className="font-bold text-brand-900">Pay into this account</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-ink-500">Bank</dt><dd className="font-semibold">{bank.bankName}</dd>
        <dt className="text-ink-500">Account name</dt><dd className="font-semibold">{bank.accountName}</dd>
        <dt className="text-ink-500">Account number</dt><dd className="font-mono font-bold tracking-wide">{bank.accountNumber}</dd>
        <dt className="text-ink-500">Your reference</dt><dd className="font-mono font-bold tracking-wide">{reference ?? 'Given after you submit'}</dd>
      </dl>
      <p className="text-xs text-ink-500">Always quote your reference. Without it we cannot tell whose money it is.</p>
    </div>
  );
}

export function DepositPage() {
  const { config } = useAuth();
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  const deposits = useQuery({ queryKey: ['deposits'], queryFn: () => get<{ deposits: any[] }>('/me/deposits'), refetchInterval: 8000 });
  const [accountId, setAccountId] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const manual = config?.adapters.payments.settlement === 'MANUAL';
  const channels = manual ? CHANNELS.filter((c) => c.id === 'BANK_TRANSFER' || c.id === 'CASH_OFFICE') : CHANNELS;
  const [channel, setChannel] = useState<(typeof CHANNELS)[number]['id']>(manual ? 'BANK_TRANSFER' : 'MOBILE_MONEY');
  const how = useQuery({ queryKey: ['deposit-instructions'], queryFn: () => get<{ bank: { bankName: string; accountName: string; accountNumber: string } | null }>('/me/deposit-instructions'), enabled: manual });
  const [reference, setReference] = useState('');
  const [payer, setPayer] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [last, setLast] = useState<{ id: number; reference: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const key = useRef(newIdempotencyKey());

  const eligible = (accounts.data?.accounts ?? []).filter((a) => a.status !== 'CLOSED' && a.category !== 'FIXED_TERM');
  useEffect(() => { if (accountId === null && eligible.length) setAccountId(eligible[0].id); }, [eligible, accountId]);
  const account = eligible.find((a) => a.id === accountId);
  const minor = toMinor(amount);

  const submit = useAction(async () => {
    let proofDocumentId: number | undefined;
    if (proof) {
      const f = new FormData();
      f.append('kind', 'DEPOSIT_PROOF');
      f.append('file', proof);
      proofDocumentId = (await upload<{ id: number }>('/me/documents', f)).id;
    }
    return post<{ id: number; reference: string }>('/me/deposits', { accountId, amount: minor, channel, channelReference: reference || undefined, payerName: payer || undefined, proofDocumentId }, key.current);
  }, {
    success: 'Deposit submitted for verification',
    onSuccess: (r) => { setLast(r); setAmount(''); setReference(''); setProof(null); key.current = newIdempotencyKey(); },
  });
  const confirm = useAction((id: number) => post(`/me/deposits/${id}/simulate-confirm`), { success: 'The simulated payment channel confirmed your deposit' });
  const cancel = useAction((id: number) => post(`/me/deposits/${id}/cancel`), { success: 'Deposit cancelled' });

  return (
    <>
      <PageHeader title="Deposit" subtitle="Add money to your account. Deposits are always free, and we verify every one before it is credited." />
      <div className="grid gap-5 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader title="New deposit" />
          <Async q={accounts}>
            {() => (
              <form className="space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); void submit.run(); }}>
                <Field label="Deposit into"><AccountSelect accounts={eligible} value={accountId} onChange={setAccountId} /></Field>
                <Field label="Amount" error={amount && minor === null ? 'Enter an amount like 25.00' : undefined}>
                  <MoneyInput value={amount} onChange={setAmount} currency={account?.currency ?? 'USD'} invalid={!!amount && minor === null} />
                </Field>
                <div>
                  <p className="mb-1.5 text-sm font-semibold text-ink-700">How are you paying?</p>
                  <div className="grid grid-cols-2 gap-2">
                    {channels.map((c) => (
                      <button type="button" key={c.id} onClick={() => setChannel(c.id)} className={cx('rounded-xl border p-3 text-left transition', channel === c.id ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600' : 'border-ink-200 hover:border-ink-300')}>
                        <c.icon className={cx('mb-1.5 h-5 w-5', channel === c.id ? 'text-brand-700' : 'text-ink-400')} />
                        <p className="text-sm font-bold leading-tight">{c.label}</p><p className="text-[11px] text-ink-400">{c.hint}</p>
                      </button>
                    ))}
                  </div>
                </div>
                {channel !== 'CASH_OFFICE' && <Field label="Payment reference" optional hint="The transaction code from your mobile money or bank message"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. MP260115.1234.A56789" /></Field>}
                <Field label="Name of the person paying" optional><Input value={payer} onChange={(e) => setPayer(e.target.value)} /></Field>
                <div>
                  <input ref={file} type="file" accept="image/jpeg,image/png,application/pdf" className="hidden" onChange={(e) => setProof(e.target.files?.[0] ?? null)} />
                  {proof ? (
                    <div className="flex items-center justify-between rounded-xl bg-ink-50 px-3 py-2 text-sm"><span className="flex items-center gap-2 truncate"><Paperclip className="h-4 w-4" />{proof.name}</span><button type="button" onClick={() => setProof(null)} aria-label="Remove"><X className="h-4 w-4" /></button></div>
                  ) : (
                    <Button type="button" variant="outline" size="sm" icon={<Paperclip className="h-4 w-4" />} onClick={() => file.current?.click()}>Attach proof of payment (optional)</Button>
                  )}
                </div>
                <Button type="submit" full size="lg" loading={submit.busy} disabled={!minor || !accountId}>Submit deposit</Button>
                {last && <Banner tone="success" title={`Deposit ${last.reference} submitted`}>{manual && channel === 'BANK_TRANSFER' && how.data?.bank ? 'Now make the payment, quoting this reference so we can match it. We credit your account once we have seen it in our bank account.' : 'We will verify it shortly and notify you.'}</Banner>}
                {manual && channel === 'BANK_TRANSFER' && how.data?.bank && <PayInto bank={how.data.bank} reference={last?.reference} />}
              </form>
            )}
          </Async>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader title="Your deposits" subtitle="Newest first" />
          <Async q={deposits}>
            {({ deposits: list }) => list.length === 0 ? <div className="px-5 py-12 text-center text-sm text-ink-400">No deposits yet.</div> : (
              <ul className="divide-y divide-ink-100">
                {list.map((d) => (
                  <li key={d.id} className="px-5 py-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="flex items-center gap-2 text-sm font-bold"><Amount minor={d.amount} currency={d.currency} /> <StatusBadge status={d.status} />{d.simulated && <SimTag />}</p>
                        <p className="mt-0.5 text-xs text-ink-400">{d.reference} · {humanize(d.channel)} · {fmtDateTime(d.submittedAt)}</p>
                        {STATUS_HELP[d.status] && <p className="mt-1.5 text-xs text-ink-500">{STATUS_HELP[d.status]}</p>}
                        {d.rejectionReason && <p className="mt-1.5 text-xs font-medium text-red-600">Reason: {d.rejectionReason}</p>}
                      </div>
                      <div className="flex flex-col items-end gap-1.5">
                        {d.status === 'POSTED' && <FileButton path={`/me/deposits/${d.id}/receipt`} label="Receipt" />}
                        {d.status === 'PENDING_VERIFICATION' && <Button size="sm" variant="ghost" loading={cancel.busy} onClick={() => cancel.run(d.id)}>Cancel</Button>}
                      </div>
                    </div>
                    {config?.simulation && d.status === 'PENDING_VERIFICATION' && d.channel !== 'CASH_OFFICE' && (
                      <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-gold-400 bg-gold-50 px-3 py-2.5 text-xs">
                        <FlaskConical className="h-4 w-4 text-gold-600" /><span className="flex-1 text-ink-600">Simulation: pretend the payment channel has confirmed this payment.</span>
                        <Button size="sm" variant="gold" loading={confirm.busy} onClick={() => confirm.run(d.id)} icon={<CheckCircle2 className="h-4 w-4" />}>Confirm payment</Button>
                      </div>
                    )}
                    {manual && d.channel === 'BANK_TRANSFER' && d.status === 'PENDING_VERIFICATION' && how.data?.bank && <div className="mt-3"><PayInto bank={how.data.bank} reference={d.reference} /></div>}
                    {d.channel === 'CASH_OFFICE' && d.status === 'PENDING_VERIFICATION' && <Badge tone="blue" className="mt-2">A teller verifies cash when you hand it over</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </Async>
        </Card>
      </div>
    </>
  );
}
