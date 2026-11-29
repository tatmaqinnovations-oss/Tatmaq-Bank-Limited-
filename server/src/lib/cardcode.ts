import crypto from 'node:crypto';

/**
 * Tatmaq QR cards carry a public code, not a card number. It is printed on the card and held in the QR, it identifies the card and nothing
 * else, and it is useless without the customer's PIN. Letters that can be misread (I, L, O, U) are left out of the alphabet, so a code read
 * off a printed card cannot be mistaken for another one.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 12;
const VALID = /^[0-9A-HJKMNP-TV-Z]{12}$/;

/** 60 random bits. Each byte contributes five of them: 256 divides evenly by 32, so every symbol is equally likely. */
export function newCardCode(): string {
  let out = '';
  for (const b of crypto.randomBytes(CODE_LENGTH)) out += ALPHABET[b & 31];
  return out;
}

/** XXXX-XXXX-XXXX, the way the code is shown to people. */
export const formatCardCode = (code: string) => code.replace(/(.{4})(?=.)/g, '$1-');

/** The address held in the card's QR. Anyone's phone can open it; it says only that this is a Tatmaq card and where to return it. */
export const cardAddress = (origin: string, code: string) => `${origin.replace(/\/+$/, '')}/c/${code}`;

/**
 * Reads what a person types or a scanner returns: the bare code, a dashed or spaced or lower-case code, or the whole address from the QR.
 * Returns null when it cannot be a card code. O is read as zero and I or L as one, as they are on the printed card.
 */
export function parseCardCode(input: unknown): string | null {
  let s = String(input ?? '').trim();
  const fromAddress = /\/c\/([^/?#\s]+)/i.exec(s);
  if (fromAddress) s = fromAddress[1]!;
  s = s.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return VALID.test(s) ? s : null;
}
