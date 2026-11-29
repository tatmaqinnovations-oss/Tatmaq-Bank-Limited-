/**
 * The built-in draft of the customer terms and privacy notice. One source feeds the public web pages, the PDFs and the acceptance record, so
 * what a customer read, what they accepted and what is stored always match.
 *
 * STATUS: DRAFT. This is plain-language drafting to be reviewed, corrected and approved by qualified Zimbabwean counsel before the platform
 * handles real customers. It cannot be approved as it stands (its version name says "draft"). Counsel's final wording is published from the
 * web app (Go live, Customer terms and privacy notice) and replaces this text word for word; acceptances record the version name.
 */

export const TERMS_VERSION = '2026.1-draft';
export const LEGAL_STATUS = 'DRAFT: pending approval by legal counsel';
export const LEGAL_APPROVED_STATUS = 'APPROVED by legal counsel';

export interface LegalSection { heading: string; paragraphs: string[] }
export interface LegalDocument { slug: 'terms' | 'privacy'; title: string; version: string; status: string; intro: string; sections: LegalSection[] }

/** What the built-in first section says depends on whether this is a demo. A live installation uses counsel's published wording instead. */
export interface LegalContext {
  mode: 'SIMULATION' | 'SETUP' | 'PRODUCTION' | 'UNINITIALISED';
  /** Counsel has approved exactly this wording. */
  approved: boolean;
}

function firstSection(ctx: LegalContext): LegalSection {
  if (ctx.mode === 'SIMULATION') {
    return {
      heading: '1. Where we are today',
      paragraphs: [
        'Tatmaq is working through its licence application. Until the licence and the approvals that go with it are in place, this service runs as a simulation: balances, deposits, loans, interest and cards are simulated, no real money moves, and no real deposits are taken.',
        'Every screen, statement, receipt and report produced during the simulation says so. When Tatmaq starts real operations you will be told in writing, and you will be asked to accept the final version of these terms before any real money is involved.',
      ],
    };
  }
  return {
    heading: '1. Where we are today',
    paragraphs: [
      'Tatmaq is completing its licence and the arrangements that go with it. Until they are in place you can apply for an account, have your identity verified and set up your profile, but deposits, withdrawals, transfers and loans are switched off and no money is held for you. Please do not send money to Tatmaq.',
      'We will tell you in writing when real banking starts, and you will be asked to accept the final version of these terms before any money is involved.',
    ],
  };
}

const TERMS_INTRO = 'These terms are the agreement between you and Tatmaq Bank Limited ("Tatmaq", "we", "us") for the accounts and services you use. Please read them. Loans, cards and fixed deposits also have their own documents, which tell you the exact cost and conditions before you agree.';

const TERMS_SECTIONS: LegalSection[] = [
  {
    heading: '2. Opening and keeping an account',
    paragraphs: [
      'You must be at least 18 years old and give us true and complete information. We check your identity before opening an account, and we may ask for more documents later. A person from our team approves every new account.',
      'When your account is approved you receive a customer number and an account number for each currency. Account numbers never change for the life of the account. Your account can be pending approval, active, suspended, restricted or closed. A restricted account can receive money but not send it.',
      'Keep your contact details up to date. We use them to send security codes and notices.',
    ],
  },
  {
    heading: '3. Keeping your account safe',
    paragraphs: [
      'You sign in with a password and confirm every payment with a separate transaction PIN. For larger payments and for sign-ins from a new device we also send a one-time code to your phone or email address. Never share your password, PIN or codes with anyone, including people who say they work for Tatmaq. We will never ask for them.',
      'Tell us at once if you lose your phone, suspect someone knows your PIN, or see activity you do not recognise. After repeated wrong attempts we lock sign-in or transactions for a short time to protect you.',
    ],
  },
  {
    heading: '4. Deposits',
    paragraphs: [
      'You can pay money in through the channels we show: mobile money, bank transfer, a partner bank, or cash at our office. We credit your account only after the payment has been verified. Submitting a deposit request does not by itself increase your balance.',
      'If a payment is credited by mistake we may reverse it, and we will tell you why. Deposits carry no charge.',
    ],
  },
  {
    heading: '5. Withdrawals and limits',
    paragraphs: [
      'You can withdraw available money to a mobile wallet, a bank account or in cash at our office. Each withdrawal needs your PIN, and a one-time code above the amount shown on screen. We cannot pay out more than your available balance, which excludes money we are holding for a withdrawal in progress, unless we have agreed an overdraft facility with you in writing.',
      'Daily and monthly limits depend on your verification level and are shown in the app. Large withdrawals are approved by a second member of staff, and the money is set aside for you while that happens. Cash is handed over only against your acknowledgement.',
    ],
  },
  {
    heading: '6. Transfers to other Tatmaq customers',
    paragraphs: [
      'We show you the recipient\'s name before you confirm. Check it carefully. A completed transfer cannot be undone by you. If you sent money by mistake or were deceived, contact us straight away and we will help you recover it where we can, but we cannot promise to.',
    ],
  },
  {
    heading: '7. Savings and interest',
    paragraphs: [
      'Interest rates, how interest is calculated, when it is paid and any minimum balances are published for each savings product and shown before you open it. Interest builds up as "accrued", is checked and approved by our team, and is then "paid" into your account. Your savings page shows all three separately.',
      'We may change a published rate for the future after telling you. A change never reduces interest you have already earned. A fixed-term deposit is locked until its maturity date. If you close it early you give up the interest it earned, as the product shows before you open it.',
    ],
  },
  {
    heading: '8. Loans',
    paragraphs: [
      'A loan is governed by its own agreement. Before you apply we show the monthly payment, the total interest and fee, the total you will repay and the yearly cost. We do not lend until you have read and signed the agreement. You may repay early and pay interest only up to the day you settle.',
    ],
  },
  {
    heading: '9. Cards',
    paragraphs: [
      "A Tatmaq card is Tatmaq's own QR card. It is not a Visa or Mastercard card, and it has no card number, chip or magnetic stripe. It works only at Tatmaq merchants and Tatmaq branches.",
      'Your card has a code printed on it and held in its QR. The code identifies the card. Your PIN authorises each payment, so keep it secret: Tatmaq will never ask you for it, and you should never tell it to anyone.',
      'Each card payment is limited to an amount Tatmaq sets for your verification level, and each card has a daily limit that you can change in the app within the limits on your account. A payment is taken from the account linked to the card at once, and we send you a message for every payment.',
      'You can freeze or unfreeze a card, set its daily limit and report it lost or stolen in the app. Report a lost or stolen card at once; you are not responsible for payments made after you report it. A card reported lost is blocked for good and can be replaced for the fee shown in Rates and charges.',
    ],
  },
  {
    heading: '10. Charges',
    paragraphs: [
      'Every charge is listed on the Rates and charges page and shown to you before you confirm a transaction. Charges are recorded as Tatmaq\'s income and are never taken from other customers\' money. We will give notice before any charge changes.',
    ],
  },
  {
    heading: '11. Statements and records',
    paragraphs: [
      'You can download statements for any period. Please check them. If something looks wrong, tell us within 60 days and quote the reference. We keep financial records for the period the law requires, which is at least seven years.',
    ],
  },
  {
    heading: '12. Suspicious activity and our legal duties',
    paragraphs: [
      'The law requires us to identify our customers and to watch for money laundering, fraud and other crime. We monitor transactions, and we may delay, restrict or refuse a transaction, or suspend an account, while we check. We may be required to report matters to the authorities and may not be able to tell you.',
    ],
  },
  {
    heading: '13. Complaints',
    paragraphs: [
      'If you are unhappy, tell us through the app or at our office. We will acknowledge your complaint promptly and tell you the outcome. If you are still not satisfied you may take the matter to the Reserve Bank of Zimbabwe or the courts.',
    ],
  },
  {
    heading: '14. Changes to these terms and the law that applies',
    paragraphs: [
      'We may change these terms. For changes that matter to you we will give notice in the app and by SMS or email before they apply, and you may close your account if you do not accept them. These terms are governed by the laws of Zimbabwe.',
    ],
  },
];

const PRIVACY_INTRO = 'This notice explains what personal information Tatmaq collects, why, who sees it and what your rights are.';

const PRIVACY_SECTIONS: LegalSection[] = [
  {
    heading: '1. What we collect',
    paragraphs: [
      'Information you give us: name, date of birth, national identity or passport number, mobile number, email, address, next of kin, employment and income details, photographs and documents you upload, and business details for business accounts.',
      'Information created by using the service: accounts, transactions, loans, cards, statements, devices and sign-in history, and messages we send you.',
    ],
  },
  {
    heading: '2. Why we use it',
    paragraphs: [
      'To open and run your accounts and carry out your instructions. To check your identity and prevent fraud and money laundering, as the law requires. To assess whether a loan is affordable. To keep your account secure. To keep the records that the law and our auditors require. To improve the service.',
    ],
  },
  {
    heading: '3. Who sees it',
    paragraphs: [
      'Only staff who need it for their work, and each time they open your documents it is recorded. We share information with our partner bank, payment channels and SMS or email providers only as needed to provide the service. A merchant you pay with your card sees your first name, the first letter of your surname and the amount, and with regulators, tax and law-enforcement authorities when the law requires. We do not sell your information.',
    ],
  },
  {
    heading: '4. How we protect it',
    paragraphs: [
      'Documents are encrypted when stored. Passwords and PINs are stored only in protected, one-way form. Access is controlled by role, important actions need two people, and an audit trail records who did what. No system is perfectly secure, and if your information is ever put at risk in a way that could harm you, we will tell you and the authorities as the law requires.',
    ],
  },
  {
    heading: '5. How long we keep it',
    paragraphs: [
      'Financial records and identity documents are kept for at least seven years after an account closes, because the law requires it. After that they are deleted or anonymised.',
    ],
  },
  {
    heading: '6. Your rights',
    paragraphs: [
      'You can ask to see the information we hold about you and to correct anything that is wrong. You can ask us to stop using your information for anything that is not needed to run your account or meet the law. Some information we must keep even if you ask us to delete it. If you are unhappy with how we handle your information you may complain to us and to the data protection authority.',
    ],
  },
  {
    heading: '7. Cookies',
    paragraphs: [
      'We use only the cookies the service needs to work: one that keeps you signed in, and one that recognises your device for security. We do not use advertising cookies.',
    ],
  },
];

/** The two documents as they read right now. Built per request so the first section and the status always match the installation. */
export function buildLegal(ctx: LegalContext): { terms: LegalDocument; privacy: LegalDocument } {
  const status = ctx.approved ? LEGAL_APPROVED_STATUS : LEGAL_STATUS;
  return {
    terms: { slug: 'terms', title: 'Customer terms and conditions', version: TERMS_VERSION, status, intro: TERMS_INTRO, sections: [firstSection(ctx), ...TERMS_SECTIONS] },
    privacy: { slug: 'privacy', title: 'Privacy notice', version: TERMS_VERSION, status, intro: PRIVACY_INTRO, sections: PRIVACY_SECTIONS },
  };
}
