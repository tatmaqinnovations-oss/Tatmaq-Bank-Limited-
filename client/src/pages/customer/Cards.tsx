import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Cpu, CreditCard, FlaskConical, Plus, RefreshCw, Snowflake, SlidersHorizontal, TriangleAlert, Wifi } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, fmtMoney, humanize, toMinor } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Amount, Badge, Banner, Button, Card, CardHeader, Checkbox, Empty, Field, Input, Modal, MoneyInput, PageHeader, PinInput, Select, cx } from '../../components/ui';
import { Async, AccountSelect, errMsg, useAction } from '../../components/shared';
import { describeFee } from '../public/Tariff';

const FACE: Record<string, string> = {
  ACTIVE: 'from-brand-700 via-brand-800 to-ink', ISSUED: 'from-gold-500 via-gold-600 to-ink-800', FROZEN: 'from-sky-500 via-sky-700 to-ink-800', REQUESTED: 'from-ink-400 to-ink-600',
  LOST: 'from-red-700 to-ink-800', CLOSED: 'from-ink-400 to-ink-600', REJECTED: 'from-ink-400 to-ink-600',
};

export function CardFace({ card }: { card: any }) {
  return (
    <div className={cx('relative aspect-[1.586/1] w-full max-w-sm overflow-hidden rounded-2xl bg-gradient-to-br p-5 text-white shadow-pop', FACE[card.status] ?? FACE.ACTIVE)}>
      <div className="pointer-events-none absolute -right-10 -top-12 h-44 w-44 rounded-full bg-white/10" />
      <div className="pointer-events-none absolute -bottom-16 -left-8 h-44 w-44 rounded-full bg-white/5" />
      <div className="relative flex h-full flex-col justify-between">
        <div className="flex items-start justify-between">
          <div><p className="text-lg font-extrabold tracking-tight">Tatmaq</p><p className="text-[10px] font-bold uppercase tracking-widest text-white/60">{card.cardType === 'VIRTUAL' ? 'Virtual' : 'Debit'}{card.simulated ? ' · Simulated card' : ''}</p></div>
          <Wifi className="h-6 w-6 rotate-90 text-white/70" />
        </div>
        <div>
          {card.cardType === 'PHYSICAL' && <Cpu className="mb-2 h-7 w-7 text-gold-300" />}
          <p className="text-xl font-bold tracking-[0.2em] tabular-nums">•••• •••• •••• {card.last4}</p>
          <div className="mt-2 flex items-end justify-between text-xs">
            <div><p className="text-[9px] uppercase tracking-widest text-white/60">Card holder</p><p className="font-bold">{card.holderName}</p></div>
            <div className="text-right"><p className="text-[9px] uppercase tracking-widest text-white/60">Expires</p><p className="font-bold tabular-nums">{String(card.expiryMonth).padStart(2, '0')}/{String(card.expiryYear).slice(-2)}</p></div>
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
      <PageHeader title="Cards" subtitle="Your cards are issued through a licensed card partner. Tatmaq never stores your full card number, expiry code or PIN." actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setRequesting(true)}>New card</Button>} />
      {config?.simulation && <div className="mb-4"><Banner tone="warn" title="Simulated cards">These cards carry no payment network and cannot be used in shops. They show how issuing, freezing and limits will work once a licensed issuer is connected.</Banner></div>}
      <Async q={cards}>
        {({ cards: list }) => list.length === 0 ? <Card><Empty icon={<CreditCard className="h-5 w-5" />} title="No cards yet" action={<Button onClick={() => setRequesting(true)}>Get a card</Button>}>A virtual card is instant. A physical card is approved by our team first.</Empty></Card> : (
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
  const txns = useQuery({ queryKey: ['card-txns', card.id], queryFn: () => get<{ transactions: any[] }>(`/me/cards/${card.id}/transactions`), enabled: ['ACTIVE', 'FROZEN'].includes(card.status) });
  const freeze = useAction(() => post(`/me/cards/${card.id}/${card.status === 'FROZEN' ? 'unfreeze' : 'freeze'}`), { success: card.status === 'FROZEN' ? 'Card unfrozen' : 'Card frozen. Nothing can be charged to it.' });

  return (
    <div className="grid gap-5 lg:grid-cols-5">
      <div className="lg:col-span-2">
        <CardFace card={card} />
        <p className="mt-3 text-sm text-ink-500">Linked to <b>{card.accountNumber}</b> ({card.currency}) · {card.reference}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {card.status === 'ISSUED' && <Button size="sm" onClick={() => setActivating(true)}>Activate card</Button>}
          {['ACTIVE', 'FROZEN'].includes(card.status) && <Button size="sm" variant="outline" icon={<Snowflake className="h-4 w-4" />} loading={freeze.busy} onClick={() => freeze.run()}>{card.status === 'FROZEN' ? 'Unfreeze' : 'Freeze'}</Button>}
          {card.status === 'ACTIVE' && <Button size="sm" variant="outline" icon={<SlidersHorizontal className="h-4 w-4" />} onClick={() => setLimits(true)}>Limits</Button>}
          {['ACTIVE', 'FROZEN', 'ISSUED'].includes(card.status) && <Button size="sm" variant="ghost" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setReplacing(true)}>Replace</Button>}
          {['ACTIVE', 'FROZEN', 'ISSUED'].includes(card.status) && <Button size="sm" variant="ghost" icon={<TriangleAlert className="h-4 w-4" />} onClick={() => setLost(true)}>Lost or stolen</Button>}
        </div>
        {card.status === 'REQUESTED' && <div className="mt-3"><Banner tone="info">Waiting for approval. We will notify you when your card is ready.</Banner></div>}
        {card.status === 'REJECTED' && <div className="mt-3"><Banner tone="error">{card.rejectionReason ?? 'This card request was declined.'}</Banner></div>}
        {card.feeAmount > 0 && <p className="mt-2 text-xs text-ink-400">Issue fee {fmtMoney(card.feeAmount, card.currency)}</p>}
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
    </div>
  );
}

function RequestModal({ open, onClose, accounts }: { open: boolean; onClose: () => void; accounts: any[] }) {
  const linkable = accounts.filter((a) => a.status === 'ACTIVE' && ['CURRENT', 'BUSINESS'].includes(a.category));
  const [accountId, setAccountId] = useState<number | null>(null);
  const [type, setType] = useState<'VIRTUAL' | 'PHYSICAL'>('VIRTUAL');
  const chosen = accountId ?? linkable[0]?.id ?? null;
  const req = useAction(() => post('/me/cards', { accountId: chosen, type }), { success: (r: any) => (r.status === 'ACTIVE' ? 'Your virtual card is ready' : 'Card requested. We will notify you when it is approved.'), onSuccess: onClose });
  return (
    <Modal open={open} onClose={onClose} title="Get a new card" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={req.busy} disabled={!chosen} onClick={() => req.run()}>Request card</Button></>}>
      <div className="space-y-4">
        <Field label="Card type"><Select value={type} onChange={(e) => setType(e.target.value as 'VIRTUAL' | 'PHYSICAL')}><option value="VIRTUAL">Virtual card (instant)</option><option value="PHYSICAL">Physical card (needs approval)</option></Select></Field>
        <Field label="Spend from"><AccountSelect accounts={linkable} value={chosen} onChange={setAccountId} /></Field>
        <p className="text-xs text-ink-400">Any issue fee is shown in <b>Rates and charges</b> and is taken from the linked account. The card only spends what is in that account.</p>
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
        <Field label="Last 4 digits on the card"><Input inputMode="numeric" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, ''))} placeholder="0000" /></Field>
        <PinInput value={pin} onChange={setPin} label="Your transaction PIN" />
      </div>
    </Modal>
  );
}

function LimitsModal({ open, onClose, card }: { open: boolean; onClose: () => void; card: any }) {
  const [purchase, setPurchase] = useState(card.limits.dailyPurchase ? String(card.limits.dailyPurchase / 100) : '');
  const [atm, setAtm] = useState(card.limits.dailyAtm ? String(card.limits.dailyAtm / 100) : '');
  const [online, setOnline] = useState(card.limits.onlineEnabled !== false);
  const p = purchase ? toMinor(purchase) : null;
  const a = atm ? toMinor(atm) : null;
  const save = useAction(() => post(`/me/cards/${card.id}/limits`, { dailyPurchase: p, dailyAtm: a, onlineEnabled: online }), { success: 'Card limits saved', onSuccess: onClose });
  return (
    <Modal open={open} onClose={onClose} title="Card limits" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={(!!purchase && p === null) || (!!atm && a === null)} onClick={() => save.run()}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Daily shop and online spending limit" optional hint="Leave empty for no extra limit"><MoneyInput value={purchase} onChange={setPurchase} currency={card.currency} /></Field>
        <Field label="Daily cash machine limit" optional><MoneyInput value={atm} onChange={setAtm} currency={card.currency} /></Field>
        <Checkbox checked={online} onChange={setOnline}>Allow online payments</Checkbox>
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
        <Banner tone="warn">The card ending {card.last4} is closed for good and cannot be reopened. Lost or stolen? Use <b>Lost or stolen</b> instead so it is blocked at once.</Banner>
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
        <Banner tone="info">This acts as the card issuer asking Tatmaq to approve a payment. It tests your balance, limits and card status.</Banner>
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
