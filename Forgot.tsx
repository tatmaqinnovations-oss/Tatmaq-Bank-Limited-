import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { get, post } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, Field, Input, OtpInput, toast } from '../../components/ui';
import { PublicShell } from '../../components/layout';
import { errMsg } from '../../components/shared';

export function ForgotPage() {
  const nav = useNavigate();
  const { config } = useAuth();
  const [identifier, setIdentifier] = useState('');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [simCode, setSimCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!sent || !config?.simulation) return;
    get<{ code: string | null }>(`/public/sim/reset-code?identifier=${encodeURIComponent(identifier.trim())}`).then((r) => setSimCode(r.code)).catch(() => undefined);
  }, [sent, config, identifier]);

  const run = async (fn: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    setError('');
    try { await fn(); after(); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };

  return (
    <PublicShell>
      <Card className="mt-6 p-6 sm:p-8">
        <h1 className="text-2xl font-extrabold tracking-tight">Reset your password</h1>
        <p className="mt-1 text-sm text-ink-400">{sent ? 'Enter the 6 digit code we sent you and choose a new password.' : 'Enter your email or mobile number and we will send a code.'}</p>
        <div className="mt-6 space-y-4">
          <Field label="Email or mobile number"><Input value={identifier} onChange={(e) => setIdentifier(e.target.value)} disabled={sent} autoComplete="username" /></Field>
          {!sent ? (
            <Button full size="lg" loading={busy} disabled={identifier.trim().length < 3} onClick={() => run(() => post('/auth/password/forgot', { identifier: identifier.trim() }), () => setSent(true))}>Send me a code</Button>
          ) : (
            <>
              {config?.simulation && (
                <div className="rounded-xl border border-dashed border-gold-400 bg-gold-50 p-3 text-sm">
                  <p className="text-xs font-bold uppercase tracking-wide text-gold-600">Simulation: your "SMS"</p>
                  {simCode ? <button onClick={() => setCode(simCode)} className="mt-1 text-2xl font-extrabold tabular-nums tracking-widest">{simCode}</button> : <p className="text-ink-400">The simulated inbox only shows codes for the demo accounts.</p>}
                </div>
              )}
              <OtpInput value={code} onChange={setCode} />
              <Field label="New password" hint="At least 10 characters, mixing three of: lower case, upper case, numbers, symbols"><Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
              <Button full size="lg" loading={busy} disabled={code.length !== 6 || password.length < 10} onClick={() => run(() => post('/auth/password/reset', { identifier: identifier.trim(), code, newPassword: password }), () => { toast.success('Password reset. Please sign in.'); nav('/login'); })}>Reset password</Button>
            </>
          )}
          {error && <Banner tone="error">{error}</Banner>}
        </div>
        <p className="mt-6 text-center text-sm text-ink-400"><Link to="/login" className="font-semibold text-brand-700">Back to sign in</Link></p>
      </Card>
    </PublicShell>
  );
}
