import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff, FlaskConical, Lock, ShieldCheck, Smartphone } from 'lucide-react';
import { ApiError, get, post, setCsrf } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, Field, Input, Logo, OtpInput, cx } from '../../components/ui';
import { EnrolmentPanel, RecoveryCodesPanel, type Enrolment } from '../../components/authenticator';
import { ModeBanner } from '../../components/layout';

type Step =
  | { kind: 'password' }
  | { kind: 'code'; challenge: string; channel: string; method: 'OTP' | 'TOTP' }
  | { kind: 'enrol'; challenge: string; enrolment: Enrolment | null }
  | { kind: 'recovery'; codes: string[] };

const errorText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);

export function Login() {
  const { config, refresh, me, signOut } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [simCode, setSimCode] = useState<string | null>(null);

  const landing = async () => {
    const m = await refresh();
    nav(m.actor?.kind === 'STAFF' ? '/admin' : m.user?.status === 'PENDING' ? '/app/pending' : '/app', { replace: true });
  };

  // The recovery codes are shown only after sign-in has succeeded, so that screen must not be skipped by the redirect below.
  useEffect(() => {
    if (me?.authenticated && step.kind !== 'recovery') void landing();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.authenticated, step.kind]);

  // In simulation the "SMS" is shown here, because there is no phone.
  useEffect(() => {
    if (step.kind !== 'code' || step.method !== 'OTP' || !config?.simulation) return;
    get<{ code: string | null }>(`/public/sim/code?challenge=${encodeURIComponent(step.challenge)}`).then((r) => setSimCode(r.code)).catch(() => setSimCode(null));
  }, [step, config?.simulation]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await post('/auth/login', { identifier: identifier.trim(), password });
      if (r.enrolmentRequired) {
        setStep({ kind: 'enrol', challenge: r.challenge, enrolment: null });
        const enrolment = await post<Enrolment>('/auth/totp/start', { challenge: r.challenge });
        setStep({ kind: 'enrol', challenge: r.challenge, enrolment });
      } else if (r.mfaRequired) {
        setStep({ kind: 'code', challenge: r.challenge, channel: r.channel, method: r.method });
        setCode('');
        setUseRecovery(false);
      } else {
        setCsrf(r.csrf);
        await landing();
      }
    } catch (err) {
      setStep({ kind: 'password' });
      setError(errorText(err, 'Could not sign in'));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step.kind !== 'code') return;
    setBusy(true);
    setError('');
    try {
      const r = await post('/auth/mfa', { challenge: step.challenge, code: code.trim() });
      setCsrf(r.csrf);
      await landing();
    } catch (err) {
      setError(errorText(err, 'Could not verify the code'));
    } finally {
      setBusy(false);
    }
  };

  const confirmEnrolment = async (value: string) => {
    if (step.kind !== 'enrol') return;
    setBusy(true);
    setError('');
    try {
      const r = await post('/auth/totp/confirm', { challenge: step.challenge, code: value });
      // The session exists now, but the page must stay put until the person has seen their recovery codes: signing in is finished on "Continue".
      setCsrf(r.csrf);
      setStep({ kind: 'recovery', codes: r.recoveryCodes });
    } catch (err) {
      setError(errorText(err, 'Could not confirm the code'));
    } finally {
      setBusy(false);
    }
  };

  const back = () => { setStep({ kind: 'password' }); setError(''); };
  const fill = (id: string) => { setIdentifier(id); setPassword(config?.demo?.password ?? ''); back(); };
  const footnote = config?.simulation
    ? 'Deposit protection, licensing and live payments are switched on only through an authorised structure or licensed partners.'
    : config?.mode === 'SETUP'
      ? 'Tatmaq is online but not yet taking customer money. Accounts can be opened and verified now; deposits and payments open at launch.'
      : null;

  return (
    <div className="min-h-dvh bg-ink-50">
      <ModeBanner />
      <div className="mx-auto grid min-h-[calc(100dvh-var(--banner))] max-w-6xl lg:grid-cols-2">
        <div className="relative hidden overflow-hidden bg-gradient-to-br from-brand-700 via-brand-800 to-ink-800 p-12 text-white lg:flex lg:flex-col lg:justify-between lg:rounded-r-[2.5rem]">
          <div className="absolute -right-20 -top-20 h-72 w-72 rounded-full bg-gold-400/20 blur-3xl" />
          <Logo light size={42} />
          <div className="relative">
            <h1 className="text-4xl font-extrabold leading-tight tracking-tight">Savings that earn.<br />Charges you can see.</h1>
            <p className="mt-4 max-w-md text-brand-100">Every dollar earns published interest from day one. Every charge is disclosed before you confirm. Every loan shows its true cost up front.</p>
            <div className="mt-8 grid max-w-md gap-3 text-sm">
              {['Interest from the first dollar', 'No surprise fees. See the cost before you pay', 'Fair, affordability-checked loans'].map((t) => <div key={t} className="flex items-center gap-3"><ShieldCheck className="h-5 w-5 text-gold-300" />{t}</div>)}
            </div>
          </div>
          {footnote && <p className="relative text-xs text-brand-200">{footnote}</p>}
        </div>

        <div className="flex flex-col justify-center px-4 py-10 sm:px-10">
          <div className="mx-auto w-full max-w-md">
            <Link to="/" className="mb-8 block lg:hidden"><Logo /></Link>
            {params.get('expired') && <div className="mb-4"><Banner tone="warn">Your session ended for your security. Please sign in again.</Banner></div>}

            {step.kind === 'password' && (
              <Card className="p-6 sm:p-8">
                <h2 className="text-2xl font-extrabold tracking-tight">Sign in</h2>
                <p className="mt-1 text-sm text-ink-400">Use your email, phone number or customer ID.</p>
                <form onSubmit={submit} className="mt-6 space-y-4">
                  <Field label="Email, phone or customer ID"><Input autoFocus autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder="you@example.com" /></Field>
                  <Field label="Password">
                    <div className="relative">
                      <Input type={show ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="pr-11" />
                      <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-300 hover:text-ink-600" aria-label="Show password">{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
                    </div>
                  </Field>
                  {error && <Banner tone="error">{error}</Banner>}
                  <Button type="submit" size="lg" full loading={busy} disabled={!identifier || !password} icon={<Lock className="h-4 w-4" />}>Continue</Button>
                </form>
                <div className="mt-5 flex items-center justify-between text-sm">
                  <Link to="/forgot" className="font-semibold text-brand-700 hover:underline">Forgot password?</Link>
                  {config?.registrationOpen === false
                    ? <span className="text-ink-400">Registration opens soon</span>
                    : <Link to="/register" className="font-semibold text-ink-600 hover:underline">New here? Open an account <ArrowRight className="inline h-3.5 w-3.5" /></Link>}
                </div>
              </Card>
            )}

            {step.kind === 'code' && (
              <Card className="p-6 sm:p-8">
                <h2 className="text-2xl font-extrabold tracking-tight">Verify it is you</h2>
                {step.method === 'TOTP'
                  ? <p className="mt-1 text-sm text-ink-400">{useRecovery ? 'Enter one of your recovery codes. Each works once.' : 'Open your authenticator app and enter the 6 digit code it shows for Tatmaq.'}</p>
                  : <p className="mt-1 text-sm text-ink-400">We sent a 6 digit code ({step.channel}). It expires in 5 minutes.</p>}
                {simCode && (
                  <div className="mt-4"><Banner tone="info" title="Simulation: your code">A real bank would send this to your phone. In simulation it is shown here: <button type="button" onClick={() => setCode(simCode)} className="font-mono text-base font-extrabold tracking-widest text-brand-800 underline">{simCode}</button> (tap to fill)</Banner></div>
                )}
                <form onSubmit={verify} className="mt-5 space-y-4">
                  {useRecovery
                    ? <Field label="Recovery code"><Input autoFocus autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} placeholder="xxxx-xxxx-xxxx" className="text-center font-mono text-lg tracking-wider" /></Field>
                    : <OtpInput autoFocus value={code} onChange={setCode} />}
                  {error && <Banner tone="error">{error}</Banner>}
                  <Button type="submit" size="lg" full loading={busy} disabled={useRecovery ? code.trim().length < 12 : code.length !== 6} icon={step.method === 'TOTP' ? <Smartphone className="h-4 w-4" /> : undefined}>Verify and sign in</Button>
                  {step.method === 'TOTP' && (
                    <button type="button" onClick={() => { setUseRecovery((v) => !v); setCode(''); setError(''); }} className="block w-full text-center text-sm font-semibold text-brand-700 hover:underline">
                      {useRecovery ? 'Use my authenticator app instead' : 'Lost your phone? Use a recovery code'}
                    </button>
                  )}
                  <Button type="button" variant="ghost" full onClick={back}>Back</Button>
                </form>
              </Card>
            )}

            {step.kind === 'enrol' && (
              <Card className="p-6 sm:p-8">
                <h2 className="text-2xl font-extrabold tracking-tight">Set up your authenticator</h2>
                <p className="mt-1 mb-5 text-sm text-ink-400">Staff sign in with a code from an app on their phone. It takes a minute and you only do it once.</p>
                {step.enrolment
                  ? <EnrolmentPanel enrolment={step.enrolment} busy={busy} error={error} onConfirm={confirmEnrolment} />
                  : error ? <Banner tone="error">{error}</Banner> : <p className="py-10 text-center text-sm text-ink-400">Preparing your code...</p>}
                <Button type="button" variant="ghost" full className="mt-3" onClick={back}>Cancel</Button>
              </Card>
            )}

            {step.kind === 'recovery' && (
              <Card className="p-6 sm:p-8">
                <h2 className="text-2xl font-extrabold tracking-tight">Authenticator ready</h2>
                <p className="mb-5 mt-1 text-sm text-ink-400">From now on you sign in with your password and a code from the app.</p>
                <RecoveryCodesPanel codes={step.codes} onDone={() => void landing()} />
              </Card>
            )}

            {config?.demo && step.kind === 'password' && (
              <Card className="mt-5 border-dashed p-5">
                <p className="mb-3 flex items-center gap-2 text-sm font-bold text-ink-700"><FlaskConical className="h-4 w-4 text-gold-500" /> Demo accounts <span className="font-normal text-ink-400">(simulation only, password {config.demo.password}, PIN {config.demo.pin})</span></p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {[...config.demo.customers.map((c) => ({ ...c, kind: 'Customer' })), ...config.demo.staff.map((c) => ({ ...c, kind: 'Staff' }))].map((c) => (
                    <button key={c.identifier} onClick={() => fill(c.identifier)} className={cx('rounded-xl border px-3 py-2 text-left text-xs transition hover:border-brand-400 hover:bg-brand-50', identifier === c.identifier ? 'border-brand-500 bg-brand-50' : 'border-ink-100')}>
                      <span className="block font-bold text-ink-700">{c.label}</span><span className="text-ink-400">{c.kind}</span>
                    </button>
                  ))}
                </div>
              </Card>
            )}
            {me?.authenticated && step.kind !== 'recovery' && <button onClick={() => signOut()} className="mt-4 text-xs text-ink-400 underline">Not you? Sign out</button>}
          </div>
        </div>
      </div>
    </div>
  );
}
