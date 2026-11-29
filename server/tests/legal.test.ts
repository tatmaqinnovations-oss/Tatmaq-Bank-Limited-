import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { one, pool, withTx } from '../src/db/pool';
import { createApp } from '../src/app';
import { decideApproval } from '../src/services/approvals';
import { legalPdf } from '../src/services/forms';
import { currentLegal } from '../src/services/legalDocs';
import { legalForEditing, parseLegalText, publishLegal, renderLegalText, validatePublish } from '../src/services/legalPublish';
import { Actor, NO_CTX } from '../src/types';
import { Client } from './client';
import { bootstrap, goLive, makeStaff } from './helpers';

const FINAL = {
  version: '2026.2',
  terms: 'The agreement between Tatmaq Bank Limited and you.\n\n## 1. Your account\n\nWe open it once we have checked who you are.\n\nYou keep your details up to date.\n\n## 2. Complaints\n\nTell us first.\n',
  privacy: 'What we do with your information.\n\n## 1. What we collect\n\nWhat you tell us when you apply.\n',
};

let admin: Actor;
let second: Actor;
let server: Server;
let base: string;

describe('publishing counsel\'s wording', () => {
  beforeAll(async () => {
    await bootstrap('SETUP');
    admin = await makeStaff('Legal Admin', ['SUPER_ADMIN']);
    second = await makeStaff('Second Admin', ['SUPER_ADMIN']);
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  it('reads and writes the plain format people paste in', () => {
    const doc = parseLegalText('Intro line one\nstill the intro.\n\n## 1. First\n\nPara one\nwraps here.\n\nPara two.\n\n## 2. Second\n\nOnly paragraph.\n');
    expect(doc).toEqual({ intro: 'Intro line one still the intro.', sections: [{ heading: '1. First', paragraphs: ['Para one wraps here.', 'Para two.'] }, { heading: '2. Second', paragraphs: ['Only paragraph.'] }] });
    expect(parseLegalText(renderLegalText(doc))).toEqual(doc);
    expect(parseLegalText('Windows\r\n\r\n## 1. Line endings\r\n\r\nWork too.\r\n').sections[0]!.paragraphs).toEqual(['Work too.']);
  });

  it('starts the editor from the built-in draft, which survives a round trip', async () => {
    const start = await legalForEditing(pool);
    expect(start).toMatchObject({ published: false, approved: false, needsApproval: false });
    expect(start.version).toContain('draft');
    const draft = (await currentLegal(pool)).terms;
    expect(parseLegalText(start.terms)).toEqual({ intro: draft.intro, sections: draft.sections });
  });

  it('refuses wording that cannot be used, and says why', () => {
    const v = (patch: object) => () => validatePublish({ ...FINAL, ...patch });
    expect(v({ version: '2026.1-draft' })).toThrow(/draft/);
    expect(v({ version: 'x' })).toThrow(/short name/);
    expect(v({ version: 'has spaces' })).toThrow(/short name/);
    expect(v({ terms: '## 1. No introduction\n\nText.' })).toThrow(/introduction/);
    expect(v({ privacy: 'Only an introduction.' })).toThrow(/at least one section/);
    expect(v({ terms: 'Intro.\n\n## 1. Empty section\n\n## 2. Fine\n\nText.' })).toThrow(/has no text/);
    expect(v({ terms: `Intro.\n\n## 1. Huge\n\n${'x'.repeat(80_001)}` })).toThrow(/too long/);
    expect(validatePublish(FINAL).version).toBe('2026.2');
  });

  it('publishes at once before go-live, shows it everywhere customers read it, and records who did it', async () => {
    expect(await withTx((tx) => publishLegal(tx, FINAL, admin, NO_CTX))).toEqual({ status: 'PUBLISHED', version: '2026.2' });
    const legal = await currentLegal(pool);
    expect(legal.terms.version).toBe('2026.2');
    expect(legal.terms.sections).toHaveLength(2);
    expect(legal.privacy.sections[0]!.heading).toBe('1. What we collect');
    expect(await legalForEditing(pool)).toMatchObject({ published: true, publishedBy: 'Legal Admin', approved: false, version: '2026.2' });
    expect(await one(pool, `SELECT 1 FROM audit_logs WHERE action = 'LEGAL_PUBLISHED' AND summary LIKE '%2026.2%'`)).toBeTruthy();

    const page = await new Client(base).call('GET', '/api/public/legal/terms');
    expect(page.data).toMatchObject({ version: '2026.2', intro: 'The agreement between Tatmaq Bank Limited and you.' });
    const pdf = await legalPdf('terms');
    expect(pdf.filename).toContain('2026.2');
    expect(pdf.buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('asks a second Super Administrator once the installation is live', async () => {
    await goLive();
    expect((await legalForEditing(pool)).needsApproval).toBe(true);
    const next = { ...FINAL, version: '2026.3', terms: FINAL.terms.replace('Tell us first.', 'Tell us first, then the Reserve Bank.') };
    const asked = await withTx((tx) => publishLegal(tx, next, admin, NO_CTX));
    expect(asked).toMatchObject({ status: 'PENDING_APPROVAL', reference: expect.stringMatching(/^APR-/) });
    expect((await currentLegal(pool)).terms.version).toBe('2026.2'); // nothing changed yet

    const pending = await one<any>(pool, `SELECT id FROM approval_requests WHERE type = 'LEGAL_PUBLISH' AND status = 'PENDING'`);
    await expect(decideApproval(pending.id, 'APPROVE', '', admin, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    await decideApproval(pending.id, 'APPROVE', 'Checked against counsel\'s letter', second, NO_CTX);
    const live = await currentLegal(pool);
    expect(live.terms.version).toBe('2026.3');
    expect(live.terms.sections[1]!.paragraphs[0]).toBe('Tell us first, then the Reserve Bank.');
  });
});
