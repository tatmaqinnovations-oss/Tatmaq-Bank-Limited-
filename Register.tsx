import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { ApiError, post } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, Checkbox, Field, Input, Select, Stepper, Textarea } from '../../components/ui';
import { PublicShell } from '../../components/layout';

interface Form {
  type: 'INDIVIDUAL' | 'BUSINESS';
  fullName: string; dateOfBirth: string; nationalId: string; phone: string; email: string; address: string;
  kinName: string; kinPhone: string; kinRelationship: string;
  businessName: string; businessReg: string; employer: string; jobTitle: string; monthsEmployed: string;
  usd: boolean; zwg: boolean; password: string; confirm: string; terms: boolean;
}
const EMPTY: Form = { type: 'INDIVIDUAL', fullName: '', dateOfBirth: '', nationalId: '', phone: '', email: '', address: '', kinName: '', kinPhone: '', kinRelationship: '', businessName: '', businessReg: '', employer: '', jobTitle: '', monthsEmployed: '', usd: true, zwg: false, password: '', confirm: '', terms: false };

export function Register() {
  const { config } = useAuth();
  const emailRequired = !!config?.emailRequired;
  const [step, setStep] = useState(0);
  const [f, setF] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));

  const check = (s: number): Record<string, string> => {
    const e: Record<string, string> = {};
    if (s === 0) {
      if (f.fullName.trim().split(/\s+/).length < 2) e.fullName = 'Enter your first and last name as on your ID';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f.dateOfBirth)) e.dateOfBirth = 'Choose your date of birth';
      if (f.nationalId.trim().length < 5) e.nationalId = 'Enter your national ID or passport number';
      if (f.phone.replace(/\D/g, '').length < 9) e.phone = 'Enter a valid mobile number';
      if (emailRequired && !f.email) e.email = 'Enter your email: we send your sign-in codes there';
      else if (f.email && !/^\S+@\S+\.\S+$/.test(f.email)) e.email = 'That email does not look right';
      if (f.type === 'BUSINESS' && f.businessName.trim().length < 2) e.businessName = 'Enter the business name';
    }
    if (s === 1) {
      if (f.address.trim().length < 5) e.address = 'Enter your residential address';
      if (f.kinName.trim().length < 2) e.kinName = 'Enter your next of kin';
      if (f.kinPhone.replace(/\D/g, '').length < 7) e.kinPhone = 'Enter their phone number';
      if (f.kinRelationship.trim().length < 2) e.kinRelationship = 'How are they related to you?';
    }
    if (s === 2) {
      if (!f.usd && !f.zwg) e.usd = 'Choose at least one currency';
      if (f.password.length < 10) e.password = 'Use at least 10 characters';
      else if ([/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(f.password)).length < 3) e.password = 'Mix at least three of: lower case, upper case, numbers, symbols';
      if (f.confirm !== f.password) e.confirm = 'The passwords do not match';
      if (!f.terms) e.terms = 'Please accept the terms to continue';
    }
    return e;
  };

  const next = () => { const e = check(step); setErrors(e); if (!Object.keys(e).length) setStep(step + 1); };

  const submit = async () => {
    const e = check(2);
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setError('');
    try {
      await post('/auth/register', {
        type: f.type, fullName: f.fullName.trim(), dateOfBirth: f.dateOfBirth, nationalId: f.nationalId.trim(), phone: f.phone, email: f.email || '', address: f.address.trim(),
        nextOfKin: { name: f.kinName.trim(), phone: f.kinPhone, relationship: f.kinRelationship.trim() },
        business: f.type === 'BUSINESS' ? { name: f.businessName.trim(), registrationNumber: f.businessReg || undefined } : null,
        employment: { employer: f.employer || undefined, jobTitle: f.jobTitle || undefined, monthsEmployed: f.monthsEmployed ? Number(f.monthsEmployed) : undefined },
        password: f.password, currencies: [f.usd && 'USD', f.zwg && 'ZWG'].filter(Boolean), acceptedTerms: f.terms,
      });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.details && err.code === 'VALIDATION') setErrors(err.details as Record<string, string>);
      setError(err instanceof ApiError ? err.message : 'Could not submit your application');
    } finally {
      setBusy(false);
    }
  };

  if (config && !config.registrationOpen) {
    return (
      <PublicShell>
        <Card className="mt-6 p-8 text-center">
          <h1 className="text-2xl font-extrabold tracking-tight">Registration opens soon</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm text-ink-400">Tatmaq is not accepting applications yet. Please check back soon. If you already have an account, sign in below.</p>
          <Link to="/login"><Button className="mt-6" size="lg">Sign in</Button></Link>
        </Card>
      </PublicShell>
    );
  }

  if (done) {
    return (
      <PublicShell>
        <Card className="mt-6 p-8 text-center">
          <CheckCircle2 className="mx-auto h-14 w-14 text-emerald-500" />
          <h1 className="mt-4 text-2xl font-extrabold tracking-tight">Application received</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm text-ink-400">Next, sign in and upload a photo of your ID (and proof of residence if you want a higher limit). A member of our team will verify and approve your account, then your account number is created.</p>
          <Link to="/login"><Button className="mt-6" size="lg">Sign in to continue</Button></Link>
        </Card>
      </PublicShell>
    );
  }

  return (
    <PublicShell>
      <div className="mt-4">
        <h1 className="text-3xl font-extrabold tracking-tight">Open your account</h1>
        <p className="mt-1 text-sm text-ink-400">Takes about three minutes. We verify every applicant before an account is opened.</p>
      </div>
      <Card className="mt-6 p-5 sm:p-7">
        <Stepper steps={['About you', 'Where you live', 'Secure it']} current={step} />
        {step === 0 && (
          <div className="space-y-4">
            <Field label="Account type"><Select value={f.type} onChange={(e) => set('type', e.target.value as Form['type'])}><option value="INDIVIDUAL">Personal</option><option value="BUSINESS">Business</option></Select></Field>
            {f.type === 'BUSINESS' && <><Field label="Business name" error={errors.businessName}><Input value={f.businessName} onChange={(e) => set('businessName', e.target.value)} /></Field><Field label="Registration number" optional><Input value={f.businessReg} onChange={(e) => set('businessReg', e.target.value)} /></Field></>}
            <Field label="Full name (as on your ID)" error={errors.fullName}><Input autoComplete="name" value={f.fullName} onChange={(e) => set('fullName', e.target.value)} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Date of birth" error={errors.dateOfBirth}><Input type="date" value={f.dateOfBirth} max={new Date().toISOString().slice(0, 10)} onChange={(e) => set('dateOfBirth', e.target.value)} /></Field>
              <Field label="National ID or passport" error={errors.nationalId}><Input value={f.nationalId} onChange={(e) => set('nationalId', e.target.value)} placeholder="63-123456-A-42" /></Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Mobile number" error={errors.phone} hint="We send verification codes here"><Input inputMode="tel" autoComplete="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="0771234567" /></Field>
              <Field label="Email" optional={!emailRequired} hint={emailRequired ? 'We send your sign-in codes here' : undefined} error={errors.email}><Input type="email" autoComplete="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Employer" optional><Input value={f.employer} onChange={(e) => set('employer', e.target.value)} /></Field>
              <Field label="Months in this job" optional><Input inputMode="numeric" value={f.monthsEmployed} onChange={(e) => set('monthsEmployed', e.target.value.replace(/\D/g, ''))} /></Field>
            </div>
          </div>
        )}
        {step === 1 && (
          <div className="space-y-4">
            <Field label="Residential address" error={errors.address}><Textarea value={f.address} onChange={(e) => set('address', e.target.value)} placeholder="House number, street, suburb, town" /></Field>
            <p className="pt-2 text-sm font-bold text-ink-700">Next of kin</p>
            <Field label="Full name" error={errors.kinName}><Input value={f.kinName} onChange={(e) => set('kinName', e.target.value)} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Phone" error={errors.kinPhone}><Input inputMode="tel" value={f.kinPhone} onChange={(e) => set('kinPhone', e.target.value)} /></Field>
              <Field label="Relationship" error={errors.kinRelationship}><Input value={f.kinRelationship} onChange={(e) => set('kinRelationship', e.target.value)} placeholder="Sister, parent, spouse..." /></Field>
            </div>
          </div>
        )}
        {step === 2 && (
          <div className="space-y-4">
            <div>
              <p className="mb-2 text-sm font-semibold text-ink-700">Currencies you want an account in</p>
              <div className="flex gap-4"><Checkbox checked={f.usd} onChange={(v) => set('usd', v)}>US dollars (USD)</Checkbox><Checkbox checked={f.zwg} onChange={(v) => set('zwg', v)}>Zimbabwe Gold (ZiG)</Checkbox></div>
              {errors.usd && <p className="mt-1 text-xs font-medium text-red-600">{errors.usd}</p>}
            </div>
            <Field label="Create a password" error={errors.password} hint="At least 10 characters, mixing three of: lower case, upper case, numbers, symbols"><Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => set('password', e.target.value)} /></Field>
            <Field label="Repeat password" error={errors.confirm}><Input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => set('confirm', e.target.value)} /></Field>
            <div>
              <Checkbox checked={f.terms} onChange={(v) => set('terms', v)}>I confirm my details are true and I accept Tatmaq's <a href="/terms" target="_blank" rel="noreferrer" className="font-semibold text-brand-700 underline">terms and conditions</a>, <a href="/tariff" target="_blank" rel="noreferrer" className="font-semibold text-brand-700 underline">charges</a> and <a href="/privacy" target="_blank" rel="noreferrer" className="font-semibold text-brand-700 underline">privacy notice</a>. I understand this system is a <b>simulation</b> and holds no real money.</Checkbox>
              {errors.terms && <p className="mt-1 text-xs font-medium text-red-600">{errors.terms}</p>}
            </div>
            <Banner tone="info">You will set a separate 4 to 6 digit transaction PIN after your account is approved. Staff never see your password or PIN.</Banner>
            {error && <Banner tone="error">{error}</Banner>}
          </div>
        )}
        <div className="mt-7 flex justify-between gap-3">
          <Button variant="ghost" onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0}>Back</Button>
          {step < 2 ? <Button onClick={next}>Continue</Button> : <Button onClick={submit} loading={busy}>Submit application</Button>}
        </div>
      </Card>
      <p className="mt-5 text-center text-sm text-ink-400">Already applied? <Link to="/login" className="font-semibold text-brand-700">Sign in</Link></p>
    </PublicShell>
  );
}
