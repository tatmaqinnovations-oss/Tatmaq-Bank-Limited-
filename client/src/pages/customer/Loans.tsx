import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, FilePen, HandCoins, Plus } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtDate, fmtMoney, pct } from '../../lib/format';
import { Amount, Badge, Banner, Button, Card, CardHeader, Empty, PageHeader, SimTag, StatusBadge } from '../../components/ui';
import { Async } from '../../components/shared';

const ACTIVE_APP = ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'AGREEMENT_ISSUED', 'ACCEPTED'];

export function LoansPage() {
  const loans = useQuery({ queryKey: ['loans'], queryFn: () => get<{ loans: any[] }>('/me/loans') });
  const apps = useQuery({ queryKey: ['loan-apps'], queryFn: () => get<{ applications: any[] }>('/me/loans/applications') });
  const products = useQuery({ queryKey: ['loan-products'], queryFn: () => get<{ products: any[] }>('/me/loans/products') });

  return (
    <>
      <PageHeader title="Loans" subtitle="Borrow with clear costs. You always see the total you will repay before you apply." actions={<Link to="/app/loans/apply"><Button icon={<Plus className="h-4 w-4" />}>Apply for a loan</Button></Link>} />

      <Async q={apps}>
        {({ applications }) => {
          const inFlight = applications.filter((a) => ACTIVE_APP.includes(a.status));
          const needsSign = inFlight.find((a) => a.status === 'AGREEMENT_ISSUED');
          return (
            <>
              {needsSign && (
                <div className="mb-4"><Banner tone="success" title="Your loan agreement is ready to sign" action={<Link to={`/app/loans/applications/${needsSign.id}`} className="self-center whitespace-nowrap text-sm font-bold underline">Read and sign</Link>}>Application {needsSign.reference} was approved. Sign the agreement to receive the money.</Banner></div>
              )}
              {inFlight.length > 0 && (
                <Card className="mb-5">
                  <CardHeader title="Applications in progress" icon={<FilePen className="h-[18px] w-[18px]" />} />
                  <ul className="divide-y divide-ink-100">
                    {inFlight.map((a) => (
                      <li key={a.id}><Link to={`/app/loans/applications/${a.id}`} className="flex items-center justify-between gap-3 px-5 py-4 transition hover:bg-ink-50/60">
                        <div><p className="text-sm font-bold">{a.productName}</p><p className="text-xs text-ink-400">{a.reference} · requested {fmtDate(a.submittedAt)}</p></div>
                        <div className="flex items-center gap-3"><Amount minor={a.approvedAmount ?? a.amount} currency={a.currency} className="font-bold" /><StatusBadge status={a.status} /><ChevronRight className="h-4 w-4 text-ink-300" /></div>
                      </Link></li>
                    ))}
                  </ul>
                </Card>
              )}
            </>
          );
        }}
      </Async>

      <Async q={loans}>
        {({ loans: list }) => list.length === 0 ? (
          <Card><Empty icon={<HandCoins className="h-5 w-5" />} title="You have no loans" action={<Link to="/app/loans/apply"><Button>Apply for a loan</Button></Link>}>Salary-based loans with simple monthly repayments, from small amounts.</Empty></Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {list.map((l) => {
              const repaid = Math.min(100, Math.round((1 - l.principalOutstanding / l.principal) * 100));
              return (
                <Link key={l.id} to={`/app/loans/${l.id}`}>
                  <Card className="h-full p-5 transition hover:-translate-y-0.5 hover:shadow-pop">
                    <div className="flex items-start justify-between gap-2">
                      <div><p className="text-sm font-bold">{l.productName}</p><p className="text-xs text-ink-400">{l.reference} {l.simulated && <SimTag />}</p></div>
                      {l.status === 'ACTIVE' ? (l.daysPastDue > 0 ? <Badge tone="red">{l.daysPastDue} days late</Badge> : <Badge tone="green">On track</Badge>) : <StatusBadge status={l.status} />}
                    </div>
                    <p className="mt-4 text-xs font-semibold text-ink-400">Still to repay (principal)</p>
                    <p className="font-display text-3xl font-bold tabular-nums tracking-tight">{fmtMoney(l.principalOutstanding, l.currency)}</p>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-ink-50"><div className="h-full rounded-full bg-brand-600" style={{ width: `${repaid}%` }} /></div>
                    <p className="mt-1.5 flex justify-between text-xs text-ink-400"><span>{repaid}% repaid of {fmtMoney(l.principal, l.currency)}</span><span>{fmtMoney(l.instalment, l.currency)} a month</span></p>
                  </Card>
                </Link>
              );
            })}
          </div>
        )}
      </Async>

      <Card className="mt-6">
        <CardHeader title="Our loans at a glance" subtitle="Every cost is shown before you apply" />
        <Async q={products}>
          {({ products: list }) => (
            <div className="grid gap-px bg-ink-100 sm:grid-cols-2">
              {list.map((p) => (
                <div key={p.id} className="bg-white p-5">
                  <p className="text-sm font-bold">{p.name}</p>
                  <p className="mt-1 text-xs text-ink-500">{pct(p.monthlyRateBps)} a month on the balance you still owe, plus a one-off admin fee of {pct(p.adminFeeBps)}. Loans of {fmtMoney(p.minAmount, p.currency)} to {fmtMoney(p.maxFirstAmount, p.currency)} at first, over {p.minTermMonths} to {p.maxTermMonths} months. Later loans can be up to {p.repeatMultipleX100 / 100}x your monthly pay once you have repaid well.</p>
                </div>
              ))}
            </div>
          )}
        </Async>
      </Card>
    </>
  );
}
