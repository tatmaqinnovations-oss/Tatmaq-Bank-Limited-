import { Tx, one, pool, query } from '../db/pool';
import { notFound } from '../lib/errors';
import { Actor } from '../types';
import { renderAccountOpeningForm, renderCardApplication, renderLegalDocument } from './pdf';
import { storeDocument } from './documents';
import { currentLegal } from './legalDocs';
import { isSimulation } from './settings';

/** The published terms or privacy notice as a PDF. Public, because customers must be able to read them before they sign up. */
export async function legalPdf(slug: 'terms' | 'privacy') {
  const doc = (await currentLegal(pool))[slug];
  if (!doc) throw notFound('Document not found');
  const buffer = await renderLegalDocument({
    title: doc.title, reference: `${slug === 'terms' ? 'TC' : 'PN'}-${doc.version}`, version: doc.version, status: doc.status, intro: doc.intro, sections: doc.sections,
    simulated: await isSimulation(pool), generatedAt: new Date(),
  });
  return { filename: `tatmaq-${slug}-${doc.version}.pdf`, buffer };
}

/**
 * On approval the customer's file receives an account opening form (their details, the accounts opened and the electronic acceptance of the
 * terms) and a copy of the terms they accepted. Both are stored encrypted and appear in the customer's Documents.
 */
export async function generateOnboardingDocuments(tx: Tx, customerId: number, approver: Actor, accounts: Array<{ id: number; accountNumber: string; currency: 'USD' | 'ZWG' }>) {
  const c = await one<any>(tx, 'SELECT * FROM customers WHERE id = $1', [customerId]);
  if (!c) throw notFound('Customer not found');
  const sig = await one<any>(tx, `SELECT typed_name, signed_at, ip, subject_type FROM signatures WHERE subject_type LIKE 'TERMS%' AND subject_id = $1 ORDER BY id LIMIT 1`, [customerId]);
  const approverName = await one<{ full_name: string }>(tx, 'SELECT full_name FROM employees WHERE user_id = $1', [approver.userId]);
  const simulated = await isSimulation(tx);
  const generatedAt = new Date();
  const opened = await query<any>(tx, `SELECT account_number, currency, category, opened_on FROM accounts WHERE id = ANY($1::bigint[]) ORDER BY id`, [accounts.map((a) => a.id)]);

  const form = await renderAccountOpeningForm({
    reference: `AOF-${c.customer_number}`, customerNumber: c.customer_number, customerType: c.type, fullName: c.full_name, dateOfBirth: c.date_of_birth, nationalId: c.national_id,
    idDocumentType: c.id_document_type ?? 'NATIONAL_ID', phone: c.phone, email: c.email, address: c.address, nextOfKin: c.next_of_kin, business: c.business, employment: c.employment,
    accounts: opened.map((a) => ({ accountNumber: a.account_number, currency: a.currency, category: a.category, openedOn: a.opened_on })),
    verificationLevel: String(c.kyc_tier).replace('TIER', 'Tier '), approvedBy: approverName?.full_name ?? approver.label, approvedAt: generatedAt,
    terms: sig ? { version: sig.subject_type.replace(/^TERMS_/, ''), acceptedAt: sig.signed_at, typedName: sig.typed_name, ip: sig.ip } : null, simulated, generatedAt,
  });
  await storeDocument(tx, { kind: 'ACCOUNT_OPENING', customerId, relatedType: 'customer', relatedId: customerId, filename: `account-opening-${c.customer_number}.pdf`, data: form, uploadedBy: approver.userId, generated: true });

  const { terms: doc } = await currentLegal(tx);
  const terms = await renderLegalDocument({
    title: doc.title, reference: `TC-${doc.version}`, version: doc.version, status: doc.status, intro: doc.intro, sections: doc.sections, simulated, generatedAt,
  });
  await storeDocument(tx, { kind: 'TERMS', customerId, relatedType: 'customer', relatedId: customerId, filename: `terms-and-conditions-${doc.version}.pdf`, data: terms, uploadedBy: approver.userId, generated: true });
}

/** A card application form is filed for every card request, with the fee that was disclosed. */
export async function generateCardApplication(tx: Tx, cardId: number, actor: Actor) {
  const c = await one<any>(
    tx,
    `SELECT cd.*, cu.full_name, cu.customer_number, a.account_number, a.currency, r.reference AS replaces_ref
       FROM cards cd JOIN customers cu ON cu.id = cd.customer_id JOIN accounts a ON a.id = cd.account_id LEFT JOIN cards r ON r.id = cd.replaces_card_id WHERE cd.id = $1`,
    [cardId],
  );
  if (!c) throw notFound('Card not found');
  const generatedAt = new Date();
  const pdf = await renderCardApplication({
    reference: `CAF-${c.reference}`, customerName: c.full_name, customerNumber: c.customer_number, accountNumber: c.account_number, currency: c.currency, cardType: c.card_type,
    holderName: c.holder_name, feeAmount: c.fee_amount, replaces: c.replaces_ref, requestedAt: c.requested_at, termsVersion: (await currentLegal(tx)).terms.version, simulated: await isSimulation(tx), generatedAt,
  });
  await storeDocument(tx, { kind: 'CARD_APPLICATION', customerId: c.customer_id, relatedType: 'card', relatedId: cardId, filename: `card-application-${c.reference}.pdf`, data: pdf, uploadedBy: actor.userId, generated: true });
}
