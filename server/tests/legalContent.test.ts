import { describe, expect, it } from 'vitest';
import { buildLegal, LEGAL_NAME, LegalInstitution, TERMS_VERSION } from '../src/content/legal';
import { RBZ_RULES } from '../src/services/fees';
import { UPDATE_EVERY_DAYS, WORKING_DAYS_TO_RESOLVE } from '../src/services/complaints';

/**
 * The customer terms and privacy notice make promises. These tests hold them to the rules they were written against, and to what the
 * software actually does, so a later edit cannot quietly break either.
 */
const all = (d: { intro: string; sections: Array<{ heading: string; paragraphs: string[] }> }) => [d.intro, ...d.sections.flatMap((s) => [s.heading, ...s.paragraphs])].join('\n');
const flat = (s: string) => s.replace(/\s+/g, ' ');

const institution = (over: Partial<LegalInstitution> = {}): LegalInstitution => ({
  licence: null, depositProtection: false, depositsKeptApart: true, dataProtectionOfficer: null, dataControllerLicence: null,
  contact: { email: null, phone: null, address: null, hours: null, whatsapp: null }, ...over,
});

describe('the customer terms', () => {
  const setup = buildLegal({ mode: 'SETUP', approved: false, institution: institution() });
  const terms = all(setup.terms);

  it('are a draft until counsel approves them, and say so', () => {
    expect(setup.terms.version).toBe(TERMS_VERSION);
    expect(setup.terms.version).toMatch(/draft/);
    expect(setup.terms.status).toMatch(/DRAFT/);
    expect(buildLegal({ mode: 'SETUP', approved: true }).terms.status).toMatch(/APPROVED/);
  });

  it('say what Tatmaq is, accurately: not yet registered, so not a microfinance institution and not a bank, until a licence is recorded', () => {
    expect(terms).toContain('has not yet been registered or licensed by the Reserve Bank of Zimbabwe');
    expect(terms).toContain('intends to apply to operate as a deposit-taking microfinance institution');
    expect(terms).toContain('Tatmaq is not a microfinance institution and it is not a commercial bank');
    expect(terms).not.toContain('Tatmaq is a microfinance institution'); // that is said only once a licence is on record
    expect(terms).not.toMatch(/Tatmaq is a licensed|is licensed by the Reserve Bank|registration reference/); // never claims a licence it has not recorded
    expect(terms).toContain('Please do not send money to Tatmaq');
    const demo = all(buildLegal({ mode: 'SIMULATION', approved: false }).terms);
    expect(demo).toContain('does not yet hold a licence');
    expect(demo).not.toMatch(/working through its licence application|completing its registration/);
  });

  it('state a licence, and deposit protection, only once they are recorded', () => {
    const live = buildLegal({ mode: 'PRODUCTION', approved: false, institution: institution({ licence: { description: 'a deposit-taking microfinance institution registered with the Reserve Bank of Zimbabwe', reference: 'RBZ/DTMFI/2027/003' } }) });
    expect(all(live.terms)).toContain('registration reference RBZ/DTMFI/2027/003');
    expect(all(live.terms)).toContain('Tatmaq is a microfinance institution. It is not a commercial bank'); // now that it is recorded
    expect(all(live.terms)).not.toContain('Deposit Protection Corporation, up to the limit'); // no cover is claimed until membership is recorded
    expect(all(live.terms)).toContain("Ask us how your deposits are protected");
    const covered = buildLegal({ mode: 'PRODUCTION', approved: false, institution: institution({ depositProtection: true, licence: { description: 'a deposit-taking microfinance institution registered with the Reserve Bank of Zimbabwe', reference: 'RBZ/DTMFI/2027/003' } }) });
    expect(all(covered.terms)).toContain('covered by the Deposit Protection Corporation, up to the limit that the Corporation sets from time to time');
    expect(all(covered.terms)).not.toMatch(/US\$\s?\d[\d,]* per depositor/); // a cover figure goes out of date, so none is printed
  });

  it('keep the promises the Microfinance Act requires of every loan', () => {
    const loans = flat(setup.terms.sections.find((s) => s.heading.startsWith('8.'))!.paragraphs.join(' '));
    expect(loans).toContain('fixed in your agreement');
    expect(loans).toContain('We cannot change them without your agreement');
    expect(loans).toContain('repay all or part of a loan early');
    expect(loans).toContain('ChiShona or isiNdebele');
    expect(loans).toContain('you receive a copy');
    expect(loans).toMatch(/living costs/);
    expect(loans).toMatch(/will not visit your home or workplace to collect without your consent/);
    expect(loans).toMatch(/post-dated cheques/);
    expect(loans).toMatch(/court order/);
    expect(loans).toMatch(/limit the Reserve Bank sets for microfinance loans/);
    expect(terms).toMatch(/cannot change a loan's interest rate, fees or repayment period without your agreement/);
  });

  it('promise the complaint handling the Reserve Bank requires, with the same numbers the software enforces', () => {
    const c = flat(setup.terms.sections.find((s) => s.heading.startsWith('17.'))!.paragraphs.join(' '));
    expect(c).toContain('within 48 hours');
    expect(c).toContain(`${WORKING_DAYS_TO_RESOLVE} working days`);
    expect(c).toContain(`every ${UPDATE_EVERY_DAYS} days`);
    expect(c).toContain('name of the officer');
    expect(c).toContain('Reserve Bank of Zimbabwe');
    expect(c).toContain('Bank Supervision Division');
  });

  it('state the card payment charge as the Reserve Bank\'s ceiling, and as what the software enforces', () => {
    const m = flat(setup.terms.sections.find((s) => s.heading.startsWith('10.'))!.paragraphs.join(' '));
    expect(m).toContain(`at most ${RBZ_RULES.retailPaymentFeeMaxBps / 100}% of the payment`);
    expect(m).toContain(`never more than US$${RBZ_RULES.retailPaymentFeeMaxUsd / 100}`);
    expect(m).toContain('no minimum charge');
    expect(m).toContain(`nothing on a payment of US$${RBZ_RULES.freeTransactionUpToUsd / 100} or less`);
    expect(m).toContain('before the customer enters their PIN');
    const cards = flat(setup.terms.sections.find((s) => s.heading.startsWith('9.'))!.paragraphs.join(' '));
    expect(cards).toContain('not a Visa or Mastercard card');
    expect(cards).toContain('we never give you a card automatically');
    const withdrawals = flat(setup.terms.sections.find((s) => s.heading.startsWith('5.'))!.paragraphs.join(' '));
    expect(withdrawals).toContain(`nothing on US$${RBZ_RULES.freeTransactionUpToUsd / 100} or less`);
    expect(withdrawals).toContain('a smallest amount you can withdraw');
    expect(withdrawals).toContain('when you take out everything in an account, which you can always do');
  });

  it('have no unfair, one-sided or empty wording, no placeholder text, and nothing left unfinished', () => {
    expect(terms).not.toMatch(/\[[^\]]*\]|TODO|XXX|lorem|TBC|to be confirmed/i);
    expect(terms).not.toMatch(/no refund|no returns|non-refundable/i); // the Consumer Protection Act names these as unfair
    expect(terms).toMatch(/Nothing in these terms takes away a right you have under Zimbabwean law/);
    for (const s of setup.terms.sections) expect(s.paragraphs.length, s.heading).toBeGreaterThan(0);
    const numbers = setup.terms.sections.map((s) => Number(s.heading.split('.')[0]));
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, i) => i + 1)); // sections run 1, 2, 3 ... with none missing
  });

  it('describe deposit safekeeping as it actually is on this installation', () => {
    const apart = all(buildLegal({ mode: 'SETUP', approved: false, institution: institution({ depositsKeptApart: true }) }).terms);
    expect(apart).toContain('held in a separate account at a licensed bank');
    expect(apart).toContain('Tatmaq lends only from its own funds');
    const lent = all(buildLegal({ mode: 'SETUP', approved: false, institution: institution({ depositsKeptApart: false }) }).terms);
    expect(lent).toContain('may use customer deposits to make loans');
    expect(lent).not.toContain('lends only from its own funds');
  });
});

describe('the privacy notice', () => {
  const privacy = buildLegal({ mode: 'SETUP', approved: false, institution: institution() }).privacy;
  const text = all(privacy);

  it('names who is responsible, and a data protection officer, and POTRAZ', () => {
    expect(text).toContain(LEGAL_NAME);
    expect(text).toContain('data controller');
    expect(text).toContain('Data Protection Officer');
    expect(text).toContain('POTRAZ');
    const named = all(buildLegal({ mode: 'SETUP', approved: false, institution: institution({ dataProtectionOfficer: 'Rudo Chikwanha', dataControllerLicence: 'POTRAZ/DC/2026/0118', contact: { email: 'privacy@tatmaq.example', phone: '+263 77 000 0000', address: '1 Samora Machel Ave, Harare', hours: null, whatsapp: null } }) }).privacy);
    expect(named).toContain('Our Data Protection Officer is Rudo Chikwanha');
    expect(named).toContain('licence POTRAZ/DC/2026/0118');
    expect(named).toContain('privacy@tatmaq.example');
    expect(named).toContain('1 Samora Machel Ave, Harare');
    expect(text).not.toContain('POTRAZ/DC'); // no licence number is shown before one exists
  });

  it('say plainly that customer data is kept outside Zimbabwe, and who with', () => {
    const where = flat(privacy.sections.find((s) => s.heading.startsWith('5.'))!.paragraphs.join(' '));
    expect(where).toContain('stored and processed outside Zimbabwe');
    expect(where).toContain('European Union (Ireland)');
    expect(where).toContain('Google');
    expect(where).toContain('telling POTRAZ before we do so');
  });

  it('keep the breach promises of the Cyber and Data Protection Act, and list the customer\'s rights', () => {
    expect(text).toContain('within 24 hours');
    expect(text).toContain('within 72 hours');
    expect(text).toMatch(/see the information we hold/);
    expect(text).toMatch(/corrected/);
    expect(text).toMatch(/direct marketing/);
    expect(text).toMatch(/answer within 30 days/);
    expect(text).toMatch(/We do not sell your information/);
    expect(text).toMatch(/aged 18 and over/);
  });

  it('is finished: no placeholders, every section written', () => {
    expect(text).not.toMatch(/\[[^\]]*\]|TODO|XXX|lorem/i);
    for (const s of privacy.sections) expect(s.paragraphs.length, s.heading).toBeGreaterThan(0);
  });
});
