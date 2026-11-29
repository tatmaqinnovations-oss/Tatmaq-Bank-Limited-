import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleCheck, FileUp, Plus, Wand2 } from 'lucide-react';
import { get, post, upload } from '../../lib/api';
import { fmtDate, fmtDateTime, fmtMoney, humanize, type Currency } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, DataTable, Field, Input, Modal, PageHeader, Select, Stat, StatusBadge, Tabs, Textarea } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { CurrencyTabs } from './parts';

type Tab = 'LINES' | 'RECORDS' | 'SETTLEMENT';

export function ReconciliationPage() {
  const { can, me, config } = useAuth();
  const [cur, setCur] = useState<Currency>('USD');
  const [tab, setTab] = useState<Tab>('LINES');
  const [status, setStatus] = useState('UNMATCHED');
  const lines = useQuery({ queryKey: ['recon-lines', cur], queryFn: () => get<{ lines: any[] }>(`/admin/recon/lines?currency=${cur}`) });
  const records = useQuery({ queryKey: ['recon-records'], queryFn: () => get<{ records: any[] }>('/admin/recon/records') });
  const [resolving, setResolving] = useState<any | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [importing, setImporting] = useState(false);
  const imports = useQuery({ queryKey: ['recon-imports'], queryFn: () => get<{ imports: any[] }>('/admin/recon/imports'), enabled: !config?.simulation });
  const auto = useAction(() => post<{ matched: number; remaining: number }>('/admin/recon/automatch', { currency: cur }), { success: (r) => `${r.matched} line(s) matched automatically` });
  const approve = useAction((id: number) => post(`/admin/recon/records/${id}/approve`), { success: 'Reconciliation approved' });

  return (
    <>
      <PageHeader title="Reconciliation" subtitle="Compares the partner bank and channel statements with the ledger, line by line. Nothing is signed off while a difference remains." actions={<CurrencyTabs value={cur} onChange={setCur} />} />
      <Async q={lines}>
        {({ lines: all }) => {
          const open = all.filter((l) => l.status === 'UNMATCHED');
          const rows = status === 'ALL' ? all : all.filter((l) => l.status === status);
          return (
            <>
              <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'LINES', label: 'Statement lines', count: open.length }, { id: 'RECORDS', label: 'Reconciliations' }, { id: 'SETTLEMENT', label: 'Settlement' }]} />
              {tab === 'LINES' && (
                <Card>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 p-4">
                    <Select className="!w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="UNMATCHED">Not yet matched</option><option value="MATCHED">Matched</option><option value="EXCEPTION">Exceptions</option><option value="ALL">All lines</option></Select>
                    <div className="flex flex-wrap gap-2">
                      {can('reconciliation.manage') && !config?.simulation && <Button variant="outline" icon={<FileUp className="h-4 w-4" />} onClick={() => setImporting(true)}>Import bank statement</Button>}
                      {can('reconciliation.manage') && <Button variant="outline" icon={<Wand2 className="h-4 w-4" />} loading={auto.busy} onClick={() => auto.run()}>Match automatically</Button>}
                    </div>
                  </div>
                  <DataTable rowKey={(l: any) => l.id} dense rows={rows.slice(0, 200)} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">{status === 'UNMATCHED' ? 'Every line is matched.' : 'No lines.'}</p>} columns={[
                    { key: 'd', header: 'Date', render: (l: any) => fmtDate(l.valueDate) },
                    { key: 'r', header: 'Reference', render: (l: any) => <div><p className="font-bold">{l.reference}</p><p className="max-w-[260px] truncate text-xs text-ink-400">{l.description}</p></div> },
                    { key: 'c', header: 'Channel', hideOnMobile: true, render: (l: any) => humanize(l.channel) },
                    { key: 'a', header: 'Amount', align: 'right', render: (l: any) => <span className={l.direction === 'CREDIT' ? 'font-semibold text-emerald-600' : 'font-semibold'}>{l.direction === 'CREDIT' ? '+' : '-'}{fmtMoney(l.amount, cur, { hideCurrency: true })}</span> },
                    { key: 's', header: 'Status', render: (l: any) => <div><StatusBadge status={l.status} />{l.note && <p className="mt-0.5 max-w-[170px] truncate text-[11px] text-ink-400">{l.note}</p>}</div> },
                    { key: 'x', header: '', align: 'right', render: (l: any) => l.status === 'UNMATCHED' && can('reconciliation.manage') && <Button size="sm" variant="outline" onClick={() => setResolving(l)}>Resolve</Button> },
                  ]} />
                  {rows.length > 200 && <p className="border-t border-ink-100 px-5 py-3 text-xs text-ink-400">Showing the latest 200 of {rows.length} lines.</p>}
                </Card>
              )}
              {tab === 'LINES' && !config?.simulation && (imports.data?.imports.length ?? 0) > 0 && (
                <Card className="mt-5">
                  <CardHeader title="Statements imported" subtitle="Uploading the same lines again is harmless: lines already present are skipped" />
                  <DataTable rowKey={(i: any) => i.id} dense rows={imports.data!.imports.slice(0, 8)} columns={[
                    { key: 'f', header: 'File', render: (i: any) => <div><p className="font-bold">{i.fileName}</p><p className="text-xs text-ink-400">{fmtDateTime(i.importedAt)} · {i.importedBy ?? 'system'}</p></div> },
                    { key: 'c', header: 'Currency', hideOnMobile: true, render: (i: any) => i.currency },
                    { key: 'n', header: 'New lines', align: 'right', render: (i: any) => i.added },
                    { key: 'd', header: 'Already there', align: 'right', hideOnMobile: true, render: (i: any) => i.duplicates },
                    { key: 'm', header: 'Matched', align: 'right', render: (i: any) => i.matched },
                  ]} />
                </Card>
              )}
            </>
          );
        }}
      </Async>
      {importing && <ImportModal currency={cur} onClose={() => setImporting(false)} />}
      {tab === 'RECORDS' && (
        <Card>
          <CardHeader title="Reconciliations" subtitle="Prepared by one person, approved by another" action={can('reconciliation.manage') && <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setPreparing(true)}>Prepare</Button>} />
          <Async q={records}>
            {({ records: list }) => (
              <DataTable rowKey={(r: any) => r.id} rows={list} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">No reconciliation prepared yet.</p>} columns={[
                { key: 'r', header: 'Reconciliation', render: (r: any) => <div><p className="font-bold">{r.reference}</p><p className="text-xs text-ink-400">{fmtDate(r.from)} to {fmtDate(r.to)} · {r.currency}</p></div> },
                { key: 'l', header: 'Ledger', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.ledgerBalance, r.currency) },
                { key: 'b', header: 'Statement', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.statementBalance, r.currency) },
                { key: 'd', header: 'Difference', align: 'right', render: (r: any) => <Badge tone={r.difference === 0 && r.unmatched === 0 ? 'green' : 'red'}>{fmtMoney(r.difference, r.currency)}{r.unmatched > 0 ? ` · ${r.unmatched} open` : ''}</Badge> },
                { key: 's', header: 'Status', render: (r: any) => <div><StatusBadge status={r.status} /><p className="mt-0.5 text-[11px] text-ink-400">{r.approver ? `Approved by ${r.approver}` : `Prepared by ${r.preparer ?? 'system'} ${fmtDateTime(r.createdAt)}`}</p></div> },
                { key: 'a', header: '', align: 'right', render: (r: any) => r.status === 'OPEN' && can('reconciliation.manage') && <Button size="sm" icon={<CircleCheck className="h-4 w-4" />} loading={approve.busy} onClick={() => approve.run(r.id)}>Approve</Button> },
              ]} />
            )}
          </Async>
        </Card>
      )}
      {tab === 'SETTLEMENT' && <SettlementPanel currency={cur} />}
      {resolving && <ResolveModal line={resolving} onClose={() => setResolving(null)} />}
      {preparing && <PrepareModal currency={cur} onClose={() => setPreparing(false)} today={me?.businessDate ?? ''} />}
    </>
  );
}

function ResolveModal({ line, onClose }: { line: any; onClose: () => void }) {
  const debit = line.direction === 'DEBIT';
  const [action, setAction] = useState(debit ? 'POST_BANK_CHARGE' : 'POST_UNALLOCATED_RECEIPT');
  const [note, setNote] = useState('');
  const save = useAction(() => post(`/admin/recon/lines/${line.id}/resolve`, { action, note }), { success: 'Line resolved and recorded', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Resolve a statement line" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={note.trim().length < 3} onClick={() => save.run()}>Resolve</Button></>}>
      <div className="space-y-4">
        <div className="rounded-xl bg-ink-50 p-4"><p className="font-bold">{line.description}</p><p className="text-lg font-extrabold tabular-nums">{debit ? '-' : '+'}{fmtMoney(line.amount, line.currency)}</p><p className="text-xs text-ink-400">{line.reference} · {fmtDate(line.valueDate)} · {humanize(line.channel)}</p></div>
        <Field label="What is it?"><Select value={action} onChange={(e) => setAction(e.target.value)}>
          {debit && <option value="POST_BANK_CHARGE">A bank charge: record it as an expense</option>}
          {!debit && <option value="POST_UNALLOCATED_RECEIPT">Money received that nobody has claimed: hold it in suspense</option>}
          <option value="MARK_EXCEPTION">Cannot explain it yet: mark as an exception</option>
        </Select></Field>
        <Field label="Note for the record"><Textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Banner tone="info">Unclaimed receipts are never treated as income. They stay in suspense until they are matched to a customer or returned.</Banner>
      </div>
    </Modal>
  );
}

function PrepareModal({ currency, today, onClose }: { currency: Currency; today: string; onClose: () => void }) {
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [notes, setNotes] = useState('');
  const save = useAction(() => post('/admin/recon/records', { currency, from, to, notes: notes || undefined }), { success: 'Reconciliation prepared. A second person must approve it.', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Prepare a ${currency} reconciliation`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={!from || !to || from > to} onClick={() => save.run()}>Prepare</Button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3"><Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field></div>
        <Field label="Notes" optional><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <p className="text-xs text-ink-400">Compares the safeguarded customer account in the ledger with the statement lines up to the end date.</p>
      </div>
    </Modal>
  );
}

/** Phase 4 settlement monitoring: what our ledger says each channel should settle, against what the partner statement shows. */
function SettlementPanel({ currency }: { currency: Currency }) {
  const q = useQuery({ queryKey: ['settlement', currency], queryFn: () => get<any>(`/admin/settlement?currency=${currency}`) });
  return (
    <Async q={q}>
      {(d) => {
        const p = d.position;
        const short = p.surplus < 0;
        return (
          <div className="space-y-5">
            {short
              ? <Banner tone="error" title="Customer money is under-backed">The safeguarded account is short by {fmtMoney(-p.surplus, currency)}. The end-of-day sweep tops it up from own cash; if own cash cannot cover it, payouts will be refused until it is funded.</Banner>
              : <Banner tone="success" title="Customer money is fully backed">The safeguarded account holds {fmtMoney(p.safeguardedCash, currency)} against {fmtMoney(p.customerLiabilities, currency)} owed to customers{p.surplus > 0 ? `, with ${fmtMoney(p.surplus, currency)} of own money still to be released at end of day` : ''}.</Banner>}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
              <Stat label="Safeguarded cash" value={fmtMoney(p.safeguardedCash, currency)} hint={p.coverageRatio === null ? 'No customer balances' : `${(p.coverageRatio * 100).toFixed(1)}% of what is owed`} />
              <Stat label="Own operating cash" value={fmtMoney(p.ownCash, currency)} hint="Settlement top-ups come from here" tone="gold" />
              <Stat label="Payouts waiting" value={String(d.waiting.count)} hint={`${fmtMoney(d.waiting.amount, currency)} approved or pending`} tone="blue" />
              <Stat label="Unmatched statement lines" value={String(d.totals.openLines)} hint={`Last ${d.table.length ? '14 days' : 'period'}`} tone={d.totals.openLines > 0 ? 'red' : 'teal'} />
            </div>
            <Card>
              <CardHeader title="Channel settlement, last 14 days" subtitle={`${fmtDate(d.from)} to ${fmtDate(d.to)}. The difference is what we expected to settle less what the partner statement shows.`} />
              <DataTable rowKey={(r: any) => `${r.channel}|${r.day}`} dense rows={d.table} empty={<p className="px-5 py-10 text-center text-sm text-ink-400">No channel activity in this period.</p>} columns={[
                { key: 'd', header: 'Date', render: (r: any) => fmtDate(r.day) },
                { key: 'c', header: 'Channel', render: (r: any) => humanize(r.channel) },
                { key: 'in', header: 'Collected', align: 'right', render: (r: any) => <span>{fmtMoney(r.collections.amount, currency)}<span className="ml-1 text-xs text-ink-400">({r.collections.count})</span></span> },
                { key: 'out', header: 'Paid out', align: 'right', render: (r: any) => <span>{fmtMoney(r.payouts.amount, currency)}<span className="ml-1 text-xs text-ink-400">({r.payouts.count})</span></span> },
                { key: 'e', header: 'Expected net', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.expectedNet, currency) },
                { key: 's', header: 'Partner statement', align: 'right', hideOnMobile: true, render: (r: any) => fmtMoney(r.statementNet, currency) },
                { key: 'x', header: 'Difference', align: 'right', render: (r: any) => <Badge tone={r.difference === 0 ? 'green' : 'red'}>{r.difference === 0 ? 'Settled' : fmtMoney(r.difference, currency)}</Badge> },
              ]} />
            </Card>
            {d.failedPayouts.length > 0 && (
              <Card>
                <CardHeader title="Failed payouts" subtitle="The money was never sent and the customer's held funds were released" />
                <ul className="divide-y divide-ink-100">{d.failedPayouts.map((f: any) => <li key={f.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm"><div><p className="font-bold">{f.reference} · {humanize(f.method)}</p><p className="text-xs text-ink-400">{fmtDate(f.date)} · {f.reason ?? 'No reason given'}</p></div><b className="tabular-nums">{fmtMoney(f.amount, currency)}</b></li>)}</ul>
              </Card>
            )}
          </div>
        );
      }}
    </Async>
  );
}

/** Uploads the safeguarding bank's statement. Lines are matched to deposits and payouts by the Tatmaq reference quoted in the payment. */
function ImportModal({ currency, onClose }: { currency: Currency; onClose: () => void }) {
  const [cur, setCur] = useState<Currency>(currency);
  const [channel, setChannel] = useState('PARTNER_BANK');
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<{ rows: number; added: number; duplicates: number; matched: number } | null>(null);
  const go = useAction(() => {
    const f = new FormData();
    f.append('currency', cur);
    f.append('channel', channel);
    f.append('file', file!);
    return upload<{ rows: number; added: number; duplicates: number; matched: number }>('/admin/recon/import', f);
  }, { onSuccess: setResult });
  return (
    <Modal open onClose={onClose} title="Import a bank statement" footer={<>{result ? <Button onClick={onClose}>Done</Button> : <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={go.busy} disabled={!file} onClick={() => go.run()}>Import</Button></>}</>}>
      {result ? (
        <div className="space-y-3">
          <Banner tone="success" title={`${result.added} new line${result.added === 1 ? '' : 's'} imported`}>{result.matched} matched to the ledger automatically{result.duplicates ? `, ${result.duplicates} already present and skipped` : ''}. Lines still unmatched are exceptions for you to resolve.</Banner>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-ink-600">Export the statement from internet banking as a CSV file. The first row must name the columns: a date, a description or reference, and either Debit and Credit columns or one signed Amount column.</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Account currency"><Select value={cur} onChange={(e) => setCur(e.target.value as Currency)}><option value="USD">US dollars</option><option value="ZWG">ZiG</option></Select></Field>
            <Field label="Bank or channel" hint="A label for these lines"><Input value={channel} onChange={(e) => setChannel(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))} /></Field>
          </div>
          <Field label="Statement file (CSV)"><input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-ink-50 file:px-3 file:py-2 file:text-sm file:font-semibold" /></Field>
          <p className="text-xs text-ink-400">Customers are asked to quote their reference (it looks like DEP-20261129-000123) when they pay. The system finds it in the description, however the bank spaces it.</p>
        </div>
      )}
    </Modal>
  );
}
