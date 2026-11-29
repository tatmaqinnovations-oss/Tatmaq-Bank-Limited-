import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { config } from '../config';
import { Db, afterCommit, one, pool, query } from '../db/pool';
import { Currency } from '../lib/money';
import { AppError } from '../lib/errors';
import { newCardCode } from '../lib/cardcode';
import { getBusinessDate, isSimulation } from '../services/settings';

/**
 * Integration seams. Everything that touches real money, real messages or real cards goes through one of these interfaces, and each
 * answers according to the installation's mode:
 *
 *   SIMULATION   simulated outbox, payment channel and card issuer (demo only)
 *   otherwise    messages go to the configured email and SMS providers; payments are settled by staff against the safeguarding bank
 *                account (manual settlement) until a partner integration is added; cards are Tatmaq's own QR cards, which need no outside issuer
 *
 * A licensed partner integration (blueprint phases 4 and 5) means adding a class below and selecting it here, without changing any
 * banking logic.
 */

export interface OutgoingMessage {
  userId?: number | null;
  channel: 'SMS' | 'EMAIL';
  to: string;
  subject?: string;
  body: string;
  kind?: string;
}

export interface MessagingAdapter {
  readonly name: string;
  /** Which channels can deliver right now. */
  channels(db: Db): Promise<{ SMS: boolean; EMAIL: boolean }>;
  /** True when messages really leave the building. */
  isLive(db: Db): Promise<boolean>;
  send(db: Db, m: OutgoingMessage): Promise<void>;
}

export interface PaymentChannelAdapter {
  readonly name: string;
  /**
   * SIMULATED: pretend. MANUAL: staff pay out from the safeguarding account and confirm each payment (and import the bank statement).
   * PARTNER: a partner's API pays and reports.
   */
  settlement(db: Db): Promise<'SIMULATED' | 'MANUAL' | 'PARTNER'>;
  /** Pays money out to an external destination (bank, mobile wallet). Only used where settlement is SIMULATED or PARTNER. */
  payout(db: Db, req: { reference: string; amount: number; currency: Currency; method: string; destination: Record<string, unknown> }): Promise<{ channelReference: string; status: 'SUCCESS' | 'FAILED'; reason?: string }>;
  /** Records the external side of money received (statement line) so the ledger can be reconciled against it. */
  recordInbound(db: Db, req: { reference: string; amount: number; currency: Currency; channel: string; description?: string }): Promise<void>;
}

export interface CardIssuerAdapter {
  readonly name: string;
  /** Cards can be requested only where an issuer (real or simulated) stands behind them. */
  available(db: Db): Promise<boolean>;
  isLive(db: Db): Promise<boolean>;
  /**
   * The issuer creates the card and holds any card number, CVV and PIN. Tatmaq stores only an opaque token and the last four digits.
   * Tatmaq's own QR cards have no card number: they also return the public code that is printed on the card and held in its QR.
   */
  issue(db: Db, req: { holderName: string; type: 'PHYSICAL' | 'VIRTUAL'; currency: Currency }): Promise<{ token: string; last4: string; expiryMonth: number; expiryYear: number; publicCode?: string }>;
  setStatus(db: Db, token: string, status: 'ACTIVE' | 'FROZEN' | 'LOST' | 'CLOSED'): Promise<void>;
}

// ----------------------------------------------------------------------------- messaging

/** Replaces one-time codes so the stored copy of a message cannot be used to sign in. */
const maskCodes = (body: string) => body.replace(/\b\d{6}\b/g, '••••••');

interface Provider {
  readonly name: string;
  deliver(m: OutgoingMessage): Promise<void>;
}

class SmtpEmail implements Provider {
  readonly name = 'SMTP email';
  private transport = nodemailer.createTransport({ url: config.messaging.smtpUrl, connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 10_000 });
  async deliver(m: OutgoingMessage) {
    await this.transport.sendMail({ from: config.messaging.mailFrom, to: m.to, subject: m.subject ?? 'Tatmaq', text: m.body });
  }
}

class TwilioSms implements Provider {
  readonly name = 'Twilio SMS';
  async deliver(m: OutgoingMessage) {
    const t = config.messaging.twilio;
    const form = new URLSearchParams({ To: m.to, Body: m.body });
    if (t.messagingServiceSid) form.set('MessagingServiceSid', t.messagingServiceSid);
    else form.set('From', t.from!);
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${t.accountSid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Twilio answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

const providers: { EMAIL?: Provider; SMS?: Provider } = {
  EMAIL: config.messaging.smtpUrl && config.messaging.mailFrom ? new SmtpEmail() : undefined,
  SMS: config.messaging.twilio.accountSid && config.messaging.twilio.authToken && (config.messaging.twilio.from || config.messaging.twilio.messagingServiceSid) ? new TwilioSms() : undefined,
};

/** Tries to deliver a queued message and records the outcome on its outbox row. */
async function deliver(id: number, m: OutgoingMessage): Promise<void> {
  const provider = providers[m.channel]!;
  try {
    await provider.deliver(m);
    await query(pool, `UPDATE outbox_messages SET status = 'SENT', sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1`, [id]);
  } catch (err: any) {
    await query(pool, `UPDATE outbox_messages SET status = 'FAILED', attempts = attempts + 1, last_error = $2 WHERE id = $1`, [id, String(err?.message ?? err).slice(0, 300)]);
    throw err;
  }
}

class Messaging implements MessagingAdapter {
  readonly name = 'Messaging';

  async channels(db: Db) {
    if (await isSimulation(db)) return { SMS: true, EMAIL: true };
    return { SMS: !!providers.SMS, EMAIL: !!providers.EMAIL };
  }

  async isLive(db: Db) {
    const c = await this.channels(db);
    return !(await isSimulation(db)) && (c.SMS || c.EMAIL);
  }

  async send(db: Db, m: OutgoingMessage) {
    if (await isSimulation(db)) {
      await query(db, `INSERT INTO outbox_messages (user_id, channel, to_address, subject, body, kind, status) VALUES ($1,$2,$3,$4,$5,$6,'SIMULATED')`, [m.userId ?? null, m.channel, m.to, m.subject ?? null, m.body, m.kind ?? 'NOTICE']);
      return;
    }
    const provider = providers[m.channel];
    if (!provider) return; // nothing configured for this channel: the in-app notification still exists
    const kind = m.kind ?? 'NOTICE';
    const row = await one<{ id: number }>(
      db,
      `INSERT INTO outbox_messages (user_id, channel, to_address, subject, body, kind, status, provider) VALUES ($1,$2,$3,$4,$5,$6,'QUEUED',$7) RETURNING id`,
      [m.userId ?? null, m.channel, m.to, m.subject ?? null, kind === 'OTP' ? maskCodes(m.body) : m.body, kind, provider.name],
    );
    if (kind === 'OTP') {
      // The person is waiting for this code, so a failure must be reported to them rather than quietly retried.
      try {
        await deliver(row!.id, m);
      } catch {
        throw new AppError(502, 'DELIVERY_FAILED', 'We could not send your verification code. Please try again in a moment.');
      }
      return;
    }
    // Everything else leaves after the business transaction commits, so a payment that rolls back never announces itself.
    await afterCommit(db, () => deliver(row!.id, m).catch(() => undefined));
  }
}

/** Sends messages that failed or were never sent. Verification codes are never retried: they expire in minutes. */
export async function retryOutbox(limit = 25): Promise<{ sent: number; failed: number }> {
  const rows = await query<any>(
    pool,
    `SELECT id, user_id, channel, to_address, subject, body, kind FROM outbox_messages
      WHERE status IN ('QUEUED', 'FAILED') AND attempts < 5 AND kind <> 'OTP' AND created_at > now() - interval '1 day' ORDER BY id LIMIT $1`,
    [limit],
  );
  let sent = 0;
  let failed = 0;
  for (const r of rows) {
    if (!providers[r.channel as 'SMS' | 'EMAIL']) continue;
    try {
      await deliver(r.id, { userId: r.user_id, channel: r.channel, to: r.to_address, subject: r.subject ?? undefined, body: r.body, kind: r.kind });
      sent++;
    } catch {
      failed++;
    }
  }
  return { sent, failed };
}

// ----------------------------------------------------------------------------- payments

class Payments implements PaymentChannelAdapter {
  readonly name = 'Payment settlement';

  async settlement(db: Db) {
    return (await isSimulation(db)) ? 'SIMULATED' : 'MANUAL';
  }

  async payout(db: Db, req: Parameters<PaymentChannelAdapter['payout']>[1]) {
    if ((await this.settlement(db)) !== 'SIMULATED') {
      throw new AppError(409, 'MANUAL_SETTLEMENT', 'This payment is made by staff from the safeguarding account and confirmed in the system. It cannot be paid automatically.');
    }
    const channelReference = `SIM-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const valueDate = await getBusinessDate(db);
    await query(
      db,
      `INSERT INTO channel_statement_lines (channel, currency, value_date, direction, amount, reference, description, is_simulated)
       VALUES ($1,$2,$3,'DEBIT',$4,$5,$6,TRUE)`,
      [req.method, req.currency, valueDate, req.amount, req.reference, `Simulated payout ${channelReference}`],
    );
    return { channelReference, status: 'SUCCESS' as const };
  }

  async recordInbound(db: Db, req: Parameters<PaymentChannelAdapter['recordInbound']>[1]) {
    // With manual settlement the external side is the bank's own statement, imported by the finance team; nothing is invented here.
    if ((await this.settlement(db)) !== 'SIMULATED') return;
    const valueDate = await getBusinessDate(db);
    await query(
      db,
      `INSERT INTO channel_statement_lines (channel, currency, value_date, direction, amount, reference, description, is_simulated)
       VALUES ($1,$2,$3,'CREDIT',$4,$5,$6,TRUE)`,
      [req.channel, req.currency, valueDate, req.amount, req.reference, req.description ?? 'Simulated inbound payment'],
    );
  }
}

// ----------------------------------------------------------------------------- cards

/**
 * Tatmaq's own closed-loop QR cards. Tatmaq is the issuer, so no outside connection is needed, and there is nothing to leak: a card has a
 * public code and no card number, security code, chip or magnetic stripe, and it is not a Visa or Mastercard. The cardholder's PIN authorises
 * every payment. An outside issuer (a card network programme) would be a second class implementing CardIssuerAdapter.
 */
class TatmaqQrCards implements CardIssuerAdapter {
  readonly name = 'Tatmaq QR cards';

  async available() {
    return true;
  }

  /** Real once the installation handles real money; in simulation the cards and the payments are pretend. */
  async isLive(db: Db) {
    return !(await isSimulation(db));
  }

  async issue(db: Db, _req: Parameters<CardIssuerAdapter['issue']>[1]) {
    let code = newCardCode();
    while (await one(db, 'SELECT 1 FROM cards WHERE public_code = $1', [code])) code = newCardCode();
    const now = new Date();
    return { token: `tqc_${code}`, publicCode: code, last4: code.slice(-4), expiryMonth: now.getUTCMonth() + 1, expiryYear: now.getUTCFullYear() + 4 };
  }

  async setStatus(): Promise<void> {
    /* a card's status lives in Tatmaq's own table: there is no outside issuer to tell */
  }
}

export const adapters: { messaging: MessagingAdapter; payments: PaymentChannelAdapter; cards: CardIssuerAdapter } = {
  messaging: new Messaging(),
  payments: new Payments(),
  cards: new TatmaqQrCards(),
};

/** What the sign-in page, the health page and the go-live gate say about the integrations. */
export async function adapterStatus(db: Db) {
  const sim = await isSimulation(db);
  const channels = await adapters.messaging.channels(db);
  const settlement = await adapters.payments.settlement(db);
  const cards = await adapters.cards.available(db);
  const live = await adapters.messaging.isLive(db);
  return {
    messaging: { name: sim ? 'Simulated message outbox' : [channels.EMAIL ? 'Email' : null, channels.SMS ? 'SMS' : null].filter(Boolean).join(' and ') || 'No email or SMS provider configured', live, channels },
    payments: { name: settlement === 'SIMULATED' ? 'Simulated payment channel' : 'Manual settlement: staff pay out from the safeguarding account and confirm each payment', live: settlement === 'PARTNER', settlement },
    cards: { name: sim ? 'Simulated QR cards' : "Tatmaq QR cards (Tatmaq's own cards, not Visa or Mastercard)", live: !sim, available: cards },
  };
}

export async function outboxFor(db: Db, userId: number, limit = 30) {
  return query(db, 'SELECT * FROM outbox_messages WHERE user_id = $1 ORDER BY id DESC LIMIT $2', [userId, limit]);
}
