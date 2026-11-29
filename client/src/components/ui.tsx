import clsx from 'clsx';
import { createPortal } from 'react-dom';
import { Check, CircleAlert, Info, Loader2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useState, useSyncExternalStore, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { fmtMoney, humanize, toneFor, type Currency, type Tone } from '../lib/format';

export const cx = clsx;

export function Logo({ size = 36, light = false, text = true }: { size?: number; light?: boolean; text?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <img src="/logo.svg" width={size} height={size} alt="" className="rounded-lg" />
      {text && <span className={cx('font-display text-xl font-bold tracking-[0.01em]', light ? 'text-white' : 'text-ink')}>Tatmaq</span>}
    </span>
  );
}

// ---------------------------------------------------------------- buttons

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline' | 'gold';
const BTN: Record<Variant, string> = {
  primary: 'bg-brand-700 text-white hover:bg-brand-800 shadow-sm focus-visible:ring-brand-500',
  gold: 'bg-gold-400 text-ink hover:bg-gold-300 shadow-sm focus-visible:ring-gold-400',
  secondary: 'bg-ink-50 text-ink hover:bg-ink-100 focus-visible:ring-ink-300',
  outline: 'border border-ink-200 bg-white text-ink hover:bg-ink-50 focus-visible:ring-ink-300',
  ghost: 'text-ink-600 hover:bg-ink-50 focus-visible:ring-ink-300',
  danger: 'bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-500',
};
export function Button({ variant = 'primary', size = 'md', loading, icon, full, className, children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean; icon?: ReactNode; full?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'px-3 py-1.5 text-sm' : size === 'lg' ? 'px-6 py-3.5 text-base' : 'px-4 py-2.5 text-sm',
        full && 'w-full',
        BTN[variant],
        className,
      )}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- containers

export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('rounded-2xl border border-ink-100 bg-white shadow-card', className)}>{children}</div>;
}
export function CardHeader({ title, subtitle, action, icon }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-ink-100 px-5 py-4">
      <div className="flex items-start gap-3">
        {icon && <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-700">{icon}</span>}
        <div>
          <h2 className="text-base font-bold leading-tight text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-ink-400">{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}
export const CardBody = ({ className, children }: { className?: string; children: ReactNode }) => <div className={cx('p-5', className)}>{children}</div>;

export function PageHeader({ title, subtitle, actions, back }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        {back}
        <h1 className="text-2xl font-extrabold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-ink-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, hint, icon, tone = 'teal' }: { label: string; value: ReactNode; hint?: ReactNode; icon?: ReactNode; tone?: 'teal' | 'gold' | 'red' | 'blue' | 'slate' }) {
  const t = { teal: 'bg-brand-50 text-brand-700', gold: 'bg-gold-100 text-gold-600', red: 'bg-red-50 text-red-600', blue: 'bg-blue-50 text-blue-600', slate: 'bg-ink-50 text-ink-500' }[tone];
  return (
    <Card className="p-4">
      <div className="flex items-start justify-between">
        <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">{label}</p>
        {icon && <span className={cx('flex h-8 w-8 items-center justify-center rounded-lg', t)}>{icon}</span>}
      </div>
      <p className="font-display mt-2 text-2xl font-bold tabular-nums tracking-tight text-ink">{value}</p>
      {hint && <p className="mt-1 text-xs text-ink-400">{hint}</p>}
    </Card>
  );
}

// ---------------------------------------------------------------- forms

export function Field({ label, hint, error, children, optional }: { label?: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; optional?: boolean }) {
  return (
    <label className="block">
      {label && (
        <span className="mb-1.5 flex items-baseline justify-between text-sm font-semibold text-ink-700">
          <span>{label}</span>
          {optional && <span className="text-xs font-normal text-ink-300">Optional</span>}
        </span>
      )}
      {children}
      {error ? <span className="mt-1 block text-xs font-medium text-red-600">{error}</span> : hint ? <span className="mt-1 block text-xs text-ink-400">{hint}</span> : null}
    </label>
  );
}
const INPUT = 'w-full rounded-xl border border-ink-200 bg-white px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-300 transition focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-ink-50 disabled:text-ink-400';
export const Input = ({ className, invalid, ...p }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) => <input {...p} className={cx(INPUT, invalid && 'border-red-400', className)} />;
export const Select = ({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select {...p} className={cx(INPUT, 'appearance-none bg-[url("data:image/svg+xml;utf8,<svg xmlns=%27http://www.w3.org/2000/svg%27 width=%2716%27 height=%2716%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%2364748B%27 stroke-width=%272.5%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27><path d=%27m6 9 6 6 6-6%27/></svg>")] bg-[length:16px] bg-[right_0.8rem_center] bg-no-repeat pr-9', className)}>{children}</select>
);
export const Textarea = ({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cx(INPUT, 'min-h-[84px] resize-y', className)} />;

export function MoneyInput({ value, onChange, currency, placeholder = '0.00', invalid, autoFocus, disabled }: { value: string; onChange: (v: string) => void; currency: Currency; placeholder?: string; invalid?: boolean; autoFocus?: boolean; disabled?: boolean }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-ink-400">{currency === 'USD' ? 'US$' : 'ZiG'}</span>
      <input
        inputMode="decimal" value={value} placeholder={placeholder} autoFocus={autoFocus} disabled={disabled}
        onChange={(e) => { const v = e.target.value.replace(/[^\d.,]/g, ''); onChange(v); }}
        className={cx(INPUT, 'pl-14 text-lg font-bold tabular-nums', invalid && 'border-red-400')}
      />
    </div>
  );
}

export function PinInput({ value, onChange, label = 'Transaction PIN', error, autoFocus }: { value: string; onChange: (v: string) => void; label?: string; error?: string; autoFocus?: boolean }) {
  return (
    <Field label={label} error={error}>
      <input
        type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={value} autoFocus={autoFocus} placeholder="••••"
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        className={cx(INPUT, 'text-center text-2xl font-bold tracking-[0.6em]', error && 'border-red-400')}
      />
    </Field>
  );
}

export function OtpInput({ value, onChange, label = 'Verification code', hint, error, autoFocus }: { value: string; onChange: (v: string) => void; label?: string; hint?: ReactNode; error?: string; autoFocus?: boolean }) {
  return (
    <Field label={label} hint={hint} error={error}>
      <input
        inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={value} autoFocus={autoFocus} placeholder="000000"
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        className={cx(INPUT, 'text-center text-2xl font-bold tracking-[0.5em] tabular-nums', error && 'border-red-400')}
      />
    </Field>
  );
}

export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm text-ink-600">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-ink-300 text-brand-700 focus:ring-brand-500" />
      <span>{children}</span>
    </label>
  );
}

// ---------------------------------------------------------------- feedback

const BADGE: Record<Tone, string> = {
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-600/15', amber: 'bg-amber-50 text-amber-700 ring-amber-600/20', red: 'bg-red-50 text-red-700 ring-red-600/15',
  slate: 'bg-ink-50 text-ink-500 ring-ink-300/30', blue: 'bg-blue-50 text-blue-700 ring-blue-600/15', teal: 'bg-brand-50 text-brand-700 ring-brand-600/15', purple: 'bg-purple-50 text-purple-700 ring-purple-600/15',
};
export const Badge = ({ tone = 'slate', children, className }: { tone?: Tone; children: ReactNode; className?: string }) => (
  <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset', BADGE[tone], className)}>{children}</span>
);
export const StatusBadge = ({ status }: { status: string }) => <Badge tone={toneFor(status)}>{humanize(status)}</Badge>;
export const SimTag = () => <span title="Simulated: no real money moved" className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-red-600 ring-1 ring-inset ring-red-600/15">Sim</span>;

export function Banner({ tone = 'info', title, children, action }: { tone?: 'info' | 'warn' | 'error' | 'success'; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const s = { info: 'border-blue-200 bg-blue-50 text-blue-900', warn: 'border-amber-200 bg-amber-50 text-amber-900', error: 'border-red-200 bg-red-50 text-red-900', success: 'border-emerald-200 bg-emerald-50 text-emerald-900' }[tone];
  const Icon = { info: Info, warn: TriangleAlert, error: CircleAlert, success: Check }[tone];
  return (
    <div className={cx('flex gap-3 rounded-xl border p-3.5 text-sm', s)} role={tone === 'error' ? 'alert' : undefined}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="flex-1">
        {title && <p className="font-bold">{title}</p>}
        {children && <div className={title ? 'mt-0.5 opacity-90' : ''}>{children}</div>}
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  );
}

export const Spinner = ({ className }: { className?: string }) => <Loader2 className={cx('h-5 w-5 animate-spin text-brand-600', className)} />;
export const Skeleton = ({ className }: { className?: string }) => <div className={cx('animate-pulse rounded-lg bg-ink-100', className)} />;
export function Loading({ label = 'Loading' }: { label?: string }) {
  return <div className="flex items-center justify-center gap-3 py-16 text-sm text-ink-400"><Spinner /> {label}...</div>;
}
export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      {icon && <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-ink-50 text-ink-300">{icon}</div>}
      <p className="font-bold text-ink-700">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-ink-400">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- toasts

type ToastItem = { id: number; tone: 'success' | 'error' | 'info'; text: string };
let toasts: ToastItem[] = [];
let toastId = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
function push(tone: ToastItem['tone'], text: string) {
  const id = ++toastId;
  toasts = [...toasts, { id, tone, text }];
  emit();
  setTimeout(() => { toasts = toasts.filter((t) => t.id !== id); emit(); }, tone === 'error' ? 7000 : 4000);
}
export const toast = { success: (t: string) => push('success', t), error: (t: string) => push('error', t), info: (t: string) => push('info', t) };

export function ToastHost() {
  const items = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => toasts);
  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[100] flex flex-col items-center gap-2 px-3">
      {items.map((t) => (
        <div key={t.id} className={cx('pointer-events-auto flex max-w-md animate-fade items-start gap-2.5 rounded-xl px-4 py-3 text-sm font-medium shadow-pop', t.tone === 'success' ? 'bg-emerald-600 text-white' : t.tone === 'error' ? 'bg-red-600 text-white' : 'bg-ink text-white')}>
          {t.tone === 'success' ? <Check className="mt-0.5 h-4 w-4 shrink-0" /> : t.tone === 'error' ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- modal

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-900/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby={id} className={cx('flex max-h-[92vh] w-full animate-fade flex-col rounded-t-3xl bg-white shadow-pop sm:rounded-3xl', wide ? 'sm:max-w-2xl' : 'sm:max-w-md')}>
        <div className="flex items-center justify-between border-b border-ink-100 px-5 py-4">
          <h2 id={id} className="text-lg font-extrabold text-ink">{title}</h2>
          <button onClick={onClose} className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-50" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-ink-100 px-5 py-3.5">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- tables & lists

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  align?: 'left' | 'right' | 'center';
  className?: string;
  hideOnMobile?: boolean;
}
export function DataTable<T>({ columns, rows, onRowClick, empty, rowKey, dense }: { columns: Column<T>[]; rows: T[]; onRowClick?: (row: T) => void; empty?: ReactNode; rowKey: (row: T) => string | number; dense?: boolean }) {
  if (!rows.length) return <>{empty ?? <Empty title="Nothing here yet" />}</>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="border-b border-ink-100 text-left text-xs font-semibold uppercase tracking-wide text-ink-400">
            {columns.map((c) => <th key={c.key} className={cx('px-4 py-3', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.hideOnMobile && 'hidden md:table-cell')}>{c.header}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-ink-100">
          {rows.map((r) => (
            <tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} className={cx('transition', onRowClick && 'cursor-pointer hover:bg-brand-50/50')}>
              {columns.map((c) => <td key={c.key} className={cx(dense ? 'px-4 py-2.5' : 'px-4 py-3.5', c.align === 'right' && 'text-right tabular-nums', c.align === 'center' && 'text-center', c.hideOnMobile && 'hidden md:table-cell', c.className)}>{c.render(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: Array<{ id: T; label: ReactNode; count?: number }>; value: T; onChange: (v: T) => void }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl bg-ink-50 p-1">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)} className={cx('flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold transition', value === t.id ? 'bg-white text-ink shadow-sm' : 'text-ink-400 hover:text-ink-700')}>
          {t.label}
          {t.count !== undefined && t.count > 0 && <span className="rounded-full bg-brand-700 px-1.5 text-[11px] font-bold text-white">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function KV({ rows }: { rows: Array<[ReactNode, ReactNode]> }) {
  return (
    <dl className="divide-y divide-ink-100 text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="flex items-start justify-between gap-4 py-2.5">
          <dt className="text-ink-400">{k}</dt>
          <dd className="min-w-0 max-w-[65%] break-words text-right font-semibold text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Amount({ minor, currency, sign, className }: { minor: number; currency: Currency; sign?: boolean; className?: string }) {
  return <span className={cx('tabular-nums', sign && (minor > 0 ? 'font-semibold text-emerald-600' : minor < 0 ? 'font-semibold text-ink' : ''), className)}>{fmtMoney(minor, currency, { sign })}</span>;
}

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const hue = [...name].reduce((s, c) => s + c.charCodeAt(0), 0) % 360;
  return (
    <span style={{ width: size, height: size, background: `hsl(${hue} 45% 92%)`, color: `hsl(${hue} 50% 30%)`, fontSize: size * 0.38 }} className="inline-flex shrink-0 items-center justify-center rounded-full font-bold">
      {name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('')}
    </span>
  );
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="mb-6 flex items-center gap-2">
      {steps.map((s, i) => (
        <li key={s} className="flex flex-1 items-center gap-2">
          <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold transition', i < current ? 'bg-brand-700 text-white' : i === current ? 'bg-brand-100 text-brand-800 ring-2 ring-brand-600' : 'bg-ink-100 text-ink-400')}>
            {i < current ? <Check className="h-4 w-4" /> : i + 1}
          </span>
          <span className={cx('hidden text-xs font-semibold sm:block', i === current ? 'text-ink' : 'text-ink-400')}>{s}</span>
          {i < steps.length - 1 && <span className={cx('h-0.5 flex-1 rounded', i < current ? 'bg-brand-600' : 'bg-ink-100')} />}
        </li>
      ))}
    </ol>
  );
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
