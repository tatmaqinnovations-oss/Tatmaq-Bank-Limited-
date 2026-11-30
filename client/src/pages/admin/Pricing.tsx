import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Pencil, TriangleAlert } from 'lucide-react';
import { get, post, put } from '../../lib/api';
import { fmtMoney, fromMinor, pct, toMinor } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, Checkbox, DataTable, Field, Input, Modal, PageHeader } from '../../components/ui';
import { Async, useAction } from '../../components/shared';

const usd = (n: number) => fmtMoney(n, 'USD');
const FEE_STATUS: Record<string, { label: string; tone: 'green' | 'red' | 'slate' | 'amber' | 'blue' }> = {
  PROFIT: { label: 'Earns', tone: 'green' }, LOSS: { label: 'Loses on some sizes', tone: 'red' }, FREE_BY_LAW: { label: 'Free by law', tone: 'slate' }, FREE_BY_CHOICE: { label: 'No charge set', tone: 'amber' }, AT_COST: { label: 'At cost, by law', tone: 'blue' },
};
const KIND_WORDS: Record<string, string> = { TRANSFER: 'Transfers to other customers', WITHDRAWAL: 'Withdrawals', QR_PAYMENT: 'Card payments (paid by the merchant)', DEPOSIT: 'Deposits', CARD_ISSUE: 'Issuing a card', CARD_REPLACE: 'Replacing a card' };
const COST_LABELS: Array<[string, string, 'money' | 'bps']> = [
  ['smsCode', 'One-time code text message', 'money'], ['platformPerTransaction', 'Systems, per transaction', 'money'], ['staffVerifyDeposit', 'Staff time to verify a deposit', 'money'], ['staffPayout', 'Staff time to pay out a withdrawal', 'money'],
  ['physicalCard', 'Making and printing one card', 'money'], ['loanOrigination', 'Assessing and setting up a loan', 'money'], ['loanServicingPerMonth', 'Collecting and servicing a loan, per month', 'money'],
  ['costOfFundsAnnualBps', 'What the money lent costs us (% a year)', 'bps'], ['expectedLossBps', 'Loans never repaid (% of the amount lent)', 'bps'], ['minProfitPerLoan', 'Least every loan must earn', 'money'],
];

/** What every price earns, what the law lets us charge, and the cost assumptions behind both. */
export function PricingPage() {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['pricing-review'], queryFn: () => get<any>('/admin/pricing/review') });
  const [editing, setEditing] = useState<any | null>(null);
  return (
    <>
      <PageHeader title="Pricing and profit" subtitle="What every loan and every charge earns after what it costs us. Loan prices are held under the Reserve Bank's ceiling and above break-even; charges follow its caps." />
      <Async q={q}>
        {(d) => (
          <div className="space-y-5">
            <Findings d={d} />
            <Loans d={d} canEdit={can('loans.products')} onEdit={setEditing} />
            <Fees d={d} />
            <Savings d={d} />
            <Costs d={d} canEdit={can('fees.manage')} />
          </div>
        )}
      </Async>
      {editing && <LoanModal product={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function Findings({ d }: { d: any }) {
  const errors = d.findings.filter((f: any) => f.level === 'ERROR');
  const rest = d.findings.filter((f: any) => f.level !== 'ERROR');
  return (
    <div className="space-y-3">
      {errors.length > 0
        ? <Banner tone="error" title="These prices need fixing"><ul className="list-disc space-y-1 pl-5">{errors.map((f: any, i: number) => <li key={i}>{f.text}</li>)}</ul></Banner>
        : <Banner tone="success" title="Every loan price is lawful and earns a profit">The ceiling is {pct(d.capBps)} a month, interest and every fee together. Each loan product stays under it at every term it offers, and no loan it allows loses money.</Banner>}
      {rest.filter((f: any) => !/Every loan product/.test(f.text)).map((f: any, i: number) => <Banner key={i} tone={f.level === 'WARN' ? 'warn' : 'info'}>{f.text}</Banner>)}
    </div>
  );
}

function Loans({ d, canEdit, onEdit }: { d: any; canEdit: boolean; onEdit: (p: any) => void }) {
  return (
    <Card>
      <CardHeader title="Loan products" subtitle={`All-in means the interest and the admin fee together as one rate a month, which is what the ${pct(d.capBps, 0)} ceiling applies to.`} />
      <DataTable rowKey={(p: any) => p.id} rows={d.loans} columns={[
        { key: 'n', header: 'Product', render: (p: any) => <div><p className="font-bold">{p.name}</p><p className="text-xs text-ink-400">{p.active ? 'On offer' : 'Not on offer'} · {p.minTermMonths} to {p.maxTermMonths} months</p></div> },
        { key: 'r', header: 'Interest', align: 'right', render: (p: any) => <b>{pct(p.monthlyRateBps)} a month</b> },
        { key: 'f', header: 'Admin fee', align: 'right', hideOnMobile: true, render: (p: any) => `${pct(p.adminFeeBps)} once` },
        { key: 'a', header: 'All-in cost', align: 'right', render: (p: any) => <div><b>{pct(p.allInFromBps)} to {pct(p.allInToBps)}</b><p className={p.headroomBps < 30 ? 'text-xs font-bold text-red-600' : 'text-xs text-ink-400'}>{pct(Math.max(p.headroomBps, 0))} below the ceiling</p></div> },
        { key: 'm', header: 'Smallest loan', align: 'right', hideOnMobile: true, render: (p: any) => <div><b>{usd(p.minAmount)}</b><p className="text-xs text-ink-400">break-even {p.breakEvenPrincipal ? usd(p.breakEvenPrincipal) : 'never'}</p></div> },
        { key: 'x', header: '', align: 'right', render: (p: any) => canEdit && <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => onEdit(p)}>Change</Button> },
      ]} />
      <div className="space-y-4 border-t border-ink-100 p-5">
        <p className="text-sm font-bold">What a loan earns</p>
        {d.loans.filter((p: any) => p.active).map((p: any) => (
          <div key={p.id} className="overflow-x-auto">
            <p className="mb-1 text-xs font-semibold text-ink-500">{p.name}</p>
            <table className="w-full min-w-[34rem] text-left text-xs">
              <thead className="text-ink-400"><tr><th className="py-1 font-semibold">Loan</th><th className="font-semibold">Term</th><th className="text-right font-semibold">All-in a month</th><th className="text-right font-semibold">We earn</th><th className="text-right font-semibold">It costs us</th><th className="text-right font-semibold">Profit</th><th className="text-right font-semibold">Of the loan</th></tr></thead>
              <tbody className="divide-y divide-ink-100">
                {p.examples.map((e: any, i: number) => (
                  <tr key={i}><td className="py-1.5 font-semibold">{usd(e.principal)}</td><td>{e.termMonths} months</td><td className="text-right">{pct(e.allInMonthlyBps)}</td><td className="text-right">{usd(e.revenue)}</td><td className="text-right">{usd(e.costs)}</td><td className={e.profit < 0 ? 'text-right font-bold text-red-600' : 'text-right font-bold text-emerald-700'}>{usd(e.profit)}</td><td className="text-right">{pct(e.profitBps, 1)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        <p className="text-xs text-ink-400">Costs are the cost of the money lent, loans never repaid, and the work of making and collecting each loan, from the assumptions below.</p>
      </div>
    </Card>
  );
}

function Fees({ d }: { d: any }) {
  return (
    <Card>
      <CardHeader title="Charges and what each transaction costs us" subtitle="Where the law caps a charge or makes it free, the transaction still costs us something. It is paid for by the loans and charges that earn." />
      <DataTable rowKey={(f: any) => f.code} rows={d.fees.filter((f: any) => f.status !== 'FREE_BY_CHOICE' || ['TRANSFER', 'WITHDRAWAL', 'QR_PAYMENT'].includes(f.kind))} columns={[
        { key: 'n', header: 'Charge', render: (f: any) => <div><p className="font-bold">{f.name}</p><p className="text-xs text-ink-400">{KIND_WORDS[f.kind] ?? f.kind} · {f.price}</p></div> },
        { key: 'c', header: 'Costs us', align: 'right', hideOnMobile: true, render: (f: any) => usd(f.samples[0].cost) },
        { key: 's', header: 'We charge', render: (f: any) => (f.samples.length > 1 ? <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">{[f.samples[0], ...f.samples.filter((s: any) => [5000, 25_000].includes(s.amount) && s.amount !== f.samples[0].amount)].map((s: any) => <span key={s.amount}><span className="text-ink-400">on {usd(s.amount)}:</span> <b className={s.profit < 0 ? 'text-red-600' : s.profit > 0 ? 'text-emerald-700' : ''}>{usd(s.fee)}</b></span>)}</div> : <span className="text-xs text-ink-500">{usd(f.samples[0].fee)}</span>) },
        { key: 'b', header: 'Earns from', align: 'right', hideOnMobile: true, render: (f: any) => (f.breakEvenAmount ? usd(f.breakEvenAmount) : '-') },
        { key: 't', header: '', render: (f: any) => <Badge tone={FEE_STATUS[f.status]?.tone ?? 'slate'}>{FEE_STATUS[f.status]?.label ?? f.status}</Badge> },
      ]} />
      <p className="border-t border-ink-100 px-5 py-3 text-xs text-ink-400">Prices are changed on <b>Charges and limits</b>, with a second person's approval. "Earns from" is the smallest transaction on which the charge covers its cost.</p>
    </Card>
  );
}

function Savings({ d }: { d: any }) {
  const usdRates = d.savings.filter((s: any) => s.currency === 'USD');
  return (
    <Card>
      <CardHeader title="Interest we pay on savings" subtitle="The Reserve Bank sets the lowest rate we may pay. This is a cost, paid for by what the money earns." />
      <div className="grid gap-4 p-5 sm:grid-cols-2">
        <div>
          <p className="text-sm font-bold">US dollar products</p>
          <ul className="mt-2 space-y-1 text-sm">{usdRates.map((s: any) => <li key={s.code} className="flex justify-between gap-3"><span className="text-ink-600">{s.name}</span><b>{pct(s.annualRateBps)} a year</b></li>)}</ul>
        </div>
        <div className="rounded-xl bg-ink-50 p-4 text-sm text-ink-600">
          <p className="font-bold text-ink">Against what loans earn</p>
          <p className="mt-1">The best loan rate is {pct(d.spread.bestLoanMonthlyBps)} a month. The dearest savings rate is {pct(d.spread.dearestDepositAnnualBps)} a year, about {pct(Math.round(d.spread.dearestDepositAnnualBps / 12))} a month.</p>
          <p className="mt-2">{d.spread.depositFundedLending ? 'Deposit-funded lending is switched on, so customers\' deposits are working at the loan rates.' : 'Deposits are not used for lending at present, so savings interest is paid out of what loans, charges and merchant fees earn. Once your deposit-taking licence is recorded you can switch on deposit-funded lending under Settings.'}</p>
        </div>
      </div>
    </Card>
  );
}

function Costs({ d, canEdit }: { d: any; canEdit: boolean }) {
  const qc = useQueryClient();
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(COST_LABELS.map(([k, , t]) => [k, t === 'bps' ? String(d.costs[k] / 100) : fromMinor(d.costs[k])])));
  const body = () => Object.fromEntries(COST_LABELS.map(([k, , t]) => [k, t === 'bps' ? Math.round(Number(v[k]) * 100) : (toMinor(v[k] ?? '') ?? NaN)]));
  const bad = Object.values(body()).some((x) => Number.isNaN(x));
  const save = useAction(() => put('/admin/pricing/costs', body()), { success: 'Cost assumptions saved', onSuccess: () => qc.invalidateQueries({ queryKey: ['pricing-review'] }) });
  return (
    <Card>
      <CardHeader title="Cost assumptions" subtitle="What it costs Tatmaq to serve customers, in US dollars. The starting figures are estimates: replace them with your own, and everything above recalculates." />
      <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-3">
        {COST_LABELS.map(([k, label]) => <Field key={k} label={label}><Input inputMode="decimal" value={v[k]} disabled={!canEdit} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>)}
      </div>
      {canEdit && <div className="flex items-center justify-between gap-3 border-t border-ink-100 px-5 py-3"><p className="text-xs text-ink-400">Changes are recorded in the audit trail.</p><Button loading={save.busy} disabled={bad} onClick={() => save.run()}>Save assumptions</Button></div>}
    </Card>
  );
}

function LoanModal({ product, onClose }: { product: any; onClose: () => void }) {
  const [rate, setRate] = useState(String(product.monthlyRateBps / 100));
  const [fee, setFee] = useState(String(product.adminFeeBps / 100));
  const [min, setMin] = useState(fromMinor(product.minAmount));
  const [first, setFirst] = useState(fromMinor(product.maxFirstAmount));
  const [minT, setMinT] = useState(String(product.minTermMonths));
  const [maxT, setMaxT] = useState(String(product.maxTermMonths));
  const [active, setActive] = useState<boolean>(product.active);
  const changes = { monthlyRateBps: Math.round(Number(rate) * 100), adminFeeBps: Math.round(Number(fee) * 100), minAmount: toMinor(min) ?? 0, maxFirstAmount: toMinor(first) ?? 0, minTermMonths: Number(minT), maxTermMonths: Number(maxT), active };
  const save = useAction(() => post('/admin/loans/products/propose', { code: product.code, changes }), { success: 'Sent for approval', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} wide title={`Change: ${product.name}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="info" title="Checked before anyone is asked to approve">The system refuses a price whose interest and fee together pass the Reserve Bank's ceiling at any term offered, or under which a loan the product allows would lose money. A second Super Administrator must approve the change, and it is checked again then. Existing loans keep their agreed price.</Banner>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Interest (% a month)" hint="Charged on what is still owed"><Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></Field>
          <Field label="Admin fee (% once)" hint="Taken from the amount lent"><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></Field>
          <Field label="Smallest loan (US$)"><Input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
          <Field label="Largest first loan (US$)"><Input inputMode="decimal" value={first} onChange={(e) => setFirst(e.target.value)} /></Field>
          <Field label="Shortest term (months)"><Input inputMode="numeric" value={minT} onChange={(e) => setMinT(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="Longest term (months)"><Input inputMode="numeric" value={maxT} onChange={(e) => setMaxT(e.target.value.replace(/\D/g, ''))} /></Field>
        </div>
        <Checkbox checked={active} onChange={setActive}>Offer this product</Checkbox>
      </div>
    </Modal>
  );
}
