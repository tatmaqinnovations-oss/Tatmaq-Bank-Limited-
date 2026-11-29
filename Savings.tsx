import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleCheck, Pencil, Plus, Wand2 } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDate, fmtDateTime, fmtMoney, humanize, pct, toMinor, type Currency } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, Checkbox, DataTable, Field, Input, KV, Modal, PageHeader, Select, StatusBadge, Tabs, Textarea } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { PinModal } from './parts';

type Tab = 'PRODUCTS' | 'RUNS';

export function SavingsAdminPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>('PRODUCTS');
  const products = useQuery({ queryKey: ['admin-products'], queryFn: () => get<{ products: any[] }>('/admin/products') });
  const runs = useQuery({ queryKey: ['admin-runs'], queryFn: () => get<{ runs: any[] }>('/admin/interest/runs') });
  const [editing, setEditing] = useState<any | 'new' | null>(null);
  const [creating, setCreating] = useState(false);
  const [openRun, setOpenRun] = useState<number | null>(null);
  const draft = (runs.data?.runs ?? []).filter((r) => r.status === 'DRAFT').length;

  return (
    <>
      <PageHeader title="Savings and interest" subtitle="Rates are set by approved product changes. Interest is accrued daily, then approved and paid in runs that a second person must authorise."
        actions={tab === 'PRODUCTS' ? can('savings.products') && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>New product</Button> : can('interest.create_run') && <Button icon={<Wand2 className="h-4 w-4" />} onClick={() => setCreating(true)}>Prepare an interest run</Button>} />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'PRODUCTS', label: 'Products and rates' }, { id: 'RUNS', label: 'Interest runs', count: draft }]} />

      {tab === 'PRODUCTS' && (
        <Card>
          <Async q={products}>
            {({ products: list }) => (
              <DataTable rowKey={(p: any) => p.id} rows={list} columns={[
                { key: 'n', header: 'Product', render: (p: any) => <div><p className="font-bold">{p.name}</p><p className="text-xs text-ink-400">{p.code} · {humanize(p.category)}</p></div> },
                { key: 'r', header: 'Rate a year', align: 'right', render: (p: any) => <Badge tone={p.annualRateBps ? 'amber' : 'slate'}>{pct(p.annualRateBps)}</Badge> },
                { key: 'p', header: 'Paid', hideOnMobile: true, render: (p: any) => humanize(p.payoutFrequency) },
                { key: 'c', header: 'Worked out', hideOnMobile: true, render: (p: any) => (p.annualRateBps ? (p.interestMethod === 'MINIMUM_BALANCE' ? 'Lowest monthly balance' : 'Daily balance') + ` / ${p.dayCount}` : '-') },
                { key: 'm', header: 'Minimum', align: 'right', hideOnMobile: true, render: (p: any) => fmtMoney(p.minOpeningDeposit, p.currency) },
                { key: 't', header: 'Term', hideOnMobile: true, render: (p: any) => (p.termDays ? `${p.termDays} days` : 'Open') },
                { key: 'e', header: 'Early exit', hideOnMobile: true, render: (p: any) => (p.earlyWithdrawalPenaltyBps ? `${pct(p.earlyWithdrawalPenaltyBps, 0)} of interest lost` : '-') },
                { key: 's', header: 'Status', render: (p: any) => (p.active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge>) },
                { key: 'a', header: '', align: 'right', render: (p: any) => can('savings.products') && <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setEditing(p)}>Edit</Button> },
              ]} />
            )}
          </Async>
        </Card>
      )}

      {tab === 'RUNS' && (
        <Card>
          <Async q={runs}>
            {({ runs: list }) => (
              <DataTable rowKey={(r: any) => r.id} rows={list} onRowClick={(r: any) => setOpenRun(r.id)} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">No interest runs yet. One is prepared automatically at each month end.</p>} columns={[
                { key: 'r', header: 'Run', render: (r: any) => <div><p className="font-bold">{r.reference}</p><p className="text-xs text-ink-400">{fmtDate(r.periodStart)} to {fmtDate(r.periodEnd)}</p></div> },
                { key: 'c', header: 'Currency', hideOnMobile: true, render: (r: any) => r.currency },
                { key: 'n', header: 'Accounts', align: 'right', hideOnMobile: true, render: (r: any) => r.accountsCount },
                { key: 't', header: 'Interest payable', align: 'right', render: (r: any) => <b>{fmtMoney(r.totalPayable, r.currency)}</b> },
                { key: 's', header: 'Status', render: (r: any) => <StatusBadge status={r.status} /> },
              ]} />
            )}
          </Async>
        </Card>
      )}

      {editing && <ProductModal product={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {creating && <RunModal onClose={() => setCreating(false)} />}
      {openRun !== null && <RunDetail id={openRun} onClose={() => setOpenRun(null)} />}
    </>
  );
}

function ProductModal({ product, onClose }: { product: any | null; onClose: () => void }) {
  const [f, setF] = useState({
    code: product?.code ?? '', name: product?.name ?? '', category: product?.category ?? 'SAVINGS', currency: (product?.currency ?? 'USD') as Currency,
    rate: product ? String(product.annualRateBps / 100) : '', payout: product?.payoutFrequency ?? 'MONTHLY', minOpen: product ? String(product.minOpeningDeposit / 100) : '1.00', minBal: product ? String(product.minBalance / 100) : '0',
    minForInterest: product ? String(product.minBalanceForInterest / 100) : '0', termDays: product?.termDays ? String(product.termDays) : '', penalty: product ? String(product.earlyWithdrawalPenaltyBps / 100) : '0',
    notice: product ? String(product.withdrawalNoticeDays) : '0', freeW: product?.freeWithdrawalsPerMonth != null ? String(product.freeWithdrawalsPerMonth) : '', active: product?.active ?? true, description: product?.description ?? '',
    method: product?.interestMethod ?? 'DAILY_BALANCE', dayCount: String(product?.dayCount ?? 365),
  });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const bps = (v: string) => Math.round(Number(v) * 100);
  const body = {
    id: product?.id, code: f.code.trim(), name: f.name.trim(), category: f.category, currency: f.currency, annualRateBps: bps(f.rate), payoutFrequency: f.payout, minOpeningDeposit: toMinor(f.minOpen) ?? 0, minBalance: toMinor(f.minBal) ?? 0,
    minBalanceForInterest: toMinor(f.minForInterest) ?? 0, termDays: f.termDays ? Number(f.termDays) : null, earlyWithdrawalPenaltyBps: bps(f.penalty || '0'), withdrawalNoticeDays: Number(f.notice || 0), freeWithdrawalsPerMonth: f.freeW === '' ? null : Number(f.freeW), active: f.active, description: f.description || null,
    interestMethod: f.category === 'CURRENT' || f.category === 'BUSINESS' || bps(f.rate) === 0 ? 'NONE' : f.method, dayCount: Number(f.dayCount),
  };
  const save = useAction(() => post('/admin/products/propose', body), { success: 'Sent for approval. The change applies once a second person approves it.', onSuccess: onClose });
  const fixed = f.category === 'FIXED_TERM';
  return (
    <Modal open onClose={onClose} wide title={product ? `Change ${product.name}` : 'New savings product'} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={!f.code || !f.name || f.rate === '' || Number.isNaN(bps(f.rate)) || (fixed && !f.termDays)} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">Rates cannot go below the legal minimum for the product type, and changes never reduce interest already earned. A second person approves before anything changes.</Banner>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Code"><Input value={f.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} disabled={!!product} /></Field>
          <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="Type"><Select value={f.category} onChange={(e) => set({ category: e.target.value })} disabled={!!product}><option value="SAVINGS">Savings</option><option value="FIXED_TERM">Fixed term</option><option value="CURRENT">Current</option><option value="BUSINESS">Business</option></Select></Field>
          <Field label="Currency"><Select value={f.currency} onChange={(e) => set({ currency: e.target.value as Currency })} disabled={!!product}><option value="USD">US dollars</option><option value="ZWG">ZiG</option></Select></Field>
          <Field label="Interest rate (% a year)"><Input inputMode="decimal" value={f.rate} onChange={(e) => set({ rate: e.target.value })} /></Field>
          <Field label="Interest paid"><Select value={f.payout} onChange={(e) => set({ payout: e.target.value })}><option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option><option value="AT_MATURITY">At maturity</option></Select></Field>
          <Field label="How interest is worked out" hint={f.method === 'MINIMUM_BALANCE' ? 'Once a month on the lowest closing balance of that month. Suits savings paid monthly.' : 'Every day on that day\'s closing balance, added up as it builds.'}>
            <Select value={f.method} onChange={(e) => set({ method: e.target.value })}><option value="DAILY_BALANCE">Daily closing balance</option><option value="MINIMUM_BALANCE" disabled={f.category !== 'SAVINGS' || f.payout !== 'MONTHLY'}>Lowest balance in the month</option></Select>
          </Field>
          <Field label="Days in a year" hint="365 is standard. 360 pays slightly more a day."><Select value={f.dayCount} onChange={(e) => set({ dayCount: e.target.value })}><option value="365">365</option><option value="360">360</option></Select></Field>
          <Field label="Minimum to open"><Input inputMode="decimal" value={f.minOpen} onChange={(e) => set({ minOpen: e.target.value })} /></Field>
          <Field label="Minimum balance to keep"><Input inputMode="decimal" value={f.minBal} onChange={(e) => set({ minBal: e.target.value })} /></Field>
          <Field label="Minimum balance to earn interest"><Input inputMode="decimal" value={f.minForInterest} onChange={(e) => set({ minForInterest: e.target.value })} /></Field>
          <Field label="Term (days)" hint={fixed ? 'Required for fixed deposits' : 'Leave empty for open accounts'}><Input inputMode="numeric" value={f.termDays} onChange={(e) => set({ termDays: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Interest forfeited on early exit (%)"><Input inputMode="decimal" value={f.penalty} onChange={(e) => set({ penalty: e.target.value })} /></Field>
          <Field label="Notice before withdrawing (days)"><Input inputMode="numeric" value={f.notice} onChange={(e) => set({ notice: e.target.value.replace(/\D/g, '') })} /></Field>
        </div>
        <Field label="Description shown to customers" optional><Textarea value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field>
        <Checkbox checked={f.active} onChange={(v) => set({ active: v })}>Available to customers</Checkbox>
      </div>
    </Modal>
  );
}

function RunModal({ onClose }: { onClose: () => void }) {
  const { me } = useAuth();
  const end = me?.businessDate ?? '';
  const [f, setF] = useState({ start: `${end.slice(0, 8)}01`, end, currency: 'USD' as Currency, notes: '' });
  const save = useAction(() => post('/admin/interest/runs', { periodStart: f.start, periodEnd: f.end, currency: f.currency, notes: f.notes || undefined }), { success: 'Run prepared as a draft. A second person must approve it.', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Prepare an interest run" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={!f.start || !f.end || f.start > f.end} onClick={() => save.run()}>Prepare</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">This gathers interest accrued in the period into a draft. Nothing is paid until a different person approves it and confirms with their PIN.</Banner>
        <div className="grid grid-cols-2 gap-3"><Field label="Period start"><Input type="date" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field><Field label="Period end"><Input type="date" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field></div>
        <Field label="Currency"><Select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value as Currency })}><option value="USD">US dollars</option><option value="ZWG">ZiG</option></Select></Field>
        <Field label="Notes" optional><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function RunDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin-run', id], queryFn: () => get<{ run: any }>(`/admin/interest/runs/${id}`) });
  const [paying, setPaying] = useState(false);
  const approve = useAction(() => post(`/admin/interest/runs/${id}/approve`), { success: 'Run approved. It can now be paid.' });
  const cancel = useAction(() => post(`/admin/interest/runs/${id}/cancel`), { success: 'Run cancelled', onSuccess: onClose });
  return (
    <>
      <Modal open={!paying} onClose={onClose} wide title="Interest run" footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
        <Async q={q}>
          {({ run: r }) => (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-lg font-extrabold">{r.reference}</p><p className="text-sm text-ink-400">{fmtDate(r.periodStart)} to {fmtDate(r.periodEnd)} · {r.currency}</p></div><StatusBadge status={r.status} /></div>
              <KV rows={[['Total interest payable', <b key="t">{fmtMoney(r.totalPayable, r.currency)}</b>], ['Accounts', r.accountsCount], ['Prepared', fmtDateTime(r.createdAt)], ...(r.approvedAt ? ([['Approved', fmtDateTime(r.approvedAt)]] as Array<[string, string]>) : []), ...(r.paidAt ? ([['Paid', fmtDateTime(r.paidAt)]] as Array<[string, string]>) : []), ...(r.notes ? ([['Notes', r.notes]] as Array<[string, string]>) : [])]} />
              <div className="flex flex-wrap gap-2">
                {r.status === 'DRAFT' && can('interest.approve_run') && <Button loading={approve.busy} icon={<CircleCheck className="h-4 w-4" />} onClick={() => approve.run()}>Approve</Button>}
                {r.status === 'APPROVED' && can('interest.approve_run') && <Button onClick={() => setPaying(true)}>Pay interest to customers</Button>}
                {r.status === 'DRAFT' && <Button variant="outline" loading={cancel.busy} onClick={() => cancel.run()}>Cancel run</Button>}
              </div>
              <DataTable rowKey={(i: any) => i.accountId} dense rows={r.items} columns={[
                { key: 'c', header: 'Customer', render: (i: any) => <div><p className="font-semibold">{i.customerName}</p><p className="text-xs text-ink-400">{i.accountNumber}</p></div> },
                { key: 'p', header: 'Payable', align: 'right', render: (i: any) => <b>{fmtMoney(i.payable, r.currency)}</b> },
                { key: 'k', header: 'Carried forward', align: 'right', hideOnMobile: true, render: (i: any) => <span className="text-xs text-ink-400">{(i.carryMicro / 1_000_000).toFixed(4)} c</span> },
                { key: 's', header: '', render: (i: any) => (i.paid ? <Badge tone="green">Paid</Badge> : null) },
              ]} />
              <p className="text-xs text-ink-400">Fractions of a cent are carried forward for each account, so nobody loses interest to rounding.</p>
            </div>
          )}
        </Async>
      </Modal>
      <PinModal open={paying} onClose={() => setPaying(false)} title="Pay interest" confirmLabel="Pay now" success="Interest paid into customer accounts" onConfirm={(pin) => post(`/admin/interest/runs/${id}/pay`, { pin })}>
        <Banner tone="warn">This credits every account in the run. It also reduces the company's own funds by the same amount. It cannot be undone, only reversed with approval.</Banner>
      </PinModal>
    </>
  );
}
