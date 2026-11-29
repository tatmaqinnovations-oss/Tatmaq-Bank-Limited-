import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Banknote, Landmark, Receipt, ShieldCheck } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDate, fmtMoney, humanize, pct, toMinor, type Currency } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, Field, Input, KV, Modal, MoneyInput, PageHeader, Select, Stat } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { CurrencyTabs } from './parts';

export function FundPage() {
  const { can } = useAuth();
  const [cur, setCur] = useState<Currency>('USD');
  const q = useQuery({ queryKey: ['admin-fund', cur], queryFn: () => get<{ summary: any; movements: any[]; categories: Array<{ code: string; name: string }> }>(`/admin/fund/summary?currency=${cur}`) });
  const settings = useQuery({ queryKey: ['admin-settings'], queryFn: () => get<any>('/admin/settings') });
  const [dialog, setDialog] = useState<null | 'contribute' | 'expense'>(null);

  return (
    <>
      <PageHeader title="Common fund" subtitle="The company's own money. Customer deposits are held separately and never count as capital."
        actions={<>
          <CurrencyTabs value={cur} onChange={setCur} />
          {can('fund.contribute') && <Button variant="outline" icon={<Landmark className="h-4 w-4" />} onClick={() => setDialog('contribute')}>Record contribution</Button>}
          {can('fund.expense') && <Button variant="outline" icon={<Receipt className="h-4 w-4" />} onClick={() => setDialog('expense')}>Record expense</Button>}
        </>} />
      <Async q={q}>
        {({ summary: s, movements, categories }) => {
          const policy = settings.data?.fund;
          const lowLiquidity = policy && s.liquidityRatioBps < policy.liquidityStopBps;
          return (
            <div className="space-y-5">
              {lowLiquidity && <Banner tone="error" title="Liquidity is below the lending stop level">New loans are blocked until liquid assets recover to {pct(policy.liquidityStopBps, 0)} of customer deposits.</Banner>}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Total own funds" value={fmtMoney(s.totalFundBalance, cur)} hint={`Contributions ${fmtMoney(s.totalContributions, cur)}`} icon={<Landmark className="h-4 w-4" />} />
                <Stat label="Available for lending" value={fmtMoney(s.availableInstitutionalCapital, cur)} hint={`Ceiling ${fmtMoney(s.lendingLimit, cur)}`} icon={<Banknote className="h-4 w-4" />} tone="gold" />
                <Stat label="Lent out" value={fmtMoney(s.outstandingLoans, cur)} hint={`Approved but unpaid ${fmtMoney(s.approvedCommitments, cur)}`} icon={<Receipt className="h-4 w-4" />} tone="blue" />
                <Stat label="Own cash on hand" value={fmtMoney(s.availableLiquidity, cur)} hint={`Liquid assets ${pct(s.liquidityRatioBps, 0)} of customer deposits`} icon={<ShieldCheck className="h-4 w-4" />} tone="slate" />
              </div>
              <div className="grid gap-5 lg:grid-cols-3">
                <Card><CardHeader title="Where the fund came from" /><div className="px-5 pb-3"><KV rows={[['Capital from the company', fmtMoney(s.equity.institutionalCapital, cur)], ['Member contributions', fmtMoney(s.equity.memberContributions, cur)], ['Earnings kept from earlier periods', fmtMoney(s.equity.retainedPrior, cur)], ['Result this period', fmtMoney(s.equity.currentResult, cur)], ['Total equity', <b key="e">{fmtMoney(s.equity.totalEquity, cur)}</b>]]} /></div></Card>
                <Card>
                  <CardHeader title="Customer money is kept apart" icon={<ShieldCheck className="h-[18px] w-[18px]" />} />
                  <div className="px-5 pb-3"><KV rows={[['Owed to customers', fmtMoney(s.customerDeposits, cur)], ['Held in the safeguarded account', fmtMoney(s.safeguardedCash, cur)], ['Surplus or shortfall', s.safeguardingSurplus === 0 ? <Badge key="s" tone="green">Fully backed</Badge> : fmtMoney(s.safeguardingSurplus, cur)], ['Lend customer deposits?', <Badge key="d" tone={s.depositFundedLending ? 'red' : 'green'}>{s.depositFundedLending ? 'Enabled' : 'No'}</Badge>]]} /></div>
                  <p className="px-5 pb-4 text-xs text-ink-400">An end-of-day sweep tops the safeguarded account up from own cash, or releases any surplus. Loans are paid only from the company's own money.</p>
                </Card>
                <Card>
                  <CardHeader title="Lending guardrails" />
                  <div className="px-5 pb-3"><KV rows={[['Loans may not exceed', policy ? `${(policy.maxLoansToOwnFundsX100 / 100).toFixed(2)}x own funds` : '-'], ['Liquidity warning below', policy ? pct(policy.liquidityInternalBps, 0) : '-'], ['Stop new loans below', policy ? pct(policy.liquidityStopBps, 0) : '-'], ['Legal minimum', policy ? pct(policy.liquidityLegalBps, 0) : '-'], ['Loans over 30 days late', fmtMoney(s.portfolioAtRisk30, cur)], ['Overdraft facilities authorised', `${fmtMoney(s.overdrafts.authorised, cur)} on ${s.overdrafts.facilities} account${s.overdrafts.facilities === 1 ? '' : 's'}`], ['Overdrafts in use today', fmtMoney(s.overdrafts.inUse, cur)]]} /></div>
                  <p className="px-5 pb-4 text-xs text-ink-400">Change these under Settings and go-live.</p>
                </Card>
              </div>
              <Card>
                <CardHeader title="Recent fund movements" subtitle="Contributions, expenses, sweeps and write-offs" />
                {movements.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-400">Nothing yet.</p> : (
                  <ul className="divide-y divide-ink-100">{movements.map((m) => <li key={m.id} className="flex items-center justify-between gap-3 px-5 py-3"><div className="min-w-0"><p className="truncate text-sm font-semibold">{m.description}</p><p className="text-xs text-ink-400">{m.reference} · {fmtDate(m.business_date)} · {humanize(m.entry_type)}</p></div><b className="shrink-0 tabular-nums">{fmtMoney(Number(m.amount), cur)}</b></li>)}</ul>
                )}
              </Card>
              {dialog === 'contribute' && <ContributeModal currency={cur} onClose={() => setDialog(null)} />}
              {dialog === 'expense' && <ExpenseModal currency={cur} categories={categories} onClose={() => setDialog(null)} />}
            </div>
          );
        }}
      </Async>
    </>
  );
}

function ContributeModal({ currency, onClose }: { currency: Currency; onClose: () => void }) {
  const [kind, setKind] = useState('CAPITAL');
  const [amount, setAmount] = useState('');
  const [source, setSource] = useState('');
  const [evidence, setEvidence] = useState('');
  const minor = toMinor(amount);
  const save = useAction(() => post('/admin/fund/contribute', { kind, amount: minor, currency, source, evidenceRef: evidence }), { success: 'Sent for approval. It joins the fund once a second person approves.', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Record a contribution" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={!minor || source.trim().length < 2 || evidence.trim().length < 2} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">Only money that has actually arrived in the company's own account belongs here. Quote the bank reference as evidence.</Banner>
        <Field label="What kind?"><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="CAPITAL">Capital from the company or its owners</option><option value="MEMBER_CONTRIBUTION">Member contribution</option><option value="BORROWING">Borrowing from a lender</option></Select></Field>
        <Field label={`Amount (${currency})`}><MoneyInput value={amount} onChange={setAmount} currency={currency} /></Field>
        <Field label="Who it came from"><Input value={source} onChange={(e) => setSource(e.target.value)} /></Field>
        <Field label="Evidence reference" hint="Bank statement line, deposit slip or agreement number"><Input value={evidence} onChange={(e) => setEvidence(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function ExpenseModal({ currency, categories, onClose }: { currency: Currency; categories: Array<{ code: string; name: string }>; onClose: () => void }) {
  const [category, setCategory] = useState(categories[0]?.code ?? '');
  const [amount, setAmount] = useState('');
  const [payee, setPayee] = useState('');
  const [description, setDescription] = useState('');
  const minor = toMinor(amount);
  const save = useAction(() => post('/admin/fund/expense', { category, amount: minor, currency, payee, description }), { success: 'Sent for approval. It is paid from own cash once a second person approves.', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Record an expense" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={!minor || payee.trim().length < 2 || description.trim().length < 3} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">Expenses are paid from the company's own cash only, never from customer money.</Banner>
        <Field label="Category"><Select value={category} onChange={(e) => setCategory(e.target.value)}>{categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</Select></Field>
        <Field label={`Amount (${currency})`}><MoneyInput value={amount} onChange={setAmount} currency={currency} /></Field>
        <Field label="Paid to"><Input value={payee} onChange={(e) => setPayee(e.target.value)} /></Field>
        <Field label="What for"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
