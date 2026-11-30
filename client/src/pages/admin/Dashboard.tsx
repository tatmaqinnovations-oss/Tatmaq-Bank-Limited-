import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity, LifeBuoy, ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, ClipboardCheck, CreditCard, HandCoins, Landmark, Receipt, Scale, ShieldCheck, Siren, TrendingUp, UserPlus, Users, Vault, Wallet } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtDate, fmtMoney, humanize, pct, type Currency } from '../../lib/format';
import { Card, CardHeader, PageHeader, Stat } from '../../components/ui';
import { Async } from '../../components/shared';
import { CurrencyTabs } from './parts';
import { useThemeColors } from '../../state/display';

const ATTENTION: Array<{ key: string; label: string; to: string; icon: typeof Users }> = [
  { key: 'customerApplications', label: 'New customer applications', to: '/admin/customers?status=PENDING_APPROVAL', icon: UserPlus },
  { key: 'approvals', label: 'Approvals waiting', to: '/admin/approvals', icon: ClipboardCheck },
  { key: 'deposits', label: 'Deposits to verify', to: '/admin/deposits', icon: ArrowDownToLine },
  { key: 'withdrawals', label: 'Withdrawals to process', to: '/admin/withdrawals', icon: ArrowUpFromLine },
  { key: 'loanApplications', label: 'Loan applications', to: '/admin/loans', icon: HandCoins },
  { key: 'cards', label: 'Card requests', to: '/admin/cards', icon: CreditCard },
  { key: 'complaints', label: 'Open complaints', to: '/admin/complaints', icon: LifeBuoy },
  { key: 'suspiciousAlerts', label: 'Open compliance alerts', to: '/admin/compliance', icon: Siren },
  { key: 'reconciliationItems', label: 'Unreconciled bank lines', to: '/admin/reconciliation', icon: Scale },
  { key: 'interestRuns', label: 'Interest runs in draft', to: '/admin/savings', icon: TrendingUp },
];

export function AdminDashboard() {
  const [cur, setCur] = useState<Currency>('USD');
  const c = useThemeColors(); // chart colours follow the chosen display
  const bucketColor: Record<string, string> = { CURRENT: c.brand, WATCH: c.gold, SUBSTANDARD: '#d9731a', DOUBTFUL: '#c2410c', LOSS: '#7f1d1d' };
  const q = useQuery({ queryKey: ['admin-dashboard', cur], queryFn: () => get<any>(`/admin/dashboard?currency=${cur}`) });
  const axis = (v: number) => fmtMoney(v, cur, { hideCurrency: true }).replace(/\.00$/, '');

  return (
    <>
      <PageHeader title="Operations dashboard" subtitle="Live figures from the ledger. Nothing on this page is typed in by hand." actions={<CurrencyTabs value={cur} onChange={setCur} />} />
      <Async q={q}>
        {(d) => {
          const k = d.kpis;
          const queue = ATTENTION.filter((a) => (d.pending[a.key] ?? 0) > 0);
          return (
            <div className="space-y-5">
              <Card>
                <CardHeader title="Needs attention" subtitle={`Business date ${fmtDate(d.businessDate)}`} />
                {queue.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-400">Nothing is waiting. Well done.</p> : (
                  <div className="grid gap-px bg-ink-100 sm:grid-cols-2 lg:grid-cols-3">
                    {queue.map((a) => (
                      <Link key={a.key} to={a.to} className="flex items-center gap-3 bg-white px-5 py-3.5 transition hover:bg-brand-50/50">
                        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-gold-100 text-gold-600"><a.icon className="h-[18px] w-[18px]" /></span>
                        <span className="flex-1 text-sm font-semibold">{a.label}</span><span className="rounded-full bg-gold-400 px-2.5 py-0.5 text-sm font-extrabold">{d.pending[a.key]}</span>
                      </Link>
                    ))}
                    {/* The hairlines are the grid's own background, so any unused cell in the last row would show as a grey block: fill it. */}
                    {Array.from({ length: (2 - (queue.length % 2)) % 2 }, (_, i) => <div key={`f2-${i}`} aria-hidden className="hidden bg-white sm:block lg:hidden" />)}
                    {Array.from({ length: (3 - (queue.length % 3)) % 3 }, (_, i) => <div key={`f3-${i}`} aria-hidden className="hidden bg-white lg:block" />)}
                  </div>
                )}
              </Card>

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
                <Stat label="Registered members" value={k.members.toLocaleString('en-US')} hint={`${k.activeAccounts} active accounts · ${k.pendingApplications} applying`} icon={<Users className="h-4 w-4" />} />
                <Stat label="Customer deposits" value={fmtMoney(k.customerDeposits, cur)} hint="Held for customers, safeguarded" icon={<Landmark className="h-4 w-4" />} tone="blue" />
                <Stat label="Institutional capital" value={fmtMoney(k.institutionalCapital, cur)} hint={`Lending capacity ${fmtMoney(k.lendingCapacity, cur)}`} icon={<Vault className="h-4 w-4" />} tone="gold" />
                <Stat label="Liquidity position" value={fmtMoney(k.availableLiquidity, cur)} hint={`Own cash. Liquid assets are ${pct(k.liquidityRatioBps, 0)} of customer deposits`} icon={<Wallet className="h-4 w-4" />} tone="slate" />
                <Stat label="Outstanding loans" value={fmtMoney(k.outstandingLoans, cur)} hint={k.outstandingLoans ? `${pct(Math.round((k.portfolioAtRisk30 / k.outstandingLoans) * 10000), 1)} is over 30 days late` : 'No loans yet'} icon={<HandCoins className="h-4 w-4" />} tone={k.portfolioAtRisk30 > 0 ? 'red' : 'teal'} />
                <Stat label="Loan repayments received" value={fmtMoney(k.loanRepayments, cur)} hint="Principal and interest, all time" icon={<ArrowDownToLine className="h-4 w-4" />} />
                <Stat label="Total deposits" value={fmtMoney(k.totalDeposits, cur)} hint={`${fmtMoney(k.depositsThisMonth, cur)} this month`} icon={<ArrowDownToLine className="h-4 w-4" />} />
                <Stat label="Total withdrawals" value={fmtMoney(k.totalWithdrawals, cur)} hint={`${fmtMoney(k.withdrawalsThisMonth, cur)} this month`} icon={<ArrowUpFromLine className="h-4 w-4" />} tone="slate" />
                <Stat label="Total transfers" value={fmtMoney(k.totalTransfers, cur)} hint={`${fmtMoney(k.transfersThisMonth, cur)} this month`} icon={<ArrowLeftRight className="h-4 w-4" />} tone="blue" />
                <Stat label="Revenue from charges" value={fmtMoney(k.chargeRevenueThisMonth, cur)} hint={`This month. All time ${fmtMoney(k.chargeRevenueTotal, cur)}`} icon={<Activity className="h-4 w-4" />} />
                <Stat label="Loan interest earned" value={fmtMoney(k.interestIncomeThisMonth, cur)} hint="This month" icon={<TrendingUp className="h-4 w-4" />} tone="gold" />
                <Stat label="Operating expenses" value={fmtMoney(k.operatingExpensesThisMonth, cur)} hint="This month, paid from own funds" icon={<Receipt className="h-4 w-4" />} tone="slate" />
                <Stat label="Pending transactions" value={String((d.pending.deposits ?? 0) + (d.pending.withdrawals ?? 0))} hint={`${d.pending.deposits} deposits · ${d.pending.withdrawals} withdrawals`} icon={<ClipboardCheck className="h-4 w-4" />} tone="gold" />
                <Stat label="Pending loan applications" value={String(d.pending.loanApplications ?? 0)} hint="Waiting for a step" icon={<HandCoins className="h-4 w-4" />} tone="blue" />
                <Stat label="Suspicious activities" value={String(d.pending.suspiciousAlerts ?? 0)} hint="Open compliance alerts" icon={<Siren className="h-4 w-4" />} tone={d.pending.suspiciousAlerts > 0 ? 'red' : 'teal'} />
                <Stat label="Safeguarding position" value={k.safeguardingSurplus === 0 ? 'Fully backed' : `${fmtMoney(k.safeguardingSurplus, cur)} spare`} hint="Customer money held apart from own funds" icon={<ShieldCheck className="h-4 w-4" />} tone="blue" />
              </div>

              <div className="grid gap-5 lg:grid-cols-3">
                <Card className="lg:col-span-2">
                  <CardHeader title="Money moving, month by month" subtitle="Deposits, withdrawals, loans paid out and repaid" />
                  <div className="h-72 px-2 pb-4 pt-2">
                    <ResponsiveContainer>
                      <BarChart data={d.monthly} margin={{ left: 4, right: 12 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke={c.grid} vertical={false} />
                        <XAxis dataKey="month" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                        <YAxis tickFormatter={axis} tick={{ fontSize: 12 }} tickLine={false} axisLine={false} width={70} />
                        <Tooltip formatter={(v) => fmtMoney(Number(v), cur)} cursor={{ fill: c.cursor }} />
                        <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                        <Bar dataKey="deposits" name="Deposits" fill={c.brand} radius={[4, 4, 0, 0]} />
                        <Bar dataKey="withdrawals" name="Withdrawals" fill={c.navy} radius={[4, 4, 0, 0]} />
                        <Bar dataKey="disbursed" name="Loans paid out" fill={c.gold} radius={[4, 4, 0, 0]} />
                        <Bar dataKey="repaid" name="Repaid" fill={c.brandLight} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
                <Card>
                  <CardHeader title="Loan book by arrears" subtitle="Principal outstanding" />
                  {d.loanBuckets.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-400">No active loans.</p> : (
                    <div className="h-72">
                      <ResponsiveContainer>
                        <PieChart>
                          <Pie data={d.loanBuckets} dataKey="principal" nameKey="bucket" innerRadius={55} outerRadius={90} paddingAngle={3}>
                            {d.loanBuckets.map((b: any) => <Cell key={b.bucket} fill={bucketColor[b.bucket] ?? '#94a3b8'} />)}
                          </Pie>
                          <Tooltip formatter={(v, n) => [fmtMoney(Number(v), cur), humanize(String(n))]} />
                          <Legend iconType="circle" formatter={(v) => humanize(String(v))} wrapperStyle={{ fontSize: 12 }} />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </Card>
              </div>

              <div className="grid gap-5 lg:grid-cols-2">
                <Card>
                  <CardHeader title="Revenue and expenses" subtitle="Income earned and costs incurred each month" />
                  <div className="h-60 px-2 pb-4 pt-2">
                    <ResponsiveContainer>
                      <BarChart data={d.monthly} margin={{ left: 4, right: 12 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke={c.grid} vertical={false} />
                        <XAxis dataKey="month" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                        <YAxis tickFormatter={axis} tick={{ fontSize: 12 }} tickLine={false} axisLine={false} width={70} />
                        <Tooltip formatter={(v) => fmtMoney(Number(v), cur)} cursor={{ fill: c.cursor }} />
                        <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                        <Bar dataKey="income" name="Revenue" fill={c.brand} radius={[4, 4, 0, 0]} />
                        <Bar dataKey="expenses" name="Expenses" fill="#dc4a3d" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              <Card>
                  <CardHeader title="Deposits, recent weeks" />
                <div className="h-56 px-2 pb-4 pt-2">
                  <ResponsiveContainer>
                    <AreaChart data={d.dailyDeposits} margin={{ left: 4, right: 12 }}>
                      <defs><linearGradient id="dep" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={c.brand} stopOpacity={0.35} /><stop offset="100%" stopColor={c.brand} stopOpacity={0} /></linearGradient></defs>
                      <CartesianGrid strokeDasharray="3 3" stroke={c.grid} vertical={false} />
                      <XAxis dataKey="day" tickFormatter={(v) => fmtDate(v).slice(0, 6)} tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                      <YAxis tickFormatter={axis} tick={{ fontSize: 12 }} tickLine={false} axisLine={false} width={70} />
                      <Tooltip formatter={(v) => fmtMoney(Number(v), cur)} labelFormatter={(l) => fmtDate(String(l))} />
                      <Area type="monotone" dataKey="deposits" name="Deposits" stroke={c.brand} strokeWidth={2.5} fill="url(#dep)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </Card>
              </div>
            </div>
          );
        }}
      </Async>
    </>
  );
}
