import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtMoney, humanize, pct, toMinor, type Currency } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, Tabs } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { describeFee } from '../public/Tariff';
import { CurrencyTabs } from './parts';

type Tab = 'FEES' | 'LEVIES' | 'LIMITS' | 'THRESHOLDS';

const LIMIT_FIELDS: Array<[string, string, string]> = [
  ['maxBalance', 'max_balance', 'Largest balance'], ['perTxn', 'per_txn_limit', 'One payment'], ['dailyWithdrawal', 'daily_withdrawal', 'Withdraw a day'], ['monthlyWithdrawal', 'monthly_withdrawal', 'Withdraw a month'],
  ['dailyTransfer', 'daily_transfer', 'Send a day'], ['monthlyTransfer', 'monthly_transfer', 'Send a month'], ['otpThreshold', 'otp_threshold', 'Code needed from'], ['approvalThreshold', 'approval_threshold', 'Second approver from'],
];

export function ChargesPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>('FEES');
  const [cur, setCur] = useState<Currency>('USD');
  const q = useQuery({ queryKey: ['admin-tariff'], queryFn: () => get<any>('/admin/tariff') });
  const [fee, setFee] = useState<any | null>(null);
  const [levy, setLevy] = useState<any | null>(null);
  const [limit, setLimit] = useState<any | null>(null);

  return (
    <>
      <PageHeader title="Charges and limits" subtitle="Every customer-facing price, levy and limit. Changes need a second approver, and the system refuses any tariff that breaks a Reserve Bank rule." actions={<CurrencyTabs value={cur} onChange={setCur} />} />
      <Async q={q}>
        {(d) => (
          <>
            <div className="mb-4"><Banner tone="info" title="Rules built into the system">Deposits and balance enquiries must be free. Withdrawals cost at most {pct(d.rules.withdrawalFeeMaxBps, 0)}. Transactions of {fmtMoney(d.rules.freeTransactionUpToUsd, 'USD')} or less are free. No monthly fee on balances up to {fmtMoney(d.rules.monthlyFeeExemptBalanceUsd, 'USD')}. Card fees are at cost only.</Banner></div>
            <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'FEES', label: 'Fees' }, { id: 'LEVIES', label: 'Government levies' }, { id: 'LIMITS', label: 'Limits' }, { id: 'THRESHOLDS', label: 'Approval thresholds' }]} />
            {tab === 'FEES' && (
              <Card>
                <DataTable rowKey={(f: any) => f.id} rows={d.fees.filter((f: any) => f.currency === cur)} columns={[
                  { key: 'n', header: 'Fee', render: (f: any) => <div><p className="font-bold">{f.name}</p><p className="max-w-md text-xs text-ink-400">{f.basis_note}</p></div> },
                  { key: 'p', header: 'Price', render: (f: any) => describeFee(f) },
                  { key: 'w', header: 'Applies to', hideOnMobile: true, render: (f: any) => humanize(f.applies_to) },
                  { key: 's', header: 'Status', render: (f: any) => (f.active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Off</Badge>) },
                  { key: 'a', header: '', align: 'right', render: (f: any) => can('fees.manage') && <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setFee(f)}>Change</Button> },
                ]} />
              </Card>
            )}
            {tab === 'LEVIES' && (
              <Card>
                <DataTable rowKey={(l: any) => l.id} rows={d.levies.filter((l: any) => l.currency === cur)} columns={[
                  { key: 'n', header: 'Levy', render: (l: any) => <div><p className="font-bold">{l.name}</p><p className="max-w-md text-xs text-ink-400">{l.basis_note}</p></div> },
                  { key: 'p', header: 'Rate', render: (l: any) => pct(l.percent_bps) },
                  { key: 's', header: 'Status', render: (l: any) => (l.enabled ? <Badge tone="amber">Charged</Badge> : <Badge tone="slate">Not charged</Badge>) },
                  { key: 'a', header: '', align: 'right', render: (l: any) => can('fees.manage') && <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setLevy(l)}>Change</Button> },
                ]} />
              </Card>
            )}
            {tab === 'LIMITS' && (
              <Card>
                <DataTable rowKey={(l: any) => l.id} rows={d.limits.filter((l: any) => l.currency === cur)} columns={[
                  { key: 't', header: 'Level', render: (l: any) => <b>{humanize(l.tier)}</b> },
                  ...LIMIT_FIELDS.slice(0, 5).map(([, col, label]) => ({ key: col, header: label, align: 'right' as const, hideOnMobile: col !== 'max_balance' && col !== 'daily_withdrawal', render: (l: any) => fmtMoney(l[col], cur) })),
                  { key: 'a', header: '', align: 'right', render: (l: any) => can('limits.manage') && <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setLimit(l)}>Change</Button> },
                ]} />
                <p className="border-t border-ink-100 px-5 py-3 text-xs text-ink-400">Open Change to see and edit every limit for a level, including the amount above which a one-time code or a second approver is needed.</p>
              </Card>
            )}
            {tab === 'THRESHOLDS' && <Thresholds thresholds={d.thresholds} cur={cur} />}
          </>
        )}
      </Async>
      {fee && <FeeModal fee={fee} onClose={() => setFee(null)} />}
      {levy && <LevyModal levy={levy} onClose={() => setLevy(null)} />}
      {limit && <LimitModal limit={limit} onClose={() => setLimit(null)} />}
    </>
  );
}

const money = (minor: number) => (minor / 100).toFixed(2);

function FeeModal({ fee, onClose }: { fee: any; onClose: () => void }) {
  const [calc, setCalc] = useState<string>(fee.calc);
  const [flat, setFlat] = useState(money(fee.flat_amount));
  const [percent, setPercent] = useState(String(fee.percent_bps / 100));
  const [freeN, setFreeN] = useState(String(fee.free_per_month));
  const [exempt, setExempt] = useState(money(fee.exempt_amount_up_to));
  const [active, setActive] = useState<boolean>(fee.active);
  const changes = { calc, flat_amount: toMinor(flat) ?? 0, percent_bps: Math.round(Number(percent) * 100), free_per_month: Number(freeN || 0), exempt_amount_up_to: toMinor(exempt) ?? 0, active };
  const save = useAction(() => post('/admin/fees/propose', { code: fee.code, currency: fee.currency, changes }), { success: 'Sent for approval', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Change: ${fee.name}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">If the new price breaks a Reserve Bank rule the system refuses it here, before anyone is asked to approve.</Banner>
        <Field label="Charged as"><Select value={calc} onChange={(e) => setCalc(e.target.value)}><option value="FLAT">A fixed amount</option><option value="PERCENT">A percentage of the amount</option></Select></Field>
        {calc === 'FLAT' ? <Field label={`Amount (${fee.currency})`}><Input inputMode="decimal" value={flat} onChange={(e) => setFlat(e.target.value)} /></Field> : <Field label="Percentage"><Input inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} /></Field>}
        <div className="grid grid-cols-2 gap-3"><Field label="Free each month"><Input inputMode="numeric" value={freeN} onChange={(e) => setFreeN(e.target.value.replace(/\D/g, ''))} /></Field><Field label="Free up to amount"><Input inputMode="decimal" value={exempt} onChange={(e) => setExempt(e.target.value)} /></Field></div>
        <Checkbox checked={active} onChange={setActive}>Charge this fee</Checkbox>
      </div>
    </Modal>
  );
}

function LevyModal({ levy, onClose }: { levy: any; onClose: () => void }) {
  const [enabled, setEnabled] = useState<boolean>(levy.enabled);
  const [percent, setPercent] = useState(String(levy.percent_bps / 100));
  const save = useAction(() => post('/admin/levies/propose', { code: levy.code, currency: levy.currency, enabled, percentBps: Math.round(Number(percent) * 100) }), { success: 'Sent for approval', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Change: ${levy.name}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="warn">A levy is tax collected for the government, not our income. Turn it on only after legal advice confirms how it applies.</Banner>
        <Field label="Rate (%)"><Input inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} /></Field>
        <Checkbox checked={enabled} onChange={setEnabled}>Collect this levy on transactions</Checkbox>
      </div>
    </Modal>
  );
}

function LimitModal({ limit, onClose }: { limit: any; onClose: () => void }) {
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(LIMIT_FIELDS.map(([key, col]) => [key, money(limit[col])])));
  const values = Object.fromEntries(LIMIT_FIELDS.map(([key]) => [key, toMinor(v[key] ?? '') ?? NaN]));
  const bad = Object.values(values).some((x) => Number.isNaN(x));
  const save = useAction(() => post('/admin/limits/propose', { tier: limit.tier, currency: limit.currency, values }), { success: 'Sent for approval', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} wide title={`${humanize(limit.tier)} limits (${limit.currency})`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={bad} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">{LIMIT_FIELDS.map(([key, , label]) => <Field key={key} label={label}><Input inputMode="decimal" value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} /></Field>)}</div>
    </Modal>
  );
}

function Thresholds({ thresholds, cur }: { thresholds: Record<string, Record<string, number>>; cur: Currency }) {
  const t = thresholds[cur] ?? {};
  return (
    <Card>
      <CardHeader title="When a second person must approve" subtitle="Above these amounts one person cannot complete the step alone. Change them under Settings and go-live." />
      <DataTable rowKey={(r: any) => r.k} rows={[['deposit', 'Deposit verified by one person up to'], ['withdrawal', 'Withdrawal paid without a second approver up to'], ['loan', 'Loan approved at the standard level up to']].map(([k, label]) => ({ k, label, value: t[k] ?? 0 }))} columns={[
        { key: 'l', header: 'Step', render: (r: any) => r.label }, { key: 'v', header: 'Amount', align: 'right', render: (r: any) => <b>{fmtMoney(r.value, cur)}</b> },
      ]} />
    </Card>
  );
}
