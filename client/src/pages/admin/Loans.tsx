import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import { fmtDate, fmtMoney, humanize } from '../../lib/format';
import { Badge, Card, DataTable, PageHeader, Select, SimTag, StatusBadge, Tabs } from '../../components/ui';
import { Async } from '../../components/shared';

type Tab = 'APPS' | 'BOOK' | 'ARREARS';

const APP_FILTERS: Array<[string, string]> = [['OPEN', 'Open applications'], ['SUBMITTED', 'Waiting for review'], ['UNDER_REVIEW', 'Waiting for a decision'], ['APPROVED', 'Needs agreement'], ['AGREEMENT_ISSUED', 'Waiting for signature'], ['ACCEPTED', 'Ready to pay out'], ['DISBURSED', 'Paid out'], ['REJECTED', 'Declined'], ['ALL', 'Everything']];
const OPEN = ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'AGREEMENT_ISSUED', 'ACCEPTED'];

export function LoansAdminPage() {
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>('APPS');
  const [filter, setFilter] = useState('OPEN');
  const apps = useQuery({ queryKey: ['admin-loan-apps'], queryFn: () => get<{ applications: any[] }>('/admin/loans/applications') });
  const book = useQuery({ queryKey: ['admin-loans'], queryFn: () => get<{ loans: any[] }>('/admin/loans') });
  const openCount = (apps.data?.applications ?? []).filter((a) => OPEN.includes(a.status)).length;
  const arrears = (book.data?.loans ?? []).filter((l) => l.status === 'ACTIVE' && l.daysPastDue > 0);

  return (
    <>
      <PageHeader title="Loans" subtitle="Applications move through review, decision, agreement and payout, each step by the right person. Loans are funded from the company's own money only." />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'APPS', label: 'Applications', count: openCount }, { id: 'BOOK', label: 'Loan book' }, { id: 'ARREARS', label: 'In arrears', count: arrears.length }]} />
      {tab === 'APPS' && (
        <Card>
          <div className="border-b border-ink-100 p-4"><Select className="!w-auto" value={filter} onChange={(e) => setFilter(e.target.value)}>{APP_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></div>
          <Async q={apps}>
            {({ applications }) => {
              const rows = applications.filter((a) => (filter === 'ALL' ? true : filter === 'OPEN' ? OPEN.includes(a.status) : a.status === filter));
              return (
                <DataTable rowKey={(a: any) => a.id} rows={rows} onRowClick={(a: any) => nav(`/admin/loans/applications/${a.id}`)} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">No applications here.</p>} columns={[
                  { key: 'r', header: 'Application', render: (a: any) => <div><p className="flex items-center gap-2 font-bold">{a.reference}{a.simulated && <SimTag />}</p><p className="text-xs text-ink-400">{fmtDate(a.submittedAt)}</p></div> },
                  { key: 'c', header: 'Customer', render: (a: any) => <div><p className="font-semibold">{a.customerName}</p><p className="text-xs text-ink-400">{a.customerNumber}</p></div> },
                  { key: 'p', header: 'Product', hideOnMobile: true, render: (a: any) => <span className="text-ink-600">{a.productName}</span> },
                  { key: 'a', header: 'Amount', align: 'right', render: (a: any) => <b>{fmtMoney(a.approvedAmount ?? a.amount, a.currency)}</b> },
                  { key: 't', header: 'Term', hideOnMobile: true, render: (a: any) => `${a.termMonths} mo` },
                  { key: 'k', header: 'Checks', hideOnMobile: true, render: (a: any) => { const fail = (a.assessment?.checks ?? []).filter((c: any) => !c.pass && c.severity === 'BLOCK').length; return fail ? <Badge tone="red">{fail} failed</Badge> : <Badge tone="green">Passed</Badge>; } },
                  { key: 's', header: 'Status', render: (a: any) => <StatusBadge status={a.status} /> },
                ]} />
              );
            }}
          </Async>
        </Card>
      )}
      {(tab === 'BOOK' || tab === 'ARREARS') && (
        <Card>
          <Async q={book}>
            {({ loans }) => (
              <DataTable rowKey={(l: any) => l.id} rows={tab === 'BOOK' ? loans : arrears} onRowClick={(l: any) => nav(`/admin/loans/${l.id}`)} empty={<p className="px-5 py-12 text-center text-sm text-ink-400">{tab === 'ARREARS' ? 'No loans are overdue.' : 'No loans yet.'}</p>} columns={[
                { key: 'r', header: 'Loan', render: (l: any) => <div><p className="flex items-center gap-2 font-bold">{l.reference}{l.simulated && <SimTag />}</p><p className="text-xs text-ink-400">Paid out {fmtDate(l.disbursedOn)}</p></div> },
                { key: 'c', header: 'Customer', render: (l: any) => <div><p className="font-semibold">{l.customerName}</p><p className="text-xs text-ink-400">{l.customerNumber}</p></div> },
                { key: 'o', header: 'Outstanding', align: 'right', render: (l: any) => <b>{fmtMoney(l.principalOutstanding, l.currency)}</b> },
                { key: 'i', header: 'Instalment', align: 'right', hideOnMobile: true, render: (l: any) => fmtMoney(l.instalment, l.currency) },
                { key: 'd', header: 'Arrears', render: (l: any) => (l.status === 'ACTIVE' ? (l.daysPastDue ? <Badge tone="red">{l.daysPastDue} days · {humanize(l.arrearsBucket)}</Badge> : <Badge tone="green">Current</Badge>) : <StatusBadge status={l.status} />) },
                { key: 'p', header: 'Provision', align: 'right', hideOnMobile: true, render: (l: any) => fmtMoney(l.provisionAmount, l.currency) },
              ]} />
            )}
          </Async>
        </Card>
      )}
    </>
  );
}
