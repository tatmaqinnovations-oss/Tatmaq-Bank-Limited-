import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle, Clock, FileUp, UserCheck } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, CardHeader, Field, Input, PageHeader, Textarea, cx } from '../../components/ui';
import { Async, useAction } from '../../components/shared';

export function PendingPage() {
  const { me, refresh } = useAuth();
  const profile = me?.profile;
  const docs = useQuery({ queryKey: ['documents'], queryFn: () => get<{ documents: any[] }>('/me/documents') });
  const rejected = profile?.status === 'REJECTED';
  const [address, setAddress] = useState(profile?.address ?? '');
  const [kin, setKin] = useState({ name: profile?.nextOfKin?.name ?? '', phone: profile?.nextOfKin?.phone ?? '', relationship: profile?.nextOfKin?.relationship ?? '' });
  const resubmit = useAction(() => post('/auth/application/resubmit', { address, nextOfKin: kin }), { success: 'Application resubmitted', onSuccess: () => void refresh() });

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title={rejected ? 'We need a little more from you' : 'Your application is being reviewed'} subtitle={`Hello ${profile?.fullName?.split(' ')[0] ?? ''}. Banking opens as soon as a member of our team verifies your details.`} />
      {rejected && <div className="mb-5"><Banner tone="error" title="We could not approve your application yet">{profile?.rejectionReason}</Banner></div>}
      <Async q={docs}>
        {({ documents }) => {
          const hasId = documents.some((d) => ['KYC_ID', 'KYC_PASSPORT'].includes(d.kind));
          const hasPhoto = documents.some((d) => d.kind === 'KYC_PHOTO');
          const hasResidence = documents.some((d) => d.kind === 'PROOF_OF_RESIDENCE');
          const upload = <Link to="/app/documents"><Button size="sm" icon={<FileUp className="h-4 w-4" />}>Upload</Button></Link>;
          const steps = [
            { done: true, title: 'Application received', hint: profile ? `Submitted ${fmtDate(profile.createdAt)}` : '' },
            { done: hasId, title: 'Upload your ID', hint: hasId ? 'Received' : 'Required: a clear photo of your national ID or passport', action: !hasId && upload },
            { done: hasPhoto, title: 'A photo of you holding your ID', hint: hasPhoto ? 'Received' : 'Only if we ask for one, to confirm it is you', action: !hasPhoto && upload },
            { done: hasResidence, title: 'Proof of where you live', hint: hasResidence ? 'Received' : 'A utility bill or lease. Needed for higher limits, loans and cards', action: !hasResidence && upload },
            { done: false, title: 'Verification by our team', hint: 'We check your identity and details, usually within one working day', icon: UserCheck },
            { done: false, title: 'Account number issued', hint: 'You get a permanent 10 digit account number and set your transaction PIN', icon: Clock },
          ];
          return (
            <Card className="p-2">
              <ol>
                {steps.map((s, i) => (
                  <li key={s.title} className="flex items-center gap-4 rounded-xl p-4">
                    <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-full', s.done ? 'bg-emerald-50 text-emerald-600' : 'bg-ink-50 text-ink-300')}>{s.done ? <CheckCircle2 className="h-5 w-5" /> : s.icon ? <s.icon className="h-5 w-5" /> : <Circle className="h-5 w-5" />}</span>
                    <div className="flex-1"><p className={cx('text-sm font-bold', !s.done && i > 1 && 'text-ink-500')}>{s.title}</p><p className="text-xs text-ink-400">{s.hint}</p></div>
                    {s.action}
                  </li>
                ))}
              </ol>
            </Card>
          );
        }}
      </Async>
      {rejected && (
        <Card className="mt-5">
          <CardHeader title="Correct your details and resubmit" />
          <div className="space-y-4 p-5">
            <Field label="Residential address"><Textarea value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Next of kin"><Input value={kin.name} onChange={(e) => setKin({ ...kin, name: e.target.value })} /></Field>
              <Field label="Their phone"><Input value={kin.phone} onChange={(e) => setKin({ ...kin, phone: e.target.value })} /></Field>
              <Field label="Relationship"><Input value={kin.relationship} onChange={(e) => setKin({ ...kin, relationship: e.target.value })} /></Field>
            </div>
            <Button loading={resubmit.busy} disabled={address.trim().length < 5 || kin.name.length < 2 || kin.phone.length < 7 || kin.relationship.length < 2} onClick={() => resubmit.run()}>Resubmit application</Button>
          </div>
        </Card>
      )}
    </div>
  );
}
