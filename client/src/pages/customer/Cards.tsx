import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, FlaskConical, Plus, QrCode, RefreshCw, Snowflake, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { ApiError, get, newIdempotencyKey, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize, toMinor } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Amount, Badge, Banner, Button, Card, CardHeader, Checkbox, Empty, Field, Input, Modal, MoneyInput, PageHeader, PinInput, Select, cx } from '../../components/ui';
import { Async, AccountSelect, errMsg, useAction } from '../../components/shared';
import { describeFee } from '../public/Tariff';
import { QrImage } from '../../components/QrImage';

const FACE: Record<string, string> = {
  ACTIVE: 'from-brand-700 via-brand-800 to-ink', ISSUED: 'from-gold-500 via-gold-600 to-ink-800', FROZEN: 'from-sky-500 via-sky-700 to-ink-800', REQUESTED: 'from-ink-400 to-ink-600',
  LOST: 'from-red-700 to-ink-800', CLOSED: 'from-ink-400 to-ink-600', REJECTED: 'from-ink-400 to-ink-600',
};

/** The card as printed: Tatmaq's own QR card. It has a code and no card number; the QR holds the address that code is looked up at. */
export const cardAddress = (code: string) => `${window.location.origin}/c/${code}`;
const spaced = (code: string) => code.replace(/(.{4})(?=.)/g, '$1 ');

export function CardFace({ card }: { card: any }) {
  const showQr = !!card.publicCode && ['ACTIVE', 'ISSUED', 'FROZEN'].includes(card.status);
  return (
    <div className={cx('relative aspect-[1.586/1] w-full max-w-sm overflow-hidden rounded-2xl bg-gradient-to-br p-5 text-white shadow-pop', FACE[card.status] ?? FACE.ACTIVE)}>
      <div className="pointer-events-none absolute -right-10 -top-12 h-44 w-44 rounded-full bg-white/10" />
      <div className="pointer-events-none absolute -bottom-16 -left-8 h-44 w-44 rounded-full bg-white/5" />
      <div className="relative flex h-full flex-col justify-between">
        <div className="flex items-start justify-between">
          <div><p className="font-display text-lg font-bold tracking-wide">Tatmaq</p><p className="text-[9px] font-bold uppercase tracking-[0.25em] text-gold-300">Bank Limited</p></div>
          <p className="text-right text-[10px] font-bold uppercase tracking-[0.18em] text-gold-300">{card.cardType === 'VIRTUAL' ? 'Virtual QR card' : 'QR card'}{card.simulated ? <><br />Demo card</> : null}</p>
        </div>
        <div className="flex items-end gap-3">
          {showQr
            ? <QrImage text={cardAddress(card.publicCode)} size={78} className={cx('shrink-0 rounded-md', card.status !== 'ACTIVE' && 'opacity-50')} />
            : <div className="flex h-[78px] w-[78px] shrink-0 items-center justify-center rounded-md bg-white/10 px-1 text-center text-[9px] leading-tight text-white/70">{card.publicCode ? 'No longer in use' : 'QR appears when issued'}</div>}
          <div className="min-w-0 flex-1">
            <p className="text-[8px] uppercase tracking-widest text-white/60">Card code</p>
            <p className="text-[13px] font-bold tabular-nums tracking-[0.1em]">{card.publicCode ? spaced(card.publicCode) : '•••• •••• ••••'}</p>
            <div className="mt-1.5 flex items-end justify-between gap-2 text-[11px]">
              <div className="min-w-0"><p className="text-[8px] uppercase tracking-widest text-white/60">Card holder</p><p className="truncate font-bold">{card.holderName}</p></div>
              <div className="shrink-0 text-right"><p className="text-[8px] uppercase tracking-widest text-white/60">Valid thru</p><p className="font-bold tabular-nums">{card.expiryMonth ? `${String(card.expiryMonth).padStart(2, '0')}/${String(card.expiryYear).slice(-2)}` : '--/--'}</p></div>
            </div>
          </div>
        </div>
        {card.status !== 'ACTIVE' && <span className="absolute right-0 top-9 rounded-l-full bg-white/90 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wide text-ink">{humanize(card.status)}</span>}
      </div>
    </div>
  );
}

export function CardsPage() {
  const { config } = useAuth();
  const cards = useQuery({ queryKey: ['cards'], queryFn: () => get<{ cards: any[] }>('/me/cards') });
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get<{ accounts: any[] }>('/me/accounts') });
  const [requesting, setRequesting] = useState(false);

  return (
    <>
      <PageHeader title="Cards" subtitle="Tatmaq QR cards pay at Tatmaq merchants. Every payment needs your PIN. These are Tatmaq's own cards, not Visa or Mastercard." actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setRequesting(true)}>New card</Button>} />
      {config && !config.simulation && !config.features.qrPayments && (
        <div className="mb-4"><Banner tone="info" title="QR card payments are not open yet">{config.features.moneyMovement ? 'You can have a card now. Tatmaq will tell you when payments with it are switched on.' : 'You can have a card now. Paying with it starts when Tatmaq goes live.'}</Banner></div>
      )}
      {config?.simulation && <div className="mb-4"><Banner tone="warn" title="Demo cards">These cards and the money on them are pretend. Try the whole thing safely: pay a demo merchant, freeze a card, change a limit.</Banner></div>}
      <Async q={cards}>
        {({ cards: list }) => list.length === 0 ? <Card><Empty icon={<CreditCard className="h-5 w-5" />} title="No cards yet" action={<Button onClick={() => setRequesting(true)}>Get a card</Button>}>A virtual card is instant and lives in the app. A physical card is printed by Tatmaq after our team approves it.</Empty></Card> : (
          <div className="space-y-6">{list.filter((c) => c.status !== 'CLOSED').map((c) => <CardRow key={c.id} card={c} />)}</div>
        )}
      </Async>
      <RequestModal open={requesting} onClose={() => setRequesting(false)} accounts={accounts.data?.accounts ?? []} />
    </>
  );
}

function CardRow({ card }: { card: any }) {
  const { config } = useAuth();
  const [activating, setActivating] = useState(false);
  const [limits, setLimits] = useState(false);
  const [lost, setLost] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [paying, setPaying] = useState(false);
  const [showing, setShowing] = useState(false);
  const txns = useQuery({ queryKey: ['card-txns', card.id], queryFn: () => get<{ transactions: any[] }>(`/me/cards/${card.id}/transactions`), enabled: ['ACTIVE', 'FROZEN'].includes(card.status) });
  const freeze = useAction(() => post(`/me/cards/${card.id}/${card.status === 'FROZEN' ? 'unfreeze' : 'freeze'}`), { success: card.status === 'FROZEN' ? 'Card unfrozen' : 'Card frozen. Nothing can be charged to it.' });

  return (
    <div className="grid gap-5 lg:grid-cols-5">
      <div className="lg:col-span-2">
        <CardFace card={card} />
        <p className="mt-3 text-sm text-ink-500">Linked to <b>{card.accountNumber}</b> ({card.currency}) · {card.reference}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {card.status === 'ISSUED' && <Button size="sm" onClick={() => setActivating(true)}>Activate card</Button>}
          {card.status === 'ACTIVE' && card.publicCode && <Button size="sm" variant="gold" icon={<QrCode className="h-4 w-4" />} onClick={() => setShowing(true)}>Show to pay</Button>}
          {['ACTIVE', 'FROZEN'].includes(card.status) && <Button size="sm" variant="outline" icon={<Snowflake className="h-4 w-4" />} loading={freeze.busy} onClick={() => freeze.run()}>{card.status === 'FROZEN' ? 'Unfreeze' : 'Freeze'}</Button>}
          {card.status === 'ACTIVE' && <Button size="sm" variant="outline" icon={<SlidersHorizontal className="h-4 w-4" />} onClick={() => setLimits(true)}>Limits</Button>}
          {['ACTIVE', 'FROZEN', 'ISSUED'].includes(card.status) && <Button size="sm" variant="ghost" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setReplacing(true)}>Replace</Button>}
          {['ACTIVE', 'FROZEN', 'ISSUED'].includes(card.status) && <Button size="sm" variant="ghost" icon={<TriangleAlert className="h-4 w-4" />} onClick={() => setLost(true)}>Lost or stolen</Button>}
        </div>
        {card.status === 'REQUESTED' && <div className="mt-3"><Banner tone="info">Waiting for approval. We will notify you when your card is ready.</Banner></div>}
        {card.status === 'REJECTED' && <div className="mt-3"><Banner tone="error">{card.rejectionReason ?? 'This card request was declined.'}</Banner></div>}
        {card.feeAmount > 0 && <p className="mt-2 text-xs text-ink-400">Issue fee {fmtMoney(card.feeAmount, card.currency)}</p>}
        {card.qrLimits && ['ACTIVE', 'FROZEN', 'ISSUED'].includes(card.status) && (
          <p className="mt-2 text-xs text-ink-500">QR payments: up to <b>{fmtMoney(card.qrLimits.perPayment, card.currency)}</b> each and <b>{fmtMoney(card.limits.dailyPurchase ?? card.qrLimits.dailyDefault, card.currency)}</b> a day. Larger payments are made in the app.</p>
        )}
      </div>
      <Card className="lg:col-span-3">
        <CardHeader title="Card activity" action={config?.simulation && card.status === 'ACTIVE' ? <Button size="sm" variant="gold" icon={<FlaskConical className="h-4 w-4" />} onClick={() => setPaying(true)}>Simulate a payment</Button> : undefined} />
        {!['ACTIVE', 'FROZEN'].includes(card.status) ? <p className="px-5 pb-6 text-sm text-ink-400">Activity appears once the card is active.</p> : (
          <Async q={txns}>
            {({ transactions }) => transactions.length === 0 ? <p className="px-5 pb-6 text-sm text-ink-400">No card payments yet.</p> : (
              <ul className="divide-y divide-ink-100">
                {transactions.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div><p className="text-sm font-bold">{t.merchant}</p><p className="text-xs text-ink-400">{humanize(t.kind)} · {fmtDateTime(t.createdAt)}{t.declineReason && <span className="text-red-600"> · {t.declineReason}</span>}</p></div>
                    <div className="text-right"><Amount minor={-t.amount} currency={t.currency} className={cx('text-sm font-bold', t.status === 'DECLINED' && 'line-through opacity-50')} /><div>{t.status === 'DECLINED' && <Badge tone="red">Declined</Badge>}</div></div>
                  </li>
                ))}
              </ul>
            )}
          </Async>
        )}
      </Card>
      <ActivateModal open={activating} onClose={() => setActivating(false)} card={card} />
      <LimitsModal open={limits} onClose={() => setLimits(false)} card={card} />
      <LostModal open={lost} onClose={() => setLost(false)} card={card} />
      <ReplaceModal open={replacing} onClose={() => setReplacing(false)} card={card} />
      <PayModal open={paying} onClose={() => setPaying(false)} card={card} />
      <ShowModal open={showing} onClose={() => setShowing(false)} card={card} />
    </div>
  );
}

function RequestModal({ open, onClose, accounts }: { open: boolean; onClose: () => void; accounts: any[] }) {
  const linkable = accounts.filter((a) => a.status === 'ACTIVE' && ['CURRENT', 'BUSINESS'].includes(a.category));
  const [accountId, setAccountId] = useState<number | null>(null);
  const [type, setType] = useState<'VIRTUAL' | 'PHYSICAL'>('VIRTUAL');
  const chosen = accountId ?? linkable[0]?.id ?? null;
  // The Reserve Bank's guidelines: nobody is enrolled in a card scheme automatically. The customer asks, and confirms they have read the card terms.
  const [accepted, setAccepted] = useState(false);
  // One key for each request, so pressing the button twice cannot issue two cards. A new key once the server has answered: a second attempt is a new request.
  const key = useRef(newIdempotencyKey());
  const req = useAction(async () => {
    try {
      return await post('/me/cards', { accountId: chosen, type, acceptedTerms: true }, key.current);
    } catch (e) {
      if (e instanceof ApiError) key.current = newIdempotencyKey();
      throw e;
    }
  }, { success: (r: any) => (r.status === 'ACTIVE' ? 'Your virtual card is ready' : 'Card requested. We will notify you when it is approved.'), onSuccess: () => { key.current = newIdempotencyKey(); setAccepted(false); onClose(); } });
  return (
    <Modal open={open} onClose={onClose} title="Get a new card" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={req.busy} disabled={!chosen || !accepted} onClick={() => req.run()}>Request card</Button></>}>
      <div className="space-y-4">
        <Field label="Card type"><Select value={type} onChange={(e) => setType(e.target.value as 'VIRTUAL' | 'PHYSICAL')}><option value="VIRTUAL">Virtual QR card (instant, lives in the app)</option><option value="PHYSICAL">Physical QR card (printed by Tatmaq, needs approval)</option></Select></Field>
        <Field label="Spend from"><AccountSelect accounts={linkable} value={chosen} onChange={setAccountId} /></Field>
        <p className="text-xs text-ink-400">Any issue fee is shown in <b>Rates and charges</b> and is taken from the linked account. The card only spends what is in that account, and every payment needs your PIN.</p>
        <div className="rounded-xl bg-ink-50 p-3 text-sm text-ink-600">
          <p className="font-bold text-ink">The main points</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-xs">
            <li>It is Tatmaq's own QR card, not a Visa or Mastercard. It has a code, not a card number, and works at Tatmaq merchants.</li>
            <li>Anyone who has the card and your PIN can spend your money. Never tell your PIN to anyone, and report a lost card at once.</li>
            <li>You are not responsible for payments made after you report it lost or stolen.</li>
          </ul>
        </div>
        <Checkbox checked={accepted} onChange={setAccepted}>I have read the card section of the <Link to="/terms#cards-your-tatmaq-qr-card" target="_blank" className="font-semibold underline">terms and conditions</Link> and I accept it.</Checkbox>
      </div>
    </Modal>
  );
}

function ActivateModal({ open, onClose, card }: { open: boolean; onClose: () => void; card: any }) {
  const [last4, setLast4] = useState('');
  const [pin, setPin] = useState('');
  const act = useAction(() => post(`/me/cards/${card.id}/activate`, { last4, pin }), { success: 'Card activated', onSuccess: onClose });
  return (
    <Modal open={open} onClose={onClose} title="Activate your card" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={act.busy} disabled={last4.length !== 4 || pin.length < 4} onClick={() => act.run()}>Activate</Button></>}>
      <div className="space-y-4">
        <Field label="Last 4 characters of the card code" hint="The code is printed on the front of the card, under the QR"><Input autoCapitalize="characters" autoComplete="off" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value.replace(/[^0-9a-zA-Z]/g, '').toUpperCase())} placeholder="AB12" className="text-center font-mono text-xl font-bold tracking-[0.3em]" /></Field>
        <PinInput value={pin} onChange={setPin} label="Your transaction PIN" />
      </div>
    </Modal>
  );
}

function LimitsModal({ open, onClose, card }: { open: boolean; onClose: () => void; card: any }) {
  const [purchase, setPurchase] = useState(card.limits.dailyPurchase ? String(card.limits.dailyPurchase / 100) : '');
  const p = purchase ? toMinor(purchase) : null;
  const standard = card.qrLimits ? fmtMoney(card.qrLimits.dailyDefault, card.currency) : null;
  const save = useAction(() => post(`/me/cards/${card.id}/limits`, { dailyPurchase: p, dailyAtm: card.limits.dailyAtm ?? null, onlineEnabled: card.limits.onlineEnabled !== false }), { success: 'Card limit saved', onSuccess: onClose });
  return (
    <Modal open={open} onClose={onClose} title="Card limit" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={!!purchase && p === null} onClick={() => save.run()}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Most this card can pay in a day" optional hint={standard ? `Leave empty for the standard ${standard} a day. A lower limit is safer if the card is lost.` : 'Leave empty for the standard daily limit'}><MoneyInput value={purchase} onChange={setPurchase} currency={card.currency} /></Field>
        <p className="text-xs text-ink-400">Whatever you set, the limits on your account still apply, and a single QR payment can never reach the amount that needs a one-time code.</p>
      </div>
    </Modal>
  );
}

function LostModal({ open, onClose, card }: { open: boolean; onClose: () => void; card: any }) {
  const [replace, setReplace] = useState(true);
  const lost = useAction(() => post(`/me/cards/${card.id}/lost`, { orderReplacement: replace }), { success: 'Card blocked for good', onSuccess: onClose });
  return (
    <Modal open={open} onClose={onClose} title="Report card lost or stolen" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={lost.busy} onClick={() => lost.run()}>Block this card</Button></>}>
      <div className="space-y-4">
        <Banner tone="warn">Blocking is permanent. Nobody can use this card again.</Banner>
        <Checkbox checked={replace} onChange={setReplace}>Order a replacement card (a replacement fee may apply)</Checkbox>
      </div>
    </Modal>
  );
}

function ReplaceModal({ open, onClose, card }: { open: boolean; onClose: () => void; card: any }) {
  const [reason, setReason] = useState('DAMAGED');
  const tariff = useQuery({ queryKey: ['tariff'], queryFn: () => get<any>('/public/tariff'), enabled: open });
  const fee = (tariff.data?.fees ?? []).find((f: any) => f.code === 'CARD_REPLACE' && f.currency === card.currency);
  const save = useAction(() => post(`/me/cards/${card.id}/replace`, { reason }), { success: 'Replacement requested. Your old card is closed.', onSuccess: onClose });
  return (
    <Modal open={open} onClose={onClose} title="Replace this card" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} onClick={() => save.run()}>Close this card and replace it</Button></>}>
      <div className="space-y-4">
        <Banner tone="warn">The card with the code ending {card.last4} is closed for good and cannot be reopened. Lost or stolen? Use <b>Lost or stolen</b> instead so it is blocked at once.</Banner>
        <Field label="Why do you need a replacement?"><Select value={reason} onChange={(e) => setReason(e.target.value)}><option value="DAMAGED">It is damaged</option><option value="EXPIRED">It has expired</option><option value="NOT_RECEIVED">I never received it</option><option value="OTHER">Another reason</option></Select></Field>
        <p className="text-sm text-ink-600">Replacement fee: <b>{fee ? describeFee(fee) : 'shown in Rates and charges'}</b>. It is charged to the linked account when the new card is issued.</p>
      </div>
    </Modal>
  );
}

function PayModal({ open, onClose, card }: { open: boolean; onClose: () => void; card: any }) {
  const [merchant, setMerchant] = useState('OK Zimbabwe');
  const [amount, setAmount] = useState('10.00');
  const [kind, setKind] = useState('PURCHASE');
  const [result, setResult] = useState<{ approved: boolean; reason?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const minor = toMinor(amount);
  const qc = useQueryClient();
  const go = async () => {
    setBusy(true);
    try {
      setResult(await post<{ approved: boolean; reason?: string }>(`/me/cards/${card.id}/simulate-payment`, { amount: minor, merchant, kind }));
      await qc.invalidateQueries();
    } catch (e) {
      setResult({ approved: false, reason: errMsg(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={() => { setResult(null); onClose(); }} title="Simulate a card payment" footer={<><Button variant="ghost" onClick={() => { setResult(null); onClose(); }}>Close</Button><Button variant="gold" loading={busy} disabled={!minor || merchant.length < 2} onClick={go}>Pay</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">Demo tool: pretends a shop is taking a payment from this card, to test your balance, limits and card status. Real card payments are taken by approved merchants, who scan the card and ask for your PIN.</Banner>
        <Field label="Merchant"><Input value={merchant} onChange={(e) => setMerchant(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount"><MoneyInput value={amount} onChange={setAmount} currency={card.currency} /></Field>
          <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="PURCHASE">Shop</option><option value="ONLINE">Online</option><option value="ATM">Cash machine</option></Select></Field>
        </div>
        {result && (result.approved ? <Banner tone="success" title="Approved">The payment was taken from your account.</Banner> : <Banner tone="error" title="Declined">{result.reason}</Banner>)}
      </div>
    </Modal>
  );
}

function ShowModal({ open, onClose, card }: { open: boolean; onClose: () => void; card: any }) {
  const { config } = useAuth();
  return (
    <Modal open={open} onClose={onClose} title="Show this to the merchant" footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <div className="flex flex-col items-center gap-3 text-center">
        {card.publicCode && <QrImage text={cardAddress(card.publicCode)} size={236} className="rounded-xl border border-ink-100" />}
        <p className="font-mono text-lg font-bold tracking-[0.15em] text-ink">{card.publicCode ? spaced(card.publicCode) : ''}</p>
        <p className="text-sm text-ink-600">The merchant scans this, then you enter your <b>PIN</b> to pay. Only show it to a Tatmaq merchant, and never send anyone a photo of it.</p>
        {config && !config.features.qrPayments && <Banner tone="info">QR card payments are not open yet. They start when Tatmaq goes live.</Banner>}
      </div>
    </Modal>
  );
}
