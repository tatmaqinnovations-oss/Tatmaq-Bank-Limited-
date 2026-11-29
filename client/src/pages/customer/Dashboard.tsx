import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, ChevronRight, Copy, CreditCard, FileText, HandCoins, IdCard, PiggyBank, Plus, Send, ShieldCheck, TrendingDown, TrendingUp } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtMoney, humanize, maskAccount, pct, type Currency } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Amount, Badge, Banner, Button, Card, CardHeader, Empty, StatusBadge, cx, toast } from '../../components/ui';
import { Async, TxnList, sumBy } from '../../components/shared';
import { CardFace } from './Cards';

/** The eight things customers do most, always one tap away from the home screen. */
const ACTIONS = [
  { to: '/app/deposit', label: 'Deposit', icon: ArrowDownToLine },
  { to: '/app/withdraw', label: 'Withdraw', icon: ArrowUpFromLine },
  { to: '/app/send', label: 'Transfer', icon: Send },
  { to: '/app/loans/apply', label: 'Apply for loan', icon: HandCoins },
  { to: '/app/cards', label: 'My cards', icon: CreditCard },
  { to: '/app/statements', label: 'Statements', icon: FileText },
  { to: '/app/savings', label: 'Savings', icon: PiggyBank },
  { to: '/app/profile', label: 'Profile', icon: IdCard },
];

const greeting = () => {
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Africa/Harare', hour: '2-digit', hour12: false }));
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
};

export function Dashboard() {
  const q = useQuery({ queryKey: ['overview'], queryFn: () => get<any>('/me/overview') });
  return <Async q={q}>{(d) => <Content d={d} />}</Async>;
}

function Content({ d }: { d: any }) {
  const { me } = useAuth();
  const currencies = useMemo(() => [...new Set<Currency>(d.accounts.map((a: any) => a.currency))], [d.accounts]);
  const [cur, setCur] = useState<Currency>(currencies[0] ?? 'USD');
  const accounts = d.accounts.filter((a: any) => a.currency === cur);
  const total = sumBy(accounts, (a: any) => a.ledger);
  const available = sumBy(accounts, (a: any) => a.available);
  const savings = sumBy(accounts.filter((a: any) => a.category === 'SAVINGS' || a.category === 'FIXED_TERM'), (a: any) => a.ledger);
  const main = accounts.find((a: any) => a.category === 'CURRENT' || a.category === 'BUSINESS') ?? accounts[0];
  const flow = d.flows30.find((f: any) => f.currency === cur) ?? { received: 0, sent: 0, interest: 0 };
  const loans = d.loans.filter((l: any) => l.currency === cur);
  const outstanding = sumBy(loans, (l: any) => l.principalOutstanding);
  const overdue = d.loans.find((l: any) => l.daysPastDue > 0);
  const recent = d.recent.filter((r: any) => r.currency === cur);
  const maxFlow = Math.max(flow.received, flow.sent, 1);
  const cards = d.cards.filter((c: any) => !['CLOSED', 'REJECTED'].includes(c.status));
  const ready = d.cards.filter((c: any) => c.status === 'ISSUED').length;
  const firstName = me?.actor?.label.split(' ')[0] ?? '';

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">{greeting()}, {firstName}</h1>
        <p className="text-sm text-ink-400">Here is how your money looks today.</p>
      </div>

      {overdue && (
        <Banner tone="error" title={`Your loan ${overdue.reference} is ${overdue.daysPastDue} days overdue`} action={<Link to={`/app/loans/${overdue.id}`} className="whitespace-nowrap text-sm font-bold underline">Pay now</Link>}>
          Late repayment affects your ability to borrow again. Please pay what is due or contact us if you are struggling.
        </Banner>
      )}

      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-brand-700 via-brand-800 to-ink p-6 text-white shadow-pop">
        <div className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-gold-400/15 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-24 left-10 h-56 w-56 rounded-full bg-brand-400/20 blur-2xl" />
        <div className="relative">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-brand-100">Available balance</p>
            {currencies.length > 1 && (
              <div className="flex rounded-full bg-white/10 p-0.5 text-xs font-bold">
                {currencies.map((c) => <button key={c} onClick={() => setCur(c)} className={cx('rounded-full px-3 py-1 transition', cur === c ? 'bg-white text-brand-800' : 'text-brand-100')}>{c === 'ZWG' ? 'ZiG' : c}</button>)}
              </div>
            )}
          </div>
          <p className="mt-1 font-display text-4xl font-bold tabular-nums tracking-tight sm:text-5xl">{fmtMoney(available, cur)}</p>
          <p className="mt-1 text-sm text-brand-100">Total across your accounts <b className="tabular-nums text-white">{fmtMoney(total, cur)}</b>{total !== available && <span> · {fmtMoney(total - available, cur)} on hold</span>}</p>
          {main && (
            <button onClick={() => { navigator.clipboard?.writeText(main.accountNumber); toast.info('Account number copied'); }} className="mt-4 inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-brand-50 transition hover:bg-white/20">
              {main.nickname ?? humanize(main.category)} · {main.accountNumber} <Copy className="h-3.5 w-3.5" />
            </button>
          )}
          <dl className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-white/15 sm:grid-cols-4">
            {[
              { l: 'Total savings', v: savings }, { l: 'Money received', v: flow.received }, { l: 'Money sent', v: flow.sent }, { l: 'Interest earned', v: flow.interest },
            ].map((s) => <div key={s.l} className="bg-black/10 px-4 py-3"><dt className="text-[11px] font-semibold uppercase tracking-wide text-brand-100">{s.l}</dt><dd className="text-lg font-extrabold tabular-nums">{fmtMoney(s.v, cur)}</dd></div>)}
          </dl>
          <p className="mt-2 text-[11px] text-brand-100">Money received, sent and interest are for the last 30 days.</p>
        </div>
      </section>

      <nav aria-label="Quick actions" className="grid grid-cols-4 gap-2.5 lg:grid-cols-8 lg:gap-3">
        {ACTIONS.map((a) => (
          <Link key={a.to} to={a.to} className="group flex flex-col items-center gap-2 rounded-2xl border border-ink-100 bg-white px-1 py-3.5 text-center text-[11px] font-bold leading-tight text-ink-700 shadow-card transition hover:-translate-y-0.5 hover:border-brand-200 hover:shadow-pop sm:text-xs">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-brand-50 text-brand-700 transition group-hover:bg-brand-700 group-hover:text-white"><a.icon className="h-5 w-5" /></span>{a.label}
          </Link>
        ))}
      </nav>

      {(d.pending.deposits > 0 || d.pending.withdrawals > 0 || d.pending.loanApplications > 0 || ready > 0) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {d.pending.deposits > 0 && <Link to="/app/deposit"><Banner tone="info" title={`${d.pending.deposits} deposit${d.pending.deposits > 1 ? 's' : ''} being verified`}>We credit your account once the money is confirmed.</Banner></Link>}
          {d.pending.withdrawals > 0 && <Link to="/app/withdraw"><Banner tone="info" title={`${d.pending.withdrawals} withdrawal${d.pending.withdrawals > 1 ? 's' : ''} in progress`}>Tap to see the status.</Banner></Link>}
          {d.pending.loanApplications > 0 && <Link to="/app/loans"><Banner tone="info" title="Loan application in progress">Tap to follow it or sign your agreement.</Banner></Link>}
          {ready > 0 && <Link to="/app/cards"><Banner tone="success" title="Your card is ready">Activate it with the last 4 digits and your PIN.</Banner></Link>}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader title="Recent transactions" action={<Link to="/app/transactions" className="flex items-center text-sm font-bold text-brand-700">All <ChevronRight className="h-4 w-4" /></Link>} />
          <TxnList items={recent.slice(0, 7)} currency={cur} />
        </Card>

        <div className="space-y-5 lg:col-span-2">
          <Card>
            <CardHeader title="Last 30 days" />
            <div className="space-y-4 p-5">
              {[
                { label: 'Money in', value: flow.received, icon: TrendingUp, bar: 'bg-emerald-500', tone: 'text-emerald-600' },
                { label: 'Money out', value: flow.sent, icon: TrendingDown, bar: 'bg-ink-700', tone: 'text-ink-700' },
                { label: 'Interest earned', value: flow.interest, icon: PiggyBank, bar: 'bg-gold-400', tone: 'text-gold-600' },
              ].map((r) => (
                <div key={r.label}>
                  <div className="mb-1.5 flex items-center justify-between text-sm"><span className={cx('flex items-center gap-1.5 font-semibold', r.tone)}><r.icon className="h-4 w-4" />{r.label}</span><b className="tabular-nums">{fmtMoney(r.value, cur)}</b></div>
                  <div className="h-2 overflow-hidden rounded-full bg-ink-50"><div className={cx('h-full rounded-full', r.bar)} style={{ width: `${Math.max(3, (r.value / maxFlow) * 100)}%` }} /></div>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader title="Your accounts" />
            {accounts.length === 0 ? <Empty title={`No ${cur} accounts`} /> : (
              <ul className="divide-y divide-ink-100">
                {accounts.map((a: any) => (
                  <li key={a.id}>
                    <Link to={`/app/accounts/${a.id}`} className="flex items-center gap-3 px-5 py-3.5 transition hover:bg-ink-50/60">
                      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700">{a.category === 'SAVINGS' || a.category === 'FIXED_TERM' ? <PiggyBank className="h-[18px] w-[18px]" /> : <CreditCard className="h-[18px] w-[18px]" />}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold">{a.nickname ?? humanize(a.category)}</p>
                        <p className="text-xs text-ink-400">{maskAccount(a.accountNumber)}{a.annualRateBps > 0 && <> · <span className="font-semibold text-gold-600">{pct(a.annualRateBps)} p.a.</span></>}</p>
                      </div>
                      <div className="text-right"><Amount minor={a.ledger} currency={a.currency} className="text-sm font-bold" />{a.status !== 'ACTIVE' && <div><StatusBadge status={a.status} /></div>}</div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Debit cards" icon={<CreditCard className="h-[18px] w-[18px]" />} action={<Link to="/app/cards" className="flex items-center text-sm font-bold text-brand-700">Manage <ChevronRight className="h-4 w-4" /></Link>} />
          {cards.length === 0 ? (
            <Empty icon={<CreditCard className="h-5 w-5" />} title="No card yet" action={<Link to="/app/cards"><Button size="sm" icon={<Plus className="h-4 w-4" />}>Get a card</Button></Link>}>A virtual card is instant. A physical card is approved by our team first.</Empty>
          ) : (
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              {cards.slice(0, 2).map((c: any) => (
                <Link key={c.id} to="/app/cards" className="block space-y-2">
                  <CardFace card={c} />
                  <p className="flex items-center justify-between text-xs text-ink-500"><span>{humanize(c.cardType)} · code ending {c.last4 ?? '----'}</span><StatusBadge status={c.status} /></p>
                </Link>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title="Loans" icon={<HandCoins className="h-[18px] w-[18px]" />} action={<Link to="/app/loans" className="flex items-center text-sm font-bold text-brand-700">Manage <ChevronRight className="h-4 w-4" /></Link>} />
          {loans.length === 0 ? (
            <Empty icon={<HandCoins className="h-5 w-5" />} title="No outstanding loans" action={<Link to="/app/loans/apply"><Button size="sm">Apply for a loan</Button></Link>}>See the full cost before you apply.</Empty>
          ) : (
            <>
              <p className="px-5 pt-1 text-xs font-semibold uppercase tracking-wide text-ink-400">Outstanding</p>
              <p className="px-5 font-display text-3xl font-bold tabular-nums tracking-tight">{fmtMoney(outstanding, cur)}</p>
              <ul className="mt-2 divide-y divide-ink-100 border-t border-ink-100">
                {loans.map((l: any) => (
                  <li key={l.id}>
                    <Link to={`/app/loans/${l.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition hover:bg-ink-50/60">
                      <div><p className="text-sm font-bold">{l.productName}</p><p className="text-xs text-ink-400">{fmtMoney(l.instalment, l.currency)} due on the {l.repaymentDay}th each month</p></div>
                      {l.daysPastDue > 0 ? <Badge tone="red">{l.daysPastDue} days late</Badge> : <Badge tone="green">On track</Badge>}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>

      <Card className="flex items-center gap-4 p-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><ShieldCheck className="h-5 w-5" /></span>
        <div className="flex-1 text-sm"><p className="font-bold">Your account level: {humanize(d.kycTier)}</p><p className="text-ink-400">Upload more documents to raise your limits. We never ask for your PIN or password by phone or message.</p></div>
        <Link to="/app/profile" className="text-sm font-bold text-brand-700">View limits</Link>
      </Card>
    </div>
  );
}
