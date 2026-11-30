import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Banknote, Building2, Smartphone } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize, toMinor } from '../../lib/format';
import { Amount, Banner, Button, Card, CardHeader, Field, Input, KV, MoneyInput, PageHeader, Select, SimTag, StatusBadge, cx } from '../../components/ui';
import { Async, AccountSelect, FileButton, StepUpModal, errMsg, useAction } from '../../components/shared';

const METHODS = [
  { id: 'MOBILE_MONEY', label: 'Mobile money', icon: Smartphone, hint: 'Paid to your wallet at once' },
  { id: 'BANK_TRANSFER', label: 'Bank account', icon: Building2, hint: 'Paid to any bank account' },
  { id: 'CASH_OFFICE', label: 'Cash at office', icon: Banknote, hint: 'Collect with your ID' },
] as const;
type Method = (typeof METHODS)[number]['id'];

const HELP: Record<string, string> = {
  PENDING_APPROVAL: 'A second officer is checking this withdrawal because of its size. The money is reserved for you meanwhile.',
  APPROVED: 'Approved. For cash, visit our office with your ID and quote the reference.',
};

export function WithdrawPage() {
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  const history = useQuery({ queryKey: ['withdrawals'], queryFn: () => get<{ withdrawals: any[] }>('/me/withdrawals'), refetchInterval: 10000 });
  const limits = useQuery({ queryKey: ['limits'], queryFn: () => get<any>('/me/limits') });
  const [accountId, setAccountId] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<Method>('MOBILE_MONEY');
  const [provider, setProvider] = useState('EcoCash');
  const [number, setNumber] = useState('');
  const [bank, setBank] = useState({ bankName: '', accountNumber: '', accountName: '' });
  const [preview, setPreview] = useState<any | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<{ reference: string; status: string } | null>(null);

  const eligible = (accounts.data?.accounts ?? []).filter((a) => a.status === 'ACTIVE' && a.category !== 'FIXED_TERM');
  useEffect(() => { if (accountId === null && eligible.length) setAccountId(eligible[0].id); }, [eligible, accountId]);
  const account = eligible.find((a) => a.id === accountId);
  const minor = toMinor(amount);
  const lim = limits.data?.limits.find((l: any) => l.currency === account?.currency);
  const destination = method === 'MOBILE_MONEY' ? { provider, number } : method === 'BANK_TRANSFER' ? bank : undefined;
  const body = { accountId, amount: minor, method, destination };

  useEffect(() => { setPreview(null); setError(''); }, [accountId, amount, method, provider, number, bank]);

  const [reviewing, setReviewing] = useState(false);
  const review = async () => {
    setReviewing(true);
    setError('');
    try { setPreview(await post('/me/withdrawals/preview', body)); } catch (e) { setError(errMsg(e)); } finally { setReviewing(false); }
  };
  const cancel = useAction((id: number) => post(`/me/withdrawals/${id}/cancel`), { success: 'Withdrawal cancelled and funds released' });

  const detailsOk = method === 'CASH_OFFICE' || (method === 'MOBILE_MONEY' ? number.replace(/\D/g, '').length >= 9 : bank.bankName && bank.accountNumber && bank.accountName);

  return (
    <>
      <PageHeader title="Withdraw" subtitle="Take your money out whenever you need it, within your daily and monthly limits." />
      <div className="grid gap-5 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader title="New withdrawal" />
          <Async q={accounts}>
            {() => (
              <div className="space-y-4 p-5">
                <Field label="Withdraw from"><AccountSelect accounts={eligible} value={accountId} onChange={setAccountId} /></Field>
                {account && <p className="-mt-2 text-xs text-ink-400">Available <b className="text-ink">{fmtMoney(account.available, account.currency)}</b></p>}
                <Field label="Amount"><MoneyInput value={amount} onChange={setAmount} currency={account?.currency ?? 'USD'} invalid={!!amount && minor === null} /></Field>
                <div>
                  <p className="mb-1.5 text-sm font-semibold text-ink-700">Paid out as</p>
                  <div className="grid grid-cols-3 gap-2">
                    {METHODS.map((m) => (
                      <button key={m.id} type="button" onClick={() => setMethod(m.id)} className={cx('rounded-xl border p-2.5 text-center transition', method === m.id ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600' : 'border-ink-200 hover:border-ink-300')}>
                        <m.icon className={cx('mx-auto mb-1 h-5 w-5', method === m.id ? 'text-brand-700' : 'text-ink-400')} /><p className="text-xs font-bold leading-tight">{m.label}</p>
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs text-ink-400">{METHODS.find((m) => m.id === method)?.hint}</p>
                </div>
                {method === 'MOBILE_MONEY' && (
                  <div className="grid grid-cols-5 gap-3">
                    <div className="col-span-2"><Field label="Wallet"><Select value={provider} onChange={(e) => setProvider(e.target.value)}>{['EcoCash', 'OneMoney', 'InnBucks', 'Telecash'].map((p) => <option key={p}>{p}</option>)}</Select></Field></div>
                    <div className="col-span-3"><Field label="Wallet number"><Input inputMode="tel" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="0771234567" /></Field></div>
                  </div>
                )}
                {method === 'BANK_TRANSFER' && (
                  <div className="space-y-3">
                    <Field label="Bank"><Input value={bank.bankName} onChange={(e) => setBank({ ...bank, bankName: e.target.value })} placeholder="e.g. CBZ Bank" /></Field>
                    <div className="grid grid-cols-2 gap-3">
                      <Field label="Account number"><Input value={bank.accountNumber} onChange={(e) => setBank({ ...bank, accountNumber: e.target.value })} /></Field>
                      <Field label="Account name"><Input value={bank.accountName} onChange={(e) => setBank({ ...bank, accountName: e.target.value })} /></Field>
                    </div>
                  </div>
                )}
                {lim && (
                  <div className="rounded-xl bg-ink-50 p-3 text-xs text-ink-500">
                    <p className="mb-1 font-bold text-ink-700">Your limits ({lim.currency})</p>
                    {lim.minWithdrawal > 0 && <p>Smallest withdrawal: {fmtMoney(lim.minWithdrawal, lim.currency)}, unless you take out everything in the account</p>}
                    <p>Today: {fmtMoney(Math.max(0, lim.dailyWithdrawal - lim.usedWithdrawal.today), lim.currency)} left of {fmtMoney(lim.dailyWithdrawal, lim.currency)}</p>
                    <p>This month: {fmtMoney(Math.max(0, lim.monthlyWithdrawal - lim.usedWithdrawal.month), lim.currency)} left of {fmtMoney(lim.monthlyWithdrawal, lim.currency)}</p>
                  </div>
                )}
                {error && <Banner tone="error">{error}</Banner>}
                {!preview && <Button full size="lg" loading={reviewing} disabled={!minor || !accountId || !detailsOk} onClick={review}>Review withdrawal</Button>}
                {preview && (
                  <div className="space-y-3 rounded-2xl border border-brand-200 bg-brand-50/50 p-4">
                    <KV rows={[
                      ['You receive', fmtMoney(preview.amount, preview.currency)],
                      ...preview.charges.lines.map((l: any) => [l.name, fmtMoney(l.amount, preview.currency)] as [string, string]),
                      ['Charges', preview.charges.total === 0 ? 'Free' : fmtMoney(preview.charges.total, preview.currency)],
                      ['Total taken from account', <b key="t">{fmtMoney(preview.total, preview.currency)}</b>],
                    ]} />
                    {!preview.enough && <Banner tone="error">Not enough available balance for this withdrawal and its charges.</Banner>}
                    {preview.requiresApproval && <Banner tone="info">This amount needs a second officer's approval before it is paid.</Banner>}
                    {preview.requiresOtp && <Banner tone="info">You will also get a verification code by SMS.</Banner>}
                    <Button full size="lg" disabled={!preview.enough} onClick={() => setConfirming(true)}>Confirm with PIN</Button>
                  </div>
                )}
                {done && <Banner tone="success" title={`${done.reference}: ${humanize(done.status)}`}>{HELP[done.status] ?? 'Your withdrawal was paid out.'}</Banner>}
              </div>
            )}
          </Async>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader title="Your withdrawals" />
          <Async q={history}>
            {({ withdrawals }) => withdrawals.length === 0 ? <div className="px-5 py-12 text-center text-sm text-ink-400">No withdrawals yet.</div> : (
              <ul className="divide-y divide-ink-100">
                {withdrawals.map((w) => (
                  <li key={w.id} className="flex items-start justify-between gap-3 px-5 py-4">
                    <div>
                      <p className="flex items-center gap-2 text-sm font-bold"><Amount minor={w.amount} currency={w.currency} /> <StatusBadge status={w.status} />{w.simulated && <SimTag />}</p>
                      <p className="mt-0.5 text-xs text-ink-400">{w.reference} · {humanize(w.method)}{w.destination?.number ? ` · ${w.destination.provider} ${w.destination.number}` : ''} · {fmtDateTime(w.requestedAt)}</p>
                      {w.feeAmount + w.levyAmount > 0 && <p className="text-xs text-ink-400">Charges {fmtMoney(w.feeAmount + w.levyAmount, w.currency)}</p>}
                      {HELP[w.status] && <p className="mt-1.5 text-xs text-ink-500">{HELP[w.status]}</p>}
                      {w.rejectionReason && <p className="mt-1.5 text-xs font-medium text-red-600">Reason: {w.rejectionReason}</p>}
                    </div>
                    <div className="flex flex-col items-end gap-1.5">
                      {w.status === 'PAID' && <FileButton path={`/me/withdrawals/${w.id}/receipt`} label="Receipt" />}
                      {['PENDING_APPROVAL', 'APPROVED'].includes(w.status) && <Button size="sm" variant="ghost" loading={cancel.busy} onClick={() => cancel.run(w.id)}>Cancel</Button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Async>
        </Card>
      </div>

      <StepUpModal
        open={confirming} onClose={() => setConfirming(false)} title="Confirm withdrawal" confirmLabel="Withdraw"
        summary={preview && <div className="rounded-xl bg-ink-50 p-4 text-center"><p className="text-xs font-semibold text-ink-400">You are withdrawing</p><p className="font-display text-3xl font-bold tabular-nums">{fmtMoney(preview.amount, preview.currency)}</p><p className="text-xs text-ink-400">{humanize(method)}{preview.charges.total > 0 ? ` · charges ${fmtMoney(preview.charges.total, preview.currency)}` : ' · no charges'}</p></div>}
        run={(auth, key) => post('/me/withdrawals', { ...body, ...auth }, key)}
        onDone={(r: any) => { setConfirming(false); setDone(r); setAmount(''); setPreview(null); }}
      />
    </>
  );
}
