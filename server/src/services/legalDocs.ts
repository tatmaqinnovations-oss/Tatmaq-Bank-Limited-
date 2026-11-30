import { Db } from '../db/pool';
import { sha256 } from '../lib/crypto';
import { buildLegal, LEGAL_APPROVED_STATUS, LEGAL_STATUS, LegalDocument, LegalSection, TERMS_VERSION } from '../content/legal';
import { getMode, getSetting } from './settings';
import { institutionInfo } from './institution';

type Gate = Awaited<ReturnType<typeof getSetting<'regulatory.gate'>>>;

/** Counsel's own wording, published through the Go live page. It replaces the built-in draft word for word. */
export interface PublishedLegal {
  version: string;
  terms: { intro: string; sections: LegalSection[] };
  privacy: { intro: string; sections: LegalSection[] };
  publishedAt: string;
  publishedBy: string;
}

export const publishedLegal = (db: Db) => getSetting(db, 'legal.published');

/** The version name customers accept: counsel's published wording if there is one, otherwise the built-in draft. */
export async function currentTermsVersion(db: Db): Promise<string> {
  return (await publishedLegal(db))?.version ?? TERMS_VERSION;
}

/** Counsel has approved exactly the wording that is published now, and it is no longer a draft. */
export const termsApproved = (g: Gate, version: string) => g.termsApprovedByLegal && g.approvedTermsVersion === version && !/draft/i.test(version);

/** The terms and privacy notice as they read now. Built-in wording follows the installation's mode and authorisation; published wording is verbatim. */
export async function currentLegal(db: Db): Promise<{ terms: LegalDocument; privacy: LegalDocument }> {
  const mode = await getMode(db);
  const g = await getSetting(db, 'regulatory.gate');
  const pub = await publishedLegal(db);
  if (!pub) {
    const i = await institutionInfo(db);
    return buildLegal({ mode, approved: termsApproved(g, TERMS_VERSION), institution: { ...i, licence: i.licence ? { description: i.licence.description, reference: i.licence.reference } : null } });
  }
  const status = termsApproved(g, pub.version) ? LEGAL_APPROVED_STATUS : LEGAL_STATUS;
  return {
    terms: { slug: 'terms', title: 'Customer terms and conditions', version: pub.version, status, intro: pub.terms.intro, sections: pub.terms.sections },
    privacy: { slug: 'privacy', title: 'Privacy notice', version: pub.version, status, intro: pub.privacy.intro, sections: pub.privacy.sections },
  };
}

/** Hash of the exact text, recorded with each acceptance so it is always possible to show what a customer agreed to. */
export const termsHash = (doc: LegalDocument) => sha256(JSON.stringify({ version: doc.version, intro: doc.intro, sections: doc.sections }));
