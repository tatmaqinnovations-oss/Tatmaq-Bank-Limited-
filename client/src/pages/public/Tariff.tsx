import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import { fmtMoney, humanize, pct, type Currency } from '../../lib/format';
import { Badge, Banner, Card, CardHeader, DataTable, PageHeader, Tabs } from '../../components/ui';
import { Async } from '../../components/shared';
import { PublicShell } from '../../components/layout';
import { useAuth } from '../../state/auth';

/** Plain-English price of a fee row. */
export function describeFee(f: any): string {
  const cur = f.currency as Currency;
  const base = f.calc === 'FLAT' ? (f.flat_amount === 0 ? 'Free' : fmtMoney(f.flat_amount, cur)) : `${pct(f.percent_bps)} of the amount`;
  const extras = [f.free_per_month > 0 && `first ${f.free_per_month} each month free`, f.max_amount && `never more than ${fmtMoney(f.max_amount, cur)}`, f.exempt_amount_up_to > 0 && `free up to ${fmtMoney(f.exempt_amount_up_to, cur)}`].filter(Boolean);
  return extras.length ? `${base} (${extras.join(', ')})` : base;
}

const APPLIES: Record<string, string> = {
  TRANSFER: 'Transfers to other customers', WITHDRAWAL: 'Withdrawals', QR_PAYMENT: 'Card payments (paid by the merchant)', DEPOSIT: 'Deposits', CARD_ISSUE: 'Issuing a card', CARD_REPLACE: 'Replacing a card',
  ACCOUNT_MONTHLY: 'Keeping an account', STATEMENT: 'Statements', LOAN_PROCESSING: 'Loans', LOAN_LATE: 'Late payments', EARLY_CLOSURE: 'Closing a fixed deposit early',
};

export function TariffPage() {
  const { config } = useAuth();
  const q = useQuery({ queryKey: ['tariff'], queryFn: () => get<any>('/public/tariff') });
  const [cur, setCur] = useState<Currency>('USD');
  return (
    <PublicShell wide>
      <PageHeader title="Rates and charges" subtitle="Everything we charge and pay, in one place. We publish it so there are no surprises on your statement." />
      <Tabs<Currency> value={cur} onChange={setCur} tabs={[{ id: 'USD', label: 'US dollars' }, { id: 'ZWG', label: 'Zimbabwe Gold (ZiG)' }]} />
      <Async q={q}>
        {(d) => {
          const savings = d.savings.filter((p: any) => p.currency === cur && p.category !== 'CURRENT' && p.category !== 'BUSINESS');
          const everyday = d.savings.filter((p: any) => p.currency === cur && (p.category === 'CURRENT' || p.category === 'BUSINESS'));
          const loans = d.loans.filter((p: any) => p.currency === cur);
          const fees = d.fees.filter((f: any) => f.currency === cur && f.active !== false);
          const levies = d.levies.filter((l: any) => l.currency === cur);
          const limits = d.limits.filter((l: any) => l.currency === cur);
          return (
            <div className="space-y-5">
              <Banner tone="info" title="Our promises">{d.rules.note} {config?.simulation ? 'Interest and charges below are what this system is configured to apply. They are simulation figures until Tatmaq operates under a licence.' : config?.mode === 'SETUP' ? 'Interest and charges below are what Tatmaq plans to apply at launch. They are not an offer until Tatmaq goes live.' : 'Interest and charges below are what applies today.'}</Banner>

              <Card>
                <CardHeader title="Interest on savings" subtitle="Rates are per year. Interest builds up daily and is paid on the schedule shown." />
                <DataTable rowKey={(p: any) => p.id} rows={savings} columns={[
                  { key: 'n', header: 'Product', render: (p: any) => <div><p className="font-bold">{p.name}</p><p className="max-w-sm text-xs text-ink-400">{p.description}</p><p className="mt-1 max-w-sm text-xs text-ink-500">{p.interestExplanation}</p></div> },
                  { key: 'r', header: 'Interest', align: 'right', render: (p: any) => <Badge tone="amber" className="text-sm">{pct(p.annualRateBps)}</Badge> },
                  { key: 'p', header: 'Paid', hideOnMobile: true, render: (p: any) => humanize(p.payoutFrequency) },
                  { key: 'm', header: 'Minimum to open', align: 'right', hideOnMobile: true, render: (p: any) => (p.minOpeningDeposit ? fmtMoney(p.minOpeningDeposit, cur) : 'None') },
                  { key: 't', header: 'Access', render: (p: any) => (p.termDays ? `Locked ${p.termDays} days` : 'Withdraw any time') },
                ]} />
                <p className="border-t border-ink-100 px-5 py-3 text-xs text-ink-400">Everyday accounts ({everyday.map((p: any) => humanize(p.category)).join(', ')}) do not pay interest. Closing a fixed deposit early forfeits the interest it earned.</p>
              </Card>

              <Card>
                <CardHeader title="Loans" subtitle="The monthly rate applies to what you still owe, so interest falls as you repay." />
                <DataTable rowKey={(p: any) => p.id} rows={loans} columns={[
                  { key: 'n', header: 'Loan', render: (p: any) => <div><p className="font-bold">{p.name}</p><p className="max-w-xs text-xs text-ink-400">{p.description}</p></div> },
                  { key: 'r', header: 'Interest', align: 'right', render: (p: any) => <b>{pct(p.monthlyRateBps)} a month</b> },
                  { key: 'f', header: 'Admin fee', align: 'right', render: (p: any) => `${pct(p.adminFeeBps)} once` },
                  { key: 'c', header: 'All-in cost', align: 'right', render: (p: any) => <div><b>{pct(p.allInFromBps)} to {pct(p.allInToBps)}</b><p className="text-xs text-ink-400">a month, depending on the term</p></div> },
                  { key: 'a', header: 'Amount', align: 'right', hideOnMobile: true, render: (p: any) => `${fmtMoney(p.minAmount, cur)} to ${fmtMoney(p.maxFirstAmount, cur)}` },
                  { key: 't', header: 'Term', hideOnMobile: true, render: (p: any) => `${p.minTermMonths} to ${p.maxTermMonths} months` },
                ]} />
                <p className="border-t border-ink-100 px-5 py-3 text-xs text-ink-400">All-in cost means the interest and the admin fee together as one rate a month. It never exceeds {pct(d.lendingCeilingBps ?? 1000, 0)} a month, the Reserve Bank's ceiling. The rate is fixed for the whole loan. Before you apply we show the exact monthly payment, the total you will repay and the yearly cost (APR). Repayments plus other debts may not exceed 40% of your take-home pay. You can settle early at any time and pay interest only to the day you settle.</p>
              </Card>

              <Card>
                <CardHeader title="Everyday charges" />
                <DataTable rowKey={(f: any) => f.code} rows={fees} columns={[
                  { key: 'n', header: 'Service', render: (f: any) => <b>{f.name}</b> },
                  { key: 'p', header: 'Price', render: (f: any) => describeFee(f) },
                  { key: 'w', header: 'Applies to', hideOnMobile: true, render: (f: any) => APPLIES[f.applies_to] ?? humanize(f.applies_to) },
                ]} />
                {d.interestTax?.enabled && (
                  <div className="border-t border-ink-100 px-5 py-4 text-sm"><p className="mb-1 font-bold">Tax on savings interest</p><p className="text-ink-500">The law requires us to hold {pct(d.interestTax.rateBps, 0)} of interest back{d.interestTax.individualsOnly ? ' for individuals' : ''} and pay it to the Zimbabwe Revenue Authority. Your statement shows the amount.</p></div>
                )}
                {levies.length > 0 && (
                  <div className="border-t border-ink-100 px-5 py-4 text-sm"><p className="mb-1 font-bold">Government levies</p>{levies.map((l: any) => <p key={l.code} className="text-ink-500">{l.name}: {l.enabled ? `${pct(l.percent_bps)} of the amount, collected from the person sending the money and paid to the Zimbabwe Revenue Authority. It is a tax, not our charge, and nothing is collected on payments of US$5 or less.` : <>not collected by Tatmaq at present</>}</p>)}</div>
                )}
              </Card>

              <Card>
                <CardHeader title="Limits" subtitle="They rise as you verify more of your details." />
                <DataTable rowKey={(l: any) => l.tier} rows={limits} columns={[
                  { key: 't', header: 'Account level', render: (l: any) => <b>{humanize(l.tier)}</b> },
                  { key: 'b', header: 'Largest balance', align: 'right', render: (l: any) => fmtMoney(l.max_balance, cur) },
                  { key: 'x', header: 'One payment', align: 'right', hideOnMobile: true, render: (l: any) => fmtMoney(l.per_txn_limit, cur) },
                  { key: 'n', header: 'Smallest withdrawal', align: 'right', render: (l: any) => (l.min_withdrawal > 0 ? fmtMoney(l.min_withdrawal, cur) : 'None') },
                  { key: 'd', header: 'Withdraw a day', align: 'right', hideOnMobile: true, render: (l: any) => fmtMoney(l.daily_withdrawal, cur) },
                  { key: 'm', header: 'Withdraw a month', align: 'right', hideOnMobile: true, render: (l: any) => fmtMoney(l.monthly_withdrawal, cur) },
                ]} />
                <p className="border-t border-ink-100 px-5 py-3 text-xs text-ink-500">The smallest withdrawal does not apply when you take out everything in an account, which you can always do. Sending money to someone, or paying a merchant with your card, has no smallest amount.</p>
              </Card>
            </div>
          );
        }}
      </Async>
    </PublicShell>
  );
}
