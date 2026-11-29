import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { fmtDate, fmtMoney, humanize, monthRange, type Currency } from '../lib/format';
import { useAuth } from '../state/auth';
import { Card, CardHeader, Tabs, cx } from './ui';
import { Async } from './shared';

type Preset = 'month' | 'last' | 'quarter';

const KIND: Record<string, string> = {
  DEPOSIT: 'Deposits', TRANSFER: 'Transfers between customers', SAVINGS_FUNDING: 'Moved between your own accounts', EARLY_CLOSURE: 'Fixed deposit closed early', MATURITY_PAYOUT: 'Fixed deposit matured',
  LOAN_DISBURSEMENT: 'Loan paid out to you', LOAN_REPAYMENT: 'Loan repayments', WITHDRAWAL: 'Withdrawals', CARD_PURCHASE: 'Card payments', INTEREST_PAYMENT: 'Interest paid', CHARGES: 'Charges and fees',
  REVERSAL: 'Corrections', ADJUSTMENT: 'Adjustments',
};

/**
 * The six figures for any period, taken from the same ledger as the statement: opening balance, deposits, withdrawals, interest earned,
 * charges and closing balance, with what each is made of. Used for customers (`/me`) and for staff looking at an account (`/admin`).
 */
export function PeriodSummary({ accountId, base }: { accountId: number | string; base: '/me' | '/admin' }) {
  const { me } = useAuth();
  const today = me?.businessDate ?? new Date().toISOString().slice(0, 10);
  const [preset, setPreset] = useState<Preset>('month');
  const [from, to] = preset === 'month' ? [monthRange(today, 0)[0], today] : preset === 'last' ? monthRange(today, 1) : [monthRange(today, 2)[0], today];
  const q = useQuery({ queryKey: ['period-summary', base, accountId, from, to], queryFn: () => get<any>(`${base}/accounts/${accountId}/summary?from=${from}&to=${to}`) });

  return (
    <Card>
      <CardHeader title="Period summary" subtitle={`${fmtDate(from)} to ${fmtDate(to)}`} />
      <div className="px-5 pt-4"><Tabs<Preset> value={preset} onChange={setPreset} tabs={[{ id: 'month', label: 'This month' }, { id: 'last', label: 'Last month' }, { id: 'quarter', label: 'Last 3 months' }]} /></div>
      <Async q={q}>
        {(d) => {
          const cur = d.currency as Currency;
          const lines: Array<{ label: string; value: number; sign: '' | '+' | '-'; strong?: boolean; tone?: string; parts?: Array<[string, number]> }> = [
            { label: 'Opening balance', value: d.openingBalance, sign: '' },
            { label: 'Deposits and money received', value: d.deposits, sign: '+', tone: 'text-emerald-600', parts: d.breakdown.filter((b: any) => b.moneyIn > 0 && b.kind !== 'INTEREST_PAYMENT').map((b: any) => [KIND[b.kind] ?? humanize(b.kind), b.moneyIn]) },
            { label: 'Withdrawals and money sent', value: d.withdrawals, sign: '-', parts: d.breakdown.filter((b: any) => b.moneyOut > 0 && b.kind !== 'CHARGES').map((b: any) => [KIND[b.kind] ?? humanize(b.kind), b.moneyOut]) },
            { label: 'Interest earned', value: d.interestEarned, sign: '+', tone: 'text-gold-600' },
            { label: 'Charges', value: d.charges, sign: '-', parts: d.breakdown.filter((b: any) => b.kind === 'CHARGES').map((b: any) => ['Fees and levies you were charged', b.moneyOut]) },
            { label: 'Closing balance', value: d.closingBalance, sign: '', strong: true },
          ];
          return (
            <dl className="p-5">
              {lines.map((l) => (
                <div key={l.label} className={cx('border-b border-ink-100 py-3 last:border-0', l.strong && 'rounded-xl bg-brand-50/60 px-3 font-extrabold')}>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className={cx('text-sm', l.strong ? 'text-ink' : 'text-ink-500')}>{l.label}</dt>
                    <dd className={cx('tabular-nums', l.strong ? 'text-xl' : 'font-bold', l.tone)}>{l.sign === '-' && l.value > 0 ? '-' : l.sign === '+' && l.value > 0 ? '+' : ''}{fmtMoney(l.value, cur)}</dd>
                  </div>
                  {l.parts && l.parts.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5 pl-3 text-xs text-ink-400">{l.parts.map(([k, v]) => <li key={k} className="flex justify-between"><span>{k}</span><span className="tabular-nums">{fmtMoney(v, cur)}</span></li>)}</ul>
                  )}
                </div>
              ))}
              {d.interestAccruedNotPaid !== null && <p className="mt-3 text-xs text-ink-400">Interest accrued but not yet paid: <b className="text-ink-600">{fmtMoney(d.interestAccruedNotPaid, cur)}</b>. It is paid into the account once approved.</p>}
            </dl>
          );
        }}
      </Async>
    </Card>
  );
}
