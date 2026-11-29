import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { get } from '../../lib/api';
import { humanize } from '../../lib/format';
import { Button, Card, Field, Input, PageHeader, Select, useDebounced } from '../../components/ui';
import { Async, AccountSelect, FileButton, TxnList, todayISO } from '../../components/shared';

const TYPES = ['DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'INTEREST_PAYMENT', 'LOAN_DISBURSEMENT', 'LOAN_REPAYMENT', 'CARD_PURCHASE', 'ACCOUNT_FEE', 'REVERSAL'];

export function TransactionsPage() {
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  const [accountId, setAccountId] = useState<number | null>(null);
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(50);
  const term = useDebounced(search);
  const list = accounts.data?.accounts ?? [];
  useEffect(() => { if (accountId === null && list.length) setAccountId(list[0].id); }, [list, accountId]);
  const account = list.find((a) => a.id === accountId);
  const txns = useQuery({
    queryKey: ['account-txns', accountId, type, term, limit], enabled: accountId !== null,
    queryFn: () => get<{ transactions: any[] }>(`/me/accounts/${accountId}/transactions?limit=${limit}${type ? `&type=${type}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}`),
  });
  const monthStart = `${todayISO().slice(0, 8)}01`;

  return (
    <>
      <PageHeader title="Transactions" subtitle="Everything that moved in or out of your accounts." actions={accountId !== null && <FileButton path={`/me/accounts/${accountId}/statement?from=${monthStart}&to=${todayISO()}&format=csv`} label="Export this month" download />} />
      <Card>
        <div className="grid gap-3 border-b border-ink-100 p-4 sm:grid-cols-3">
          <Field label="Account"><AccountSelect accounts={list} value={accountId} onChange={(id) => { setAccountId(id); setLimit(50); }} /></Field>
          <Field label="Type"><Select value={type} onChange={(e) => { setType(e.target.value); setLimit(50); }}><option value="">All types</option>{TYPES.map((t) => <option key={t} value={t}>{humanize(t)}</option>)}</Select></Field>
          <Field label="Search"><div className="relative"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" /><Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or reference" /></div></Field>
        </div>
        <Async q={txns}>
          {({ transactions }) => (
            <>
              <TxnList items={transactions} currency={account?.currency ?? 'USD'} />
              {transactions.length >= limit && limit < 200 && <div className="border-t border-ink-100 p-4 text-center"><Button variant="outline" onClick={() => setLimit(limit + 50)}>Show more</Button></div>}
            </>
          )}
        </Async>
      </Card>
    </>
  );
}
