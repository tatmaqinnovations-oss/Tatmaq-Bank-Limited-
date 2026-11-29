import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtDate, fmtMoney, humanize } from '../../lib/format';
import { Avatar, Badge, Card, DataTable, Input, PageHeader, Select, StatusBadge, useDebounced } from '../../components/ui';
import { Async } from '../../components/shared';

const STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'RESTRICTED', 'REJECTED', 'CLOSED'];

export function CustomersPage() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const term = useDebounced(search);
  const status = params.get('status') ?? '';
  const q = useQuery({ queryKey: ['admin-customers', term, status], queryFn: () => get<{ customers: any[] }>(`/admin/customers?limit=100${term ? `&q=${encodeURIComponent(term)}` : ''}${status ? `&status=${status}` : ''}`) });

  return (
    <>
      <PageHeader title="Customers" subtitle="Applications, verification and every account holder." />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-ink-100 p-4">
          <div className="relative min-w-[220px] flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" /><Input className="pl-9" placeholder="Search name, ID, phone, customer or account number" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          <Select className="!w-auto" value={status} onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {})}><option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}</Select>
        </div>
        <Async q={q}>
          {({ customers }) => (
            <DataTable rowKey={(c: any) => c.id} rows={customers} onRowClick={(c: any) => nav(`/admin/customers/${c.id}`)} columns={[
              { key: 'n', header: 'Customer', render: (c: any) => <div className="flex items-center gap-3"><Avatar name={c.fullName} size={34} /><div><p className="font-bold">{c.fullName}</p><p className="text-xs text-ink-400">{c.customerNumber ?? 'No number yet'} · {c.phone}</p></div></div> },
              { key: 't', header: 'Type', hideOnMobile: true, render: (c: any) => humanize(c.type) },
              { key: 's', header: 'Status', render: (c: any) => <StatusBadge status={c.status} /> },
              { key: 'k', header: 'Verification', hideOnMobile: true, render: (c: any) => <Badge tone={c.kycStatus === 'VERIFIED' ? 'green' : c.kycStatus === 'REJECTED' ? 'red' : 'amber'}>{humanize(c.kycTier)} · {humanize(c.kycStatus)}</Badge> },
              { key: 'a', header: 'Accounts', align: 'right', hideOnMobile: true, render: (c: any) => c.accounts },
              { key: 'b', header: 'USD balance', align: 'right', render: (c: any) => fmtMoney(c.usdBalance, 'USD') },
              { key: 'j', header: 'Applied', hideOnMobile: true, render: (c: any) => fmtDate(c.createdAt) },
            ]} />
          )}
        </Async>
      </Card>
    </>
  );
}
