import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Fingerprint, Search } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtDateTime, humanize } from '../../lib/format';
import { Badge, Banner, Button, Card, DataTable, Input, Modal, PageHeader, Select, useDebounced } from '../../components/ui';
import { Async, errMsg } from '../../components/shared';

export function AuditPage() {
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('');
  const [entity, setEntity] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [limit, setLimit] = useState(100);
  const term = useDebounced(search);
  const [open, setOpen] = useState<any | null>(null);
  const qs = new URLSearchParams({ limit: String(limit) });
  if (term) qs.set('q', term);
  if (action) qs.set('action', action);
  if (entity) qs.set('entity', entity);
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  const q = useQuery({ queryKey: ['admin-audit', qs.toString()], queryFn: () => get<{ entries: any[]; actions: string[] }>(`/admin/audit?${qs}`) });
  const [check, setCheck] = useState<{ busy: boolean; result?: { valid: boolean; checked: number; firstBadId: number | null }; error?: string }>({ busy: false });

  const verify = async () => {
    setCheck({ busy: true });
    try { setCheck({ busy: false, result: await get('/admin/audit/verify') }); } catch (e) { setCheck({ busy: false, error: errMsg(e) }); }
  };

  return (
    <>
      <PageHeader title="Audit trail" subtitle="Every sign-in, approval, change and report run, with who did it and when. Entries are chained together, so any later change to history is detectable."
        actions={<Button variant="outline" icon={<Fingerprint className="h-4 w-4" />} loading={check.busy} onClick={verify}>Verify integrity</Button>} />
      {check.result && (check.result.valid
        ? <div className="mb-4"><Banner tone="success" title="The audit trail is intact">All {check.result.checked.toLocaleString('en-US')} entries link correctly. None has been altered or removed.</Banner></div>
        : <div className="mb-4"><Banner tone="error" title="The audit trail has been tampered with">The chain breaks at entry #{check.result.firstBadId}. Treat this as a security incident.</Banner></div>)}
      {check.error && <div className="mb-4"><Banner tone="error">{check.error}</Banner></div>}
      <Card>
        <div className="grid gap-3 border-b border-ink-100 p-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative lg:col-span-2"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" /><Input className="pl-9" placeholder="Search the summary or record number" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          <Select value={action} onChange={(e) => setAction(e.target.value)}><option value="">All actions</option>{(q.data?.actions ?? []).map((a) => <option key={a} value={a}>{humanize(a)}</option>)}</Select>
          <Select value={entity} onChange={(e) => setEntity(e.target.value)}><option value="">All records</option>{['customer', 'account', 'deposit', 'withdrawal', 'transfer', 'loan', 'loan_application', 'approval', 'user', 'report', 'settings', 'card'].map((e) => <option key={e} value={e}>{humanize(e)}</option>)}</Select>
          <div className="grid grid-cols-2 gap-2"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>
        </div>
        <Async q={q}>
          {({ entries }) => (
            <>
              <DataTable rowKey={(e: any) => e.id} dense rows={entries} onRowClick={(e: any) => setOpen(e)} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">No entries match.</p>} columns={[
                { key: 't', header: 'When', render: (e: any) => <span className="whitespace-nowrap text-ink-500">{fmtDateTime(e.ts)}</span> },
                { key: 'w', header: 'Who', render: (e: any) => <div><p className="font-semibold">{e.actor_label ?? 'System'}</p><p className="text-xs text-ink-400">{humanize(e.actor_role ?? 'SYSTEM')}</p></div> },
                { key: 'a', header: 'Action', render: (e: any) => <Badge tone="slate">{humanize(e.action)}</Badge> },
                { key: 's', header: 'What happened', hideOnMobile: true, render: (e: any) => <span className="line-clamp-2 max-w-lg text-ink-600">{e.summary}</span> },
              ]} />
              {entries.length >= limit && limit < 300 && <div className="border-t border-ink-100 p-4 text-center"><Button variant="outline" onClick={() => setLimit(limit + 100)}>Show more</Button></div>}
            </>
          )}
        </Async>
      </Card>
      {open && (
        <Modal open onClose={() => setOpen(null)} wide title={`Entry #${open.id}`} footer={<Button variant="ghost" onClick={() => setOpen(null)}>Close</Button>}>
          <div className="space-y-4">
            <p className="text-sm font-semibold">{open.summary}</p>
            <dl className="grid gap-2 text-sm sm:grid-cols-2"><div><dt className="text-ink-400">When</dt><dd className="font-semibold">{fmtDateTime(open.ts)}</dd></div><div><dt className="text-ink-400">Who</dt><dd className="font-semibold">{open.actor_label ?? 'System'} ({humanize(open.actor_role ?? 'SYSTEM')})</dd></div><div><dt className="text-ink-400">Record</dt><dd className="font-semibold">{humanize(open.entity_type)} {open.entity_id}</dd></div><div><dt className="text-ink-400">From address</dt><dd className="font-semibold">{open.ip ?? '-'}</dd></div></dl>
            {(open.before || open.after) && (
              <div className="grid gap-3 sm:grid-cols-2">
                {[['Before', open.before], ['After', open.after]].map(([label, v]) => <div key={label as string}><p className="mb-1 text-xs font-bold uppercase tracking-wide text-ink-400">{label as string}</p><pre className="max-h-64 overflow-auto rounded-xl bg-ink-50 p-3 text-xs text-ink-700">{v ? JSON.stringify(v, null, 2) : 'None'}</pre></div>)}
              </div>
            )}
            <p className="break-all rounded-lg bg-ink-50 px-3 py-2 font-mono text-[11px] text-ink-400">Chain hash {open.hash}</p>
          </div>
        </Modal>
      )}
    </>
  );
}
