/**
 * The built-in draft of the customer terms and privacy notice. One source feeds the public web pages, the PDFs and the acceptance record, so
 * what a customer read, what they accepted and what is stored always match.
 *
 * STATUS: DRAFT. This is plain-language drafting, written against the laws that govern a deposit-taking microfinance institution in Zimbabwe
 * (the Microfinance Act [Chapter 24:30] and its code of conduct, the Banking Act, the Consumer Protection Act [Chapter 14:44], the Cyber and
 * Data Protection Act [Chapter 12:07] with its 2024 licensing regulations, the Money Laundering and Proceeds of Crime Act, and the Reserve
 * Bank's Consumer Protection Framework and retail payment guidelines). It is meant to be reviewed, corrected and approved by qualified
 * Zimbabwean counsel before the platform handles real customers, and it cannot be approved as it stands (its version name says "draft").
 * Counsel's final wording is published from the web app (Go live, Customer terms and privacy notice) and replaces this text word for word;
 * acceptances record the version name.
 *
 * Nothing here states a fact the system does not make true: licences, deposit protection, contact details and the data protection officer
 * appear only when they have been recorded, and every promise below is one the software keeps.
 */

/** The company's name, in one place: change it here (and in the registered name) if the Registrar asks for a different one. */
export const LEGAL_NAME = 'Tatmaq Bank Limited';
export const TERMS_VERSION = '2026.2-draft';
export const LEGAL_STATUS = 'DRAFT: pending approval by legal counsel';
export const LEGAL_APPROVED_STATUS = 'APPROVED by legal counsel';

export interface LegalSection { heading: string; paragraphs: string[] }
export interface LegalDocument { slug: 'terms' | 'privacy'; title: string; version: string; status: string; intro: string; sections: LegalSection[] }

/** What the documents may say about who Tatmaq is. Each field is filled only once the fact behind it has been recorded. */
export interface LegalInstitution {
  licence: { description: string; reference: string } | null;
  depositProtection: boolean;
  depositsKeptApart: boolean;
  contact: { email: string | null; phone: string | null; address: string | null; hours: string | null; whatsapp: string | null };
  dataProtectionOfficer: string | null;
  dataControllerLicence: string | null;
}

/** What the built-in first section says depends on whether this is a demo. A live installation uses counsel's published wording instead. */
export interface LegalContext {
  mode: 'SIMULATION' | 'SETUP' | 'PRODUCTION' | 'UNINITIALISED';
  /** Counsel has approved exactly this wording. */
  approved: boolean;
  institution?: LegalInstitution;
}

// Said once a licence is on record.
const NOT_A_BANK = 'Tatmaq is a microfinance institution. It is not a commercial bank, and it offers only the services a microfinance institution may offer.';
// Said until then: an institution that is not registered does not describe itself as one, or offer what only a registered one may.
const NOT_YET_REGISTERED = 'Until it is registered, Tatmaq is not a microfinance institution and it is not a commercial bank, and it does not provide the services of either.';

function firstSection(ctx: LegalContext): LegalSection {
  if (ctx.mode === 'SIMULATION') {
    return {
      heading: '1. Who we are, and where we are today',
      paragraphs: [
        `${LEGAL_NAME} ("Tatmaq", "we", "us") does not yet hold a licence. Until the licence and the approvals that go with it are in place, this service runs as a simulation: balances, deposits, loans, interest and cards are simulated, no real money moves, and no real deposits are taken.`,
        'Every screen, statement, receipt and report produced during the simulation says so. When Tatmaq starts real operations you will be told in writing, and you will be asked to accept the final version of these terms before any real money is involved.',
      ],
    };
  }
  const inst = ctx.institution;
  if (ctx.mode === 'PRODUCTION' && inst?.licence) {
    return {
      heading: '1. Who we are, and where we are today',
      paragraphs: [
        `${LEGAL_NAME} ("Tatmaq", "we", "us") is ${inst.licence.description}, registration reference ${inst.licence.reference}. ${NOT_A_BANK}`,
        inst.depositProtection
          ? 'Deposits with a deposit-taking microfinance institution are covered by the Deposit Protection Corporation, up to the limit that the Corporation sets from time to time. You do not pay for this cover and you do not need to apply for it.'
          : "Ask us how your deposits are protected, and look at the Deposit Protection Corporation's website for its current cover limit.",
      ],
    };
  }
  return {
    heading: '1. Who we are, and where we are today',
    paragraphs: [
      `${LEGAL_NAME} ("Tatmaq", "we", "us") has not yet been registered or licensed by the Reserve Bank of Zimbabwe. It intends to apply to operate as a deposit-taking microfinance institution under the Microfinance Act. ${NOT_YET_REGISTERED}`,
      'Until our registration and the arrangements that go with it are in place you can apply for an account, have your identity verified, set up your profile and ask for a card, but deposits, withdrawals, transfers, loans and card payments are switched off and no money is held for you. Please do not send money to Tatmaq.',
      'We will tell you in writing when real banking starts, and you will be asked to accept the final version of these terms before any money is involved.',
    ],
  };
}

const TERMS_INTRO = `These terms are the agreement between you and ${LEGAL_NAME} for the accounts and services you use. We have written them in plain language, because you should be able to understand what you are agreeing to. Loans, fixed deposits and cards also have their own documents, which tell you the exact cost and conditions before you agree. If anything here is unclear, ask us, in English, ChiShona or isiNdebele, and we will explain it free of charge, at our office or by phone, before you accept and at any time afterwards.`;

const TERMS_SECTIONS: LegalSection[] = [
  {
    heading: '2. Opening and keeping an account',
    paragraphs: [
      'You must be at least 18 years old and give us true and complete information. We check your identity with your national identity card, passport or driving licence and proof of where you live, and we may ask for more documents later. A person from our team approves every new account. If we cannot open an account for you we will tell you why, unless the law stops us.',
      'When your account is approved you receive a customer number and an account number for each currency, and they never change for the life of the account. Your account can be pending approval, active, suspended, restricted or closed. A restricted account can receive money but not send it. Your verification level (Tier 1, 2 or 3) decides your limits, and you can move up a level by sending us more proof.',
      "A business account needs the business's registration documents and the identity of the people who run it. We do not offer joint accounts or accounts for children.",
      'Keep your contact details up to date. We use them to send security codes and notices, and a notice sent to the details you gave us counts as received.',
    ],
  },
  {
    heading: '3. Keeping your account safe',
    paragraphs: [
      'You sign in with a password and confirm every payment with a separate transaction PIN. For larger payments and for sign-ins from a new device we also send a one-time code to your phone or email address. Never share your password, PIN or codes with anyone, including people who say they work for Tatmaq. We will never ask for them.',
      'Tell us at once if you lose your phone, suspect someone knows your PIN, or see activity you do not recognise. After repeated wrong attempts we lock sign-in or payments for a short time to protect you.',
      'You are not responsible for payments made from your account after you tell us it is at risk, for payments we should have stopped, or for payments caused by our mistake or by a failure in our systems. You are responsible for payments made with your own PIN, including when you allowed someone else to use it.',
    ],
  },
  {
    heading: '4. Deposits',
    paragraphs: [
      'You can pay money in through the channels we show you: bank transfer to the account and reference we give you, or cash at our office, and mobile money where we offer it. We credit your account only after the payment has been verified. Submitting a deposit request does not by itself increase your balance.',
      'Deposits carry no charge. If a payment is credited by mistake we may reverse it, and we will tell you why. We may refuse or hold a deposit while we check where the money came from, as the law requires (section 14).',
    ],
  },
  {
    heading: '5. Withdrawals and limits',
    paragraphs: [
      'You can withdraw available money to a mobile wallet, a bank account or in cash at our office. Each withdrawal needs your PIN, and a one-time code above the amount shown on screen. We cannot pay out more than your available balance, which excludes money we are holding for a withdrawal in progress, unless we have agreed an overdraft facility with you in writing.',
      'Daily and monthly limits depend on your verification level and are shown in the app. Large withdrawals are approved by a second member of staff, and the money is set aside for you while that happens. Cash is handed over only against your acknowledgement. A withdrawal costs at most what the Reserve Bank allows, and nothing on US$5 or less; the exact charge is shown before you confirm. There is a smallest amount you can withdraw, shown on the Rates and charges page and in the app, because below it the charge the law allows would not cover the cost of paying the money out. It does not apply when you take out everything in an account, which you can always do.',
    ],
  },
  {
    heading: '6. Transfers to other Tatmaq customers',
    paragraphs: [
      "We show you the recipient's name before you confirm. Check it carefully. A completed transfer cannot be undone by you. If you sent money by mistake or were deceived, contact us straight away and we will help you recover it where we can, but we cannot promise to.",
      'A transfer to another customer carries the charge shown on Rates and charges, and nothing on US$5 or less. Moving money between your own accounts is free. Where the law makes us collect a tax on a transfer or card payment (for example the Intermediated Money Transfer Tax), we show the tax before you confirm, collect it from the person sending the money, and pay it to the Zimbabwe Revenue Authority. It is a tax, not our charge.',
    ],
  },
  {
    heading: '7. Savings, fixed deposits and interest',
    paragraphs: [
      'The interest rate, how interest is worked out, when it is paid and any minimum balance are published for each savings product and shown before you open it. Interest is never lower than the minimum the Reserve Bank sets for that kind of deposit. It builds up as "accrued", is checked and approved by our team, and is then "paid" into your account. Your savings page shows all three separately and explains the calculation.',
      "We may change a published rate for the future. We will give you at least 30 days' notice, and a change never reduces interest you have already earned. A fixed-term deposit is locked until its maturity date. If you close it early you give up part of the interest it earned, as the product shows before you open it.",
      'If the law requires us to deduct tax from interest before we pay it to you, we deduct it, pay it to the Zimbabwe Revenue Authority and show the amount on your statement.',
    ],
  },
  {
    heading: '8. Loans',
    paragraphs: [
      'A loan is governed by its own written agreement. Before you apply we show the monthly payment, the interest, every fee, the total you will repay, and the full cost as a rate per month and per year. The interest and the fees together will never be more than the limit the Reserve Bank sets for microfinance loans. You may read the agreement, or have it read and explained to you in English, ChiShona or isiNdebele, before you sign, and you receive a copy when you have signed. We do not lend until you have done so.',
      'The interest rate, the fees and the repayment period are fixed in your agreement. We cannot change them without your agreement, and any clause that says otherwise has no effect. You may repay all or part of a loan early at any time, and you pay interest only up to the day you settle.',
      "Before we lend we check, with you, that you can repay and still meet your own and your family's living costs, and that you understand the agreement. If you repay through deductions from your pay, you give us your written permission, we tell your employer only what is to be deducted, and deductions never take more than the legal share of your pay.",
      'If a payment is missed we remind you before and after the due date and tell you what happens next, in writing. We will not visit your home or workplace to collect without your consent, hold your bank card or ask for post-dated cheques, and we will not take your belongings without a court order. Interest and charges stop growing once they equal the capital you still owe. If you cannot pay, talk to us early: we would rather agree a new plan with you.',
      'We report loans to the credit registry and licensed credit bureaus as the law requires, so repaying on time helps you borrow again.',
    ],
  },
  {
    heading: '9. Cards: your Tatmaq QR card',
    paragraphs: [
      "A Tatmaq card is Tatmaq's own QR card. It is not a Visa or Mastercard card, and it has no card number, chip or magnetic stripe. It works only at Tatmaq merchants and Tatmaq branches. You ask for a card yourself, and you confirm that you have read this section when you do: we never give you a card automatically.",
      'Your card has a code printed on it and held in its QR. The code identifies the card. Your PIN authorises each payment, so keep it secret: Tatmaq will never ask you for it, and you should never tell it to anyone. Anyone who has your card and your PIN can spend your money, so treat them like cash.',
      'Each card payment is limited to an amount Tatmaq sets for your verification level, and each card has a daily limit that you can change in the app within the limits on your account. A payment is taken from the account linked to the card at once, and we send you a message for every payment. The merchant sees your first name, the first letter of your surname and the amount, and nothing more.',
      'You can freeze or unfreeze a card, set its daily limit and report it lost or stolen in the app. Report a lost or stolen card at once; you are not responsible for payments made after you report it. A card reported lost is blocked for good and can be replaced for the fee shown in Rates and charges, which is never more than the card costs us to make.',
      'If a payment is wrong, tell us straight away and we will look into it under the complaints process (section 17). A card payment is a payment from your account to the merchant, and refunds are made by the merchant paying you back.',
    ],
  },
  {
    heading: '10. Accepting card payments: merchants',
    paragraphs: [
      "A customer can accept Tatmaq QR card payments only after Tatmaq has approved them as a merchant, and they confirm these merchant terms in the app before they take their first payment. Tatmaq decides who is approved, may ask for proof of the business, and may stop a merchant at any time if there is fraud, misuse or a breach of these terms; we will tell the merchant why unless the law stops us.",
      "The merchant scans the customer's card, enters the amount, and the customer enters their own PIN. The merchant never sees or keeps the PIN, and must never ask for it to be written down or told to them. The payment reaches the merchant's account at once.",
      "Tatmaq takes a charge from each payment it settles to the merchant: at most 1.5% of the payment, never more than US$20, with no minimum charge, and nothing on a payment of US$5 or less. The exact charge, what the customer pays and what the merchant receives are shown before the customer enters their PIN. Tatmaq will never charge more than the Reserve Bank allows. Taxes the merchant owes on their own sales are the merchant's to pay.",
      'A merchant must not use the scheme for anything unlawful, must treat customers fairly, must give a receipt on request, and must not take a payment the customer has not agreed to. A payment cannot be reversed by the merchant on their own; a refund is a new payment from the merchant to the customer. Disputes go through the complaints process (section 17).',
    ],
  },
  {
    heading: '11. Charges and taxes',
    paragraphs: [
      "Every charge is listed on the Rates and charges page and shown to you before you confirm a transaction. We never charge more than the Reserve Bank allows. Charges are recorded as Tatmaq's income and are never taken from other customers' money.",
      "If we raise a charge we will give you at least 30 days' notice, and you may close your account without penalty if you do not accept it. A change the law requires can take effect at once. Taxes collected for the Zimbabwe Revenue Authority are not our charges and are shown separately.",
    ],
  },
  {
    heading: '12. Statements, receipts and mistakes',
    paragraphs: [
      'You can download statements for any period and a receipt for each transaction. Please check them. If something looks wrong, tell us within 60 days and quote the reference. If we make a mistake we correct it as soon as we find it and tell you.',
    ],
  },
  {
    heading: '13. Our responsibility to you',
    paragraphs: [
      "We are responsible for losses caused by our mistakes, by our staff's carelessness, or by a failure of our systems that we should have prevented. We are not responsible for delays or failures outside our control, such as a power or network failure or a problem at a bank or mobile-money operator, as long as we have taken reasonable care.",
      'Nothing in these terms takes away a right you have under Zimbabwean law, including the Consumer Protection Act.',
    ],
  },
  {
    heading: '14. Suspicious activity and our legal duties',
    paragraphs: [
      'The law requires us to identify our customers and to watch for money laundering, fraud, terrorist financing and other crime. We monitor transactions, we may ask where your money comes from, and we may delay, restrict or refuse a transaction, or suspend an account, while we check. We may be required to report matters to the Financial Intelligence Unit and other authorities and may not be able to tell you.',
    ],
  },
  {
    heading: '15. Keeping your deposits safe',
    paragraphs: [], // filled in by safekeeping(): it depends on how this installation holds customer money
  },
  {
    heading: '16. Closing an account, and when a customer dies',
    paragraphs: [
      "You may close your account at any time once any loan on it is settled, and we pay you what you are owed. We may close an account, after at least 30 days' notice, if you break these terms or the law, or if it has not been used for a long time; where the law or your safety requires, we may act sooner. Money that is yours is never lost: if we cannot reach you we hold it safely and follow the law on unclaimed deposits.",
      'When a customer dies, we need a copy of the death certificate and the papers that show who may act for the estate. We then release the money to the right person.',
    ],
  },
  {
    heading: '17. Complaints',
    paragraphs: [
      'If you are unhappy about anything, tell us in the app, at our office, by phone, by email or by letter. We acknowledge your complaint in writing at once and always within 48 hours, we tell you the name of the officer handling it, and we aim to give you our answer within 10 working days. If it takes longer, we tell you why and update you at least every 7 days. We give you the outcome in writing. Making a complaint never counts against you.',
      'If you are not satisfied you may take the matter to the Reserve Bank of Zimbabwe (the Director, Bank Supervision Division) for an out-of-court settlement, to any other body the law gives you, or to the courts. The Complaints page explains the process and how to reach us.',
    ],
  },
  {
    heading: '18. Changes to these terms',
    paragraphs: [
      "We may change these terms. For changes that matter to you we will give at least 30 days' notice in the app and by SMS or email before they apply, and you may close your account if you do not accept them. A change the law requires can take effect at once. We cannot change a loan's interest rate, fees or repayment period without your agreement.",
    ],
  },
  {
    heading: '19. The law that applies, and general',
    paragraphs: [
      "These terms are governed by the laws of Zimbabwe, and the Zimbabwean courts decide disputes, including the court where you live. Together with the documents for each product and the Rates and charges page, these terms are the whole agreement between us. If a part of them cannot be enforced, the rest still applies. If we do not insist on a right straight away, we have not given it up. We may transfer our business to another registered institution only with the Reserve Bank's approval and after telling you.",
    ],
  },
];

/** Section 15 depends on how customer money is held, which differs between an installation that lends deposits and one that does not. */
function safekeeping(ctx: LegalContext): string[] {
  const apart = ctx.institution ? ctx.institution.depositsKeptApart : true;
  return [
    apart
      ? "Customer deposits are held in a separate account at a licensed bank, and are never mixed with Tatmaq's own money or used to lend to other customers. Tatmaq lends only from its own funds. The balance of that account is checked against what customers are owed, and any shortfall is made up from Tatmaq's own money."
      : "Tatmaq may use customer deposits to make loans, within the limits the Reserve Bank sets, which include keeping a minimum share of deposits in liquid assets so that customers can always be paid. Deposits are not mixed with Tatmaq's own money for any other purpose.",
    'Every movement of money is recorded in a double-entry ledger that cannot be edited, only corrected by a visible reversal, and the records are checked every day.',
  ];
}

const PRIVACY_INTRO = `This notice explains what personal information ${LEGAL_NAME} collects, why, who sees it, where it is kept and what your rights are. It follows Zimbabwe's Cyber and Data Protection Act. We use plain language so that you can understand it, and you can ask us to explain any part of it, in English, ChiShona or isiNdebele.`;

function privacySections(ctx: LegalContext): LegalSection[] {
  const i = ctx.institution;
  const contact = i?.contact;
  const reach = [contact?.email ? `by email at ${contact.email}` : null, contact?.phone ? `by phone on ${contact.phone}` : null, contact?.address ? `at ${contact.address}` : null].filter(Boolean).join(', or ');
  const officer = i?.dataProtectionOfficer ? `Our Data Protection Officer is ${i.dataProtectionOfficer}.` : 'We have appointed a Data Protection Officer, who deals with requests about your information.';
  return [
    {
      heading: '1. Who is responsible for your information',
      paragraphs: [
        `${LEGAL_NAME} decides why and how your personal information is used, which makes us the "data controller" under the Cyber and Data Protection Act. ${officer} You can reach us ${reach || 'through the contact details on our website and in the app'}.`,
        i?.dataControllerLicence
          ? `We are licensed as a data controller by the Postal and Telecommunications Regulatory Authority of Zimbabwe (POTRAZ), licence ${i.dataControllerLicence}.`
          : 'We register and license ourselves as a data controller with the Postal and Telecommunications Regulatory Authority of Zimbabwe (POTRAZ), as the law requires.',
      ],
    },
    {
      heading: '2. What we collect',
      paragraphs: [
        'Information you give us: your name, date of birth, national identity or passport number, mobile number, email address, home address, next of kin, employment and income details, photographs and documents you upload, and business details for business accounts.',
        'Information created by using the service: your accounts, transactions, loans, card payments, statements, complaints, the devices you use, your sign-in history, your address on the internet when you connect, and the messages we send you.',
        'Information from others: loan repayment records from the credit registry and licensed credit bureaus, confirmation of employment from your employer when you apply for a salary loan, and lists the law requires us to check, such as sanctions lists.',
      ],
    },
    {
      heading: '3. Why we use it, and our right to do so',
      paragraphs: [
        'To open and run your accounts and carry out your instructions (this is what our agreement with you needs). To check your identity and prevent fraud, money laundering and terrorist financing, to report to the authorities, to keep records and to pay taxes (the law requires this). To assess whether a loan is affordable and to collect what is owed. To keep your account and our systems secure, to answer your complaints and to improve our service (these are our legitimate interests, and we weigh them against your rights).',
        'We use your information only for these purposes, only as much as we need, and we keep it accurate. We do not use it to send advertising unless you have said yes, and you can say no at any time.',
      ],
    },
    {
      heading: '4. Who sees it',
      paragraphs: [
        'Only our staff who need it for their work see it, and each time a staff member opens your documents it is recorded.',
        'We share information, only as far as needed, with: the banks and mobile-money operators that move your money; the companies that host our systems, send our emails and SMS messages and help us run the service, who act only on our instructions; the Reserve Bank of Zimbabwe, the Financial Intelligence Unit, the Zimbabwe Revenue Authority, the Deposit Protection Corporation, the courts and law-enforcement authorities when the law requires; the credit registry and licensed credit bureaus; your employer, with your permission, to arrange deductions for a salary loan; our auditors and lawyers, under a duty of confidence; and a merchant you pay with your card, who sees your first name, the first letter of your surname and the amount.',
        'We do not sell your information, and we do not share it with advertisers.',
      ],
    },
    {
      heading: '5. Where it is kept: outside Zimbabwe',
      paragraphs: [
        'Our systems run on cloud services. Our database is kept in the European Union (Ireland), our web application runs on a worldwide hosting network, and our email is handled by Google. This means your personal information is stored and processed outside Zimbabwe.',
        'We transfer information abroad only to providers that protect it to a standard the law accepts and that are bound in writing to use it only for us and to keep it secure, and only as the Cyber and Data Protection Act allows, including telling POTRAZ before we do so.',
      ],
    },
    {
      heading: '6. How we protect it',
      paragraphs: [
        'Connections are encrypted. Documents are encrypted when stored. Passwords and PINs are stored only in protected, one-way form. Access is controlled by role, important actions need two people, and an audit trail records who did what. Backups are encrypted.',
        'No system is perfectly secure. If your information is ever put at risk, we will report it to POTRAZ within 24 hours, and if it could harm you we will tell you within 72 hours, say what happened and tell you what to do.',
      ],
    },
    {
      heading: '7. How long we keep it',
      paragraphs: [
        'Financial records and identity documents are kept for at least seven years after an account closes, and records of card payments for up to ten years, because the law requires it. Complaint records are kept with them. After that they are deleted or made anonymous.',
      ],
    },
    {
      heading: '8. Your rights',
      paragraphs: [
        'You can ask to see the information we hold about you and to have anything wrong corrected. You can ask us to stop using your information for anything that is not needed to run your account or meet the law, to stop using it for direct marketing, and to review a decision made about you by an automated process. Where you gave consent, you can withdraw it. Some information we must keep even if you ask us to delete it, and we will explain which and why.',
        `Ask us in the app, ${contact?.email ? `by email at ${contact.email}` : 'by email'} or at our office. We will check that it is you, answer within 30 days, and charge nothing for a reasonable request. If you are unhappy with how we handle your information you may complain to us, and to POTRAZ, the data protection authority.`,
      ],
    },
    {
      heading: '9. Decisions made by computer',
      paragraphs: [
        'When you apply for a loan our system works out your eligibility and affordability from fixed rules, but a person reviews every application and decides it, and a second person approves larger loans. If a loan is refused you can ask us why and ask for a review.',
      ],
    },
    {
      heading: '10. Children, cookies and marketing',
      paragraphs: [
        'Our services are for people aged 18 and over, and we do not knowingly collect information about children.',
        'We use only the cookies the service needs to work: one that keeps you signed in, and one that recognises your device for security. We do not use advertising or tracking cookies.',
        'We send you messages about your accounts, your security and your complaints. We send nothing else unless you say you want it.',
      ],
    },
    {
      heading: '11. Changes to this notice',
      paragraphs: ['If we change how we use your information we will update this notice and tell you before the change applies.'],
    },
  ];
}

/** The two documents as they read right now. Built per request so the first section and the status always match the installation. */
export function buildLegal(ctx: LegalContext): { terms: LegalDocument; privacy: LegalDocument } {
  const status = ctx.approved ? LEGAL_APPROVED_STATUS : LEGAL_STATUS;
  const sections = TERMS_SECTIONS.map((s) => (s.heading.startsWith('15.') ? { ...s, paragraphs: safekeeping(ctx) } : s));
  return {
    terms: { slug: 'terms', title: 'Customer terms and conditions', version: TERMS_VERSION, status, intro: TERMS_INTRO, sections: [firstSection(ctx), ...sections] },
    privacy: { slug: 'privacy', title: 'Privacy notice', version: TERMS_VERSION, status, intro: PRIVACY_INTRO, sections: privacySections(ctx) },
  };
}
