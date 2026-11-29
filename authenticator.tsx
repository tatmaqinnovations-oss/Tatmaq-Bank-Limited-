import { useState } from 'react';
import { Copy, Download, KeyRound, Smartphone } from 'lucide-react';
import { Banner, Button, Checkbox, OtpInput, toast } from './ui';

export interface Enrolment {
  secret: string;
  otpauthUrl: string;
  qrDataUrl: string;
}

const spaced = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

/** The QR code and the first code check for setting up an authenticator app. Used at first sign-in and when replacing a phone. */
export function EnrolmentPanel({ enrolment, onConfirm, busy, error, confirmLabel = 'Confirm and continue' }: {
  enrolment: Enrolment;
  onConfirm: (code: string) => void;
  busy: boolean;
  error?: string;
  confirmLabel?: string;
}) {
  const [code, setCode] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(enrolment.secret);
      toast.success('Key copied');
    } catch {
      toast.error('Could not copy. Select the key and copy it by hand.');
    }
  };
  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) onConfirm(code); }}>
      <ol className="space-y-3 text-sm text-ink-600">
        <li className="flex gap-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-700 text-xs font-extrabold text-white">1</span><span>Install an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy, or any app that supports time-based codes).</span></li>
        <li className="flex gap-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-700 text-xs font-extrabold text-white">2</span><span>Scan this square with the app. It adds a Tatmaq entry that shows a new 6 digit code every 30 seconds.</span></li>
      </ol>
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-ink-100 bg-white p-4">
        <img src={enrolment.qrDataUrl} alt="QR code to scan with your authenticator app" width={224} height={224} className="rounded-lg" />
        <details className="w-full text-center text-xs text-ink-500">
          <summary className="cursor-pointer font-semibold text-brand-700">Cannot scan? Type the key instead</summary>
          <div className="mt-2 flex items-center justify-center gap-2">
            <code className="rounded-lg bg-ink-50 px-3 py-2 font-mono text-sm font-bold tracking-wider text-ink-800">{spaced(enrolment.secret)}</code>
            <button type="button" onClick={copy} className="rounded-lg p-2 text-ink-500 hover:bg-ink-50" aria-label="Copy the key"><Copy className="h-4 w-4" /></button>
          </div>
          <p className="mt-1">Choose "time based" and keep the other settings as they are.</p>
        </details>
      </div>
      <div className="flex gap-3 text-sm text-ink-600"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-700 text-xs font-extrabold text-white">3</span><span>Enter the 6 digit code the app shows now.</span></div>
      <OtpInput autoFocus value={code} onChange={setCode} label="Code from the app" error={error} />
      <Button type="submit" size="lg" full loading={busy} disabled={code.length !== 6} icon={<Smartphone className="h-4 w-4" />}>{confirmLabel}</Button>
    </form>
  );
}

/** Shows single-use recovery codes once, and does not let the person leave until they say they have kept them. */
export function RecoveryCodesPanel({ codes, onDone, doneLabel = 'Continue' }: { codes: string[]; onDone: () => void; doneLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const text = `Tatmaq recovery codes\nEach code works once. Keep them somewhere safe and private.\n\n${codes.join('\n')}\n`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Codes copied');
    } catch {
      toast.error('Could not copy. Select the codes and copy them by hand.');
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tatmaq-recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <div className="space-y-4">
      <Banner tone="warn" title="Save these recovery codes now">If you lose your phone, each code lets you sign in once. They are shown only this one time. Keep them somewhere private, such as a password manager or a printed page in a safe place.</Banner>
      <ul className="grid grid-cols-2 gap-2 rounded-2xl bg-ink-50 p-4 font-mono text-sm font-bold tracking-wide text-ink-800">
        {codes.map((c) => <li key={c} className="rounded-lg bg-white px-3 py-2 text-center">{c}</li>)}
      </ul>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" icon={<Copy className="h-4 w-4" />} onClick={copy}>Copy</Button>
        <Button type="button" variant="outline" size="sm" icon={<Download className="h-4 w-4" />} onClick={download}>Download</Button>
      </div>
      <Checkbox checked={saved} onChange={setSaved}>I have saved my recovery codes somewhere safe</Checkbox>
      <Button full size="lg" disabled={!saved} icon={<KeyRound className="h-4 w-4" />} onClick={onDone}>{doneLabel}</Button>
    </div>
  );
}
