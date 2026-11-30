import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, query, withTx } from '../src/db/pool';
import { COUNSEL_TERMS_TEXT, COUNSEL_TERMS_VERSION } from '../src/content/counselTerms';
import { sha256 } from '../src/lib/crypto';
import { verifyAuditChain } from '../src/services/audit';
import { updateGateEvidence } from '../src/services/gate';
import { currentLegal, publishedLegal, termsApproved } from '../src/services/legalDocs';
import { legalForEditing, parseLegalText, publishCounselWording, publishLegal, renderLegalText } from '../src/services/legalPublish';
import { getSetting } from '../src/services/settings';
import { Actor, NO_CTX } from '../src/types';
import { bootstrap, goLive, makeStaff } from './helpers';

/**
 * Counsel's wording of the terms ships with a release and is published once on an installation that is online but not live and has published
 * nothing of its own. It does not approve itself: the pages stay a draft until a Super Administrator records counsel's approval.
 */
describe("counsel's wording of the terms, published by a release", () => {
  let admin: Actor;
  const run = () => withTx((tx) => publishCounselWording(tx));

  beforeAll(async () => {
    await bootstrap('SETUP');
    admin = await makeStaff('Owner', ['SUPER_ADMIN']);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('is kept exactly as it was supplied', () => {
    expect(COUNSEL_TERMS_VERSION).toBe('2026.2');
    expect(sha256(COUNSEL_TERMS_TEXT)).toBe('7a94dc2c96cb1d81e684778e5972de1a60383b58adfe4a48cd2257f17d817aa0'); // any edit to the wording changes this
    const doc = parseLegalText(COUNSEL_TERMS_TEXT);
    expect(doc.sections).toHaveLength(19);
    expect(doc.sections.map((s) => s.heading.split('.')[0])).toEqual(Array.from({ length: 19 }, (_, i) => String(i + 1)));
    expect(COUNSEL_TERMS_TEXT.replace(/## /g, '').split(/\s+/).filter(Boolean)).toHaveLength(2914); // the same 2,914 words as counsel's PDF
    const first = doc.sections[0]!.paragraphs[0]!;
    expect(first).toContain('haisati ya yatombotanga registration with the Reserve Bank of Zimbabwe');
    expect(first).toContain('Tatmaq haisi a microfinance institution.');
    expect(first).toContain('haipi ma services e microfinance institution.');
    expect(COUNSEL_TERMS_VERSION).not.toMatch(/draft/i); // a version called draft can never be approved
    expect(COUNSEL_TERMS_TEXT).not.toMatch(/\bdraft\b/i); // and nothing in the wording calls itself one (an overdraft is fine)
  });

  it('is published once, with the privacy notice as it reads today, and is still marked as a draft', async () => {
    expect(await publishedLegal(pool)).toBeNull();
    expect(await run()).toBe('2026.2');
    const legal = await currentLegal(pool);
    expect(legal.terms.version).toBe('2026.2');
    expect(legal.terms.sections).toHaveLength(19);
    expect(legal.terms.sections[0]!.paragraphs[0]).toContain('Tatmaq haisi a microfinance institution.');
    expect(legal.privacy.version).toBe('2026.2');
    expect(legal.privacy.sections).toHaveLength(11);
    expect(legal.terms.status).toMatch(/DRAFT/); // nobody has approved it yet, and the platform cannot do that for anyone
    const editing = await legalForEditing(pool);
    expect(editing.published).toBe(true);
    expect(editing.approved).toBe(false);
    expect(editing.publishedBy).toContain('wording supplied by the owner as counsel');
    // What is published is what the text says, not a rewrite of it.
    expect(renderLegalText(legal.terms)).toBe(COUNSEL_TERMS_TEXT);
  });

  it('is approved only when a Super Administrator records counsel\'s approval of that exact version', async () => {
    const gate = () => getSetting(pool, 'regulatory.gate');
    expect(termsApproved(await gate(), '2026.2')).toBe(false);
    await withTx((tx) => updateGateEvidence(tx, { termsApprovedByLegal: true, approvedTermsVersion: '2026.1' }, admin, NO_CTX));
    expect(termsApproved(await gate(), '2026.2')).toBe(false); // approval of another version does not carry over
    await withTx((tx) => updateGateEvidence(tx, { termsApprovedByLegal: true, approvedTermsVersion: '2026.2' }, admin, NO_CTX));
    expect(termsApproved(await gate(), '2026.2')).toBe(true);
    expect((await currentLegal(pool)).terms.status).toMatch(/APPROVED/);
  });

  it('leaves a record in the audit trail, and the trail still verifies', async () => {
    const rows = await query<{ actor_label: string; summary: string }>(pool, `SELECT actor_label, summary FROM audit_logs WHERE action = 'LEGAL_PUBLISHED'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_label).toContain('Tatmaq release of 30 November 2026');
    expect(rows[0]!.summary).toContain('version 2026.2');
    expect((await verifyAuditChain(pool)).valid).toBe(true);
  });

  it('does nothing a second time', async () => {
    const before = await publishedLegal(pool);
    expect(await run()).toBeNull();
    expect(await publishedLegal(pool)).toEqual(before);
  });

  it('never replaces wording that someone published themselves', async () => {
    await bootstrap('SETUP');
    const owner = await makeStaff('Owner Two', ['SUPER_ADMIN']);
    const own = renderLegalText((await currentLegal(pool)).terms);
    const privacy = renderLegalText((await currentLegal(pool)).privacy);
    await withTx((tx) => publishLegal(tx, { version: '2026.9', terms: own, privacy }, owner, NO_CTX));
    expect(await run()).toBeNull();
    expect((await publishedLegal(pool))!.version).toBe('2026.9');
  });

  it('does nothing in the demo, and nothing on a live installation, where the terms change only with a second person\'s approval', async () => {
    await bootstrap(); // SIMULATION
    expect(await run()).toBeNull();
    expect(await publishedLegal(pool)).toBeNull();
    await bootstrap('SETUP');
    await goLive();
    expect(await run()).toBeNull();
    expect(await publishedLegal(pool)).toBeNull();
  });
});
