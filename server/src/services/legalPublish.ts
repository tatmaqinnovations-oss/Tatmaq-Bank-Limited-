import { Db, Tx } from '../db/pool';
import { badRequest, conflict } from '../lib/errors';
import { Actor, NO_CTX, RequestCtx, SYSTEM_ACTOR } from '../types';
import { audit } from './audit';
import { createApprovalRequest, registerApprovalType } from './approvals';
import { currentLegal, termsApproved, publishedLegal, type PublishedLegal } from './legalDocs';
import { getMode, getSetting, setSetting } from './settings';
import type { LegalSection } from '../content/legal';
import { COUNSEL_TERMS_PUBLISHER, COUNSEL_TERMS_TEXT, COUNSEL_TERMS_VERSION } from '../content/counselTerms';

/**
 * Publishing counsel's wording without touching code. People paste the approved text into two boxes. A line starting with "## " begins a
 * section; blank lines separate paragraphs; text before the first heading is the introduction. The same format is what the editor shows,
 * so the built-in draft can be copied out, corrected and published.
 */
export function parseLegalText(text: string): { intro: string; sections: LegalSection[] } {
  const intro: string[] = [];
  const sections: LegalSection[] = [];
  let current: LegalSection | null = null;
  let lines: string[] = [];
  const flush = () => {
    const paragraph = lines.join(' ').trim();
    if (paragraph) (current ? current.paragraphs : intro).push(paragraph);
    lines = [];
  };
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const heading = raw.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      flush();
      current = { heading: heading[1]!, paragraphs: [] };
      sections.push(current);
    } else if (raw.trim() === '') flush();
    else lines.push(raw.trim());
  }
  flush();
  return { intro: intro.join(' '), sections };
}

export function renderLegalText(doc: { intro: string; sections: LegalSection[] }): string {
  return [doc.intro, ...doc.sections.map((s) => `## ${s.heading}\n\n${s.paragraphs.join('\n\n')}`)].join('\n\n') + '\n';
}

function checked(label: string, text: string) {
  if (text.length > 80_000) throw badRequest(`The ${label} is too long`, 'LEGAL_TOO_LONG');
  const doc = parseLegalText(text);
  if (!doc.intro) throw badRequest(`The ${label} needs an introduction before its first "## " heading`, 'LEGAL_FORMAT');
  if (!doc.sections.length) throw badRequest(`The ${label} needs at least one section. Start each with a line like "## 1. Opening an account".`, 'LEGAL_FORMAT');
  const empty = doc.sections.find((s) => !s.paragraphs.length);
  if (empty) throw badRequest(`The ${label} section "${empty.heading}" has no text`, 'LEGAL_FORMAT');
  return doc;
}

export interface PublishInput { version: string; terms: string; privacy: string }

export function validatePublish(input: PublishInput) {
  const version = input.version.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,29}$/.test(version)) throw badRequest('Give the version a short name such as 2026.2 (letters, numbers, dots and dashes)', 'LEGAL_VERSION');
  if (/draft/i.test(version)) throw badRequest('A version called "draft" cannot be approved. Choose the name counsel gave the final wording.', 'LEGAL_VERSION');
  return { version, terms: checked('terms', input.terms), privacy: checked('privacy notice', input.privacy) };
}

/** Where the editor starts: the wording that is published now (or the built-in draft), in the text format above. */
export async function legalForEditing(db: Db) {
  const [legal, pub, g, mode] = await Promise.all([currentLegal(db), publishedLegal(db), getSetting(db, 'regulatory.gate'), getMode(db)]);
  return {
    version: legal.terms.version,
    published: !!pub,
    status: legal.terms.status,
    approved: termsApproved(g, legal.terms.version),
    publishedAt: pub?.publishedAt ?? null,
    publishedBy: pub?.publishedBy ?? null,
    terms: renderLegalText(legal.terms),
    privacy: renderLegalText(legal.privacy),
    // After go-live, changing what customers agreed to needs a second Super Administrator.
    needsApproval: mode === 'PRODUCTION',
  };
}

async function apply(tx: Tx, input: PublishInput, actor: Actor, ctx: RequestCtx) {
  const { version, terms, privacy } = validatePublish(input);
  const before = await publishedLegal(tx);
  const next: PublishedLegal = { version, terms, privacy, publishedAt: new Date().toISOString(), publishedBy: actor.label };
  await setSetting(tx, 'legal.published', next, actor.userId > 0 ? actor.userId : null); // a release has no user row to point at
  await audit(tx, { actor, ctx, action: 'LEGAL_PUBLISHED', entityType: 'settings', entityId: 'legal.published', summary: `Customer terms and privacy notice published as version ${version}`, before: { version: before?.version ?? 'built-in draft' }, after: { version } });
  return { version };
}

/**
 * Puts counsel's wording of the terms (content/counselTerms.ts) on an installation that is online but not yet live and has published nothing of
 * its own, so the owner does not have to paste it in. The privacy notice goes out as the built-in text reads today, because counsel's file held
 * the terms only. Nothing is approved by this: the pages stay marked as a draft until a Super Administrator records counsel's approval of this
 * version under Go live. Returns the version it published, or null when it did nothing (already published, demo, or live).
 */
export async function publishCounselWording(tx: Tx): Promise<string | null> {
  if ((await getMode(tx)) !== 'SETUP') return null; // never changes what live customers agreed to, and the demo has its own text
  if (await publishedLegal(tx)) return null; // anything people published themselves wins
  const draft = await currentLegal(tx); // nothing is published, so this is the built-in text, built from the facts recorded now
  const actor: Actor = { ...SYSTEM_ACTOR, label: COUNSEL_TERMS_PUBLISHER };
  return (await apply(tx, { version: COUNSEL_TERMS_VERSION, terms: COUNSEL_TERMS_TEXT, privacy: renderLegalText(draft.privacy) }, actor, NO_CTX)).version;
}

/** Publishes now before go-live; after go-live it becomes a request that a different Super Administrator must approve. */
export async function publishLegal(tx: Tx, input: PublishInput, actor: Actor, ctx: RequestCtx): Promise<{ status: 'PUBLISHED'; version: string } | { status: 'PENDING_APPROVAL'; reference: string }> {
  validatePublish(input);
  if ((await getMode(tx)) === 'PRODUCTION') {
    const req = await createApprovalRequest(tx, { type: 'LEGAL_PUBLISH', title: `Publish customer terms and privacy notice version ${input.version.trim()}`, payload: { version: input.version.trim(), terms: input.terms, privacy: input.privacy } }, actor, ctx);
    return { status: 'PENDING_APPROVAL', reference: req.reference };
  }
  return { status: 'PUBLISHED', ...(await apply(tx, input, actor, ctx)) };
}

registerApprovalType('LEGAL_PUBLISH', {
  createPermission: 'settings.manage',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    if ((await getMode(tx)) !== 'PRODUCTION') throw conflict('This request only applies to a live installation', 'BAD_STATE');
    return apply(tx, req.payload as PublishInput, approver, ctx);
  },
});

