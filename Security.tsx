import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Laptop, Lock, ShieldCheck, Smartphone } from 'lucide-react';
import { ApiError, del, get, post } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, Field, Input, OtpInput, PageHeader, PinInput, toast } from '../../components/ui';
import { Async, errMsg, useAction } from '../../components/shared';
import { EnrolmentPanel, RecoveryCodesPanel, type Enrolment } from '../../components/authenticator';

function Meter({ value }: { value: string }) {
  const score = [/.{10,}/, /[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(value)).length;
  const label = ['', 'Too weak', 'Weak', 'Fair', 'Good', 'Strong'][score];
  return value ? <div className="mt-1.5 flex items-center gap-2"><div className="flex flex-1 gap-1">{[1, 2, 3, 4, 5].map((i) => <span key={i} className={`h-1.5 flex-1 rounded-full ${i <= score ? (score >= 4 ? 'bg-emerald-500' : score === 3 ? 'bg-gold-400' : 'bg-red-400') : 'bg-ink-100'}`} />)}</div><span className="text-xs font-semibold text-ink-400">{label}</span></div> : null;
}

/** Staff only: who holds the authenticator, new recovery codes, and moving to a new phone. Each change needs the password and a current code. */
function AuthenticatorCard() {
  const q = useQuery({ queryKey: ['totp'], queryFn: () => get<{ enrolled: boolean; enrolledAt: string | null; recoveryCodesLeft: number }>('/auth/totp') });
  const qc = useQueryClient();
  const [flow, setFlow] = useState<null | 'codes' | 'replace'>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const close = () => { setFlow(null); setPassword(''); setCode(''); setError(''); setCodes(null); setEnrolment(null); void qc.invalidateQueries({ queryKey: ['totp'] }); };
  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong'); } finally { setBusy(false); }
  };
  const reauth = { password, code };
  return (
    <Card className="lg:col-span-2">
      <CardHeader title="Authenticator app" icon={<Smartphone className="h-[18px] w-[18px]" />} subtitle="The second step when you sign in" />
      <Async q={q}>
        {(s) => (
          <div className="space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-3 text-sm"><Badge tone={s.enrolled ? 'green' : 'amber'}>{s.enrolled ? 'Set up' : 'Not set up'}</Badge>{s.enrolledAt && <span className="text-ink-400">since {fmtDateTime(s.enrolledAt)}</span>}<span className="text-ink-400">· {s.recoveryCodesLeft} recovery code{s.recoveryCodesLeft === 1 ? '' : 's'} left</span></div>
            {!flow && <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => setFlow('replace')}>I have a new phone</Button><Button variant="outline" onClick={() => setFlow('codes')}>Make new recovery codes</Button></div>}
            {flow && !codes && !enrolment && (
              <form className="max-w-sm space-y-4 rounded-2xl border border-ink-100 p-4" onSubmit={(e) => { e.preventDefault(); void attempt(async () => { if (flow === 'codes') setCodes((await post<{ recoveryCodes: string[] }>('/auth/totp/recovery-codes', reauth)).recoveryCodes); else setEnrolment(await post<Enrolment>('/auth/totp/replace/start', reauth)); }); }}>
                <p className="text-sm font-bold">{flow === 'codes' ? 'New recovery codes replace the old ones' : 'Confirm it is you before changing phone'}</p>
                <Field label="Your password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
                <OtpInput value={code} onChange={setCode} label="Code from your current authenticator app" />
                {error && <Banner tone="error">{error}</Banner>}
                <div className="flex gap-2"><Button type="submit" loading={busy} disabled={!password || code.length !== 6}>Continue</Button><Button type="button" variant="ghost" onClick={close}>Cancel</Button></div>
              </form>
            )}
            {codes && <div className="max-w-md"><RecoveryCodesPanel codes={codes} doneLabel="Done" onDone={close} /></div>}
            {enrolment && (
              <div className="max-w-md">
                <p className="mb-3 text-sm font-bold">Scan this with the app on your new phone. The old phone keeps working until you confirm.</p>
                <EnrolmentPanel enrolment={enrolment} busy={busy} error={error} confirmLabel="Switch to the new phone" onConfirm={(c) => void attempt(async () => { await post('/auth/totp/replace/confirm', { code: c }); toast.success('Your new phone is set up'); close(); })} />
              </div>
            )}
          </div>
        )}
      </Async>
    </Card>
  );
}

/** Password, PIN and device management, shared by customers and staff. */
export function SecurityPage() {
  const { me, config } = useAuth();
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => get<{ sessions: any[]; history: any[] }>('/auth/sessions') });
  const [pw, setPw] = useState({ current: '', next: '', again: '' });
  const [pin, setPin] = useState({ current: '', next: '', again: '' });
  const [reset, setReset] = useState<{ sent: boolean; code: string; next: string }>({ sent: false, code: '', next: '' });
  const [pwErr, setPwErr] = useState('');
  const [pinErr, setPinErr] = useState('');

  const changePw = useAction(() => post('/auth/password/change', { currentPassword: pw.current, newPassword: pw.next }), { success: 'Password changed. Other devices were signed out.', onSuccess: () => setPw({ current: '', next: '', again: '' }) });
  const changePin = useAction(() => post('/auth/pin/change', { currentPin: pin.current, newPin: pin.next }), { success: 'PIN changed', onSuccess: () => setPin({ current: '', next: '', again: '' }) });
  const requestReset = useAction(() => post('/auth/pin/reset/request'), { success: 'We sent a code to your phone', onSuccess: () => setReset({ ...reset, sent: true }) });
  const doReset = useAction(() => post('/auth/pin/reset', { code: reset.code, newPin: reset.next }), { success: 'PIN reset', onSuccess: () => setReset({ sent: false, code: '', next: '' }) });
  const sms = useQuery({ queryKey: ['sim-reset-code'], queryFn: () => get<{ messages: any[] }>(me?.actor?.kind === 'STAFF' ? '/admin/sim/outbox' : '/me/sim/outbox'), enabled: reset.sent && !!config?.simulation, refetchInterval: 2500 });
  const simCode = sms.data?.messages.find((m) => m.kind === 'OTP')?.body?.match(/(\d{6})/)?.[1] as string | undefined;

  const pwOk = pw.current && pw.next.length >= 10 && pw.next === pw.again;
  const pinOk = pin.current.length >= 4 && pin.next.length >= 4 && pin.next === pin.again;
  const revoke = async (id: number) => { try { await del(`/auth/sessions/${id}`); toast.success('Device signed out'); await qc.invalidateQueries({ queryKey: ['sessions'] }); } catch (e) { toast.error(errMsg(e)); } };

  return (
    <>
      <PageHeader title="Security" subtitle="Protect your account. We will never ask for your password, PIN or codes by phone, SMS or email." />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Change password" icon={<Lock className="h-[18px] w-[18px]" />} />
          <form className="space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); setPwErr(''); if (pw.next !== pw.again) return setPwErr('The new passwords do not match'); void changePw.run(); }}>
            <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
            <Field label="New password" hint="At least 10 characters, mixing three of: lower case, upper case, numbers, symbols"><Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /><Meter value={pw.next} /></Field>
            <Field label="Repeat new password" error={pwErr}><Input type="password" autoComplete="new-password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} /></Field>
            <Button type="submit" loading={changePw.busy} disabled={!pwOk}>Change password</Button>
          </form>
        </Card>

        <Card>
          <CardHeader title="Transaction PIN" icon={<KeyRound className="h-[18px] w-[18px]" />} subtitle="Confirms every payment, withdrawal and signature" />
          <div className="space-y-4 p-5">
            <PinInput label="Current PIN" value={pin.current} onChange={(v) => setPin({ ...pin, current: v })} />
            <div className="grid grid-cols-2 gap-3"><PinInput label="New PIN" value={pin.next} onChange={(v) => setPin({ ...pin, next: v })} /><PinInput label="Repeat new PIN" value={pin.again} onChange={(v) => setPin({ ...pin, again: v })} error={pinErr} /></div>
            <Button loading={changePin.busy} disabled={!pinOk} onClick={() => { setPinErr(''); if (pin.next !== pin.again) return setPinErr('PINs do not match'); void changePin.run(); }}>Change PIN</Button>
            <hr className="border-ink-100" />
            <p className="text-sm font-bold">Forgot your PIN?</p>
            {!reset.sent ? <Button variant="outline" loading={requestReset.busy} onClick={() => requestReset.run()}>Text me a reset code</Button> : (
              <div className="space-y-3">
                {config?.simulation && <div className="rounded-xl border border-dashed border-gold-400 bg-gold-50 p-3 text-sm"><p className="text-xs font-bold uppercase tracking-wide text-gold-600">Simulation: your "SMS"</p>{simCode ? <button onClick={() => setReset({ ...reset, code: simCode })} className="mt-1 text-2xl font-extrabold tabular-nums tracking-widest">{simCode}</button> : <p className="text-ink-400">Waiting for the message...</p>}</div>}
                <OtpInput value={reset.code} onChange={(v) => setReset({ ...reset, code: v })} />
                <PinInput label="New PIN" value={reset.next} onChange={(v) => setReset({ ...reset, next: v })} />
                <Button loading={doReset.busy} disabled={reset.code.length !== 6 || reset.next.length < 4} onClick={() => doReset.run()}>Reset PIN</Button>
              </div>
            )}
          </div>
        </Card>

        {me?.actor?.kind === 'STAFF' && !config?.simulation && <AuthenticatorCard />}

        <Card className="lg:col-span-2">
          <CardHeader title="Where you are signed in" icon={<Laptop className="h-[18px] w-[18px]" />} />
          <Async q={sessions}>
            {({ sessions: list, history }) => (
              <>
                <ul className="divide-y divide-ink-100">
                  {list.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                      <div><p className="flex items-center gap-2 text-sm font-bold">{s.device}{s.current && <Badge tone="green">This device</Badge>}</p><p className="text-xs text-ink-400">{s.ip} · active {fmtDateTime(s.lastSeenAt)}</p></div>
                      {!s.current && <Button size="sm" variant="outline" onClick={() => revoke(s.id)}>Sign out</Button>}
                    </li>
                  ))}
                </ul>
                <div className="border-t border-ink-100 px-5 py-4">
                  <p className="mb-2 flex items-center gap-2 text-sm font-bold"><ShieldCheck className="h-4 w-4 text-brand-700" />Recent sign-in activity</p>
                  <ul className="space-y-1.5 text-xs text-ink-500">
                    {history.slice(0, 8).map((h, i) => <li key={i} className="flex justify-between gap-3"><span>{h.success ? 'Successful' : <b className="text-red-600">Failed</b>} · {h.ip}</span><span className="text-ink-400">{fmtDateTime(h.at)}</span></li>)}
                  </ul>
                </div>
              </>
            )}
          </Async>
        </Card>
      </div>
      <div className="mt-5"><Banner tone="info" title="Spot something odd?">If you see a sign-in you do not recognise, change your password straight away. That also signs out every other device.</Banner></div>
    </>
  );
}
