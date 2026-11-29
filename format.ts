export type Currency = 'USD' | 'ZWG';

const LABEL: Record<Currency, string> = { USD: 'US$', ZWG: 'ZiG' };

export function fmtMoney(minor: number | null | undefined, currency: Currency = 'USD', opts: { sign?: boolean; hideCurrency?: boolean } = {}): string {
  if (minor === null || minor === undefined || Number.isNaN(minor)) return '-';
  const abs = Math.abs(minor);
  const whole = Math.trunc(abs / 100).toLocaleString('en-US');
  const cents = String(abs % 100).padStart(2, '0');
  const sign = minor < 0 ? '-' : opts.sign && minor > 0 ? '+' : '';
  const label = opts.hideCurrency ? '' : currency === 'ZWG' ? 'ZiG ' : LABEL[currency];
  return `${sign}${label}${whole}.${cents}`;
}

/** "1,234.50" or "1234.5" to minor units; null when it is not a valid amount with at most two decimals. */
export function toMinor(input: string): number | null {
  const s = input.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  const [w, c = ''] = s.split('.');
  const n = Number(w) * 100 + Number(c.padEnd(2, '0'));
  return Number.isSafeInteger(n) ? n : null;
}

export const fromMinor = (minor: number) => (minor / 100).toFixed(2);
export const pct = (bps: number | null | undefined, digits = 2) => (bps === null || bps === undefined ? '-' : `${(bps / 100).toFixed(digits)}%`);

const TZ = 'Africa/Harare';
export function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return '-';
  const date = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00Z`) : new Date(d);
  return date.toLocaleDateString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' });
}
export function fmtDateTime(d: string | Date | null | undefined): string {
  if (!d) return '-';
  return new Date(d).toLocaleString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}
export function timeAgo(d: string | Date): string {
  const s = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(d);
}

export type Tone = 'green' | 'amber' | 'red' | 'slate' | 'blue' | 'teal' | 'purple';
const TONES: Record<string, Tone> = {
  ACTIVE: 'green', POSTED: 'green', PAID: 'green', APPROVED: 'green', VERIFIED: 'green', CLEARED: 'green', COMPLETED: 'green', RECONCILED: 'green', MATCHED: 'green', CLOSED: 'slate', CURRENT: 'green', ACCEPTED: 'teal', DISBURSED: 'green',
  PENDING: 'amber', PENDING_APPROVAL: 'amber', PENDING_VERIFICATION: 'amber', SUBMITTED: 'amber', UNDER_REVIEW: 'blue', REQUESTED: 'amber', DRAFT: 'amber', OPEN: 'amber', AGREEMENT_ISSUED: 'blue', ISSUED: 'blue', UNMATCHED: 'amber', DUE: 'blue', SCHEDULED: 'slate',
  SUSPENDED: 'red', RESTRICTED: 'amber', REJECTED: 'red', CANCELLED: 'slate', FAILED: 'red', OVERDUE: 'red', FROZEN: 'blue', LOST: 'red', EXCEPTION: 'red', ESCALATED: 'red', WRITTEN_OFF: 'red', LOSS: 'red', DOUBTFUL: 'red', SUBSTANDARD: 'red', WATCH: 'amber', PARTIAL: 'amber',
  HIGH: 'red', MEDIUM: 'amber', LOW: 'slate', EXPIRED: 'slate', DECLINED: 'red', APPROVED_: 'green',
};
export const toneFor = (status: string): Tone => TONES[status] ?? 'slate';
export const humanize = (s: string) => s.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export const maskAccount = (n: string) => `${n.slice(0, 2)}${'•'.repeat(Math.max(0, n.length - 6))}${n.slice(-4)}`;
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');

const DOC_LABEL: Record<string, string> = {
  KYC_ID: 'National ID', KYC_PASSPORT: 'Passport', KYC_PHOTO: 'Photo with ID', PROOF_OF_RESIDENCE: 'Proof of residence', PAYSLIP: 'Payslip or employer letter', DEPOSIT_PROOF: 'Proof of payment',
  LOAN_SUPPORT: 'Loan supporting document', BUSINESS_REG: 'Business registration', AGREEMENT: 'Loan agreement', STATEMENT: 'Statement', RECEIPT: 'Receipt',
  ACCOUNT_OPENING: 'Account opening form', CARD_APPLICATION: 'Card application form', TERMS: 'Terms and conditions',
};
export const docLabel = (kind: string) => DOC_LABEL[kind] ?? humanize(kind);

/** Interest accrues in micro-cents (a millionth of a cent). Shown with four decimals so a customer can check small daily amounts. */
export const fmtMicro = (micro: number, currency: Currency = 'USD') => `${currency === 'ZWG' ? 'ZiG ' : 'US$'}${(micro / 100_000_000).toFixed(4)}`;

/** First and last day of the month `back` months before the given ISO date, computed without timezone surprises. */
export function monthRange(today: string, back: number): [string, string] {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 - back, 1));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  return [iso(d), iso(last)];
}


export const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
