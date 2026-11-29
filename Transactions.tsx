import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search, Undo2 } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDate, fmtDateTime, fmtMoney, humanize, toMinor, type Currency } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, DataTable, Field, Input, KV, Modal, MoneyInput, PageHeader, Select, SimTag, StatusBadge, Tabs, Textarea, toast, useDebounced } from '../../components/ui';
import { Async, FileButton, errMsg } from '../../components/shared';
import { ReasonModal } from './parts';

type View = 'JOURNAL' | 'TRANSFERS';

export function TransactionsAdminPage() {
  const { can } = useAuth();
  const [view, setView] = useState<View>('JOURNAL');
  const [type, setType] = useState('');
  const [currency, setCurrency] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const term = useDebounced(search);
  const [open, setOpen] = useState<number | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const qs = new URLSearchParams({ limit: '150' });
  if (type) qs.set('type', type);
  if (currency) qs.set('currency', currency);
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  if (term) qs.set('q', term);
  const q = useQuery({ queryKey: ['admin-journal', qs.toString()], queryFn: () => get<{ entries: any[]; types: string[] }>(`/admin/journal?${qs}`) });

  return (
    <>
      <PageHeader title="Transactions" subtitle="The general journal. Entries can never be edited or deleted. Mistakes are corrected by a visible, approved reversal." actions={can('adjustments.create') && <Button variant="outline" icon={<Plus className="h-4 w-4" />} onClick={() => setAdjusting(true)}>Manual adjustment</Button>} />
      <Tabs<View> value={view} onChange={setView} tabs={[{ id: 'JOURNAL', label: 'General journal' }, { id: 'TRANSFERS', label: 'Customer transfers' }]} />
      {view === 'TRANSFERS' && can('transfers.view') && <TransfersTab />}
      {view === 'TRANSFERS' && !can('transfers.view') && <Banner tone="warn">Your role cannot view customer transfers.</Banner>}
      {view === 'JOURNAL' && (
      <Card>
        <div className="grid gap-3 border-b border-ink-100 p-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative lg:col-span-2"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" /><Input className="pl-9" placeholder="Reference or description" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          <Select value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{(q.data?.types ?? []).map((t) => <option key={t} value={t}>{humanize(t)}</option>)}</Select>
          <Select value={currency} onChange={(e) => setCurrency(e.target.value)}><option value="">Both currencies</option><option value="USD">US dollars</option><option value="ZWG">ZiG</option></Select>
          <div className="grid grid-cols-2 gap-2"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>
        </div>
        <Async q={q}>
          {({ entries }) => (
            <DataTable rowKey={(e: any) => e.id} rows={entries} onRowClick={(e: any) => setOpen(e.id)} dense columns={[
              { key: 'r', header: 'Reference', render: (e: any) => <div><p className="flex items-center gap-2 font-bold">{e.reference}{e.simulated && <SimTag />}</p><p className="text-xs text-ink-400">{fmtDate(e.date)}</p></div> },
              { key: 't', header: 'Type', render: (e: any) => <Badge tone="slate">{humanize(e.type)}</Badge> },
              { key: 'd', header: 'Description', hideOnMobile: true, render: (e: any) => <span className="line-clamp-1 max-w-md text-ink-600">{e.description}</span> },
              { key: 'f', header: '', hideOnMobile: true, render: (e: any) => <>{e.isReversal && <Badge tone="amber">Reversal</Badge>}{e.reversed && <Badge tone="red">Reversed</Badge>}</> },
              { key: 'a', header: 'Amount', align: 'right', render: (e: any) => <b>{fmtMoney(e.amount, e.currency)}</b> },
            ]} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">No entries match.</p>} />
          )}
        </Async>
      </Card>
      )}
      {open !== null && <EntryModal id={open} onClose={() => setOpen(null)} />}
      {adjusting && <AdjustModal onClose={() => setAdjusting(false)} />}
    </>
  );
}

function EntryModal({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin-entry', id], queryFn: () => get<{ entry: any; lines: any[] }>(`/admin/journal/${id}`) });
  const [reversing, setReversing] = useState(false);
  return (
    <>
      <Modal open={!reversing} onClose={onClose} wide title="Journal entry" footer={<><Button variant="ghost" onClick={onClose}>Close</Button>{can('adjustments.create') && q.data && !q.data.entry.reversesEntryId && <Button variant="outline" icon={<Undo2 className="h-4 w-4" />} onClick={() => setReversing(true)}>Request reversal</Button>}</>}>
        <Async q={q}>
          {({ entry: e, lines }) => (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2"><b className="text-lg">{e.reference}</b><Badge tone="slate">{humanize(e.type)}</Badge>{e.simulated && <SimTag />}</div>
              <p className="text-sm text-ink-600">{e.description}</p>
              <div className="overflow-x-auto rounded-xl border border-ink-100">
                <table className="w-full text-sm">
                  <thead><tr className="bg-ink-50 text-left text-xs font-semibold uppercase tracking-wide text-ink-400"><th className="px-4 py-2.5">Account</th><th className="px-4 py-2.5 text-right">Debit</th><th className="px-4 py-2.5 text-right">Credit</th></tr></thead>
                  <tbody className="divide-y divide-ink-100">{lines.map((l) => <tr key={l.no}><td className="px-4 py-2.5"><span className="font-bold">{l.code}</span> <span className="text-ink-500">{l.name}</span>{l.memo && <p className="text-xs text-ink-400">{l.memo}</p>}</td><td className="px-4 py-2.5 text-right tabular-nums">{l.debit ? fmtMoney(l.debit, e.currency) : ''}</td><td className="px-4 py-2.5 text-right tabular-nums">{l.credit ? fmtMoney(l.credit, e.currency) : ''}</td></tr>)}</tbody>
                </table>
              </div>
              <KV rows={[['Business date', fmtDate(e.date)], ['Posted', fmtDateTime(e.postedAt)], ['Created by', e.createdBy ?? 'System'], ['Approved by', e.approvedBy ?? '-'], ...(e.reversesEntryId ? ([['Reverses entry', `#${e.reversesEntryId}`]] as Array<[string, string]>) : [])]} />
            </div>
          )}
        </Async>
      </Modal>
      <ReasonModal open={reversing} onClose={() => { setReversing(false); onClose(); }} title="Request a reversal" min={10} label="Why is this entry wrong? (at least 10 characters)" confirmLabel="Send for approval" success="Reversal sent for approval by a second person" intro={<Banner tone="info">The original stays on the record. A mirror entry cancels it once someone else approves.</Banner>} onConfirm={(reason) => post('/admin/adjustments/reverse', { entryId: id, reason })} />
    </>
  );
}

interface Line { code: string; side: 'DEBIT' | 'CREDIT'; amount: string }

function AdjustModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [currency, setCurrency] = useState<Currency>('USD');
  const [description, setDescription] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<Line[]>([{ code: '', side: 'DEBIT', amount: '' }, { code: '', side: 'CREDIT', amount: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chart = useQuery({ queryKey: ['chart', currency], queryFn: () => get<{ accounts: Array<{ code: string; name: string }> }>(`/admin/chart?currency=${currency}`) });
  const set = (i: number, patch: Partial<Line>) => setLines((l) => l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const sum = (side: 'DEBIT' | 'CREDIT') => lines.filter((l) => l.side === side).reduce((s, l) => s + (toMinor(l.amount) ?? 0), 0);
  const balanced = sum('DEBIT') === sum('CREDIT') && sum('DEBIT') > 0;
  const valid = balanced && description.trim().length >= 5 && reason.trim().length >= 10 && lines.every((l) => l.code.trim() && toMinor(l.amount));

  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await post('/admin/adjustments', { currency, description: description.trim(), reason: reason.trim(), lines: lines.map((l) => ({ code: l.code.trim(), side: l.side, amount: toMinor(l.amount) })) });
      toast.success('Adjustment sent for approval by a second person');
      await qc.invalidateQueries();
      onClose();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} wide title="Manual adjustment" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!valid} onClick={go}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="warn">An adjustment moves real balances once approved. It needs a second approver and is permanently recorded with your reason. Debits must equal credits.</Banner>
        <div className="grid gap-3 sm:grid-cols-3"><Field label="Currency"><Select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}><option value="USD">US dollars</option><option value="ZWG">ZiG</option></Select></Field><div className="sm:col-span-2"><Field label="What is this?"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field></div></div>
        <div className="space-y-2">
          <p className="text-sm font-semibold text-ink-700">Lines</p>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-12 gap-2">
              <div className="col-span-5"><Input list="chart-codes" placeholder="Code or account no." value={l.code} onChange={(e) => set(i, { code: e.target.value })} /></div>
              <div className="col-span-3"><Select value={l.side} onChange={(e) => set(i, { side: e.target.value as Line['side'] })}><option value="DEBIT">Debit</option><option value="CREDIT">Credit</option></Select></div>
              <div className="col-span-3"><MoneyInput value={l.amount} onChange={(v) => set(i, { amount: v })} currency={currency} /></div>
              <button type="button" className="col-span-1 text-ink-300 hover:text-red-600" disabled={lines.length <= 2} onClick={() => setLines((x) => x.filter((_, j) => j !== i))} aria-label="Remove line">×</button>
            </div>
          ))}
          <datalist id="chart-codes">{(chart.data?.accounts ?? []).map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}</datalist>
          <div className="flex items-center justify-between"><Button size="sm" variant="ghost" onClick={() => setLines((l) => [...l, { code: '', side: 'DEBIT', amount: '' }])}>Add a line</Button><p className={`text-sm font-semibold ${balanced ? 'text-emerald-600' : 'text-red-600'}`}>Debits {fmtMoney(sum('DEBIT'), currency)} · Credits {fmtMoney(sum('CREDIT'), currency)}</p></div>
        </div>
        <Field label="Reason (at least 10 characters)"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {error && <Banner tone="error">{error}</Banner>}
      </div>
    </Modal>
  );
}

/** Every transfer between customers: who sent what to whom, the charges, and the confirmation. */
function TransfersTab() {
  const q = useQuery({ queryKey: ['admin-transfers'], queryFn: () => get<{ transfers: any[] }>('/admin/transfers') });
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  return (
    <Card>
      <div className="border-b border-ink-100 p-4"><div className="relative max-w-md"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" /><Input className="pl-9" placeholder="Find by name, account number or reference" value={search} onChange={(e) => setSearch(e.target.value)} /></div></div>
      <Async q={q}>
        {({ transfers }) => {
          const rows = term ? transfers.filter((t) => [t.reference, t.fromName, t.toName, t.fromAccountNumber, t.toAccountNumber, t.narrative ?? ''].join(' ').toLowerCase().includes(term)) : transfers;
          return (
            <DataTable rowKey={(t: any) => t.id} dense rows={rows} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">No transfers match.</p>} columns={[
              { key: 'r', header: 'Transfer', render: (t: any) => <div><p className="flex items-center gap-2 font-bold">{t.reference}{t.simulated && <SimTag />}</p><p className="text-xs text-ink-400">{fmtDate(t.businessDate)}{t.narrative ? ` · ${t.narrative}` : ''}</p></div> },
              { key: 'f', header: 'From', render: (t: any) => <div><p className="font-semibold">{t.fromName}</p><p className="text-xs text-ink-400">{t.fromAccountNumber}</p></div> },
              { key: 't', header: 'To', render: (t: any) => <div><p className="font-semibold">{t.toName}</p><p className="text-xs text-ink-400">{t.toAccountNumber}</p></div> },
              { key: 'a', header: 'Amount', align: 'right', render: (t: any) => <div><b>{fmtMoney(t.amount, t.currency)}</b>{t.feeAmount + t.levyAmount > 0 && <p className="text-xs font-normal text-ink-400">+ {fmtMoney(t.feeAmount + t.levyAmount, t.currency)} charges</p>}</div> },
              { key: 's', header: 'Status', render: (t: any) => <StatusBadge status={t.status} /> },
              { key: 'x', header: '', align: 'right', render: (t: any) => <FileButton path={`/admin/transfers/${t.id}/receipt`} label="Confirmation" variant="ghost" /> },
            ]} />
          );
        }}
      </Async>
    </Card>
  );
}
