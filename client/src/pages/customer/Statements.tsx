import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtDate, monthRange } from '../../lib/format';
import { Banner, Card, CardHeader, Field, Input, PageHeader, Tabs } from '../../components/ui';
import { Async, AccountSelect, FileButton, todayISO } from '../../components/shared';
import { useAuth } from '../../state/auth';

type Preset = 'month' | 'last' | 'quarter' | 'custom';

export function StatementsPage() {
  const { config } = useAuth();
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  const today = todayISO();
  const [accountId, setAccountId] = useState<number | null>(null);
  const [preset, setPreset] = useState<Preset>('month');
  const [custom, setCustom] = useState<[string, string]>([monthRange(today, 0)[0], today]);
  const list = accounts.data?.accounts ?? [];
  useEffect(() => { if (accountId === null && list.length) setAccountId(list[0].id); }, [list, accountId]);

  const [from, to] = preset === 'month' ? [monthRange(today, 0)[0], today] : preset === 'last' ? monthRange(today, 1) : preset === 'quarter' ? [monthRange(today, 2)[0], today] : custom;
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const q = `from=${from}&to=${to}`;

  return (
    <>
      <PageHeader title="Statements" subtitle="Official statements with opening and closing balances. Download them as PDF or CSV." />
      <Card className="max-w-2xl">
        <CardHeader title="Choose a statement" icon={<FileText className="h-[18px] w-[18px]" />} />
        <Async q={accounts}>
          {() => (
            <div className="space-y-5 p-5">
              <Field label="Account"><AccountSelect accounts={list} value={accountId} onChange={setAccountId} /></Field>
              <div>
                <p className="mb-1.5 text-sm font-semibold text-ink-700">Period</p>
                <Tabs<Preset> value={preset} onChange={setPreset} tabs={[{ id: 'month', label: 'This month' }, { id: 'last', label: 'Last month' }, { id: 'quarter', label: 'Last 3 months' }, { id: 'custom', label: 'Custom' }]} />
                {preset === 'custom' && (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="From"><Input type="date" value={custom[0]} max={today} onChange={(e) => setCustom([e.target.value, custom[1]])} /></Field>
                    <Field label="To"><Input type="date" value={custom[1]} max={today} onChange={(e) => setCustom([custom[0], e.target.value])} /></Field>
                  </div>
                )}
                {valid ? <p className="text-sm text-ink-400">{fmtDate(from)} to {fmtDate(to)}</p> : <p className="text-sm font-medium text-red-600">Choose a start date that is on or before the end date.</p>}
              </div>
              {valid && accountId !== null && (
                <div className="flex flex-wrap gap-2">
                  <FileButton size="md" variant="primary" path={`/me/accounts/${accountId}/statement?${q}&format=pdf`} label="Open PDF" />
                  <FileButton size="md" path={`/me/accounts/${accountId}/statement?${q}&format=pdf`} label="Download PDF" download />
                  <FileButton size="md" path={`/me/accounts/${accountId}/statement?${q}&format=csv`} label="Download CSV" download />
                </div>
              )}
              {config?.simulation && <Banner tone="info">Statements from this simulation carry a SIMULATION watermark. They are not evidence of real funds.</Banner>}
            </div>
          )}
        </Async>
      </Card>
    </>
  );
}
