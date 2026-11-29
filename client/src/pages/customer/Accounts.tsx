import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Copy, CreditCard, PiggyBank, Search } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtDate, fmtMoney, humanize, pct } from '../../lib/format';
import { Badge, Banner, Card, CardHeader, Input, KV, PageHeader, Select, StatusBadge, toast, useDebounced } from '../../components/ui';
import { Async, BackLink, FileButton, TxnList, todayISO } from '../../components/shared';
import { PeriodSummary } from '../../components/PeriodSummary';

const icon = (category: string) => (category === 'SAVINGS' || category === 'FIXED_TERM' ? <PiggyBank className="h-5 w-5" /> : <CreditCard className="h-5 w-5" />);

export function AccountsPage() {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  return (
    <>
      <PageHeader title="Accounts" subtitle="Every account you hold with Tatmaq. Each has its own permanent 10 digit number." />
      <Async q={q}>
        {({ accounts }) => (
          <div className="grid gap-4 sm:grid-cols-2">
            {accounts.map((a) => (
              <Card key={a.id} className="cursor-pointer p-5 transition hover:-translate-y-0.5 hover:shadow-pop" onClick={() => nav(`/app/accounts/${a.id}`)}>
                <div className="flex items-start justify-between">
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-700">{icon(a.category)}</span>
                  <StatusBadge status={a.status} />
                </div>
                <p className="mt-4 text-sm font-semibold text-ink-400">{a.nickname ?? humanize(a.category)}</p>
                <p className="font-display text-3xl font-bold tabular-nums tracking-tight">{fmtMoney(a.ledger, a.currency)}</p>
                <p className="mt-1 text-xs text-ink-400">{a.accountNumber} · {a.currency}{a.annualRateBps > 0 && <> · {pct(a.annualRateBps)} p.a.</>}</p>
              </Card>
            ))}
          </div>
        )}
      </Async>
    </>
  );
}

export function AccountDetail() {
  const { id } = useParams();
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const term = useDebounced(search);
  const acc = useQuery({ queryKey: ['account', id], queryFn: () => get<{ account: any }>(`/me/accounts/${id}`) });
  const txns = useQuery({
    queryKey: ['account-txns', id, type, term],
    queryFn: () => get<{ transactions: any[] }>(`/me/accounts/${id}/transactions?limit=100${type ? `&type=${type}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}`),
  });
  const monthStart = `${todayISO().slice(0, 8)}01`;

  return (
    <>
      <Async q={acc}>
        {({ account: a }) => (
          <>
            <PageHeader back={<BackLink to="/app/accounts">Accounts</BackLink>} title={a.nickname ?? humanize(a.category)} subtitle={`${humanize(a.category)} account in ${a.currency}`} actions={<StatusBadge status={a.status} />} />
            {a.ledger < 0 && <div className="mb-4"><Banner tone="warn" title={`This account is overdrawn by ${fmtMoney(-a.ledger, a.currency)}`}>You are using your authorised overdraft. It is money lent from Tatmaq's own funds, so please pay it back with your next deposit.</Banner></div>}
            <div className="grid gap-5 lg:grid-cols-3">
              <Card className="bg-gradient-to-br from-brand-700 to-brand-900 p-6 text-white lg:col-span-2">
                <p className="text-sm font-semibold text-brand-100">Balance</p>
                <p className="mt-1 font-display text-4xl font-bold tabular-nums tracking-tight">{fmtMoney(a.ledger, a.currency)}</p>
                <p className="mt-1 text-sm text-brand-100">Available <b className="text-white">{fmtMoney(a.available, a.currency)}</b>{a.holds > 0 && <> · on hold {fmtMoney(a.holds, a.currency)}</>}</p>
                <button onClick={() => { navigator.clipboard?.writeText(a.accountNumber); toast.info('Account number copied'); }} className="mt-5 inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 text-sm font-semibold hover:bg-white/20">Account {a.accountNumber} <Copy className="h-3.5 w-3.5" /></button>
              </Card>
              <Card>
                <CardHeader title="Details" />
                <div className="px-5 pb-3">
                  <KV rows={[
                    ['Type', humanize(a.category)], ['Currency', a.currency], ['Opened', fmtDate(a.openedAt)],
                    ...(a.annualRateBps > 0 ? ([['Interest rate', <Badge key="r" tone="amber">{pct(a.annualRateBps)} p.a.</Badge>], ['Interest accrued, not yet paid', fmtMoney(a.accruedInterest, a.currency)]] as Array<[string, React.ReactNode]>) : []),
                    ...(a.maturityDate ? ([['Matures', fmtDate(a.maturityDate)]] as Array<[string, React.ReactNode]>) : []),
                    ...(a.minBalance > 0 ? ([['Minimum balance', fmtMoney(a.minBalance, a.currency)]] as Array<[string, React.ReactNode]>) : []),
                    ...(a.overdraftLimit > 0 ? ([['Overdraft facility', fmtMoney(a.overdraftLimit, a.currency)], ['Overdraft in use', a.ledger < 0 ? <b key="o" className="text-red-600">{fmtMoney(-a.ledger, a.currency)}</b> : fmtMoney(0, a.currency)]] as Array<[string, React.ReactNode]>) : []),
                  ]} />
                </div>
              </Card>
            </div>
          </>
        )}
      </Async>

      <div className="mt-5"><PeriodSummary accountId={id!} base="/me" /></div>

      <Card className="mt-5">
        <CardHeader title="Transactions" action={
          <div className="flex gap-2">
            <FileButton path={`/me/accounts/${id}/statement?from=${monthStart}&to=${todayISO()}&format=pdf`} label="Statement" download />
            <FileButton path={`/me/accounts/${id}/statement?from=${monthStart}&to=${todayISO()}&format=csv`} label="CSV" download />
          </div>
        } />
        <div className="flex flex-wrap gap-3 border-b border-ink-100 px-5 py-3">
          <div className="relative min-w-[180px] flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" /><Input className="pl-9" placeholder="Search by reference or name" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          <Select className="!w-auto" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {['DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'INTEREST_PAYMENT', 'LOAN_DISBURSEMENT', 'LOAN_REPAYMENT', 'CARD_PURCHASE', 'ACCOUNT_FEE'].map((t) => <option key={t} value={t}>{humanize(t)}</option>)}
          </Select>
        </div>
        <Async q={txns}>
          {({ transactions }) => <TxnList items={transactions} currency={acc.data?.account.currency ?? 'USD'} />}
        </Async>
      </Card>
      <p className="mt-3 text-center text-xs text-ink-400">Showing the latest 100 matching entries. Use a statement for a full period. <Link to="/app/statements" className="font-semibold text-brand-700">Statements</Link></p>
    </>
  );
}
