import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import '../lib/pdfFonts';
import { Currency, formatMinor } from '../lib/money';

// The documents use the Executive palette (navy and gold on white) in both displays: paperwork does not switch looks.
const INK = '#0D1A2D';
const BRAND = '#1B3B6B';
const GOLD = '#B58728';
const MUTED = '#5A6B85';
const RULE = '#DDE3EC';
const SHADE = '#F4F6FA';

type Doc = InstanceType<typeof PDFDocument>;

interface Frame {
  title: string;
  reference: string;
  generatedAt: Date;
  simulated: boolean;
}

const fmtDate = (d: Date | string) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Harare', dateStyle: 'medium', timeStyle: 'short' }) + ' CAT';
const money = (n: number, c: Currency) => formatMinor(n, c);

function watermark(doc: Doc) {
  doc.save();
  doc.rotate(-32, { origin: [300, 420] });
  doc.fillColor('#DC2626').fillOpacity(0.09).font('Helvetica-Bold').fontSize(54).text('SIMULATION', 70, 360, { width: 460, align: 'center' });
  doc.fontSize(20).text('NO REAL MONEY', 70, 420, { width: 460, align: 'center' });
  doc.restore();
  doc.fillOpacity(1);
}

function render(frame: Frame, build: (doc: Doc) => void): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true, info: { Title: frame.title, Author: 'Tatmaq', Subject: frame.reference } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  header(doc, frame);
  build(doc);
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    if (frame.simulated) watermark(doc);
    doc.fillColor(MUTED).font('Helvetica').fontSize(8);
    doc.text(
      `${frame.reference}  |  Generated ${fmtDate(frame.generatedAt)}  |  Page ${i + 1} of ${range.count}${frame.simulated ? '  |  SIMULATED DOCUMENT - NOT A REAL FINANCIAL RECORD' : ''}`,
      50, 800, { width: 495, align: 'center', lineBreak: false },
    );
  }
  doc.end();
  return done;
}

function header(doc: Doc, f: Frame) {
  doc.rect(50, 42, 30, 30).fill(BRAND);
  doc.fillColor('#FFFFFF').font('Times-Bold').fontSize(21).text('T', 59, 46, { lineBreak: false });
  doc.rect(56, 66, 18, 1.2).fill(GOLD);
  doc.fillColor(INK).font('Times-Bold').fontSize(19).text('TATMAQ', 90, 43, { lineBreak: false, characterSpacing: 1.6 });
  doc.fillColor(MUTED).font('Helvetica').fontSize(8).text('Digital member banking, savings and lending', 90, 63, { lineBreak: false });
  doc.fillColor(INK).font('Times-Bold').fontSize(14).text(f.title, 300, 43, { width: 245, align: 'right' });
  doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(f.reference, 300, 62, { width: 245, align: 'right' });
  doc.moveTo(50, 88).lineTo(545, 88).strokeColor(GOLD).lineWidth(1.2).stroke();
  doc.y = 104;
  doc.x = 50;
}

function kv(doc: Doc, rows: Array<[string, string]>, opts: { labelWidth?: number } = {}) {
  const lw = opts.labelWidth ?? 150;
  for (const [k, v] of rows) {
    const y = doc.y;
    doc.fillColor(MUTED).font('Helvetica').fontSize(9).text(k, 50, y, { width: lw });
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(10).text(v, 50 + lw, y, { width: 495 - lw });
    doc.moveDown(0.35);
  }
}

function section(doc: Doc, text: string) {
  doc.moveDown(0.6);
  doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(10).text(text.toUpperCase(), 50, doc.y);
  doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor(RULE).stroke();
  doc.moveDown(0.5);
}

function table(doc: Doc, cols: Array<{ title: string; width: number; align?: 'left' | 'right' }>, rows: string[][]) {
  const draw = (cells: string[], bold: boolean, shade: boolean) => {
    const y = doc.y;
    if (shade) doc.rect(50, y - 2, 495, 15).fill(SHADE);
    let x = 50;
    cells.forEach((c, i) => {
      doc.fillColor(INK).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).text(c, x + 3, y, { width: cols[i].width - 6, align: cols[i].align ?? 'left', lineBreak: false });
      x += cols[i].width;
    });
    doc.y = y + 15;
  };
  draw(cols.map((c) => c.title), true, true);
  rows.forEach((r, i) => {
    if (doc.y > 760) {
      doc.addPage();
      doc.y = 60;
      draw(cols.map((c) => c.title), true, true);
    }
    draw(r, false, i % 2 === 1);
  });
}

// ----------------------------------------------------------------------------- receipts

export interface ReceiptData {
  kindLabel: string;
  reference: string;
  customerName: string;
  accountNumber: string;
  amount: number;
  currency: Currency;
  date: Date | string;
  status: string;
  rows: Array<[string, string]>;
  simulated: boolean;
  generatedAt?: Date;
}

export function renderReceipt(d: ReceiptData): Promise<Buffer> {
  return render({ title: d.kindLabel, reference: d.reference, generatedAt: d.generatedAt ?? new Date(), simulated: d.simulated }, (doc) => {
    doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('Amount', 50, doc.y);
    doc.fillColor(INK).font('Times-Bold').fontSize(28).text(money(d.amount, d.currency), 50, doc.y);
    doc.moveDown(0.8);
    kv(doc, [
      ['Customer', d.customerName], ['Account number', d.accountNumber], ['Reference', d.reference], ['Date and time', fmtDate(d.date)], ['Status', d.status], ...d.rows,
    ]);
    doc.moveDown(1);
    doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text('Keep this receipt for your records. If any detail is wrong, contact Tatmaq within 60 days quoting the reference above.', 50, doc.y, { width: 495 });
  });
}

// ----------------------------------------------------------------------------- statements

export interface StatementData {
  reference: string;
  customerName: string;
  customerNumber: string | null;
  accountNumber: string;
  productName: string;
  currency: Currency;
  periodFrom: string;
  periodTo: string;
  openingBalance: number;
  closingBalance: number;
  totals: { deposits: number; withdrawals: number; interest: number; charges: number };
  rows: Array<{ date: string; reference: string; description: string; debit: number; credit: number; balance: number }>;
  simulated: boolean;
  generatedAt: Date;
  accruedInterest?: number;
}

export function renderStatement(d: StatementData): Promise<Buffer> {
  return render({ title: 'Account statement', reference: d.reference, generatedAt: d.generatedAt, simulated: d.simulated }, (doc) => {
    kv(doc, [
      ['Account holder', d.customerName], ['Customer ID', d.customerNumber ?? '-'], ['Account', `${d.accountNumber} - ${d.productName}`], ['Currency', d.currency],
      ['Statement period', `${d.periodFrom} to ${d.periodTo}`],
    ]);
    section(doc, 'Summary');
    kv(doc, [
      ['Opening balance', money(d.openingBalance, d.currency)], ['Deposits and money received', money(d.totals.deposits, d.currency)],
      ['Withdrawals and money sent', money(d.totals.withdrawals, d.currency)], ['Interest earned (paid)', money(d.totals.interest, d.currency)],
      ['Charges', money(d.totals.charges, d.currency)], ['Closing balance', money(d.closingBalance, d.currency)],
      ...(d.accruedInterest !== undefined ? ([['Interest accrued, not yet paid', money(d.accruedInterest, d.currency)]] as Array<[string, string]>) : []),
    ], { labelWidth: 200 });
    section(doc, 'Transactions');
    table(
      doc,
      [{ title: 'Date', width: 62 }, { title: 'Reference', width: 92 }, { title: 'Description', width: 156 }, { title: 'Money out', width: 62, align: 'right' }, { title: 'Money in', width: 62, align: 'right' }, { title: 'Balance', width: 61, align: 'right' }],
      d.rows.map((r) => [r.date, r.reference, r.description.slice(0, 44), r.debit ? money(r.debit, d.currency) : '', r.credit ? money(r.credit, d.currency) : '', money(r.balance, d.currency)]),
    );
    if (!d.rows.length) doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('No transactions in this period.', 50, doc.y + 4);
  });
}

// ----------------------------------------------------------------------------- loan agreement

export interface AgreementData {
  reference: string;
  loanReference: string | null;
  customerName: string;
  customerNumber: string | null;
  nationalId: string | null;
  address: string;
  productName: string;
  currency: Currency;
  principal: number;
  termMonths: number;
  monthlyRateBps: number;
  adminFee: number;
  instalment: number;
  totalInterest: number;
  totalRepayable: number;
  totalCost: number;
  aprBps: number;
  /** Interest and the admin fee together as one rate a month: what the Reserve Bank's ceiling applies to. Missing on quotes made before it was recorded. */
  allInMonthlyBps?: number;
  firstDueDate: string;
  maturityDate: string;
  repaymentDay: number;
  schedule: Array<{ no: number; dueDate: string; principal: number; interest: number; instalment: number; balanceAfter: number }>;
  signature?: { typedName: string; signedAt: Date | string; ip?: string | null } | null;
  simulated: boolean;
  generatedAt: Date;
}

export function renderLoanAgreement(d: AgreementData): Promise<Buffer> {
  return render({ title: 'Loan agreement', reference: d.reference, generatedAt: d.generatedAt, simulated: d.simulated }, (doc) => {
    doc.fillColor(INK).font('Helvetica').fontSize(9).text(
      `This agreement is between Tatmaq (the "Lender") and ${d.customerName}${d.nationalId ? `, identity number ${d.nationalId}` : ''}, of ${d.address} (the "Borrower").`, 50, doc.y, { width: 495 },
    );
    section(doc, 'Key facts (read these first)');
    kv(doc, [
      ['Loan product', d.productName], ['Amount you borrow', money(d.principal, d.currency)], ['Interest', `${d.monthlyRateBps / 100}% per month on the reducing balance`],
      ['One-off admin fee', money(d.adminFee, d.currency)], ['Term', `${d.termMonths} monthly instalments`], ['Monthly instalment', money(d.instalment, d.currency)],
      ['Total interest', money(d.totalInterest, d.currency)], ['Total cost of credit (interest + fee)', money(d.totalCost, d.currency)], ['Total you will repay', money(d.totalRepayable + d.adminFee, d.currency)],
      ...(d.allInMonthlyBps ? [['Full cost each month (interest and fee together)', `${(d.allInMonthlyBps / 100).toFixed(2)}% per month`] as [string, string]] : []),
      ['Effective annual rate (APR) including the fee', `${(d.aprBps / 100).toFixed(1)}% per year`], ['First instalment due', d.firstDueDate], ['Final instalment due', d.maturityDate], ['Repayment day each month', String(d.repaymentDay)],
    ], { labelWidth: 230 });
    section(doc, 'Repayment schedule');
    table(
      doc,
      [{ title: 'No.', width: 36 }, { title: 'Due date', width: 90 }, { title: 'Principal', width: 90, align: 'right' }, { title: 'Interest', width: 90, align: 'right' }, { title: 'Instalment', width: 95, align: 'right' }, { title: 'Balance after', width: 94, align: 'right' }],
      d.schedule.map((r) => [String(r.no), r.dueDate, money(r.principal, d.currency), money(r.interest, d.currency), money(r.instalment, d.currency), money(r.balanceAfter, d.currency)]),
    );
    section(doc, 'Your protections');
    const terms = [
      'Interest is charged on the reducing balance only. Total interest can never exceed the amount borrowed (the in duplum rule).',
      'The Lender cannot change the interest rate, the term or any other obligation of the Borrower without the Borrower\'s written agreement. Any clause that says otherwise is void.',
      'You may repay early at any time with no penalty. You pay the balance and interest only up to the day you settle.',
      'No penalty interest or late charges apply under this agreement.',
      'The Lender will not hold your bank card, PIN or post-dated cheques as security, and will not seize or sell any asset without a court order.',
      'Repayments, including any payroll deductions, will not take more than the legal limit of your net monthly pay. If your circumstances change, tell us early so we can agree a plan.',
      'Before lending, the Lender checked that you can repay while still meeting your living expenses. If you believe a mistake was made, you can complain to Tatmaq and to the Reserve Bank of Zimbabwe.',
    ];
    terms.forEach((t, i) => doc.fillColor(INK).font('Helvetica').fontSize(9).text(`${i + 1}. ${t}`, 50, doc.y, { width: 495 }) && doc.moveDown(0.3));
    section(doc, 'Signature');
    if (d.signature) {
      kv(doc, [['Signed by (typed name)', d.signature.typedName], ['Signed at', fmtDate(d.signature.signedAt)], ['Method', 'Electronic acknowledgement confirmed with the Borrower\'s transaction PIN'], ...(d.signature.ip ? ([['Network address', d.signature.ip]] as Array<[string, string]>) : [])], { labelWidth: 170 });
    } else {
      doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('Not yet signed. The Borrower accepts this agreement in the Tatmaq app by confirming with their transaction PIN.', 50, doc.y, { width: 495 });
    }
    if (d.loanReference) doc.moveDown(0.5).fillColor(MUTED).fontSize(8).text(`Loan reference ${d.loanReference}`, 50, doc.y);
  });
}

// ----------------------------------------------------------------------------- terms, privacy and onboarding forms

export interface LegalPdfData {
  title: string;
  reference: string;
  version: string;
  status: string;
  intro: string;
  sections: Array<{ heading: string; paragraphs: string[] }>;
  simulated: boolean;
  generatedAt: Date;
}

export function renderLegalDocument(d: LegalPdfData): Promise<Buffer> {
  return render({ title: d.title, reference: d.reference, generatedAt: d.generatedAt, simulated: d.simulated }, (doc) => {
    kv(doc, [['Version', d.version], ['Status', d.status]], { labelWidth: 80 });
    doc.moveDown(0.4);
    doc.fillColor(INK).font('Helvetica').fontSize(9.5).text(d.intro, 50, doc.y, { width: 495 });
    for (const s of d.sections) {
      if (doc.y > 700) { doc.addPage(); doc.y = 60; }
      section(doc, s.heading);
      for (const p of s.paragraphs) {
        doc.fillColor(INK).font('Helvetica').fontSize(9.5).text(p, 50, doc.y, { width: 495, align: 'left' });
        doc.moveDown(0.5);
      }
    }
  });
}

export interface AccountOpeningData {
  reference: string;
  customerNumber: string;
  customerType: string;
  fullName: string;
  dateOfBirth: string;
  nationalId: string;
  idDocumentType: string;
  phone: string;
  email: string | null;
  address: string;
  nextOfKin: { name: string; phone: string; relationship: string } | null;
  business: { name: string; registrationNumber?: string } | null;
  employment: { employer?: string; jobTitle?: string; monthsEmployed?: number } | null;
  accounts: Array<{ accountNumber: string; currency: Currency; category: string; openedOn: string }>;
  verificationLevel: string;
  approvedBy: string | null;
  approvedAt: Date | string | null;
  terms: { version: string; acceptedAt: Date | string; typedName: string; ip: string | null } | null;
  simulated: boolean;
  generatedAt: Date;
}

export function renderAccountOpeningForm(d: AccountOpeningData): Promise<Buffer> {
  return render({ title: 'Account opening form', reference: d.reference, generatedAt: d.generatedAt, simulated: d.simulated }, (doc) => {
    section(doc, 'Customer');
    kv(doc, [
      ['Customer ID', d.customerNumber], ['Customer type', d.customerType === 'BUSINESS' ? 'Business' : 'Individual'], ['Full name', d.fullName], ['Date of birth', d.dateOfBirth],
      ['Identity document', `${d.idDocumentType.replace(/_/g, ' ').toLowerCase()} ${d.nationalId}`], ['Mobile number', d.phone], ['Email', d.email ?? 'Not given'], ['Residential address', d.address],
      ...(d.business ? ([['Business', `${d.business.name}${d.business.registrationNumber ? ` (registration ${d.business.registrationNumber})` : ''}`]] as Array<[string, string]>) : []),
      ['Next of kin', d.nextOfKin ? `${d.nextOfKin.name}, ${d.nextOfKin.relationship}, ${d.nextOfKin.phone}` : 'Not given'],
      ['Employment', d.employment?.employer ? `${d.employment.employer}${d.employment.jobTitle ? `, ${d.employment.jobTitle}` : ''}${d.employment.monthsEmployed !== undefined ? `, ${d.employment.monthsEmployed} months` : ''}` : 'Not given'],
    ], { labelWidth: 150 });
    section(doc, 'Accounts opened');
    table(
      doc,
      [{ title: 'Account number', width: 150 }, { title: 'Type', width: 130 }, { title: 'Currency', width: 100 }, { title: 'Opened on', width: 115 }],
      d.accounts.map((a) => [a.accountNumber, a.category.charAt(0) + a.category.slice(1).toLowerCase().replace(/_/g, ' '), a.currency, a.openedOn]),
    );
    doc.moveDown(0.3);
    doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text('Each account number is permanent and never changes for the life of the account. Status at opening: Active.', 50, doc.y, { width: 495 });
    section(doc, 'Verification and approval');
    kv(doc, [['Verification level', d.verificationLevel], ['Approved by', d.approvedBy ?? '-'], ['Approved on', d.approvedAt ? fmtDate(d.approvedAt) : '-']], { labelWidth: 150 });
    section(doc, 'Declaration and electronic acknowledgement');
    doc.fillColor(INK).font('Helvetica').fontSize(9.5).text(
      'I declare that the information above is true and complete. I have read and accepted Tatmaq\'s customer terms and conditions and privacy notice, and I understand that charges, interest and limits are published and may be reviewed with notice.',
      50, doc.y, { width: 495 },
    );
    doc.moveDown(0.5);
    if (d.terms) {
      kv(doc, [['Terms version accepted', d.terms.version], ['Accepted electronically by', d.terms.typedName], ['Accepted on', fmtDate(d.terms.acceptedAt)], ...(d.terms.ip ? ([['Network address', d.terms.ip]] as Array<[string, string]>) : [])], { labelWidth: 150 });
    } else {
      doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('No electronic acceptance is recorded for this customer.', 50, doc.y);
    }
  });
}

export interface CardApplicationData {
  reference: string;
  customerName: string;
  customerNumber: string | null;
  accountNumber: string;
  currency: Currency;
  cardType: 'PHYSICAL' | 'VIRTUAL';
  holderName: string;
  feeAmount: number;
  replaces: string | null;
  requestedAt: Date | string;
  termsVersion: string;
  simulated: boolean;
  generatedAt: Date;
}

export function renderCardApplication(d: CardApplicationData): Promise<Buffer> {
  return render({ title: 'Debit card application', reference: d.reference, generatedAt: d.generatedAt, simulated: d.simulated }, (doc) => {
    section(doc, 'Applicant and account');
    kv(doc, [
      ['Customer', d.customerName], ['Customer ID', d.customerNumber ?? '-'], ['Account the card spends from', `${d.accountNumber} (${d.currency})`], ['Requested on', fmtDate(d.requestedAt)],
    ], { labelWidth: 190 });
    section(doc, 'Card requested');
    kv(doc, [
      ['Card type', d.cardType === 'VIRTUAL' ? 'Virtual Tatmaq QR card (shown in the app)' : 'Physical Tatmaq QR card (printed by Tatmaq)'], ['Name on card', d.holderName],
      ['Issue fee disclosed before you applied', d.feeAmount > 0 ? `${money(d.feeAmount, d.currency)}, charged to the account above` : 'Free'], ...(d.replaces ? ([['Replaces card', d.replaces]] as Array<[string, string]>) : []),
    ], { labelWidth: 190 });
    section(doc, 'How cards work');
    const points = [
      'Your card is Tatmaq\'s own QR card. It is not a Visa or Mastercard card and has no card number, chip or magnetic stripe. It has a code, printed on it and held in its QR, and it works only at Tatmaq merchants and branches.',
      'Your Tatmaq PIN authorises every payment. Keep it secret: Tatmaq never asks for it.',
      'The card spends only what is available in the linked account. You can freeze and unfreeze it, set spending limits and report it lost at any time in the app.',
      'Report a lost or stolen card immediately. Replacement fees, if any, are shown before you confirm.',
      'Use of the card is subject to Tatmaq\'s customer terms and conditions.',
    ];
    points.forEach((t, i) => { doc.fillColor(INK).font('Helvetica').fontSize(9.5).text(`${i + 1}. ${t}`, 50, doc.y, { width: 495 }); doc.moveDown(0.3); });
    section(doc, 'Acknowledgement');
    doc.fillColor(INK).font('Helvetica').fontSize(9.5).text(`This application was made electronically by the customer, signed in with their password and confirmed against terms version ${d.termsVersion}.`, 50, doc.y, { width: 495 });
  });
}

// ----------------------------------------------------------------------------- loan statement

export interface LoanStatementData {
  reference: string;
  asOf: string;
  customerName: string;
  customerNumber: string | null;
  loanReference: string;
  productName: string;
  accountNumber: string;
  currency: Currency;
  status: string;
  principal: number;
  adminFee: number;
  monthlyRateBps: number;
  termMonths: number;
  instalment: number;
  aprBps: number;
  disbursedOn: string;
  maturityDate: string;
  principalOutstanding: number;
  daysPastDue: number;
  arrearsBucket: string;
  totalRepaid: number;
  principalRepaid: number;
  interestPaid: number;
  settlementToday: number | null;
  schedule: Array<{ no: number; dueDate: string; principalDue: number; interestDue: number; principalPaid: number; interestPaid: number; status: string }>;
  repayments: Array<{ reference: string; paidAt: Date | string; amount: number; principalPart: number; interestPart: number; type: string }>;
  simulated: boolean;
  generatedAt: Date;
}

export function renderLoanStatement(d: LoanStatementData): Promise<Buffer> {
  return render({ title: 'Loan statement', reference: d.reference, generatedAt: d.generatedAt, simulated: d.simulated }, (doc) => {
    kv(doc, [['Borrower', d.customerName], ['Customer ID', d.customerNumber ?? '-'], ['Loan', `${d.loanReference} - ${d.productName}`], ['Paid into account', d.accountNumber], ['Statement as at', d.asOf], ['Status', d.status.replace(/_/g, ' ')]]);
    section(doc, 'Loan terms');
    kv(doc, [
      ['Amount borrowed', money(d.principal, d.currency)], ['Interest', `${d.monthlyRateBps / 100}% per month on the reducing balance`], ['One-off admin fee', money(d.adminFee, d.currency)],
      ['Term', `${d.termMonths} monthly instalments of ${money(d.instalment, d.currency)}`], ['Effective annual rate (APR)', `${(d.aprBps / 100).toFixed(1)}% per year`], ['Paid out on', d.disbursedOn], ['Final instalment due', d.maturityDate],
    ], { labelWidth: 190 });
    section(doc, 'Where the loan stands');
    kv(doc, [
      ['Principal still owed', money(d.principalOutstanding, d.currency)], ['Total repaid so far', money(d.totalRepaid, d.currency)], ['Of which principal', money(d.principalRepaid, d.currency)], ['Of which interest', money(d.interestPaid, d.currency)],
      ['Days overdue', d.daysPastDue > 0 ? `${d.daysPastDue} days (${d.arrearsBucket.toLowerCase()})` : 'None. The loan is up to date'],
      ...(d.settlementToday !== null ? ([['To settle in full today', money(d.settlementToday, d.currency)]] as Array<[string, string]>) : []),
    ], { labelWidth: 190 });
    section(doc, 'Repayment schedule');
    table(
      doc,
      [{ title: 'No.', width: 30 }, { title: 'Due date', width: 72 }, { title: 'Principal due', width: 82, align: 'right' }, { title: 'Interest due', width: 78, align: 'right' }, { title: 'Paid', width: 82, align: 'right' }, { title: 'Status', width: 151 }],
      d.schedule.map((r) => [String(r.no), r.dueDate, money(r.principalDue, d.currency), money(r.interestDue, d.currency), money(r.principalPaid + r.interestPaid, d.currency), r.status.replace(/_/g, ' ').toLowerCase()]),
    );
    section(doc, 'Payments received');
    if (!d.repayments.length) doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('No payments have been received yet.', 50, doc.y);
    else {
      table(
        doc,
        [{ title: 'Reference', width: 110 }, { title: 'Date', width: 105 }, { title: 'Amount', width: 80, align: 'right' }, { title: 'Principal', width: 80, align: 'right' }, { title: 'Interest', width: 80, align: 'right' }, { title: 'Type', width: 40 }],
        d.repayments.map((r) => [r.reference, fmtDate(r.paidAt).replace(' CAT', ''), money(r.amount, d.currency), money(r.principalPart, d.currency), money(r.interestPart, d.currency), r.type.slice(0, 5).toLowerCase()]),
      );
    }
    doc.moveDown(0.8);
    doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text('Interest is charged on the reducing balance only and can never exceed the amount borrowed. You may settle early and pay interest only up to the day you settle.', 50, doc.y, { width: 495 });
  });
}

// ----------------------------------------------------------------------------- Tatmaq QR cards

export interface QrCardData {
  holderName: string;
  /** The 12 character public code. */
  code: string;
  expiryMonth: number;
  expiryYear: number;
  reference: string;
  /** What the QR holds: the site's address for this card. */
  address: string;
  simulated: boolean;
}

/**
 * The size and text for one line that must fit a width. The type shrinks first, down to a floor; only a name that still cannot fit is cut
 * short, with an ellipsis. (A long name must never wrap into the text below it, and real names are longer than demo ones.)
 */
export function fitLine(measure: (text: string, size: number) => number, text: string, maxWidth: number, size: number, floor: number): { size: number; text: string } {
  let s = size;
  while (s > floor && measure(text, s) > maxWidth) s = Math.max(floor, s - 0.25);
  if (measure(text, s) <= maxWidth) return { size: s, text };
  let t = text;
  while (t.length > 1 && measure(`${t.trimEnd()}…`, s) > maxWidth) t = t.slice(0, -1);
  return { size: s, text: `${t.trimEnd()}…` };
}

/**
 * A print-ready Tatmaq QR card: front and back, each a standard card (CR80, 85.6 x 54 mm). Everything is vector, including the QR, so it
 * prints sharply on any card printer. The card has no card number, chip or stripe and says plainly that it is not a Visa or Mastercard.
 */
export function renderQrCard(d: QrCardData): Promise<Buffer> {
  const W = 242.65;
  const H = 153.07;
  const NAVY = '#0C213F';
  const doc = new PDFDocument({ size: [W, H], margin: 0, info: { Title: `Tatmaq QR card ${d.reference}`, Author: 'Tatmaq', Subject: d.reference } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const spaced = d.code.replace(/(.{4})(?=.)/g, '$1 ');
  const valid = `${String(d.expiryMonth).padStart(2, '0')}/${String(d.expiryYear).slice(-2)}`;
  const mark = () => {
    if (!d.simulated) return;
    doc.save().rotate(-24, { origin: [W / 2, H / 2] }).fillColor('#DC2626').fillOpacity(0.16).font('Helvetica-Bold').fontSize(26).text('SIMULATED', 0, H / 2 - 14, { width: W, align: 'center', lineBreak: false }).restore();
    doc.fillOpacity(1);
  };

  // ---- front
  doc.rect(0, 0, W, H).fill(NAVY);
  doc.roundedRect(5, 5, W - 10, H - 10, 6).lineWidth(0.8).strokeColor(GOLD).stroke();
  doc.rect(15, 14, 22, 22).fill(BRAND);
  doc.fillColor('#FFFFFF').font('Times-Bold').fontSize(15).text('T', 22.5, 17.5, { lineBreak: false });
  doc.rect(19, 32, 14, 1).fill(GOLD);
  doc.fillColor('#FFFFFF').font('Times-Bold').fontSize(14).text('TATMAQ', 43, 15, { lineBreak: false, characterSpacing: 1.4 });
  doc.fillColor(GOLD).font('Helvetica-Bold').fontSize(5.5).text('BANK LIMITED', 43, 31, { lineBreak: false, characterSpacing: 1.8 });
  doc.fillColor(GOLD).font('Helvetica-Bold').fontSize(6.5).text('QR CARD', W - 74, 19, { width: 60, align: 'right', lineBreak: false, characterSpacing: 2 });

  const qr = QRCode.create(d.address, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  // The white panel is the QR's quiet zone, four modules on every side as the standard asks. The card is dark, so a thinner margin makes
  // phone cameras struggle to find the corners.
  const box = 80;
  const unit = box / (n + 8);
  const quiet = 4 * unit;
  doc.roundedRect(15, 48, box, box, 3).fill('#FFFFFF');
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.modules.get(r, c)) doc.rect(15 + quiet + c * unit, 48 + quiet + r * unit, unit + 0.15, unit + 0.15).fill('#000000');
  const textX = 15 + box + 12;

  const label = (text: string, y: number) => doc.fillColor('#9AA7BB').font('Helvetica').fontSize(5.2).text(text, textX, y, { lineBreak: false, characterSpacing: 1 });
  label('CARD CODE', 54);
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(11.5).text(spaced, textX, 62, { lineBreak: false, characterSpacing: 1 });
  label('VALID THRU', 84);
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(11).text(valid, textX, 92, { lineBreak: false });
  label('CARD HOLDER', 110);
  const name = fitLine((t, size) => doc.font('Times-Bold').fontSize(size).widthOfString(t), d.holderName.toUpperCase(), W - textX - 14, 10.5, 6.5);
  doc.fillColor('#FFFFFF').font('Times-Bold').fontSize(name.size).text(name.text, textX, 118 + (10.5 - name.size) * 0.4, { lineBreak: false });
  doc.fillColor(GOLD).font('Helvetica').fontSize(5.2).text('Scan at a Tatmaq QR merchant. Your PIN is required.', 15, H - 17, { width: W - 30, lineBreak: false, characterSpacing: 0.3 });
  mark();

  // ---- back
  doc.addPage({ size: [W, H], margin: 0 });
  doc.rect(0, 0, W, H).fill('#F8F5EE');
  doc.roundedRect(5, 5, W - 10, H - 10, 6).lineWidth(0.8).strokeColor(GOLD).stroke();
  doc.fillColor(NAVY).font('Times-Bold').fontSize(10).text('TATMAQ BANK LIMITED', 16, 15, { lineBreak: false, characterSpacing: 1.2 });
  doc.rect(16, 29, 40, 1).fill(GOLD);
  const body = [
    ['This card is issued by Tatmaq Bank Limited. It works only at Tatmaq QR merchants and Tatmaq branches.', false],
    ['It is not a Visa or Mastercard card and has no card number, chip or magnetic stripe.', false],
    ['Every payment needs your Tatmaq PIN. Never tell your PIN to anyone.', true],
    ['Lost, stolen or found? Freeze the card in the Tatmaq app, or return it to any Tatmaq branch.', false],
  ] as const;
  let y = 38;
  for (const [text, bold] of body) {
    doc.fillColor(NAVY).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(6.4).text(text, 16, y, { width: W - 32 });
    y = doc.y + 4;
  }
  doc.fillColor('#5A6B85').font('Helvetica').fontSize(5.6).text(`${d.address.replace(/\/c\/.*$/, '')}   |   ${d.reference}`, 16, H - 21, { width: W - 32, lineBreak: false });
  mark();

  doc.end();
  return done;
}
