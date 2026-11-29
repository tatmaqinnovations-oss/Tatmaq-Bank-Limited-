import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, Banknote, ChevronLeft, CreditCard, Download, FileText, HandCoins, Landmark, Lock, PiggyBank, Receipt, RotateCcw, ShoppingBag, Sparkles, Undo2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ApiError, get, newIdempotencyKey, openFile } from '../lib/api';
import { fmtDate, humanize, type Currency } from '../lib/format';
import { useAuth } from '../state/auth';
import { Amount, Banner, Button, Empty, Loading, Modal, OtpInput, PinInput, Select, SimTag, cx, toast } from './ui';

/** What a customer sees where a feature is switched off: why, and what they can do meanwhile. */
const OFF: Record<'moneyMovement' | 'loans' | 'cards', (mode: string) => { title: string; body: string }> = {
  moneyMovement: () => ({ title: 'Opens when Tatmaq goes live', body: 'Deposits, withdrawals and transfers are switched off while Tatmaq finishes its licence and banking arrangements. Please do not send money to Tatmaq yet. We will tell you as soon as real banking starts. Meanwhile you can complete your profile and upload your documents.' }),
  loans: (mode) => (mode === 'SETUP' ? { title: 'Loans open at launch', body: 'Loans become available once Tatmaq is live and authorised to lend. Nothing needs doing now.' } : { title: 'Loans are not offered at the moment', body: 'Tatmaq does not currently lend. Any loan you already have is unaffected and you can still repay it.' }),
  cards: () => ({ title: 'Cards are coming soon', body: 'Debit cards open once an authorised card issuer is connected. We will tell you when they are ready.' }),
};

/** Shows its page only when the feature is on in this installation; otherwise a polite explanation instead of a form that cannot work. */
export function Needs({ feature, children }: { feature: 'moneyMovement' | 'loans' | 'cards'; children: ReactNode }) {
  const { config } = useAuth();
  if (!config || config.features[feature]) return <>{children}</>;
  const copy = OFF[feature](config.mode);
  return (
    <div className="mx-auto mt-10 max-w-md rounded-2xl border border-ink-100 bg-white p-8 text-center shadow-card">
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-ink-50 text-ink-400"><Lock className="h-6 w-6" /></span>
      <h1 className="mt-4 text-xl font-extrabold">{copy.title}</h1>
      <p className="mt-2 text-sm text-ink-500">{copy.body}</p>
      <Link to="/app"><Button className="mt-5" variant="outline">Back to home</Button></Link>
    </div>
  );
}

export const errMsg = (e: unknown): string => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Something went wrong. Please try again.');

/** Loading, error and retry handling for a query, so each page only describes the happy path. */
export function Async<T>({ q, children }: { q: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (q.isError) {
    return (
      <Banner tone="error" title="This page could not be loaded" action={<Button size="sm" variant="outline" onClick={() => q.refetch()}>Try again</Button>}>
        {errMsg(q.error)}
      </Banner>
    );
  }
  // Also covers queries that are disabled until something else has loaded: there is no data yet, so there is nothing to render.
  if (q.data === undefined) return <Loading />;
  return <>{children(q.data)}</>;
}

/** Runs a mutation, toasts the outcome and refreshes every query (the app is small, and balances must never look stale). */
export function useAction<A extends unknown[], R>(fn: (...a: A) => Promise<R>, opts: { success?: string | ((r: R) => string); onSuccess?: (r: R) => void } = {}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (...a: A): Promise<R | undefined> => {
    setBusy(true);
    try {
      const r = await fn(...a);
      const msg = typeof opts.success === 'function' ? opts.success(r) : opts.success;
      if (msg) toast.success(msg);
      await qc.invalidateQueries();
      opts.onSuccess?.(r);
      return r;
    } catch (e) {
      toast.error(errMsg(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy };
}

/**
 * Confirms a money-moving request with the customer's PIN. If the server asks for a one-time code (428 OTP_REQUIRED) the
 * dialog switches to a code step and repeats the same request with the same idempotency key, so nothing can post twice.
 */
export function StepUpModal<T>({ open, onClose, title, summary, confirmLabel = 'Confirm', run, onDone }: {
  open: boolean; onClose: () => void; title: ReactNode; summary?: ReactNode; confirmLabel?: string;
  run: (auth: { pin: string; otp?: string }, idempotencyKey: string) => Promise<T>; onDone: (result: T) => void;
}) {
  const { config } = useAuth();
  const qc = useQueryClient();
  const [pin, setPin] = useState('');
  const [otp, setOtp] = useState('');
  const [needOtp, setNeedOtp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRef(newIdempotencyKey());

  useEffect(() => {
    if (open) { setPin(''); setOtp(''); setNeedOtp(false); setError(''); key.current = newIdempotencyKey(); }
  }, [open]);

  const sms = useQuery({ queryKey: ['sim-otp'], queryFn: () => get<{ messages: any[] }>('/me/sim/outbox'), enabled: open && needOtp && !!config?.simulation, refetchInterval: 2500 });
  const simCode = sms.data?.messages.find((m) => m.kind === 'OTP')?.body?.match(/(\d{6})/)?.[1] as string | undefined;

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const out = await run({ pin, otp: needOtp ? otp : undefined }, key.current);
      await qc.invalidateQueries();
      onDone(out);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'OTP_REQUIRED') { setNeedOtp(true); setOtp(''); }
      else {
        setError(errMsg(e));
        if (e instanceof ApiError && ['BAD_PIN', 'PIN_LOCKED'].includes(e.code)) setPin('');
        if (e instanceof ApiError && e.code === 'BAD_OTP') setOtp('');
      }
    } finally {
      setBusy(false);
    }
  };

  const ready = needOtp ? otp.length === 6 : pin.length >= 4;
  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title={title}
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={submit} loading={busy} disabled={!ready}>{confirmLabel}</Button></>}>
      <div className="space-y-4">
        {summary}
        {!needOtp ? (
          <PinInput value={pin} onChange={setPin} autoFocus />
        ) : (
          <>
            <Banner tone="info">For your security we sent a 6 digit code to your phone. It only works for this payment.</Banner>
            {config?.simulation && (
              <div className="rounded-xl border border-dashed border-gold-400 bg-gold-50 p-3 text-sm">
                <p className="text-xs font-bold uppercase tracking-wide text-gold-600">Simulation: your "SMS"</p>
                {simCode ? <div className="mt-1 flex items-center justify-between"><span className="text-2xl font-extrabold tabular-nums tracking-widest">{simCode}</span><Button size="sm" variant="outline" onClick={() => setOtp(simCode)}>Use this code</Button></div> : <p className="mt-1 text-ink-400">Waiting for the message...</p>}
              </div>
            )}
            <OtpInput value={otp} onChange={setOtp} autoFocus />
          </>
        )}
        {error && <Banner tone="error">{error}</Banner>}
      </div>
    </Modal>
  );
}

export function AccountSelect({ accounts, value, onChange, currency }: { accounts: any[]; value: number | null; onChange: (id: number) => void; currency?: Currency }) {
  const list = accounts.filter((a) => (!currency || a.currency === currency) && a.status !== 'CLOSED');
  return (
    <Select value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>
      {list.map((a) => <option key={a.id} value={a.id}>{a.nickname ?? humanize(a.category)} · {a.accountNumber} · {a.currency}</option>)}
    </Select>
  );
}

const TXN_ICON: Record<string, [typeof Banknote, string]> = {
  DEPOSIT: [ArrowDownToLine, 'bg-emerald-50 text-emerald-600'], WITHDRAWAL: [ArrowUpFromLine, 'bg-red-50 text-red-600'], TRANSFER: [ArrowLeftRight, 'bg-blue-50 text-blue-600'],
  INTEREST_PAYMENT: [Sparkles, 'bg-gold-100 text-gold-600'], LOAN_DISBURSEMENT: [HandCoins, 'bg-brand-50 text-brand-700'], LOAN_REPAYMENT: [HandCoins, 'bg-amber-50 text-amber-600'],
  SAVINGS_FUNDING: [PiggyBank, 'bg-brand-50 text-brand-700'], EARLY_CLOSURE: [PiggyBank, 'bg-amber-50 text-amber-600'], MATURITY_PAYOUT: [PiggyBank, 'bg-emerald-50 text-emerald-600'],
  CARD_PURCHASE: [ShoppingBag, 'bg-purple-50 text-purple-600'], CARD_FEE: [CreditCard, 'bg-ink-50 text-ink-500'], ACCOUNT_FEE: [Receipt, 'bg-ink-50 text-ink-500'], BANK_CHARGE: [Receipt, 'bg-ink-50 text-ink-500'],
  REVERSAL: [Undo2, 'bg-amber-50 text-amber-600'], ADJUSTMENT: [RotateCcw, 'bg-ink-50 text-ink-500'], FUND_CONTRIBUTION: [Landmark, 'bg-brand-50 text-brand-700'],
};
export const TxnIcon = ({ type }: { type: string }) => {
  const [Icon, tone] = TXN_ICON[type] ?? [Banknote, 'bg-ink-50 text-ink-500'];
  return <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', tone)}><Icon className="h-[18px] w-[18px]" /></span>;
};

/** A friendly one-line title for a ledger line, using the counterparty when there is one. */
export function txnTitle(t: { type: string; description: string; counterparty?: { name: string } | null; amount: number }): string {
  if (t.type === 'TRANSFER' && t.counterparty) return t.amount > 0 ? `From ${t.counterparty.name}` : `To ${t.counterparty.name}`;
  const base: Record<string, string> = { DEPOSIT: 'Deposit', WITHDRAWAL: 'Withdrawal', INTEREST_PAYMENT: 'Interest paid', LOAN_DISBURSEMENT: 'Loan paid out', LOAN_REPAYMENT: 'Loan repayment', SAVINGS_FUNDING: 'Savings transfer', EARLY_CLOSURE: 'Fixed deposit closed early', CARD_PURCHASE: 'Card purchase', CARD_FEE: 'Card fee', ACCOUNT_FEE: 'Account fee', BANK_CHARGE: 'Bank charge', REVERSAL: 'Reversal', ADJUSTMENT: 'Adjustment', MATURITY_PAYOUT: 'Fixed deposit matured' };
  return base[t.type] ?? humanize(t.type);
}

export function TxnList({ items, currency, empty }: { items: Array<{ reference: string; type: string; description: string; amount: number; date?: string; businessDate?: string; simulated?: boolean; counterparty?: { name: string } | null; balanceAfter?: number; narrative?: string | null; currency?: Currency }>; currency: Currency; empty?: ReactNode }) {
  if (!items.length) return <>{empty ?? <Empty icon={<Receipt className="h-5 w-5" />} title="No transactions yet">Money in and out of this account will appear here.</Empty>}</>;
  return (
    <ul className="divide-y divide-ink-100">
      {items.map((t) => (
        <li key={t.reference} className="flex items-center gap-3 px-5 py-3.5">
          <TxnIcon type={t.type} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-ink">{txnTitle(t)}</p>
            <p className="truncate text-xs text-ink-400">{fmtDate(t.date ?? t.businessDate)} · {t.narrative || t.description}</p>
          </div>
          <div className="text-right">
            <Amount minor={t.amount} currency={t.currency ?? currency} sign className="text-sm" />
            {t.balanceAfter !== undefined && <p className="text-[11px] text-ink-300">Bal <Amount minor={t.balanceAfter} currency={t.currency ?? currency} /></p>}
            {t.simulated && <div className="mt-0.5"><SimTag /></div>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Downloads or opens a PDF/CSV through the authenticated API, with a spinner and an error toast. */
export function FileButton({ path, label, download, icon, variant = 'outline', size = 'sm', filename }: { path: string; label: ReactNode; download?: boolean; icon?: ReactNode; variant?: 'outline' | 'secondary' | 'ghost' | 'primary'; size?: 'sm' | 'md'; filename?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button size={size} variant={variant} loading={busy} icon={icon ?? (download ? <Download className="h-4 w-4" /> : <FileText className="h-4 w-4" />)}
      onClick={async () => { setBusy(true); try { await openFile(path, { download, filename }); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}>
      {label}
    </Button>
  );
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="mb-2 inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline"><ChevronLeft className="h-4 w-4" />{children}</Link>;
}

export const sumBy = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);
export const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Harare' });
