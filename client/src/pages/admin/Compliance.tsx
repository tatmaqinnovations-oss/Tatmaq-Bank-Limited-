import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Siren } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, DataTable, Empty, Field, KV, Modal, PageHeader, Select, StatusBadge, Tabs, Textarea } from '../../components/ui';
import { Async, useAction } from '../../components/shared';

type Tab = 'OPEN' | 'UNDER_REVIEW' | 'DONE';

const RULE_HELP: Record<string, string> = {
  HIGH_VALUE: 'A single transaction above the reporting threshold.',
  STRUCTURING: 'Several transactions just below the threshold, which can indicate deliberate splitting.',
  VELOCITY: 'Unusually many transactions in a short time.',
  PASS_THROUGH: 'Money arrives and leaves again almost at once.',
  UNUSUAL_AMOUNT: 'Far larger than this customer\'s normal activity.',
  NEW_ACCOUNT_LARGE: 'A large movement on a very new account.',
};

export function ComplianceAdminPage() {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin-alerts'], queryFn: () => get<{ alerts: any[] }>('/admin/alerts'), refetchInterval: 30_000 });
  const [tab, setTab] = useState<Tab>('OPEN');
  const [reviewing, setReviewing] = useState<any | null>(null);

  return (
    <>
      <PageHeader title="Compliance alerts" subtitle="Transactions the monitoring rules flagged. Review each one, record what you found, and escalate anything serious to the compliance officer." />
      <Async q={q}>
        {({ alerts }) => {
          const open = alerts.filter((a) => a.status === 'OPEN');
          const under = alerts.filter((a) => a.status === 'UNDER_REVIEW');
          const done = alerts.filter((a) => !['OPEN', 'UNDER_REVIEW'].includes(a.status));
          const list = tab === 'OPEN' ? open : tab === 'UNDER_REVIEW' ? under : done;
          return (
            <>
              <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'OPEN', label: 'New', count: open.length }, { id: 'UNDER_REVIEW', label: 'Under review', count: under.length }, { id: 'DONE', label: 'Closed' }]} />
              <Card>
                <DataTable rowKey={(a: any) => a.id} rows={list} empty={<Empty icon={<Siren className="h-5 w-5" />} title="No alerts here" />} columns={[
                  { key: 'r', header: 'Rule', render: (a: any) => <div><p className="font-bold">{humanize(a.rule_code)}</p><p className="max-w-xs text-xs text-ink-400">{a.details?.note ?? RULE_HELP[a.rule_code]}</p></div> },
                  { key: 'c', header: 'Customer', render: (a: any) => <div><Link to={`/admin/customers/${a.customer_id}`} className="font-semibold text-brand-700 hover:underline">{a.full_name}</Link><p className="text-xs text-ink-400">{a.account_number}</p></div> },
                  { key: 'a', header: 'Amount', align: 'right', hideOnMobile: true, render: (a: any) => (a.details?.amount ? fmtMoney(a.details.amount, a.details.currency ?? 'USD') : '-') },
                  { key: 'v', header: 'Severity', render: (a: any) => <StatusBadge status={a.severity} /> },
                  { key: 's', header: 'Status', render: (a: any) => <div><StatusBadge status={a.status} /><p className="mt-0.5 text-[11px] text-ink-400">{fmtDateTime(a.created_at)}</p></div> },
                  { key: 'x', header: '', align: 'right', render: (a: any) => can('compliance.review') && <Button size="sm" variant={['OPEN', 'UNDER_REVIEW'].includes(a.status) ? 'primary' : 'ghost'} onClick={() => setReviewing(a)}>{['OPEN', 'UNDER_REVIEW'].includes(a.status) ? 'Review' : 'View'}</Button> },
                ]} />
              </Card>
            </>
          );
        }}
      </Async>
      {reviewing && <ReviewModal alert={reviewing} onClose={() => setReviewing(null)} />}
    </>
  );
}

function ReviewModal({ alert, onClose }: { alert: any; onClose: () => void }) {
  const closed = !['OPEN', 'UNDER_REVIEW'].includes(alert.status);
  const [status, setStatus] = useState(alert.status === 'OPEN' ? 'UNDER_REVIEW' : 'CLEARED');
  const [notes, setNotes] = useState('');
  const save = useAction(() => post(`/admin/alerts/${alert.id}/review`, { status, notes }), { success: 'Review recorded', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`${humanize(alert.rule_code)} alert`} footer={closed ? <Button variant="ghost" onClick={onClose}>Close</Button> : <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={notes.trim().length < 3} onClick={() => save.run()}>Save review</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-ink-600">{alert.details?.note ?? RULE_HELP[alert.rule_code]}</p>
        <KV rows={[['Customer', `${alert.full_name} (${alert.customer_number})`], ['Account', alert.account_number], ['Raised', fmtDateTime(alert.created_at)], ['Severity', <Badge key="s" tone={alert.severity === 'HIGH' ? 'red' : 'amber'}>{humanize(alert.severity)}</Badge>], ...(alert.details?.amount ? ([['Amount', fmtMoney(alert.details.amount, alert.details.currency ?? 'USD')]] as Array<[string, string]>) : []), ...(alert.review_notes ? ([['Earlier notes', alert.review_notes]] as Array<[string, string]>) : [])]} />
        {!closed && (
          <>
            <Field label="Outcome"><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="UNDER_REVIEW">Start reviewing</option><option value="CLEARED">Cleared: a normal explanation</option><option value="ESCALATED">Escalate to the compliance officer</option></Select></Field>
            <Field label="What did you find?"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            {status === 'ESCALATED' && <Banner tone="warn">Escalated alerts stay open on the compliance officer's list. Do not tell the customer about a suspicion report.</Banner>}
          </>
        )}
      </div>
    </Modal>
  );
}
