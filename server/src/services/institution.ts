import { Db } from '../db/pool';
import { LEGAL_NAME } from '../content/legal';
import { getMode, getSetting } from './settings';

const hasText = (v: string | null | undefined) => !!v && v.trim().length > 0;

/** How each recorded licence type is described to the public. Only shown once the licence reference itself has been recorded. */
const PUBLIC_DESCRIPTION: Record<string, string> = {
  DTMFI: 'a deposit-taking microfinance institution registered with the Reserve Bank of Zimbabwe',
  CREDIT_ONLY_MFI: 'a credit-only microfinance institution registered with the Reserve Bank of Zimbabwe',
  COMMERCIAL_BANK: 'a bank registered with the Reserve Bank of Zimbabwe',
  PARTNER_ONLY: 'a technology platform working with a licensed partner',
  PAYMENT_PARTNER: 'a payment service working with authorised partners',
};

/**
 * What the public pages may say about who Tatmaq is. Nothing is claimed that has not been recorded: until a licence reference is on file the
 * pages say Tatmaq has not yet been registered or licensed, and the licence, the deposit protection and the safeguarding statements appear only when
 * the facts behind them are in the go-live record.
 */
export async function institutionInfo(db: Db) {
  // One after another, not together: this is also called inside a transaction, where a connection runs one query at a time.
  const g = await getSetting(db, 'regulatory.gate');
  const contact = await getSetting(db, 'branding.contact');
  const depositFunded = await getSetting(db, 'fund.allow_deposit_funded_lending');
  const mode = await getMode(db);
  const recorded = !!g.licenceType && hasText(g.licenceReference) && !!PUBLIC_DESCRIPTION[g.licenceType];
  return {
    legalName: LEGAL_NAME,
    licence: recorded && mode !== 'SETUP' ? { type: g.licenceType as string, description: PUBLIC_DESCRIPTION[g.licenceType!]!, reference: g.licenceReference as string } : null,
    depositProtection: recorded && mode !== 'SETUP' && hasText(g.dpcMembershipReference),
    depositsKeptApart: !depositFunded,
    contact,
    dataProtectionOfficer: hasText(g.dataProtectionOfficer) ? (g.dataProtectionOfficer as string) : null,
    dataControllerLicence: hasText(g.dataControllerLicence) ? (g.dataControllerLicence as string) : null,
  };
}
