export const CURRENCIES = ['USD', 'ZWG'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const CURRENCY_LABEL: Record<Currency, string> = { USD: 'US$', ZWG: 'ZiG' };

/** a * b / c with round-half-up, done in BigInt so intermediate products never lose precision. */
export function mulDivRound(a: number, b: number, c: number): number {
  if (c === 0) throw new Error('division by zero');
  const num = BigInt(Math.trunc(a)) * BigInt(Math.trunc(b));
  const den = BigInt(c);
  const half = den / 2n;
  const result = num >= 0n ? (num + half) / den : -((-num + half) / den);
  return Number(result);
}

/** a * b / c rounded down (used where the institution must never over-credit). */
export function mulDivFloor(a: number, b: number, c: number): number {
  if (c === 0) throw new Error('division by zero');
  return Number((BigInt(Math.trunc(a)) * BigInt(Math.trunc(b))) / BigInt(c));
}

export const applyBps = (amount: number, bps: number) => mulDivRound(amount, bps, 10_000);

export function assertMinor(amount: number, label = 'amount'): number {
  if (!Number.isSafeInteger(amount)) throw new Error(`${label} must be an integer number of minor units`);
  return amount;
}

export function formatMinor(amount: number, currency: Currency): string {
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const whole = Math.trunc(abs / 100).toLocaleString('en-US');
  const cents = String(abs % 100).padStart(2, '0');
  const label = CURRENCY_LABEL[currency];
  return `${sign}${label}${currency === 'ZWG' ? ' ' : ''}${whole}.${cents}`;
}

export const isCurrency = (v: unknown): v is Currency => typeof v === 'string' && (CURRENCIES as readonly string[]).includes(v);
