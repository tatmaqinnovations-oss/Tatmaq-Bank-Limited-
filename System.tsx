import { useQuery } from '@tanstack/react-query';
import { DatabaseBackup, HeartPulse, Play } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtBytes, fmtDate, fmtDateTime } from '../../lib/format';
import { Badge, Banner, Button, Card, CardHeader, KV, PageHeader } from '../../components/ui';
import { Async, useAction } from '../../components/shared';

const TLS: Record<string, [string, 'green' | 'amber' | 'red']> = {
  verified: ['Encrypted, and the server certificate is checked', 'green'],
  encrypted: ['Encrypted (add DATABASE_CA_CERT to also check the certificate)', 'amber'],
  local: ['The database is on this machine', 'green'],
  plain: ['Not encrypted', 'red'],
};

/** What an operator needs at a glance: where this runs, whether the schedule is alive, whether backups and message delivery are healthy. */
export function SystemPage() {
  const q = useQuery({ queryKey: ['system-health'], queryFn: () => get<any>('/admin/system/health'), refetchInterval: 30_000 });
  const run = useAction(() => post<{ rolledDays: number; businessDate: string }>('/admin/system/run-daily'), { success: (r) => (r.rolledDays ? `Closed ${r.rolledDays} day(s). The business date is now ${fmtDate(r.businessDate)}.` : 'Nothing was due. Everything is up to date.') });
  return (
    <>
      <PageHeader title="System health" subtitle="Where Tatmaq is running and whether the things that must happen every day are happening." />
      <Async q={q}>
        {(h) => {
          const tls = TLS[h.database.tls] ?? TLS.plain!;
          const daily = h.jobs.lastDaily;
          const queued = (h.messaging.queue?.QUEUED ?? 0) + (h.messaging.queue?.FAILED ?? 0);
          return (
            <div className="space-y-5">
              {h.warnings.map((w: string) => <Banner key={w} tone="warn">{w}</Banner>)}
              <div className="grid gap-5 lg:grid-cols-2">
                <Card>
                  <CardHeader title="This installation" icon={<HeartPulse className="h-[18px] w-[18px]" />} />
                  <div className="px-5 pb-3"><KV rows={[['Mode', <Badge key="m" tone={h.mode === 'PRODUCTION' ? 'green' : 'amber'} className="!whitespace-normal text-left">{h.mode === 'PRODUCTION' ? 'Live' : h.mode === 'SETUP' ? 'Set-up (money locked)' : 'Simulation'}</Badge>], ['Business date', fmtDate(h.businessDate)], ['Runs on', `${h.host.platform}${h.host.region ? `, ${h.host.region}` : ''}`], ['Version', `${h.version}${h.host.commit ? ` (${h.host.commit})` : ''}`], ['Address', h.host.publicUrl ?? 'Not set (PUBLIC_URL)'], ['Node', h.host.node]]} /></div>
                </Card>
                <Card>
                  <CardHeader title="Database" subtitle="Connection, updates and exposure" />
                  <div className="px-5 pb-3"><KV rows={[['Connection', <Badge key="t" tone={tls[1]} className="!whitespace-normal text-left">{tls[0]}</Badge>], ['Updates applied', String(h.database.applied)], ['Updates waiting', h.database.pending.length ? <Badge key="p" tone="red" className="!whitespace-normal text-left">{h.database.pending.join(', ')}</Badge> : 'None'], ['Public Data API', h.database.tablesWithoutRls.length || h.database.apiRolesCanRead ? <Badge key="e" tone="red" className="!whitespace-normal text-left">Exposed: {h.database.tablesWithoutRls.join(', ') || 'readable by the API roles'}</Badge> : <Badge key="e" tone="green" className="!whitespace-normal text-left">Closed (row level security everywhere)</Badge>], ['Migrations use', h.database.sessionUrlSeparate ? 'DATABASE_SESSION_URL' : 'DATABASE_URL']]} /></div>
                </Card>
              </div>
              <Card>
                <CardHeader title="Daily job" subtitle="Closes each business day (interest, maturities, loan housekeeping, reconciliation), retries messages and clears expired codes" action={<Button size="sm" icon={<Play className="h-4 w-4" />} loading={run.busy} onClick={() => run.run()}>Run end of day now</Button>} />
                <div className="space-y-3 p-5">
                  {daily ? <Banner tone={daily.ok ? 'success' : 'error'} title={daily.ok ? `Last run ${fmtDateTime(daily.at)}` : 'The last run failed'}>{daily.ok ? `${daily.detail?.rolledDays ?? 0} day(s) closed. Triggered by ${String(daily.detail?.trigger ?? 'the schedule').toLowerCase()}.` : daily.error}</Banner> : <Banner tone="warn" title="It has never run">Set CRON_SECRET so the host's scheduler can call it each night, or press the button above.</Banner>}
                  <KV rows={[['Scheduled by', h.jobs.scheduler === 'cron' ? 'The host\'s cron (CRON_SECRET is set)' : h.jobs.scheduler === 'timer' ? 'A timer in this server' : <Badge key="n" tone="red" className="!whitespace-normal text-left">Nothing: set CRON_SECRET</Badge>]]} />
                </div>
              </Card>
              <div className="grid gap-5 lg:grid-cols-2">
                <Card>
                  <CardHeader title="Backups" icon={<DatabaseBackup className="h-[18px] w-[18px]" />} subtitle="Encrypted, and checked after they are made" />
                  <div className="p-5">
                    {h.backups.last ? <KV rows={[['Latest', fmtDateTime(h.backups.last.at)], ['Result', h.backups.last.status === 'OK' ? <Badge key="b" tone={h.backups.last.verified ? 'green' : 'red'} className="!whitespace-normal text-left">{h.backups.last.verified ? 'Restorable' : 'Failed the check'}</Badge> : <Badge key="b" tone="red" className="!whitespace-normal text-left">Failed</Badge>], ['Size', h.backups.last.bytes ? fmtBytes(h.backups.last.bytes) : '-']]} /> : <Banner tone="warn" title="No backup recorded">Enable the Backups workflow in GitHub Actions (see DEPLOY.md), or take one from Settings.</Banner>}
                  </div>
                </Card>
                <Card>
                  <CardHeader title="Messages" subtitle="One-time codes and notices" />
                  <div className="px-5 pb-3"><KV rows={[['Delivered by', h.messaging.name], ['Waiting or failed (7 days)', queued ? <Badge key="q" tone="amber" className="!whitespace-normal text-left">{queued}</Badge> : 'None'], ['Sent (7 days)', String(h.messaging.queue?.SENT ?? 0)], ['Payments', h.settlement.name]]} /></div>
                </Card>
              </div>
            </div>
          );
        }}
      </Async>
    </>
  );
}
