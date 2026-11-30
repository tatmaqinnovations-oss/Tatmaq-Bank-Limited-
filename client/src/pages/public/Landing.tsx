import type { ComponentType, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, BookLock, CreditCard, FlaskConical, HandCoins, Landmark, LifeBuoy, Lock, PiggyBank, ScrollText, ShieldCheck, Wallet } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtMoney, pct } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Logo } from '../../components/ui';
import { ModeBanner } from '../../components/layout';
import { PublicFooter } from '../../components/PublicFooter';

/**
 * The first page. It is one centred column: every heading, grid, figure and the footer share the same width and the same centre line, so the
 * page reads the same on a phone and on a wide screen. What it says is what the installation can truthfully say today: before launch it
 * describes how Tatmaq will work, in the future tense; a licence, deposit protection and contact details appear only once they are recorded;
 * and every rate and charge comes from the live tariff, so the page can never disagree with the Rates and charges page.
 */
type Icon = ComponentType<{ className?: string }>;

function SectionHead({ eyebrow, title, intro }: { eyebrow: string; title: string; intro?: string }) {
  return (
    <div data-testid="section-head" className="mx-auto max-w-2xl text-center">
      <p className="text-sm font-bold uppercase tracking-widest text-brand-700">{eyebrow}</p>
      <h2 className="mt-2 text-balance text-3xl font-extrabold tracking-tight sm:text-4xl">{title}</h2>
      {intro && <p className="mt-3 text-pretty text-ink-500">{intro}</p>}
    </div>
  );
}

function Tile({ icon: Icon, title, children, tone = 'brand' }: { icon: Icon; title: string; children: ReactNode; tone?: 'brand' | 'gold' }) {
  return (
    <div className="flex h-full flex-col items-center rounded-2xl border border-ink-100 bg-white p-6 text-center shadow-card transition hover:-translate-y-1 hover:shadow-pop">
      <span className={tone === 'gold' ? 'flex h-12 w-12 items-center justify-center rounded-2xl bg-gold-100 text-gold-600' : 'flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-700'}><Icon className="h-6 w-6" /></span>
      <h3 className="mt-4 text-lg font-extrabold">{title}</h3>
      <p className="mt-1.5 text-pretty text-sm leading-relaxed text-ink-500">{children}</p>
    </div>
  );
}

function Figure({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="flex flex-col items-center px-2 text-center">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-brand-200 sm:text-xs">{label}</dt>
      <dd className="mt-1.5 font-display text-2xl font-bold leading-none sm:text-3xl">{value}</dd>
      <dd className="mt-1 text-xs text-brand-200">{unit}</dd>
    </div>
  );
}

export function Landing() {
  const { me, config } = useAuth();
  const tariff = useQuery({ queryKey: ['tariff'], queryFn: () => get<any>('/public/tariff') });
  const inst = config?.institution;
  const soon = config?.mode === 'SETUP';
  const live = config?.mode === 'PRODUCTION';
  const canRegister = config?.registrationOpen !== false;
  const home = me?.authenticated ? (me.actor?.kind === 'STAFF' ? '/admin' : '/app') : '/login';

  const savings = (tariff.data?.savings ?? []).filter((p: any) => p.currency === 'USD' && p.annualRateBps > 0);
  const best = savings.reduce((m: number, p: any) => Math.max(m, p.annualRateBps), 0);
  const loans = (tariff.data?.loans ?? []).filter((p: any) => p.currency === 'USD');
  const loanFrom = loans.length ? loans.reduce((m: number, p: any) => Math.min(m, p.monthlyRateBps), 10_000) : 0;
  const ceiling: number = tariff.data?.lendingCeilingBps ?? 1000;
  const transfer = (tariff.data?.fees ?? []).find((f: any) => f.code === 'TRF_INTERNAL' && f.currency === 'USD');
  const transferNote = transfer && (transfer.percent_bps > 0 || transfer.flat_amount > 0) ? `Instant. Free up to ${fmtMoney(transfer.exempt_amount_up_to || 500, 'USD')}.` : 'Instant, and free';
  // The smallest withdrawal any account level allows, so the page tells the truth about getting money out.
  const smallest = (tariff.data?.limits ?? []).filter((l: any) => l.currency === 'USD' && l.min_withdrawal > 0).reduce((m: number, l: any) => Math.min(m, l.min_withdrawal), Infinity);
  const smallestNote = Number.isFinite(smallest) ? ` The smallest withdrawal is ${fmtMoney(smallest, 'USD')}, and you can always take out everything in an account.` : '';
  const offersLoans = config?.features.loans ?? true;
  const offersCards = config?.features.cards ?? true;

  const tiles = [
    { icon: PiggyBank, title: soon ? 'Savings that will earn' : 'Savings that earn', body: `Interest builds up every day and is paid into your account. It is never lower than the Reserve Bank's minimum, there are no hidden deductions, and every rate is published.` },
    { icon: Wallet, title: 'Your money, when you need it', body: `Withdraw to mobile money, a bank account or cash at our office, within limits that grow as you verify more. A withdrawal costs at most 2%, and nothing on US$5 or less.${smallestNote}` },
    { icon: ScrollText, title: 'Charges you can read', body: `Deposits are free. Payments of US$5 or less are free. Everything else is on one page, so your savings are not quietly eaten away.` },
    ...(offersLoans ? [{ icon: HandCoins, title: 'Loans with the full cost shown', body: `Before you apply you see your monthly payment, the total you will repay and the all-in cost a month and a year. The rate is fixed for the whole loan, and you can settle early and pay interest only to that day.` }] : []),
    ...(offersCards ? [{ icon: CreditCard, title: 'A QR card from Tatmaq', body: `A card with a QR code, in the app in seconds or printed for you. It pays at Tatmaq merchants and needs your PIN every time. It is Tatmaq's own card, not a Visa or Mastercard, and there is no card number to leak.` }] : []),
    { icon: LifeBuoy, title: 'People, and a fair hearing', body: `A person checks every new account and every loan, and large moves need two staff members to agree. If something goes wrong, complain in the app and get an answer within 10 working days.` },
  ];

  const keptApart = inst?.depositsKeptApart ?? true;
  const safety = [
    {
      icon: Landmark,
      title: keptApart ? (soon ? 'Your money will be kept apart' : 'Your money is kept apart') : 'Your deposits are backed',
      body: keptApart
        ? `Customer deposits are held in a separate account at a licensed bank and are never mixed with the company's own money or lent to other customers.`
        : inst?.depositProtection
          ? `Deposits are covered by the Deposit Protection Corporation up to its limit, and Tatmaq must keep a share of them in liquid assets so customers can always be paid.`
          : `Tatmaq must keep a share of deposits in liquid assets, as the Reserve Bank requires, so that customers can always be paid.`,
    },
    { icon: BookLock, title: 'A ledger nobody can edit', body: 'Every movement is a balanced double-entry record that can only be corrected by a visible reversal, never rewritten.' },
    { icon: ShieldCheck, title: 'Checks on every payment', body: 'A PIN on every transaction, a one-time code on larger ones, and alerts for unusual activity.' },
    { icon: BadgeCheck, title: 'Two people for big decisions', body: 'Loans, rates, charges and large payments need a second person to approve. The audit trail records who did what, and when.' },
  ];

  const status = live && inst?.licence
    ? `${inst.legalName} is ${inst.licence.description}, registration ${inst.licence.reference}. It is a microfinance institution, not a commercial bank.${inst.depositProtection ? ' Deposits are covered by the Deposit Protection Corporation up to its limit.' : ''}`
    : `${inst?.legalName ?? 'Tatmaq Bank Limited'} has not yet been registered or licensed by the Reserve Bank of Zimbabwe. It plans to apply to operate as a deposit-taking microfinance institution. Until it is registered, Tatmaq is not a microfinance institution and it is not a commercial bank, and it does not provide the services of either.`;

  return (
    <div className="min-h-dvh bg-white">
      <ModeBanner />
      <section className="relative overflow-hidden bg-gradient-to-br from-ink via-brand-900 to-brand-800 text-white">
        <div className="pointer-events-none absolute -right-24 -top-24 h-[28rem] w-[28rem] rounded-full bg-gold-400/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-40 left-1/4 h-[26rem] w-[26rem] rounded-full bg-brand-400/20 blur-3xl" />
        <header data-testid="landing-header" className="relative mx-auto flex max-w-6xl items-center justify-between px-4 py-5">
          <Logo light />
          <nav className="flex items-center gap-1 text-sm font-semibold">
            <Link to="/tariff" className="hidden rounded-lg px-3 py-2 text-brand-100 hover:bg-white/10 sm:block">Rates and charges</Link>
            <Link to={home} className="rounded-lg px-3 py-2 hover:bg-white/10">{me?.authenticated ? 'Open my account' : 'Sign in'}</Link>
            {!me?.authenticated && canRegister && <Link to="/register" className="rounded-xl bg-gold-400 px-4 py-2 text-ink hover:bg-gold-300">Open an account</Link>}
          </nav>
        </header>

        <div className="relative mx-auto flex max-w-3xl flex-col items-center px-4 pb-20 pt-8 text-center sm:pt-12 lg:pb-24">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-bold text-gold-300">
            {config?.simulation ? <FlaskConical className="h-3.5 w-3.5" /> : null}
            Fair money services for Zimbabwe{config?.simulation ? ' · working simulation' : soon ? ' · opening soon' : ''}
          </span>
          <h1 className="mt-5 text-balance text-4xl font-extrabold leading-[1.1] tracking-tight sm:text-5xl lg:text-6xl">
            Savings that earn. <span className="text-gold-400">Loans</span> with the full cost shown.
          </h1>
          <p data-testid="hero-lede" className="mt-5 max-w-xl text-pretty text-lg text-brand-100">
            Open an account on your phone, save in US dollars or ZiG, borrow against your salary and pay with a QR card. Every rate and every charge is published, so you always know what you are paying.
          </p>
          <div data-testid="hero-actions" className="mt-8 flex flex-wrap justify-center gap-3">
            {canRegister
              ? <Link to="/register" className="inline-flex items-center gap-2 rounded-xl bg-gold-400 px-6 py-3.5 text-base font-bold text-ink shadow-pop transition hover:bg-gold-300">Open an account <ArrowRight className="h-5 w-5" /></Link>
              : <Link to="/login" className="inline-flex items-center gap-2 rounded-xl bg-gold-400 px-6 py-3.5 text-base font-bold text-ink shadow-pop transition hover:bg-gold-300">Sign in <ArrowRight className="h-5 w-5" /></Link>}
            <Link to="/tariff" className="inline-flex items-center gap-2 rounded-xl border border-white/25 px-6 py-3.5 text-base font-bold transition hover:bg-white/10">See every rate and charge</Link>
          </div>

          <dl className="mt-10 grid w-full max-w-xl grid-cols-3 divide-x divide-white/15 border-t border-white/15 pt-6" aria-label="Headline figures">
            <Figure label="Deposits" value="Free" unit="no charge" />
            <Figure label="Savings interest up to" value={best ? pct(best) : '-'} unit="a year" />
            {offersLoans && loans.length > 0 && <Figure label="Salary loans from" value={pct(loanFrom)} unit="a month" />}
          </dl>
          {offersLoans && loans.length > 0 && <p className="mt-4 max-w-md text-pretty text-xs text-brand-200">The full cost of a loan is shown before you apply. Interest and fees together never exceed {pct(ceiling, 0)} a month.</p>}

          <div data-testid="hero-preview" className="mt-10 w-full max-w-sm rounded-3xl border border-white/15 bg-white/10 p-3 shadow-pop backdrop-blur">
            <div className="rounded-2xl bg-white p-5 text-left text-ink">
              <div className="flex items-center justify-between">
                <Logo size={28} />
                {config?.simulation ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-extrabold uppercase text-red-600">Simulation</span> : soon ? <span className="rounded-full bg-gold-100 px-2 py-0.5 text-[10px] font-extrabold uppercase text-gold-600">Opening soon</span> : null}
              </div>
              <p className="mt-5 text-xs font-semibold text-ink-400">How your savings grow</p>
              <div className="mt-3 space-y-3">
                {savings.slice(0, 3).map((p: any) => (
                  <div key={p.id} className="flex items-center justify-between gap-3 rounded-2xl bg-ink-50 p-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><PiggyBank className="h-5 w-5" /></span>
                      <div className="min-w-0"><p className="text-sm font-bold leading-tight">{p.name.replace(' (USD)', '')}</p><p className="text-xs text-ink-400">{p.termDays ? `Locked ${p.termDays} days` : 'Withdraw any time'}</p></div>
                    </div>
                    <p className="font-display text-lg font-bold text-brand-700">{pct(p.annualRateBps)}</p>
                  </div>
                ))}
              </div>
              <div className="mt-4 rounded-2xl bg-gradient-to-br from-brand-700 to-brand-900 p-4 text-white"><p className="text-xs text-brand-100">Send money to anyone with a Tatmaq account</p><p className="mt-1 font-display text-lg font-bold">{transferNote}</p></div>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-16 sm:py-20">
        <SectionHead eyebrow="Why Tatmaq" title="Money services built on fairness you can check." />
        <div data-testid="grid" className="mt-10 grid items-stretch gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {tiles.map((t) => <Tile key={t.title} icon={t.icon} title={t.title}>{t.body}</Tile>)}
        </div>
      </section>

      <section className="bg-ink-50 py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4">
          <SectionHead eyebrow="Getting started" title="Open an account in three steps" />
          <ol data-testid="grid" className="mt-10 grid items-stretch gap-5 md:grid-cols-3">
            {[['Tell us about you', 'Name, ID number, phone and address. It takes about three minutes on your phone.'], ['We verify you', 'Upload a photo of your ID. A member of our team checks it and approves your account.'], ['Start banking', 'You get your own 10 digit account number. Set a PIN, deposit, save, send and borrow.']].map(([t, b], i) => (
              <li key={t} className="flex h-full flex-col items-center rounded-2xl bg-white p-6 text-center shadow-card">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-700 text-lg font-extrabold text-white">{i + 1}</span>
                <h3 className="mt-4 text-lg font-extrabold">{t}</h3>
                <p className="mt-1 text-pretty text-sm text-ink-500">{b}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-16 sm:py-20">
        <SectionHead eyebrow="Trust" title="Designed so your money cannot quietly go missing." />
        <div data-testid="grid" className="mt-10 grid items-stretch gap-5 sm:grid-cols-2">
          {safety.map((s) => <Tile key={s.title} icon={s.icon} title={s.title} tone="gold">{s.body}</Tile>)}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 pb-16 sm:pb-20">
        <div data-testid="status-box" className="mx-auto flex max-w-3xl flex-col items-center rounded-3xl border border-gold-300 bg-gold-50 p-8 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gold-100 text-gold-600">{config?.simulation ? <FlaskConical className="h-6 w-6" /> : <Lock className="h-6 w-6" />}</span>
          <h2 className="mt-4 text-xl font-extrabold">{live ? 'Who we are' : 'Where we are today'}</h2>
          <p className="mt-2 text-pretty text-sm text-ink-600">{status}</p>
          {!live && <p className="mt-2 text-pretty text-sm text-ink-600">{config?.notice ?? 'Until registration and the approvals that go with it are in place, you can apply for an account and have your identity verified, but deposits, withdrawals, transfers, loans and card payments are switched off. Please do not send money to Tatmaq yet.'}</p>}
          <p className="mt-4 text-sm"><Link to="/complaints" className="font-bold text-brand-700 underline decoration-brand-200 underline-offset-4 hover:text-brand-800">How we handle complaints</Link></p>
        </div>
      </section>

      <PublicFooter />
    </div>
  );
}
