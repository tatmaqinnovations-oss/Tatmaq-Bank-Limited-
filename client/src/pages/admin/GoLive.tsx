import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CircleCheck, CircleDashed, FlaskConical, Lock, Rocket, ScrollText, UserRoundCheck } from 'lucide-react';
import { get, post, put } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Card, CardHeader, Checkbox, Field, Input, Modal, OtpInput, PageHeader, PinInput, Select, Textarea, cx } from '../../components/ui';
import { Async, useAction } from '../../components/shared';

const GROUPS: Array<[string, string, string]> = [
  ['AUTHORISATION', 'Authorisation', 'What makes it lawful to take customers\' money.'],
  ['OPERATIONS', 'Operations', 'How the business will run day to day.'],
  ['PLATFORM', 'Platform', 'Checked by the system itself. These cannot be typed in.'],
];

/** Everything between "online but locked" and "live": the checklist, the evidence behind it, and the two-person switch. */
export function GoLivePage() {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin-settings'], queryFn: () => get<any>('/admin/settings'), refetchInterval: 30_000 });
  return (
    <>
      <PageHeader title="Go live" subtitle="Tatmaq starts locked: people can register and be verified, but no customer money moves. Going live is a deliberate step, taken by two Super Administrators, once the evidence below is in place." />
      <Async q={q}>
        {(s) => (
          <div className="space-y-5">
            <Status gate={s.gate} />
            {s.gate.mode === 'SETUP' && <Request gate={s.gate} canRequest={can('system.golive')} />}
            <Checklist gate={s.gate} />
            <div className="grid gap-5 lg:grid-cols-3">
              <div className="lg:col-span-2"><Evidence gate={s.gate} types={s.licenceTypes} editable={can('settings.manage')} /></div>
              <div className="space-y-5">
                <Registration gate={s.gate} editable={can('settings.manage')} mode={s.gate.mode} />
                {can('settings.manage') && <LegalCard />}
                <Services adapters={s.adapters} />
              </div>
            </div>
          </div>
        )}
      </Async>
    </>
  );
}

function Status({ gate }: { gate: any }) {
  if (gate.mode === 'SIMULATION') {
    return <Banner tone="warn" title="This is a demo installation"><FlaskConical className="mr-1 inline h-4 w-4" /> A demo can never go live. To launch for real, deploy a fresh installation with an empty database (see DEPLOY.md); it starts in set-up mode.</Banner>;
  }
  if (gate.mode === 'PRODUCTION') {
    const g = gate.goLive;
    return (
      <Card className="border-emerald-200 bg-emerald-50 p-5">
        <div className="flex items-start gap-3"><Rocket className="mt-0.5 h-6 w-6 text-emerald-600" />
          <div><p className="text-lg font-extrabold text-emerald-900">Tatmaq is live</p>
            <p className="text-sm text-emerald-800">{g ? <>Went live {fmtDateTime(g.at)}. Requested by <b>{g.requestedBy}</b>, approved by <b>{g.approvedBy}</b> ({g.approvalReference}).</> : 'Customer money can move.'}</p>
            <p className="mt-1 text-xs text-emerald-700">You can keep the evidence below up to date. Licence type decides whether Tatmaq may lend and pay deposit interest.</p></div>
        </div>
      </Card>
    );
  }
  const required = gate.items.filter((i: any) => i.required);
  const done = required.filter((i: any) => i.done).length;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-ink px-6 py-5 text-white">
        <div className="flex items-center gap-3"><Lock className="h-6 w-6 text-gold-300" /><div><p className="text-xs font-bold uppercase tracking-widest text-gold-300">Set-up mode</p><p className="text-xl font-extrabold">Online, customer money locked</p></div></div>
        <Badge tone={gate.liveAllowed ? 'green' : 'amber'}>{done} of {required.length} required items done</Badge>
      </div>
      <div className="h-2 bg-ink-100"><div className="h-2 bg-emerald-500 transition-all" style={{ width: `${(done / Math.max(1, required.length)) * 100}%` }} /></div>
    </Card>
  );
}

function Checklist({ gate }: { gate: any }) {
  return (
    <Card>
      <CardHeader title="Checklist" subtitle="Required items must all be done before Tatmaq can go live. The rest is advice." />
      <div className="divide-y divide-ink-100">
        {GROUPS.map(([id, title, lead]) => (
          <div key={id} className="px-5 py-4">
            <p className="text-sm font-extrabold">{title} <span className="ml-1 text-xs font-normal text-ink-400">{lead}</span></p>
            <ul className="mt-2 divide-y divide-ink-100 rounded-xl border border-ink-100">
              {gate.items.filter((i: any) => i.group === id).map((i: any) => (
                <li key={i.key} className="flex items-start gap-3 px-4 py-3">
                  {i.done ? <CircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" /> : <CircleDashed className={cx('mt-0.5 h-5 w-5 shrink-0', i.required ? 'text-gold-500' : 'text-ink-300')} />}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold">{i.label}</p>
                    <p className="text-xs text-ink-500">{i.detail}</p>
                    {!i.done && i.help && <p className="mt-1 text-xs text-ink-400">{i.help}</p>}
                  </div>
                  <Badge tone={i.done ? 'green' : i.required ? 'amber' : 'slate'}>{i.done ? 'Done' : i.required ? 'To do' : 'Advised'}</Badge>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

const FIELD_GROUPS: Array<{ title: string; fields: Array<[string, string, 'text' | 'date']> }> = [
  { title: 'Licence or partner', fields: [['licenceReference', 'Licence or registration number', 'text'], ['licenceIssuedOn', 'Issued on', 'date'], ['licenceExpiresOn', 'Expires on', 'date'], ['partnerName', 'Licensed partner (if one holds the licence)', 'text'], ['partnerAgreementDate', 'Partner agreement date', 'date'], ['dpcMembershipReference', 'Deposit Protection Corporation reference', 'text']] },
  { title: 'Legal advice', fields: [['legalAdviceReference', 'Reference of the written legal advice', 'text']] },
  { title: 'Safeguarding account for customer money', fields: [['safeguardingBank', 'Bank', 'text'], ['safeguardingAccountName', 'Account name', 'text'], ['safeguardingAccountNumber', 'Account number', 'text'], ['safeguardingLetterReference', 'Bank letter confirming it is held for customers', 'text']] },
  { title: 'Data protection (POTRAZ)', fields: [['dataControllerLicence', 'POTRAZ data controller licence number', 'text'], ['dataProtectionOfficer', 'Data Protection Officer (full name)', 'text']] },
  { title: 'Card payments', fields: [['paymentAuthorisationReference', 'Reserve Bank authorisation of the QR card as a payment instrument (reference)', 'text']] },
  { title: 'Compliance', fields: [['amlOfficerName', 'AML/CFT officer', 'text'], ['securityReviewReference', 'Security review reference (advised)', 'text'], ['backupDrillOn', 'Date a backup restore was proven', 'date']] },
];
const BOOLEANS: Array<[string, string]> = [['amlOfficerAppointed', 'The AML/CFT officer has been appointed'], ['amlPolicyApproved', 'The AML/CFT policy is approved'], ['tariffReviewed', 'I have reviewed the products, charges and limits and approve them'], ['taxReviewed', 'An accountant has confirmed how the transfer tax (IMTT), tax on savings interest and VAT on fees apply to Tatmaq, and the settings match']];

function Evidence({ gate, types, editable }: { gate: any; types: Array<{ code: string; label: string }>; editable: boolean }) {
  const [f, setF] = useState<Record<string, any>>({});
  useEffect(() => setF({ ...gate.licence }), [gate]);
  const keys = ['licenceType', 'approvedTermsVersion', 'termsApprovedByLegal', ...FIELD_GROUPS.flatMap((g) => g.fields.map(([k]) => k)), ...BOOLEANS.map(([k]) => k)];
  const save = useAction(() => put('/admin/settings/gate', Object.fromEntries(keys.map((k) => [k, f[k] ?? (typeof gate.licence[k] === 'boolean' ? false : null)]))), { success: 'Evidence saved' });
  return (
    <Card>
      <CardHeader title="Evidence" subtitle="Record each reference as you obtain it. Every change is audited, and the go-live approver sees exactly what is recorded here." />
      <div className="space-y-6 p-5">
        <Field label="Licence type" hint="Decides whether Tatmaq itself may lend and pay deposit interest once live.">
          <Select disabled={!editable} value={f.licenceType ?? ''} onChange={(e) => setF({ ...f, licenceType: e.target.value || null })}><option value="">Not decided</option>{types.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</Select>
        </Field>
        {FIELD_GROUPS.map((g) => (
          <div key={g.title}>
            <p className="mb-2 text-sm font-extrabold">{g.title}</p>
            <div className="grid gap-3 sm:grid-cols-2">{g.fields.map(([k, label, type]) => <Field key={k} label={label}><Input disabled={!editable} type={type} value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}</div>
          </div>
        ))}
        <div>
          <p className="mb-2 text-sm font-extrabold">Customer terms and privacy notice</p>
          <p className="mb-2 text-xs text-ink-500">The wording published now is version <b>{gate.termsVersion}</b>. Counsel approves a specific version: if the wording changes, approve it again.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Approved version"><Input disabled={!editable} value={f.approvedTermsVersion ?? ''} onChange={(e) => setF({ ...f, approvedTermsVersion: e.target.value })} placeholder={gate.termsVersion} /></Field>
            <div className="flex items-end pb-2"><Checkbox checked={!!f.termsApprovedByLegal} onChange={(v) => editable && setF({ ...f, termsApprovedByLegal: v })}>Counsel has approved this wording</Checkbox></div>
          </div>
        </div>
        <div className="space-y-2">{BOOLEANS.map(([k, label]) => <Checkbox key={k} checked={!!f[k]} onChange={(v) => editable && setF({ ...f, [k]: v })}>{label}</Checkbox>)}</div>
        {editable && <Button loading={save.busy} onClick={() => save.run()}>Save evidence</Button>}
      </div>
    </Card>
  );
}

function Registration({ gate, editable, mode }: { gate: any; editable: boolean; mode: string }) {
  const toggle = useAction((open: boolean) => post('/admin/registration', { open }), { success: 'Saved' });
  if (mode === 'SIMULATION') return null;
  return (
    <Card>
      <CardHeader title="Public registration" subtitle="Whether new people can apply for an account" />
      <div className="space-y-3 p-5">
        <div className="flex items-center justify-between"><p className="text-sm font-semibold">{gate.registrationOpen ? 'Open to the public' : 'Closed'}</p><Badge tone={gate.registrationOpen ? 'green' : 'amber'}>{gate.registrationOpen ? 'Open' : 'Closed'}</Badge></div>
        {!gate.registrationOpen && <p className="text-xs text-ink-500">Opening needs counsel's approval of the customer terms (above), so that nobody accepts a draft. Customers can apply and be verified before go-live; no money moves.</p>}
        {editable && <Button variant="outline" loading={toggle.busy} onClick={() => toggle.run(!gate.registrationOpen)}>{gate.registrationOpen ? 'Close registration' : 'Open registration'}</Button>}
      </div>
    </Card>
  );
}

function Services({ adapters }: { adapters: any }) {
  return (
    <Card>
      <CardHeader title="Connected services" subtitle="Partners can be added later without changing anything else" />
      <ul className="divide-y divide-ink-100 px-5 text-sm">
        <li className="py-3"><p className="font-semibold">Email and SMS</p><p className="text-xs text-ink-500">{adapters.messaging.name}</p></li>
        <li className="py-3"><p className="font-semibold">Payments</p><p className="text-xs text-ink-500">{adapters.payments.name}</p></li>
        <li className="py-3"><p className="font-semibold">Cards</p><p className="text-xs text-ink-500">{adapters.cards.name}</p></li>
      </ul>
    </Card>
  );
}

/** The two-person step. The requester signs a statement; a different Super Administrator approves it from the approvals queue. */
function Request({ gate, canRequest }: { gate: any; canRequest: boolean }) {
  const { me } = useAuth();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [code, setCode] = useState('');
  const [agree, setAgree] = useState(false);
  const go = useAction(() => post('/admin/go-live/request', { typedName: name, attestation: gate.attestation, pin, code }), { success: 'Request sent for approval', onSuccess: () => { setPin(''); setCode(''); setAgree(false); } });
  if (gate.pendingRequest) {
    const mine = gate.pendingRequest.requestedBy === me?.user?.id;
    return (
      <Card className="border-gold-300 p-5">
        <div className="flex flex-wrap items-center gap-4">
          <UserRoundCheck className="h-8 w-8 text-gold-600" />
          <div className="min-w-0 flex-1"><p className="text-base font-extrabold">Waiting for a second Super Administrator</p><p className="text-sm text-ink-500">Request {gate.pendingRequest.reference} is in the approvals queue. {mine ? 'You raised it, so a different person has to approve it.' : 'Review the evidence, then approve it with your PIN and an authenticator code.'}</p></div>
          <Link to="/admin/approvals"><Button>{mine ? 'View in approvals' : 'Review and approve'}</Button></Link>
        </div>
      </Card>
    );
  }
  const outstanding = gate.items.filter((i: any) => i.required && !i.done);
  return (
    <Card>
      <CardHeader title="Request to go live" icon={<Rocket className="h-[18px] w-[18px]" />} subtitle="Customer money starts moving the moment a second Super Administrator approves." />
      <div className="space-y-4 p-5">
        {!canRequest && <Banner tone="info">Only a Super Administrator can ask to go live.</Banner>}
        {outstanding.length > 0 && <Banner tone="warn" title={`${outstanding.length} required item${outstanding.length === 1 ? '' : 's'} outstanding`}>{outstanding.map((i: any) => i.label).join('; ')}.</Banner>}
        {canRequest && outstanding.length === 0 && (
          <>
            <blockquote className="rounded-xl border-l-4 border-brand-600 bg-ink-50 px-4 py-3 text-sm italic text-ink-700">{gate.attestation}</blockquote>
            <Checkbox checked={agree} onChange={setAgree}>I have read this and I make this statement</Checkbox>
            <Field label="Type your full name to sign" hint={`Exactly as it appears on your staff profile: ${me?.actor?.label}`}><Input autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <div className="grid gap-4 sm:grid-cols-2"><PinInput value={pin} onChange={setPin} label="Your PIN" /><OtpInput value={code} onChange={setCode} label="Authenticator code" /></div>
            <Button size="lg" loading={go.busy} disabled={!agree || name.trim().length < 3 || pin.length < 4 || code.length !== 6} icon={<Rocket className="h-4 w-4" />} onClick={() => go.run()}>Request to go live</Button>
          </>
        )}
        <p className="text-xs text-ink-400">Once live, the mode cannot be changed back: the database refuses it.</p>
      </div>
    </Card>
  );
}

const FORMAT_HELP = 'Start each section with a line like "## 1. Opening an account". Leave a blank line between paragraphs. Text before the first heading is the introduction.';

/** Where counsel's approved wording goes in. It replaces the built-in draft word for word, and customers accept it by its version name. */
function LegalCard() {
  const q = useQuery({ queryKey: ['admin-legal'], queryFn: () => get<any>('/admin/legal') });
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <CardHeader title="Customer terms and privacy notice" icon={<ScrollText className="h-[18px] w-[18px]" />} subtitle="The wording customers read and accept" />
      <div className="space-y-3 p-5">
        {q.data && (
          <>
            <div className="flex items-center justify-between"><p className="text-sm font-semibold">Version {q.data.version}</p><Badge tone={q.data.approved ? 'green' : 'amber'}>{q.data.approved ? 'Approved' : 'Draft'}</Badge></div>
            <p className="text-xs text-ink-500">{q.data.published ? `Published by ${q.data.publishedBy}.` : 'This is the built-in draft. It cannot be approved: it is plain-language drafting for your lawyers to correct.'}</p>
            <Button variant="outline" onClick={() => setOpen(true)}>{q.data.published ? 'Publish a new version' : "Publish counsel's wording"}</Button>
          </>
        )}
      </div>
      {open && q.data && <LegalEditor initial={q.data} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function LegalEditor({ initial, onClose }: { initial: any; onClose: () => void }) {
  const [version, setVersion] = useState('');
  const [terms, setTerms] = useState<string>(initial.terms);
  const [privacy, setPrivacy] = useState<string>(initial.privacy);
  const [pin, setPin] = useState('');
  const go = useAction(() => put<{ status: string; reference?: string }>('/admin/legal', { version, terms, privacy, pin }), {
    success: (r) => (r.status === 'PUBLISHED' ? 'Published. Now record counsel\'s approval of this version.' : `Sent for approval (${r.reference}). A second Super Administrator must approve it.`),
    onSuccess: onClose,
  });
  return (
    <Modal open onClose={onClose} wide title="Publish customer terms and privacy notice"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={go.busy} disabled={!version.trim() || pin.length < 4} onClick={() => go.run()}>{initial.needsApproval ? 'Send for approval' : 'Publish'}</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">{initial.needsApproval ? 'Tatmaq is live, so a second Super Administrator must approve any change to what customers agree to.' : 'Paste the wording exactly as counsel approved it. '}{FORMAT_HELP}</Banner>
        <Field label="Version name" hint="The name counsel gave this wording, for example 2026.2. It cannot contain the word draft."><Input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="2026.2" /></Field>
        <Field label="Customer terms and conditions"><Textarea rows={14} className="font-mono text-xs" value={terms} onChange={(e) => setTerms(e.target.value)} /></Field>
        <Field label="Privacy notice"><Textarea rows={10} className="font-mono text-xs" value={privacy} onChange={(e) => setPrivacy(e.target.value)} /></Field>
        <PinInput value={pin} onChange={setPin} label="Your PIN" />
      </div>
    </Modal>
  );
}
