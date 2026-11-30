import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { DatabaseBackup, Rocket } from 'lucide-react';
import { get, post, put } from '../../lib/api';
import { fmtBytes, fmtDate, fmtDateTime, pct, toMinor, type Currency } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, DataTable, Field, Input, KV, PageHeader } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { CurrencyTabs } from './parts';

export function SettingsPage() {
  const { can, config } = useAuth();
  const q = useQuery({ queryKey: ['admin-settings'], queryFn: () => get<any>('/admin/settings') });
  const editable = can('settings.manage');

  return (
    <>
      <PageHeader title="Settings" subtitle="The limits this system runs inside, and the backups that protect it." />
      <Async q={q}>
        {(s) => (
          <div className="space-y-5">
            {!config?.simulation && (
              <Card className="flex flex-wrap items-center gap-4 p-5">
                <Rocket className="h-7 w-7 text-brand-700" />
                <div className="min-w-0 flex-1"><p className="font-extrabold">{s.mode === 'PRODUCTION' ? 'Tatmaq is live' : 'Tatmaq is in set-up mode'}</p><p className="text-sm text-ink-500">{s.mode === 'PRODUCTION' ? 'Licence evidence and the live checklist are kept up to date on the Go live page.' : 'Licence, safeguarding account, approved terms and the second-administrator step are on the Go live page.'}</p></div>
                {can('settings.manage') || can('system.golive') ? <Link to="/admin/go-live"><Button variant="outline">Open Go live</Button></Link> : null}
              </Card>
            )}

            {editable && <Backups />}
            {editable && <Contact />}

            <div className="grid gap-5 lg:grid-cols-2">
              <Card>
                <CardHeader title="Connected services" subtitle="What stands behind messages, payments and cards" />
                <div className="px-5 pb-3"><KV rows={[['Payments', s.adapters.payments.name], ['Cards', s.adapters.cards.name], ['Email and SMS', s.adapters.messaging.name], ['Business date', fmtDate(s.businessDate)], ['Reference rate', `ZiG ${s.referenceRate} per US$1`]]} /></div>
              </Card>
              <div className="space-y-5">
                <Thresholds s={s} editable={editable} />
                <FundPolicy s={s} editable={editable} />
              </div>
            </div>
          </div>
        )}
      </Async>
    </>
  );
}

/** How customers reach Tatmaq. Shown on the home page, the complaints page and the privacy notice, and nowhere until it is filled in. */
function Contact() {
  const q = useQuery({ queryKey: ['contact-details'], queryFn: () => get<{ contact: Record<string, string | null> }>('/admin/settings/contact') });
  const fields: Array<[string, string, string]> = [['email', 'Email for customers', 'text'], ['phone', 'Phone', 'text'], ['whatsapp', 'WhatsApp (optional)', 'text'], ['address', 'Office address', 'text'], ['hours', 'Opening hours', 'text']];
  const [v, setV] = useState<Record<string, string>>({});
  useEffect(() => { if (q.data) setV(Object.fromEntries(fields.map(([k]) => [k, q.data!.contact[k] ?? '']))); }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useAction(() => put('/admin/settings/contact', Object.fromEntries(fields.map(([k]) => [k, v[k] ?? '']))), { success: 'Contact details saved. They are now shown to the public' });
  return (
    <Card>
      <CardHeader title="Contact details" subtitle="Shown to the public on the home page, the complaints page and the privacy notice. Nothing is shown until you fill it in, and the Reserve Bank expects complaints to be easy to make." />
      <div className="grid gap-3 p-5 sm:grid-cols-2">
        {fields.map(([k, label]) => <Field key={k} label={label}><Input value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>)}
      </div>
      <div className="flex justify-end border-t border-ink-100 px-5 py-3"><Button loading={save.busy} onClick={() => save.run()}>Save contact details</Button></div>
    </Card>
  );
}

function Thresholds({ s, editable }: { s: any; editable: boolean }) {
  const [cur, setCur] = useState<Currency>('USD');
  const t = s.thresholds[cur];
  const [v, setV] = useState({ deposit: '', withdrawal: '', loan: '' });
  useEffect(() => setV({ deposit: (t.deposit / 100).toFixed(2), withdrawal: (t.withdrawal / 100).toFixed(2), loan: (t.loan / 100).toFixed(2) }), [t]);
  const body = { currency: cur, deposit: toMinor(v.deposit), withdrawal: toMinor(v.withdrawal), loan: toMinor(v.loan) };
  const save = useAction(() => put('/admin/settings/thresholds', body), { success: 'Thresholds saved' });
  return (
    <Card>
      <CardHeader title="Approval thresholds" subtitle="Above these amounts a second person must approve" action={<CurrencyTabs value={cur} onChange={setCur} />} />
      <div className="space-y-3 p-5">
        <Field label="Deposits verified by one person up to"><Input disabled={!editable} inputMode="decimal" value={v.deposit} onChange={(e) => setV({ ...v, deposit: e.target.value })} /></Field>
        <Field label="Withdrawals paid without second approval up to"><Input disabled={!editable} inputMode="decimal" value={v.withdrawal} onChange={(e) => setV({ ...v, withdrawal: e.target.value })} /></Field>
        <Field label="Loans approved at the standard level up to"><Input disabled={!editable} inputMode="decimal" value={v.loan} onChange={(e) => setV({ ...v, loan: e.target.value })} /></Field>
        {editable && <Button loading={save.busy} disabled={body.deposit === null || body.withdrawal === null || body.loan === null} onClick={() => save.run()}>Save thresholds</Button>}
      </div>
    </Card>
  );
}

function FundPolicy({ s, editable }: { s: any; editable: boolean }) {
  const f = s.fund;
  const [ratio, setRatio] = useState(String(f.maxLoansToOwnFundsX100 / 100));
  const [warn, setWarn] = useState(String(f.liquidityInternalBps / 100));
  const [stop, setStop] = useState(String(f.liquidityStopBps / 100));
  const body = { maxLoansToOwnFundsX100: Math.round(Number(ratio) * 100), liquidityInternalBps: Math.round(Number(warn) * 100), liquidityStopBps: Math.round(Number(stop) * 100) };
  const bad = [body.maxLoansToOwnFundsX100, body.liquidityInternalBps, body.liquidityStopBps].some((x) => Number.isNaN(x));
  const save = useAction(() => put('/admin/settings/fund', body), { success: 'Fund policy saved' });
  return (
    <Card>
      <CardHeader title="Lending and liquidity policy" subtitle={`Legal minimum liquidity is ${pct(f.liquidityLegalBps, 0)}`} />
      <div className="space-y-3 p-5">
        <Field label="Loans may be up to this multiple of own funds" hint="1.00 means loans never exceed the company's own money"><Input disabled={!editable} inputMode="decimal" value={ratio} onChange={(e) => setRatio(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="Warn below (% liquidity)"><Input disabled={!editable} inputMode="decimal" value={warn} onChange={(e) => setWarn(e.target.value)} /></Field><Field label="Stop lending below (%)"><Input disabled={!editable} inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} /></Field></div>
        <p className="text-xs text-ink-400">Lending customer deposits is {f.allowDepositFundedLending ? 'on' : 'off'}. It stays off unless your licence and policy allow it.</p>
        {editable && <Button loading={save.busy} disabled={bad} onClick={() => save.run()}>Save policy</Button>}
      </div>
    </Card>
  );
}

function BackUpNow({ make }: { make: { run: () => unknown; busy: boolean } }) {
  const q = useQuery({ queryKey: ['admin-backups'], queryFn: () => get<any>('/admin/backups') });
  if (!q.data || q.data.external) return null;
  return <Button size="sm" loading={make.busy} onClick={() => make.run()}>Back up now</Button>;
}

/** Encrypted backups: the schedule, the latest results, a button to take one now, and a way to re-check an old one. */
function Backups() {
  const q = useQuery({ queryKey: ['admin-backups'], queryFn: () => get<any>('/admin/backups'), refetchInterval: 60_000 });
  const make = useAction(() => post('/admin/backups'), { success: 'Backup taken, encrypted and checked' });
  const verify = useAction((id: number) => post(`/admin/backups/${id}/verify`), { success: 'Backup checked again' });
  return (
    <Card>
      <CardHeader title="Encrypted backups" icon={<DatabaseBackup className="h-[18px] w-[18px]" />} subtitle="The whole database and every stored document, sealed with AES-256-GCM. Each backup is opened and checked straight after it is made."
        action={<BackUpNow make={make} />} />
      <Async q={q}>
        {({ runs, schedule, due, external }) => {
          const good = runs.find((r: any) => r.status === 'OK' && r.verifiedOk);
          const lastFailed = runs[0]?.status === 'FAILED';
          return (
            <div className="space-y-4 p-5">
              {good && !lastFailed && !due ? <Banner tone="success" title={`Last good backup: ${fmtDateTime(good.finishedAt)}`}>{fmtBytes(good.sizeBytes)}, checked and restorable. {good.summary?.customers ?? 0} customers, {good.summary?.journalEntries ?? 0} ledger entries and {good.summary?.uploadedFiles ?? 0} stored documents.</Banner>
                : <Banner tone={lastFailed ? 'error' : 'warn'} title={lastFailed ? 'The latest backup failed' : 'A backup is due'}>{lastFailed ? runs[0].error : 'No verified backup within the schedule. Take one now.'}</Banner>}
              {external
                ? <KV rows={[['Made by', 'The Backups workflow in GitHub Actions (nightly). See DEPLOY.md.'], ['Kept in', 'GitHub, as an encrypted artifact for the retention period you set']]} />
                : <KV rows={[['Schedule', schedule.everyHours ? `Every ${schedule.everyHours} hours, and a failed attempt is retried after an hour` : 'Off'], ['Kept on disk', `The newest ${schedule.keep} good backups`], ['Stored in', <code key="d" className="text-xs">{schedule.directory}</code>]]} />}
              <DataTable rowKey={(r: any) => r.id} dense rows={runs.slice(0, 8)} empty={<p className="py-6 text-center text-sm text-ink-400">No backup has been taken yet.</p>} columns={[
                { key: 'w', header: 'When', render: (r: any) => fmtDateTime(r.startedAt) },
                { key: 't', header: 'By', hideOnMobile: true, render: (r: any) => (r.trigger === 'MANUAL' ? 'A person' : 'Schedule') },
                { key: 's', header: 'Result', render: (r: any) => (r.status === 'OK' ? <Badge tone={r.verifiedOk ? 'green' : 'red'}>{r.verifiedOk ? 'Restorable' : 'Failed the check'}</Badge> : <Badge tone="red">Failed</Badge>) },
                { key: 'z', header: 'Size', align: 'right', hideOnMobile: true, render: (r: any) => (r.sizeBytes ? fmtBytes(r.sizeBytes) : '-') },
                { key: 'c', header: 'Checked', hideOnMobile: true, render: (r: any) => (r.verifiedAt ? fmtDateTime(r.verifiedAt) : '-') },
                { key: 'a', header: '', align: 'right', render: (r: any) => (r.status === 'OK' && !r.prunedAt ? <Button size="sm" variant="ghost" loading={verify.busy} onClick={() => verify.run(r.id)}>Check again</Button> : r.prunedAt ? <span className="text-xs text-ink-400">Removed by retention</span> : null) },
              ]} />
              <p className="text-xs leading-relaxed text-ink-400">{external ? 'Download a backup from the workflow run in GitHub when you practise a restore.' : 'Copy backup files off this server on a schedule.'} Keep the backup key and the other secrets in a password manager, apart from the backups. Practise a restore: <code>npm run backup:restore</code> rebuilds the system into an empty database.</p>
            </div>
          );
        }}
      </Async>
    </Card>
  );
}
