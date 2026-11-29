import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Lock, PiggyBank, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../state/auth';
import { get, newIdempotencyKey, post } from '../../lib/api';
import { fmtDate, fmtMicro, fmtMoney, humanize, pct, toMinor } from '../../lib/format';
import { Badge, Banner, Button, Card, DataTable, Empty, Field, Input, KV, Modal, MoneyInput, PageHeader, StatusBadge } from '../../components/ui';
import { Async, AccountSelect, StepUpModal, useAction } from '../../components/shared';

const daysLeft = (iso: string, today: string) => Math.max(0, Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000));

export function SavingsPage() {
  const { me, config } = useAuth();
  const savings = useQuery({ queryKey: ['savings'], queryFn: () => get<{ accounts: any[] }>('/me/savings') });
  const products = useQuery({ queryKey: ['savings-products'], queryFn: () => get<{ products: any[] }>('/me/savings/products') });
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  const [opening, setOpening] = useState<any | null>(null);
  const [closing, setClosing] = useState<any | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const today = me?.businessDate ?? new Date().toISOString().slice(0, 10);

  return (
    <>
      <PageHeader title="Savings" subtitle="Put money aside and earn interest. Interest builds up every day, is checked by our team, then paid into your account." />
      <Async q={savings}>
        {({ accounts: list }) => (
          <div className="space-y-4">
            {list.length === 0 && <Card><Empty icon={<PiggyBank className="h-5 w-5" />} title="You have no savings accounts yet">Open one below. It takes seconds and you can add money any time.</Empty></Card>}
            {list.map((a) => (
              <Card key={a.id} className="overflow-hidden">
                <div className="flex flex-wrap items-start justify-between gap-4 p-5">
                  <div>
                    <p className="flex items-center gap-2 text-sm font-bold text-ink-500">{a.category === 'FIXED_TERM' ? <Lock className="h-4 w-4" /> : <PiggyBank className="h-4 w-4" />}{a.nickname ?? a.productName}</p>
                    <p className="mt-1 font-display text-3xl font-bold tabular-nums tracking-tight">{fmtMoney(a.ledger, a.currency)}</p>
                    <p className="mt-0.5 text-xs text-ink-400">{a.accountNumber} · {a.currency}</p>
                  </div>
                  <div className="text-right">
                    <Badge tone="amber" className="text-sm">{pct(a.annualRateBps)} a year</Badge>
                    {a.maturityDate && <p className="mt-2 flex items-center justify-end gap-1.5 text-xs text-ink-500"><CalendarClock className="h-3.5 w-3.5" />{a.locked ? `Matures ${fmtDate(a.maturityDate)} · ${daysLeft(a.maturityDate, today)} days left` : `Matured ${fmtDate(a.maturityDate)}`}</p>}
                  </div>
                </div>
                {a.interestExplanation && <p className="border-t border-ink-100 px-5 py-3 text-xs leading-relaxed text-ink-500"><b className="text-ink-700">How your interest works.</b> {a.interestExplanation}</p>}
                <div className="grid grid-cols-2 gap-px bg-ink-100 sm:grid-cols-4">
                  {[
                    { l: 'Earning now', v: a.interest.accrued, h: 'Builds up daily' },
                    { l: 'Approved', v: a.interest.approvedForPayment, h: 'Waiting for payout' },
                    { l: 'Paid to you', v: a.interest.paid, h: 'Already in your account' },
                    { l: 'Forfeited', v: a.interest.forfeited, h: 'Lost on early closure' },
                  ].map((s) => <div key={s.l} className="bg-white px-5 py-3"><p className="text-[11px] font-bold uppercase tracking-wide text-ink-400">{s.l}</p><p className="font-extrabold tabular-nums">{fmtMoney(s.v, a.currency)}</p><p className="text-[11px] text-ink-300">{s.h}</p></div>)}
                </div>
                <div className="flex flex-wrap justify-end gap-2 border-t border-ink-100 px-5 py-3">
                  <Button size="sm" variant="outline" onClick={() => setDetail(a)}>Interest details</Button>
                  <Link to={`/app/accounts/${a.id}`}><Button size="sm" variant="outline">Transactions</Button></Link>
                  {a.category !== 'FIXED_TERM' && <Link to="/app/send"><Button size="sm" variant="outline">Move money</Button></Link>}
                  {a.category === 'FIXED_TERM' && a.locked && <Button size="sm" variant="ghost" onClick={() => setClosing(a)}>Close early</Button>}
                </div>
              </Card>
            ))}
          </div>
        )}
      </Async>

      <h2 className="mb-3 mt-8 flex items-center gap-2 text-lg font-extrabold"><Sparkles className="h-5 w-5 text-gold-500" /> Open a savings product</h2>
      <Async q={products}>
        {({ products: list }) => (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((p) => (
              <Card key={p.id} className="flex flex-col p-5">
                <div className="flex items-start justify-between"><Badge tone={p.category === 'FIXED_TERM' ? 'purple' : 'teal'}>{p.category === 'FIXED_TERM' ? `${p.termDays} days locked` : 'Flexible'}</Badge><span className="text-xs font-bold text-ink-400">{p.currency}</span></div>
                <p className="font-display mt-3 text-4xl font-bold tracking-tight text-brand-700">{pct(p.annualRateBps)}<span className="ml-1 text-sm font-semibold text-ink-400">a year</span></p>
                <p className="mt-1 text-sm font-bold">{p.name}</p>
                <p className="mt-1 flex-1 text-xs text-ink-400">{p.description} {p.minOpeningDeposit > 0 && <>Minimum {fmtMoney(p.minOpeningDeposit, p.currency)}.</>} {p.interestExplanation}{p.earlyWithdrawalPenaltyBps > 0 && ' Closing early forfeits interest.'}</p>
                <Button className="mt-4" variant="outline" full onClick={() => setOpening(p)}>Open this</Button>
              </Card>
            ))}
          </div>
        )}
      </Async>
      <p className="mt-4 text-xs text-ink-400">Rates are set by Tatmaq and can change; a change never reduces interest already earned. {config?.simulation ? 'Interest is a simulation figure while this system is not yet licensed.' : ''}</p>

      {detail && <InterestModal account={detail} onClose={() => setDetail(null)} />}
      {opening && <OpenModal product={opening} accounts={accounts.data?.accounts ?? []} onClose={() => setOpening(null)} />}
      {closing && <CloseModal fixed={closing} accounts={accounts.data?.accounts ?? []} onClose={() => setClosing(null)} />}
    </>
  );
}

function OpenModal({ product, accounts, onClose }: { product: any; accounts: any[]; onClose: () => void }) {
  const sources = accounts.filter((a) => a.currency === product.currency && a.status === 'ACTIVE' && a.category !== 'FIXED_TERM');
  const [fromId, setFromId] = useState<number | null>(sources[0]?.id ?? null);
  const [amount, setAmount] = useState(product.minOpeningDeposit ? String(product.minOpeningDeposit / 100) : '');
  const [nickname, setNickname] = useState('');
  const [pinStep, setPinStep] = useState(false);
  const minor = amount ? toMinor(amount) : 0;
  const needsMoney = product.category === 'FIXED_TERM';
  const valid = minor !== null && (!needsMoney || minor >= product.minOpeningDeposit) && (minor === 0 || (fromId !== null && minor >= product.minOpeningDeposit));

  const free = useAction(() => post('/me/savings/open', { productId: product.id, nickname: nickname || undefined }, newIdempotencyKey()), { success: 'Savings account opened', onSuccess: onClose });
  const body = { productId: product.id, fromAccountId: fromId ?? undefined, amount: minor || undefined, nickname: nickname || undefined };
  const go = () => (minor ? setPinStep(true) : void free.run());

  return (
    <>
      <Modal open={!pinStep} onClose={onClose} title={`Open ${product.name}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={go} loading={free.busy} disabled={!valid}>{minor ? 'Continue' : 'Open account'}</Button></>}>
        <div className="space-y-4">
          <Banner tone="info">{pct(product.annualRateBps)} a year, paid {humanize(product.payoutFrequency).toLowerCase()}.{product.termDays && ` Your money is locked for ${product.termDays} days.`}</Banner>
          <Field label={needsMoney ? 'Amount to lock away' : 'Starting amount'} optional={!needsMoney} error={minor === null ? 'Enter an amount like 100.00' : minor !== 0 && minor < product.minOpeningDeposit ? `Minimum is ${fmtMoney(product.minOpeningDeposit, product.currency)}` : undefined}>
            <MoneyInput value={amount} onChange={setAmount} currency={product.currency} />
          </Field>
          {(minor ?? 0) > 0 && <Field label="Take it from"><AccountSelect accounts={sources} value={fromId} onChange={setFromId} /></Field>}
          <Field label="Name this account" optional><Input maxLength={60} value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="Rainy day, School fees..." /></Field>
        </div>
      </Modal>
      <StepUpModal open={pinStep} onClose={() => setPinStep(false)} title="Confirm with your PIN" confirmLabel="Open and fund"
        summary={<p className="rounded-xl bg-ink-50 p-4 text-center text-sm">Move <b>{fmtMoney(minor ?? 0, product.currency)}</b> into <b>{product.name}</b></p>}
        run={(auth, key) => post('/me/savings/open', { ...body, ...auth }, key)} onDone={() => { setPinStep(false); onClose(); }} />
    </>
  );
}

function CloseModal({ fixed, accounts, onClose }: { fixed: any; accounts: any[]; onClose: () => void }) {
  const dest = accounts.filter((a) => a.currency === fixed.currency && a.status === 'ACTIVE' && a.category !== 'FIXED_TERM');
  const [toId, setToId] = useState<number | null>(dest[0]?.id ?? null);
  const [pinStep, setPinStep] = useState(false);
  return (
    <>
      <Modal open={!pinStep} onClose={onClose} title="Close this fixed deposit early?" footer={<><Button variant="ghost" onClick={onClose}>Keep it</Button><Button variant="danger" disabled={toId === null} onClick={() => setPinStep(true)}>Continue</Button></>}>
        <div className="space-y-4">
          <Banner tone="warn" title="You will lose the interest">Closing before {fmtDate(fixed.maturityDate)} gives up the {fmtMoney(fixed.interest.accrued, fixed.currency)} interest earned so far. You get your {fmtMoney(fixed.ledger, fixed.currency)} back in full.</Banner>
          <Field label="Pay it into"><AccountSelect accounts={dest} value={toId} onChange={setToId} /></Field>
        </div>
      </Modal>
      <StepUpModal open={pinStep} onClose={() => setPinStep(false)} title="Confirm early closure" confirmLabel="Close deposit"
        run={(auth, key) => post(`/me/savings/${fixed.id}/early-close`, { toAccountId: toId, ...auth }, key)} onDone={() => { setPinStep(false); onClose(); }} />
    </>
  );
}

function InterestModal({ account, onClose }: { account: any; onClose: () => void }) {
  const q = useQuery({ queryKey: ['interest', account.id], queryFn: () => get<any>(`/me/savings/${account.id}/interest`) });
  return (
    <Modal open onClose={onClose} wide title={`Interest on ${account.nickname ?? account.productName}`} footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <Async q={q}>
        {(d) => (
          <div className="space-y-5">
            <p className="text-sm leading-relaxed text-ink-600">{account.interestExplanation}</p>
            <KV rows={[['Rate', `${pct(d.annualRateBps)} a year`], ['Worked out on', d.method === 'MINIMUM_BALANCE' ? 'The lowest balance in the month' : "Each day's closing balance"], ['Days in a year', String(d.dayCount)],
              ['Accrued, not yet approved', fmtMoney(d.summary.accrued, d.currency)], ['Approved, waiting to be paid', fmtMoney(d.summary.approvedForPayment, d.currency)], ['Paid to you so far', fmtMoney(d.summary.paid, d.currency)]]} />
            {d.monthToDate && (
              <Banner tone="info" title="This month so far">
                Your lowest balance since {fmtDate(d.monthToDate.from)} is <b>{fmtMoney(d.monthToDate.lowestBalance, d.currency)}</b> over {d.monthToDate.days} days. If it stays there, this month would earn about <b>{fmtMoney(d.monthToDate.indicativeInterest, d.currency)}</b>. Interest for the month is calculated on its last day.
              </Banner>
            )}
            <div>
              <p className="mb-2 text-sm font-bold">{d.method === 'MINIMUM_BALANCE' ? 'Monthly interest calculations' : 'Recent daily interest'}</p>
              <DataTable rowKey={(r: any) => r.date} dense rows={d.accruals.slice(0, 31)} empty={<p className="text-sm text-ink-400">Nothing has accrued yet. Interest starts the first end of day after you fund the account.</p>} columns={[
                { key: 'd', header: 'Date', render: (r: any) => fmtDate(r.date) },
                { key: 'b', header: d.method === 'MINIMUM_BALANCE' ? 'Lowest balance' : 'Balance used', align: 'right', render: (r: any) => fmtMoney(r.balance, d.currency) },
                { key: 'i', header: 'Interest', align: 'right', render: (r: any) => fmtMicro(r.micro, d.currency) },
                { key: 's', header: 'Status', render: (r: any) => <StatusBadge status={r.status} /> },
              ]} />
              <p className="mt-2 text-xs text-ink-400">Amounts are shown to four decimals because daily interest is a fraction of a cent. Fractions are carried forward, so none is lost.</p>
            </div>
            {d.payments.length > 0 && (
              <div>
                <p className="mb-2 text-sm font-bold">Interest paid into this account</p>
                <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100">{d.payments.map((p: any) => <li key={p.reference} className="flex items-center justify-between px-4 py-2.5 text-sm"><span>{fmtDate(p.date)} <span className="text-xs text-ink-400">{p.reference}</span></span><b className="tabular-nums">{fmtMoney(p.amount, d.currency)}</b></li>)}</ul>
              </div>
            )}
          </div>
        )}
      </Async>
    </Modal>
  );
}
