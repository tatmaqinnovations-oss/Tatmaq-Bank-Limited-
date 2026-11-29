import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Landmark } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDate, fmtMoney, humanize, pct, toMinor } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Badge, Banner, Button, Field, KV, Modal, MoneyInput, StatusBadge, Textarea } from '../../components/ui';
import { Async, FileButton, TxnList, todayISO, useAction } from '../../components/shared';
import { PeriodSummary } from '../../components/PeriodSummary';

/** Staff view of one customer account: balances and holds, interest, the period summary, recent activity and statements. */
export function AccountView({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAuth();
  const [asking, setAsking] = useState(false);
  const q = useQuery({ queryKey: ['admin-account', id], queryFn: () => get<{ account: any; transactions: any[] }>(`/admin/accounts/${id}`) });
  const earnsInterest = q.data?.account.annualRateBps > 0;
  const interest = useQuery({ queryKey: ['admin-account-interest', id], queryFn: () => get<any>(`/admin/accounts/${id}/interest`), enabled: !!earnsInterest });
  const monthStart = `${todayISO().slice(0, 8)}01`;
  const range = `from=${monthStart}&to=${todayISO()}`;

  return (
    <Modal open onClose={onClose} wide title="Account" footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <Async q={q}>
        {({ account: a, transactions }) => (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><p className="text-lg font-extrabold">{a.nickname ?? humanize(a.category)}</p><p className="text-sm text-ink-400">{a.accountNumber} · {a.currency} · {humanize(a.category)}</p></div>
              <div className="flex items-center gap-2"><StatusBadge status={a.status} />{a.locked && <Badge tone="blue">Locked until maturity</Badge>}</div>
            </div>
            <KV rows={[
              ['Balance', <b key="b">{fmtMoney(a.ledger, a.currency)}</b>], ['Available to spend', fmtMoney(a.available, a.currency)], ['Held for withdrawals in progress', fmtMoney(a.holds, a.currency)],
              ...(a.overdraftLimit > 0 || a.ledger < 0 ? ([['Authorised overdraft', fmtMoney(a.overdraftLimit, a.currency)], ['Overdraft in use', a.ledger < 0 ? <b key="u" className="text-red-600">{fmtMoney(-a.ledger, a.currency)}</b> : fmtMoney(0, a.currency)]] as Array<[string, React.ReactNode]>) : []),
              ...(a.annualRateBps > 0 ? ([['Interest rate', `${pct(a.annualRateBps)} a year`], ['Interest accrued, not yet paid', fmtMoney(a.accruedInterest, a.currency)]] as Array<[string, string]>) : []),
              ...(a.maturityDate ? ([['Matures', fmtDate(a.maturityDate)]] as Array<[string, string]>) : []),
            ]} />
            {a.interestExplanation && a.annualRateBps > 0 && <p className="rounded-xl bg-ink-50 p-3 text-xs leading-relaxed text-ink-600">{a.interestExplanation}</p>}
            {interest.data && interest.data.payments.length > 0 && <p className="text-xs text-ink-400">Last interest payment: <b className="text-ink-600">{fmtMoney(interest.data.payments[0].amount, a.currency)}</b> on {fmtDate(interest.data.payments[0].date)}</p>}
            {['CURRENT', 'BUSINESS'].includes(a.category) && can('overdrafts.manage') && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-ink-100 p-4">
                <div className="text-sm"><p className="font-bold">Overdraft facility</p><p className="text-xs text-ink-400">Lent from our own funds. Needs a second person's approval.</p></div>
                <Button size="sm" variant="outline" icon={<Landmark className="h-4 w-4" />} onClick={() => setAsking(true)}>{a.overdraftLimit > 0 ? 'Change or withdraw' : 'Request an overdraft'}</Button>
              </div>
            )}
            {asking && <OverdraftModal account={a} onClose={() => setAsking(false)} />}
            <PeriodSummary accountId={id} base="/admin" />
            <div className="flex flex-wrap gap-2">
              <FileButton path={`/admin/accounts/${id}/statement?${range}&format=pdf`} label="Statement (PDF)" size="md" download />
              <FileButton path={`/admin/accounts/${id}/statement?${range}&format=csv`} label="Statement (CSV)" size="md" download />
            </div>
            <div className="overflow-hidden rounded-2xl border border-ink-100"><div className="border-b border-ink-100 bg-ink-50 px-5 py-3 text-sm font-bold">Recent activity</div><TxnList items={transactions.slice(0, 15)} currency={a.currency} /></div>
          </div>
        )}
      </Async>
    </Modal>
  );
}

function OverdraftModal({ account, onClose }: { account: any; onClose: () => void }) {
  const [limit, setLimit] = useState(account.overdraftLimit ? (account.overdraftLimit / 100).toFixed(2) : '');
  const [reason, setReason] = useState('');
  const minor = limit === '' ? null : toMinor(limit);
  const save = useAction(() => post(`/admin/accounts/${account.id}/overdraft`, { limit: minor, reason }), { success: 'Sent for approval. Nothing changes until a second person approves it.', onSuccess: onClose });
  const used = Math.max(0, -account.ledger);
  return (
    <Modal open onClose={onClose} title="Overdraft facility" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={minor === null || minor === account.overdraftLimit || reason.trim().length < 10} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="warn" title="This is lending">An overdraft is a loan from Tatmaq's own money. The customer must be verified (Tier 2 or higher), not high risk, with no loan in arrears, and our own lending capacity must cover it. It is never funded from other customers' deposits.</Banner>
        <KV rows={[['Account', `${account.accountNumber} (${account.currency})`], ['Balance', fmtMoney(account.ledger, account.currency)], ['Current limit', fmtMoney(account.overdraftLimit, account.currency)], ...(used > 0 ? ([['In use now', fmtMoney(used, account.currency)]] as Array<[string, string]>) : [])]} />
        <Field label="New limit" hint="Enter 0 to withdraw the facility. It cannot go below what is already in use."><MoneyInput value={limit} onChange={setLimit} currency={account.currency} autoFocus /></Field>
        <Field label="Why? (at least 10 characters)"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Salary is paid into this account each month..." /></Field>
        <p className="text-xs text-ink-400">No charge is configured for overdrafts. Decide any pricing with legal advice before real operation.</p>
      </div>
    </Modal>
  );
}
