import { useEffect, useState } from 'react';
import { BookOpenCheck, FileSpreadsheet, Play, Printer, Scale } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import { fmtDate, fmtDateTime, fmtMoney, pct, type Currency } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, Field, Input, Loading, PageHeader, Select, cx } from '../../components/ui';
import { Async, FileButton, errMsg } from '../../components/shared';

interface Def { name: string; title: string; description: string; params: string[] }
interface Report { name: string; title: string; subtitle: string; currency?: Currency; columns: Array<{ key: string; label: string; type?: string }>; rows: Array<Record<string, any>>; notes?: string[]; meta?: Record<string, unknown> }

function cell(v: unknown, type: string | undefined, currency: Currency, kind?: string): string {
  if (v === null || v === undefined || v === '') return '';
  const t = kind ?? type;
  if (t === 'money') return fmtMoney(Number(v), currency);
  if (t === 'pct') return pct(Number(v));
  if (t === 'int') return Number(v).toLocaleString('en-US');
  if (t === 'date') return fmtDate(String(v));
  if (t === 'datetime') return fmtDateTime(String(v));
  return String(v);
}

export function ReportsPage() {
  const { me } = useAuth();
  const list = useQuery({ queryKey: ['report-list'], queryFn: () => get<{ reports: Def[]; businessDate: string }>('/admin/reports') });
  const [sel, setSel] = useState<Def | null>(null);
  const today = me?.businessDate ?? '';
  const [p, setP] = useState({ currency: 'USD' as Currency, asOf: today, from: `${today.slice(0, 8)}01`, to: today, date: today, month: today.slice(0, 7), account: '' });
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { if (!sel && list.data?.reports.length) setSel(list.data.reports[0]!); }, [list.data, sel]);
  useEffect(() => { setReport(null); setError(''); }, [sel]);

  const qs = (extra = '') => {
    if (!sel) return '';
    const u = new URLSearchParams();
    for (const k of sel.params) { const v = (p as Record<string, string>)[k]; if (v) u.set(k, v); }
    return `${u.toString()}${extra}`;
  };

  const run = async () => {
    setBusy(true);
    setError('');
    try { setReport((await get<{ report: Report }>(`/admin/reports/${sel!.name}?${qs()}`)).report); } catch (e) { setError(errMsg(e)); setReport(null); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Financial reports" subtitle="Every report is calculated from the ledger when you run it, and each run is recorded in the audit trail." />
      <Async q={list}>
        {({ reports }) => (
          <div className="grid gap-5 lg:grid-cols-4">
            <Card className="no-print h-fit lg:col-span-1">
              <CardHeader title="Reports" icon={<BookOpenCheck className="h-[18px] w-[18px]" />} />
              <ul className="max-h-[70vh] divide-y divide-ink-100 overflow-y-auto">
                {reports.map((r) => (
                  <li key={r.name}><button onClick={() => setSel(r)} className={cx('w-full px-5 py-3 text-left transition hover:bg-ink-50', sel?.name === r.name && 'bg-brand-50')}><p className={cx('text-sm font-bold', sel?.name === r.name && 'text-brand-800')}>{r.title}</p><p className="text-xs text-ink-400">{r.description}</p></button></li>
                ))}
              </ul>
            </Card>

            <div className="space-y-4 lg:col-span-3">
              {sel && (
                <Card className="no-print p-5">
                  <div className="flex flex-wrap items-end gap-3">
                    {sel.params.includes('currency') && <div className="w-36"><Field label="Currency"><Select value={p.currency} onChange={(e) => setP({ ...p, currency: e.target.value as Currency })}><option value="USD">US dollars</option><option value="ZWG">ZiG</option></Select></Field></div>}
                    {sel.params.includes('asOf') && <div className="w-40"><Field label="As at"><Input type="date" value={p.asOf} onChange={(e) => setP({ ...p, asOf: e.target.value })} /></Field></div>}
                    {sel.params.includes('from') && <div className="w-40"><Field label="From"><Input type="date" value={p.from} onChange={(e) => setP({ ...p, from: e.target.value })} /></Field></div>}
                    {sel.params.includes('to') && <div className="w-40"><Field label="To"><Input type="date" value={p.to} onChange={(e) => setP({ ...p, to: e.target.value })} /></Field></div>}
                    {sel.params.includes('date') && <div className="w-40"><Field label="Day"><Input type="date" value={p.date} onChange={(e) => setP({ ...p, date: e.target.value })} /></Field></div>}
                    {sel.params.includes('month') && <div className="w-40"><Field label="Month"><Input type="month" value={p.month} onChange={(e) => setP({ ...p, month: e.target.value })} /></Field></div>}
                    {sel.params.includes('account') && <div className="w-48"><Field label="Account code" optional><Input value={p.account} onChange={(e) => setP({ ...p, account: e.target.value })} placeholder="e.g. 1010 or 3010000010" /></Field></div>}
                    <Button icon={<Play className="h-4 w-4" />} loading={busy} onClick={run}>Run report</Button>
                    {report && <><FileButton path={`/admin/reports/${sel.name}?${qs('&format=csv')}`} label="CSV" download icon={<FileSpreadsheet className="h-4 w-4" />} size="md" /><Button variant="outline" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>Print</Button></>}
                  </div>
                </Card>
              )}
              {error && <Banner tone="error">{error}</Banner>}
              {busy && <Loading label="Calculating" />}
              {!busy && !report && !error && <Card className="no-print p-10 text-center text-sm text-ink-400">Choose the dates and press <b>Run report</b>.</Card>}
              {report && !busy && <ReportView r={report} />}
            </div>
          </div>
        )}
      </Async>
    </>
  );
}

function ReportView({ r }: { r: Report }) {
  const { config } = useAuth();
  const currency = r.currency ?? 'USD';
  const balanced = r.meta && 'balanced' in r.meta ? Boolean(r.meta.balanced) : null;
  return (
    <Card className="print-card overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ink-100 px-6 py-5">
        <div><p className="text-xs font-bold uppercase tracking-widest text-brand-700">Tatmaq Bank Limited</p><h2 className="text-2xl font-extrabold tracking-tight">{r.title}</h2><p className="text-sm text-ink-400">{r.subtitle}</p></div>
        <div className="flex items-center gap-2">{balanced !== null && <Badge tone={balanced ? 'green' : 'red'}><Scale className="h-3.5 w-3.5" />{balanced ? 'Balanced' : 'Does not balance'}</Badge>}<Badge tone="red">Simulation</Badge></div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead><tr className="bg-ink-50 text-left text-xs font-semibold uppercase tracking-wide text-ink-400">{r.columns.map((c) => <th key={c.key} className={cx('px-5 py-3', ['money', 'int', 'pct'].includes(c.type ?? '') && 'text-right')}>{c.label}</th>)}</tr></thead>
          <tbody className="divide-y divide-ink-100">
            {r.rows.map((row, i) => (
              <tr key={i} className={cx(row._style === 'header' && 'bg-ink-50/70 font-extrabold text-ink-700', row._style === 'total' && 'border-t-2 border-ink-200 bg-brand-50/40 font-extrabold', row._style === 'subtotal' && 'font-bold', row._style === 'muted' && 'text-ink-400')}>
                {r.columns.map((c) => <td key={c.key} className={cx('px-5 py-2.5', ['money', 'int', 'pct'].includes(row.kind ?? c.type ?? '') && 'text-right tabular-nums')}>{cell(row[c.key], c.type, currency, c.key === 'value' ? row.kind : undefined)}</td>)}
              </tr>
            ))}
            {r.rows.length === 0 && <tr><td colSpan={r.columns.length} className="px-5 py-10 text-center text-ink-400">No data for this selection.</td></tr>}
          </tbody>
        </table>
      </div>
      {r.notes && r.notes.length > 0 && <div className="border-t border-ink-100 px-6 py-4 text-xs text-ink-400">{r.notes.map((n, i) => <p key={i}>{n}</p>)}</div>}
      {config?.simulation && <p className="border-t border-ink-100 px-6 py-3 text-[11px] text-ink-300">Generated from simulated ledger data. Not for regulatory or tax filing until the system operates under a licence.</p>}
    </Card>
  );
}
