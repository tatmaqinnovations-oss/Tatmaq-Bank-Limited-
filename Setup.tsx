import { useState } from 'react';
import { KeyRound, Lock } from 'lucide-react';
import { post } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, Field, Input, Logo, PinInput } from '../../components/ui';
import { ModeBanner } from '../../components/layout';
import { useAction } from '../../components/shared';

function Frame({ icon, title, lead, children }: { icon: React.ReactNode; title: string; lead: string; children: React.ReactNode }) {
  const { signOut } = useAuth();
  return (
    <div className="min-h-dvh bg-ink-50">
      <ModeBanner />
      <div className="mx-auto max-w-md px-4 py-10">
        <div className="mb-6 flex justify-center"><Logo /></div>
        <Card className="p-6 sm:p-8">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-700">{icon}</span>
          <h1 className="mt-4 text-2xl font-extrabold tracking-tight">{title}</h1>
          <p className="mt-1 text-sm text-ink-400">{lead}</p>
          <div className="mt-6 space-y-4">{children}</div>
        </Card>
        <button onClick={() => void signOut()} className="mx-auto mt-5 block text-sm font-semibold text-ink-400 hover:text-ink">Sign out</button>
      </div>
    </div>
  );
}

/** First sign-in for an approved customer or a new staff member: choose the PIN that confirms every transaction. */
export function SetPinPage() {
  const { refresh } = useAuth();
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const save = useAction(() => post('/auth/pin/set', { password, pin }), { success: 'Your PIN is set', onSuccess: () => void refresh() });
  const mismatch = again.length > 0 && again !== pin;
  return (
    <Frame icon={<KeyRound className="h-6 w-6" />} title="Choose your transaction PIN" lead="You will enter this 4 to 6 digit PIN to send money, withdraw and sign agreements. Pick something others cannot guess, not a birth year or 1234.">
      <PinInput label="New PIN" value={pin} onChange={setPin} autoFocus />
      <PinInput label="Repeat PIN" value={again} onChange={setAgain} error={mismatch ? 'The PINs do not match' : undefined} />
      <Field label="Your password" hint="We ask once, to be sure it is you"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <Banner tone="info">Keep your PIN secret. Tatmaq staff can never see it and will never ask for it.</Banner>
      <Button full size="lg" loading={save.busy} disabled={pin.length < 4 || pin !== again || !password} onClick={() => save.run()}>Save PIN</Button>
    </Frame>
  );
}

/** A new staff member (or one whose password was reset) must replace the temporary password before doing anything else. */
export function ChangePasswordPage() {
  const { refresh } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const save = useAction(() => post('/auth/password/change', { currentPassword: current, newPassword: next }), { success: 'Password updated', onSuccess: () => void refresh() });
  return (
    <Frame icon={<Lock className="h-6 w-6" />} title="Set a new password" lead="Your password was set by an administrator. Choose a new one that only you know before you continue.">
      <Field label="Temporary password"><Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
      <Field label="New password" hint="At least 10 characters, mixing three of: lower case, upper case, numbers, symbols"><Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
      <Field label="Repeat new password" error={again && again !== next ? 'The passwords do not match' : undefined}><Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></Field>
      <Button full size="lg" loading={save.busy} disabled={!current || next.length < 10 || next !== again} onClick={() => save.run()}>Update password</Button>
    </Frame>
  );
}
