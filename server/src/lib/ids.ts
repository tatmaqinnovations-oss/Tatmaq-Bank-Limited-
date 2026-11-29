import { Db, one } from '../db/pool';
import { todayCAT } from './dates';

export async function nextRef(db: Db, prefix: string): Promise<string> {
  const row = await one<{ n: number }>(db, "SELECT nextval('ref_seq') AS n");
  return `${prefix}-${todayCAT().replace(/-/g, '')}-${String(row!.n).padStart(6, '0')}`;
}

function luhnCheckDigit(body: string): string {
  let sum = 0;
  // Walk from the right of the body; the check digit will sit to the right of it, so double every second digit starting at the rightmost.
  for (let i = 0; i < body.length; i++) {
    let d = Number(body[body.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return String((10 - (sum % 10)) % 10);
}

export const isValidAccountNumber = (value: string): boolean =>
  /^\d{10}$/.test(value) && luhnCheckDigit(value.slice(0, 9)) === value[9];

/** 10 digits: product prefix 30 + 7 digit sequence + Luhn check digit. Never reused or changed. */
export async function nextAccountNumber(db: Db): Promise<string> {
  const row = await one<{ n: number }>(db, "SELECT nextval('account_no_seq') AS n");
  const body = `30${String(row!.n).padStart(7, '0')}`;
  return body + luhnCheckDigit(body);
}

export async function nextCustomerNumber(db: Db): Promise<string> {
  const row = await one<{ n: number }>(db, "SELECT nextval('customer_no_seq') AS n");
  return `TM${String(row!.n).padStart(6, '0')}`;
}

export async function nextStaffNumber(db: Db): Promise<string> {
  const row = await one<{ n: number }>(db, "SELECT nextval('staff_no_seq') AS n");
  return `ST${String(row!.n).padStart(4, '0')}`;
}

export async function nextLoanReference(db: Db): Promise<string> {
  const row = await one<{ n: number }>(db, "SELECT nextval('loan_no_seq') AS n");
  return `LN-${todayCAT().slice(0, 4)}-${String(row!.n).padStart(6, '0')}`;
}

export const normalisePhone = (raw: string): string => {
  const digits = raw.replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) return digits;
  if (digits.startsWith('0')) return `+263${digits.slice(1)}`;
  if (digits.startsWith('263')) return `+${digits}`;
  return `+${digits}`;
};
