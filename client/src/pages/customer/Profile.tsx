import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, Gauge, Lock } from 'lucide-react';
import { get, patch } from '../../lib/api';
import { fmtDate, fmtMoney, humanize } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Avatar, Badge, Banner, Button, Card, CardHeader, Checkbox, Field, Input, KV, PageHeader, Select, StatusBadge, Textarea, cx } from '../../components/ui';
import { Async, useAction } from '../../components/shared';

const TIER_TEXT: Record<string, string> = {
  TIER1: 'Basic: you can open an account and make small payments. Upload your ID to move up.',
  TIER2: 'Verified: ID checked, with standard daily and monthly limits.',
  TIER3: 'Enhanced: ID and proof of residence checked, with the highest personal limits.',
  BUSINESS: 'Business: business registration checked, with business limits.',
};

function Usage({ label, used, cap, currency }: { label: string; used: number; cap: number; currency: 'USD' | 'ZWG' }) {
  const pct = cap ? Math.min(100, (used / cap) * 100) : 0;
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs"><span className="font-semibold text-ink-500">{label}</span><span className="tabular-nums text-ink-400">{fmtMoney(used, currency)} of {fmtMoney(cap, currency)}</span></div>
      <div className="h-2 overflow-hidden rounded-full bg-ink-100"><div className={cx('h-full rounded-full', pct > 85 ? 'bg-red-500' : pct > 60 ? 'bg-gold-400' : 'bg-brand-600')} style={{ width: `${Math.max(pct, used ? 2 : 0)}%` }} /></div>
    </div>
  );
}

export function ProfilePage() {
  const { me, refresh } = useAuth();
  const active = me?.profile?.status === 'ACTIVE' || ['SUSPENDED', 'RESTRICTED'].includes(me?.profile?.status);
  const q = useQuery({ queryKey: ['profile'], queryFn: () => get<any>('/me/profile') });
  const limits = useQuery({ queryKey: ['limits'], queryFn: () => get<any>('/me/limits'), enabled: !!active });
  const [f, setF] = useState<any>(null);
  useEffect(() => {
    if (!q.data) return;
    const p = q.data.profile;
    setF({ email: p.email ?? '', address: p.address ?? '', kinName: p.nextOfKin?.name ?? '', kinPhone: p.nextOfKin?.phone ?? '', kinRel: p.nextOfKin?.relationship ?? '', employer: p.employment?.employer ?? '', jobTitle: p.employment?.jobTitle ?? '', employmentType: p.employment?.employmentType ?? 'PERMANENT', months: p.employment?.monthsEmployed !== undefined ? String(p.employment.monthsEmployed) : '', sms: q.data.notificationPrefs?.sms !== false, emailPref: q.data.notificationPrefs?.email !== false });
  }, [q.data]);

  const save = useAction(() => patch('/me/profile', {
    email: f.email || undefined, address: f.address, nextOfKin: { name: f.kinName, phone: f.kinPhone, relationship: f.kinRel },
    employment: { employer: f.employer || undefined, jobTitle: f.jobTitle || undefined, employmentType: f.employmentType, monthsEmployed: f.months === '' ? undefined : Number(f.months) },
    notificationPrefs: { sms: f.sms, email: f.emailPref },
  }), { success: 'Profile saved', onSuccess: () => void refresh() });

  return (
    <>
      <PageHeader title="Profile" subtitle="Keep your details current. We use them to contact you and to keep your account safe." />
      <Async q={q}>
        {({ profile: p }) => f && (
          <div className="grid gap-5 lg:grid-cols-3">
            <div className="space-y-5">
              <Card className="p-6 text-center">
                <div className="flex justify-center"><Avatar name={p.fullName} size={72} /></div>
                <p className="mt-3 text-lg font-extrabold">{p.fullName}</p>
                <p className="text-sm text-ink-400">{p.customerNumber ? `Customer ${p.customerNumber}` : 'Application pending'}</p>
                <div className="mt-3 flex flex-wrap justify-center gap-2"><StatusBadge status={p.status} /><Badge tone={p.kycStatus === 'VERIFIED' ? 'green' : 'amber'}><BadgeCheck className="h-3.5 w-3.5" />ID {humanize(p.kycStatus).toLowerCase()}</Badge></div>
                <p className="mt-4 text-xs text-ink-400">{TIER_TEXT[p.kycTier]}</p>
              </Card>
              <Card>
                <CardHeader title="Locked details" icon={<Lock className="h-[18px] w-[18px]" />} />
                <div className="px-5 pb-3"><KV rows={[['National ID', p.nationalId], ['Date of birth', fmtDate(p.dateOfBirth)], ['Mobile', p.phone], ['Member since', fmtDate(p.createdAt)]]} /></div>
                <p className="px-5 pb-4 text-xs text-ink-400">To change these, visit us with your ID so we can verify it is you.</p>
              </Card>
            </div>

            <div className="space-y-5 lg:col-span-2">
              <Card>
                <CardHeader title="Contact and address" />
                <div className="grid gap-4 p-5 sm:grid-cols-2">
                  <Field label="Email"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
                  <div className="sm:col-span-2"><Field label="Residential address"><Textarea value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field></div>
                </div>
              </Card>
              <Card>
                <CardHeader title="Next of kin" />
                <div className="grid gap-4 p-5 sm:grid-cols-3">
                  <Field label="Name"><Input value={f.kinName} onChange={(e) => setF({ ...f, kinName: e.target.value })} /></Field>
                  <Field label="Phone"><Input value={f.kinPhone} onChange={(e) => setF({ ...f, kinPhone: e.target.value })} /></Field>
                  <Field label="Relationship"><Input value={f.kinRel} onChange={(e) => setF({ ...f, kinRel: e.target.value })} /></Field>
                </div>
              </Card>
              <Card>
                <CardHeader title="Work" subtitle="Used when you apply for a loan" />
                <div className="grid gap-4 p-5 sm:grid-cols-2">
                  <Field label="Employer" optional><Input value={f.employer} onChange={(e) => setF({ ...f, employer: e.target.value })} /></Field>
                  <Field label="Job title" optional><Input value={f.jobTitle} onChange={(e) => setF({ ...f, jobTitle: e.target.value })} /></Field>
                  <Field label="Type of work"><Select value={f.employmentType} onChange={(e) => setF({ ...f, employmentType: e.target.value })}>{['PERMANENT', 'CONTRACT', 'SELF_EMPLOYED', 'CIVIL_SERVANT'].map((t) => <option key={t} value={t}>{humanize(t)}</option>)}</Select></Field>
                  <Field label="Months in this job" optional><Input inputMode="numeric" value={f.months} onChange={(e) => setF({ ...f, months: e.target.value.replace(/\D/g, '') })} /></Field>
                </div>
              </Card>
              <Card>
                <CardHeader title="How we reach you" />
                <div className="space-y-3 p-5"><Checkbox checked={f.sms} onChange={(v) => setF({ ...f, sms: v })}>SMS alerts for payments and security. Security codes are always sent.</Checkbox><Checkbox checked={f.emailPref} onChange={(v) => setF({ ...f, emailPref: v })}>Email alerts and statements</Checkbox></div>
              </Card>
              <div className="flex justify-end"><Button size="lg" loading={save.busy} disabled={f.address.trim().length < 5 || f.kinName.length < 2 || f.kinPhone.length < 7 || f.kinRel.length < 2} onClick={() => save.run()}>Save changes</Button></div>

              {active && (
                <Card>
                  <CardHeader title="Your limits" subtitle="Set by your account level. Higher limits need more verification." icon={<Gauge className="h-[18px] w-[18px]" />} />
                  <Async q={limits}>
                    {({ limits: list }) => (
                      <div className="grid gap-6 p-5 md:grid-cols-2">
                        {list.map((l: any) => (
                          <div key={l.currency} className="space-y-3">
                            <p className="text-sm font-extrabold">{l.currency === 'USD' ? 'US dollars' : 'Zimbabwe Gold'}</p>
                            <Usage label="Withdrawn today" used={l.usedWithdrawal.today} cap={l.dailyWithdrawal} currency={l.currency} />
                            <Usage label="Withdrawn this month" used={l.usedWithdrawal.month} cap={l.monthlyWithdrawal} currency={l.currency} />
                            <Usage label="Sent this month" used={l.usedTransfer.month} cap={l.monthlyTransfer} currency={l.currency} />
                            <KV rows={[['Largest single payment', fmtMoney(l.perTxn, l.currency)], ['Largest balance', fmtMoney(l.maxBalance, l.currency)], ['Code needed from', fmtMoney(l.otpThreshold, l.currency)]]} />
                          </div>
                        ))}
                      </div>
                    )}
                  </Async>
                </Card>
              )}
              {!active && <Banner tone="info">Limits appear here once your account is approved.</Banner>}
            </div>
          </div>
        )}
      </Async>
    </>
  );
}
