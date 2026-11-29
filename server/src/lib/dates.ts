// Value dates are plain 'YYYY-MM-DD' strings in Zimbabwe time (CAT, UTC+2). Timestamps stay in UTC in the database.
const TZ = 'Africa/Harare';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export const todayCAT = (now: Date = new Date()): string => fmt.format(now);

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
}

const pad = (n: number) => String(n).padStart(2, '0');
const toStr = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const toUtc = (date: string) => {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d));
};

export function addDays(date: string, days: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return toStr(d);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to).getTime() - toUtc(from).getTime()) / 86_400_000);
}

export const lastDayOfMonth = (year: number, month1: number) => new Date(Date.UTC(year, month1, 0)).getUTCDate();

/** Same calendar day `months` later, clamped to the end of shorter months. */
export function addMonths(date: string, months: number, dayOverride?: number): string {
  const [y, m, d] = parts(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const day = Math.min(dayOverride ?? d, lastDayOfMonth(ny, nm));
  return `${ny}-${pad(nm)}-${pad(day)}`;
}

export const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
export const monthEnd = (date: string) => {
  const [y, m] = parts(date);
  return `${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}`;
};
export const isMonthEnd = (date: string) => monthEnd(date) === date;

/** Noon CAT on the given value date, expressed as a Date (used when a simulated business date is in the past). */
export const noonOf = (date: string): Date => new Date(`${date}T10:00:00Z`);
