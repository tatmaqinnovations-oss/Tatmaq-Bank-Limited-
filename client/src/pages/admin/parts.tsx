import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Currency } from '../../lib/format';
import { Banner, Button, Modal, PinInput, Tabs, Textarea, toast } from '../../components/ui';
import { errMsg } from '../../components/shared';

/**
 * Staff step-up. Sensitive actions (approvals, paying interest, handing over cash) are confirmed with the staff member's own PIN,
 * so a hijacked session alone cannot move money. The request runs here so failures show inside the dialog.
 */
export function PinModal({ open, onClose, title, children, confirmLabel = 'Confirm', danger, onConfirm, success, canConfirm = true }: {
  open: boolean; onClose: () => void; title: ReactNode; children?: ReactNode; confirmLabel?: string; danger?: boolean; success?: string; canConfirm?: boolean;
  onConfirm: (pin: string) => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setPin(''); setError(''); } }, [open]);
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await onConfirm(pin);
      if (success) toast.success(success);
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      setError(errMsg(e));
      setPin('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title={title}
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} onClick={go} loading={busy} disabled={pin.length < 4 || !canConfirm}>{confirmLabel}</Button></>}>
      <div className="space-y-4">{children}<PinInput label="Your PIN" value={pin} onChange={setPin} autoFocus />{error && <Banner tone="error">{error}</Banner>}</div>
    </Modal>
  );
}

/** Collects a written reason (rejections, restrictions, write-offs) so the audit trail always says why. */
export function ReasonModal({ open, onClose, title, intro, label = 'Reason', min = 5, confirmLabel = 'Confirm', danger, onConfirm, success, extra }: {
  open: boolean; onClose: () => void; title: ReactNode; intro?: ReactNode; label?: string; min?: number; confirmLabel?: string; danger?: boolean; success?: string; extra?: ReactNode;
  onConfirm: (reason: string) => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setReason(''); setError(''); } }, [open]);
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await onConfirm(reason.trim());
      if (success) toast.success(success);
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title={title}
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} onClick={go} loading={busy} disabled={reason.trim().length < min}>{confirmLabel}</Button></>}>
      <div className="space-y-4">
        {intro}
        {extra}
        <label className="block"><span className="mb-1.5 block text-sm font-semibold text-ink-700">{label}</span><Textarea value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
        {error && <Banner tone="error">{error}</Banner>}
      </div>
    </Modal>
  );
}

export function CurrencyTabs({ value, onChange }: { value: Currency; onChange: (c: Currency) => void }) {
  return <Tabs<Currency> value={value} onChange={onChange} tabs={[{ id: 'USD', label: 'US dollars' }, { id: 'ZWG', label: 'ZiG' }]} />;
}
