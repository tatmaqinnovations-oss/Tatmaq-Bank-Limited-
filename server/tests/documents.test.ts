import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query } from '../src/db/pool';
import { NO_CTX, Actor } from '../src/types';
import { readDocumentUnchecked } from '../src/services/documents';
import { legalPdf } from '../src/services/forms';
import { currentLegal, termsHash } from '../src/services/legalDocs';
import { TERMS_VERSION } from '../src/content/legal';
import { approveCard, replaceCard, requestCard } from '../src/services/cards';
import { acknowledgementRows } from '../src/services/statements';
import { bootstrap, deposit, makeCustomer, makeStaff } from './helpers';

let officer: Actor, fin1: Actor;
let ada: Awaited<ReturnType<typeof makeCustomer>>;

const isPdf = (b: Buffer) => b.subarray(0, 5).toString() === '%PDF-';

describe('customer documents', () => {
  beforeAll(async () => {
    await bootstrap();
    officer = await makeStaff('Officer Banking', ['BANKING_ADMIN']);
    fin1 = await makeStaff('Finance One', ['FINANCE_OFFICER']);
    ada = await makeCustomer('Ada Documents', officer);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('files an account opening form and a copy of the terms when an account is approved', async () => {
    const docs = await query<any>(pool, `SELECT id, kind, retention_until, is_simulated FROM documents WHERE customer_id = $1 AND kind IN ('ACCOUNT_OPENING','TERMS') ORDER BY kind`, [ada.customerId]);
    expect(docs.map((d) => d.kind)).toEqual(['ACCOUNT_OPENING', 'TERMS']);
    for (const d of docs) {
      const stored = await readDocumentUnchecked(d.id); // decrypts and verifies the stored hash
      expect(isPdf(stored.data)).toBe(true);
      expect(stored.data.length).toBeGreaterThan(1500);
      expect(d.retention_until).toBeTruthy();
      expect(d.is_simulated).toBe(true);
    }
  });

  it('records the electronic acceptance of the terms with their version and a hash of the exact text', async () => {
    const sig = await one<any>(pool, `SELECT * FROM signatures WHERE subject_type LIKE 'TERMS%' AND subject_id = $1`, [ada.customerId]);
    expect(sig.subject_type).toBe(`TERMS_${TERMS_VERSION}`);
    expect(sig.method).toBe('ACCEPTANCE');
    expect(sig.typed_name).toBe('Ada Documents');
    expect(sig.doc_sha256).toBe(termsHash((await currentLegal(pool)).terms));
  });

  it('publishes the terms and the privacy notice as PDFs that anyone can read', async () => {
    for (const slug of ['terms', 'privacy'] as const) {
      const f = await legalPdf(slug);
      expect(isPdf(f.buffer)).toBe(true);
      expect(f.filename).toContain(TERMS_VERSION);
    }
  });

  it('files a card application for every card request, and a replacement costs the disclosed fee', async () => {
    await deposit(ada, 10_000, officer, fin1);
    const req = await requestCard({ accountId: ada.account.id, type: 'PHYSICAL' }, ada.actor, NO_CTX);
    const form = await one<any>(pool, `SELECT id FROM documents WHERE kind = 'CARD_APPLICATION' AND related_type = 'card' AND related_id = $1`, [req.id]);
    expect(isPdf((await readDocumentUnchecked(form.id)).data)).toBe(true);

    await approveCard(req.id, officer, NO_CTX);
    const out = await replaceCard(req.id, 'DAMAGED', ada.actor, NO_CTX);
    const old = await one<any>(pool, 'SELECT status FROM cards WHERE id = $1', [req.id]);
    expect(old.status).toBe('CLOSED');
    const fresh = await one<any>(pool, 'SELECT * FROM cards WHERE id = $1', [out.replacement.id]);
    expect(fresh.replaces_card_id).toBe(req.id);
    expect(fresh.fee_amount).toBe(300); // the CARD_REPLACE fee in the tariff
    const freshForm = await one<any>(pool, `SELECT 1 FROM documents WHERE kind = 'CARD_APPLICATION' AND related_id = $1`, [out.replacement.id]);
    expect(freshForm).toBeTruthy();
    await expect(replaceCard(req.id, 'DAMAGED', ada.actor, NO_CTX)).rejects.toMatchObject({ code: 'BAD_STATE' });
  });

  it('prints both acknowledgements on a cash withdrawal receipt', () => {
    const rows = acknowledgementRows({
      customer_ack: { typedName: 'Ada Documents', at: '2026-12-01T09:30:00Z' },
      officer_ack: { officer: 'Officer Banking', at: '2026-12-01T09:30:05Z', confirmedWithPin: true },
    });
    expect(rows.map((r) => r[0])).toEqual(['Customer acknowledgement', 'Officer acknowledgement']);
    expect(rows[0][1]).toContain('Ada Documents');
    expect(rows[1][1]).toContain('Officer Banking');
    expect(acknowledgementRows({})).toEqual([]); // electronic payouts have none
  });
});
