import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, CheckCircle2, CreditCard, FlaskConical, Landmark } from 'lucide-react';
import { get, post, put } from '../../lib/api';
import { fmtDate, fmtMoney, humanize, toMinor, type Currency } from '../../lib/format';
import { Badge, Banner, Button, Card, CardHeader, Checkbox, DataTable, Field, Input, MoneyInput, PageHeader, Select, toast } from '../../components/ui';
import { Async, errMsg, useAction } from '../../components/shared';
import { useAuth } from '../../state/auth';

export function SimulationPage() {
  const { me, config } = useAuth();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['admin-settings'], queryFn: () => get<any>('/admin/settings') });
  const deposits = useQuery({ queryKey: ['admin-deposits'], queryFn: () => get<{ deposits: any[] }>('/admin/deposits?status=PENDING_VERIFICATION') });
  const cards = useQuery({ queryKey: ['admin-cards', 'ACTIVE'], queryFn: () => get<{ cards: any[] }>('/admin/cards?status=ACTIVE') });
  const advance = useAction((days: number) => post<{ ran: string[]; businessDate: string }>('/admin/sim/advance', { days }), { success: (r) => `Moved forward ${r.ran.length} day(s) to ${fmtDate(r.businessDate)}. Interest, instalments and reminders were processed.` });
  const auto = useAction((enabled: boolean) => put('/admin/sim/auto-advance', { enabled }), { success: 'Saved' });
  const confirm = useAction((id: number) => post(`/admin/sim/deposits/${id}/confirm`), { success: 'The simulated channel confirmed the deposit' });

  const [ex, setEx] = useState({ currency: 'USD' as Currency, direction: 'DEBIT', amount: '', description: '' });
  const exMinor = toMinor(ex.amount);
  const inject = useAction(() => post('/admin/sim/statement-exception', { currency: ex.currency, direction: ex.direction, amount: exMinor, description: ex.description }), { success: 'A bank statement line with no matching entry was added. Find it under Reconciliation.', onSuccess: () => setEx({ ...ex, amount: '', description: '' }) });

  const [cardId, setCardId] = useState('');
  const [amount, setAmount] = useState('10.00');
  const [merchant, setMerchant] = useState('Test merchant');
  const [kind, setKind] = useState('PURCHASE');
  const [result, setResult] = useState<{ approved: boolean; reason?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const aMinor = toMinor(amount);
  const authorise = async () => {
    setBusy(true);
    try { setResult(await post('/admin/sim/card-authorise', { cardId: Number(cardId), amount: aMinor, merchant, kind })); await qc.invalidateQueries(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };

  if (!config?.simulation) return <Banner tone="warn" title="Simulation tools are off">They are only available while the system is in simulation mode.</Banner>;

  return (
    <>
      <PageHeader title="Simulation tools" subtitle="Practice and test safely. These controls exist only in simulation mode and are removed from live operation." actions={<Badge tone="amber"><FlaskConical className="h-3.5 w-3.5" />Simulation only</Badge>} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Time" subtitle="Move the business date forward to see interest build up, instalments fall due, loans go overdue and statements close." icon={<CalendarPlus className="h-[18px] w-[18px]" />} />
          <div className="space-y-4 p-5">
            <p className="text-sm text-ink-500">Today in the system is <b className="text-ink">{fmtDate(me?.businessDate)}</b>.</p>
            <div className="flex flex-wrap gap-2">{[1, 7, 30].map((d) => <Button key={d} variant="outline" loading={advance.busy} onClick={() => advance.run(d)}>+ {d} day{d > 1 ? 's' : ''}</Button>)}</div>
            <Async q={settings}>{(s) => <Checkbox checked={!!s.autoAdvance} onChange={(v) => auto.run(v)}>Follow the real calendar: run end-of-day automatically each real day</Checkbox>}</Async>
            <Banner tone="info">Each day runs the full end-of-day process: accruing interest, raising instalments, applying arrears, provisioning, month-end runs and the safeguarding sweep.</Banner>
          </div>
        </Card>

        <Card>
          <CardHeader title="Payment channel" subtitle="Pretend the mobile money or bank has confirmed a deposit." icon={<CheckCircle2 className="h-[18px] w-[18px]" />} />
          <Async q={deposits}>
            {({ deposits: list }) => (
              <DataTable rowKey={(d: any) => d.id} dense rows={list.filter((d) => d.channel !== 'CASH_OFFICE')} empty={<p className="px-5 pb-6 text-sm text-ink-400">No deposits are waiting for the channel.</p>} columns={[
                { key: 'c', header: 'Deposit', render: (d: any) => <div><p className="font-bold">{d.customerName}</p><p className="text-xs text-ink-400">{d.reference} · {humanize(d.channel)}</p></div> },
                { key: 'a', header: 'Amount', align: 'right', render: (d: any) => fmtMoney(d.amount, d.currency) },
                { key: 'x', header: '', align: 'right', render: (d: any) => <Button size="sm" variant="gold" loading={confirm.busy} onClick={() => confirm.run(d.id)}>Confirm</Button> },
              ]} />
            )}
          </Async>
        </Card>

        <Card>
          <CardHeader title="Bank statement exception" subtitle="Add a statement line that has no matching entry, to practise reconciliation." icon={<Landmark className="h-[18px] w-[18px]" />} />
          <div className="space-y-3 p-5">
            <div className="grid grid-cols-2 gap-3"><Field label="Currency"><Select value={ex.currency} onChange={(e) => setEx({ ...ex, currency: e.target.value as Currency })}><option value="USD">US dollars</option><option value="ZWG">ZiG</option></Select></Field><Field label="Direction"><Select value={ex.direction} onChange={(e) => setEx({ ...ex, direction: e.target.value })}><option value="DEBIT">Money out (a bank charge)</option><option value="CREDIT">Money in (unclaimed receipt)</option></Select></Field></div>
            <Field label="Amount"><MoneyInput value={ex.amount} onChange={(v) => setEx({ ...ex, amount: v })} currency={ex.currency} /></Field>
            <Field label="Description on the statement"><Input value={ex.description} onChange={(e) => setEx({ ...ex, description: e.target.value })} /></Field>
            <Button loading={inject.busy} disabled={!exMinor || ex.description.trim().length < 3} onClick={() => inject.run()}>Add to statement</Button>
          </div>
        </Card>

        <Card>
          <CardHeader title="Card authorisation" subtitle="Act as a shop taking a card payment, to test balances, limits and card status." icon={<CreditCard className="h-[18px] w-[18px]" />} />
          <Async q={cards}>
            {({ cards: list }) => (
              <div className="space-y-3 p-5">
                <Field label="Card"><Select value={cardId} onChange={(e) => { setCardId(e.target.value); setResult(null); }}><option value="">Choose an active card</option>{list.map((c) => <option key={c.id} value={c.id}>{c.customerName} · ending {c.last4} · {c.currency}</option>)}</Select></Field>
                <div className="grid grid-cols-2 gap-3"><Field label="Amount"><MoneyInput value={amount} onChange={setAmount} currency={list.find((c) => String(c.id) === cardId)?.currency ?? 'USD'} /></Field><Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="PURCHASE">Shop</option><option value="ONLINE">Online</option><option value="ATM">Cash machine</option></Select></Field></div>
                <Field label="Merchant"><Input value={merchant} onChange={(e) => setMerchant(e.target.value)} /></Field>
                <Button loading={busy} disabled={!cardId || !aMinor} onClick={authorise}>Send authorisation</Button>
                {result && (result.approved ? <Banner tone="success" title="Approved">The payment was taken from the customer's account.</Banner> : <Banner tone="error" title="Declined">{result.reason}</Banner>)}
              </div>
            )}
          </Async>
        </Card>
      </div>
    </>
  );
}
