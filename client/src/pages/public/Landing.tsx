import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, BookLock, CreditCard, FlaskConical, HandCoins, Landmark, Lock, PiggyBank, ScrollText, ShieldCheck, Users, Wallet } from 'lucide-react';
import { get } from '../../lib/api';
import { pct } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Logo } from '../../components/ui';
import { DisplayPicker } from '../../components/DisplayToggle';
import { ModeBanner } from '../../components/layout';

/** What the page may promise depends on the installation: before launch it describes how Tatmaq will work, in the future tense. */
function features(soon: boolean, offers: { loans: boolean; cards: boolean }) {
  return [
    { icon: PiggyBank, title: soon ? 'Savings that will earn' : 'Savings that actually earn', body: soon ? 'Interest will build up every day and be paid into your account. No hidden deductions, and every rate published.' : 'Interest builds up every day and is paid into your account. No hidden deductions, and every rate is published.' },
    { icon: Wallet, title: 'Your money, when you need it', body: soon ? 'You will be able to withdraw to a bank account, mobile money or cash at our office, within limits that grow as you verify more.' : 'Withdraw to mobile money, a bank account or cash at our office, within limits that grow as you verify more.' },
    { icon: ScrollText, title: 'Charges you can read', body: soon ? 'Deposits will be free. Small payments will be free. Anything else is on one page, so your savings are not quietly eaten away.' : 'Deposits are free. Small payments are free. Anything else is on one page, so your savings are not quietly eaten away.' },
    ...(offers.loans ? [{ icon: HandCoins, title: 'Loans with the full cost shown', body: 'Before you apply you see your monthly payment, the total you will repay and the yearly cost. Settle early and pay interest only to that day.' }] : []),
    ...(offers.cards ? [{ icon: CreditCard, title: soon ? 'A QR card, from Tatmaq' : 'A QR card, from Tatmaq', body: soon ? 'You will get a card with a QR code, in the app in seconds or printed for you. It pays at Tatmaq merchants and needs your PIN each time. There is no card number to leak.' : 'A card with a QR code, in the app in seconds or printed for you. It pays at Tatmaq merchants and needs your PIN each time. There is no card number to leak.' }] : []),
    { icon: Users, title: 'People, not just apps', body: 'Every new account is checked by a person. Large moves need two staff members to agree.' },
  ];
}

function safety(soon: boolean) {
  return [
    { icon: Landmark, title: soon ? 'Your money will be kept apart' : 'Your money is kept apart', body: soon ? 'Customer money will be held in a separate safeguarded account at a licensed bank and never mixed with the company\'s own money.' : 'Customer money is held in a separate safeguarded account and is never mixed with the company\'s own money.' },
    { icon: BookLock, title: 'A ledger nobody can edit', body: 'Every movement is a balanced double-entry record that can only be corrected by a visible reversal, never rewritten.' },
    { icon: ShieldCheck, title: 'Checks on every payment', body: 'A PIN on every transaction, a one-time code on larger ones, and alerts for unusual activity.' },
    { icon: BadgeCheck, title: 'Two people for big decisions', body: 'Loans, rates, charges and large payments need a second person to approve. The audit trail records who did what, and when.' },
  ];
}

export function Landing() {
  const { me, config } = useAuth();
  const tariff = useQuery({ queryKey: ['tariff'], queryFn: () => get<any>('/public/tariff') });
  const savings = (tariff.data?.savings ?? []).filter((p: any) => p.currency === 'USD' && p.annualRateBps > 0);
  const best = savings.reduce((m: number, p: any) => Math.max(m, p.annualRateBps), 0);
  const loan = (tariff.data?.loans ?? []).filter((p: any) => p.currency === 'USD').reduce((m: number, p: any) => Math.min(m, p.monthlyRateBps), 10_000);
  const home = me?.authenticated ? (me.actor?.kind === 'STAFF' ? '/admin' : '/app') : '/login';
  const soon = config?.mode === 'SETUP';
  const canRegister = config?.registrationOpen !== false;

  return (
    <div className="min-h-dvh bg-white">
      <ModeBanner />
      <section className="relative overflow-hidden bg-gradient-to-br from-ink via-brand-900 to-brand-800 text-white">
        <div className="pointer-events-none absolute -right-24 -top-24 h-[28rem] w-[28rem] rounded-full bg-gold-400/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-40 left-1/4 h-[26rem] w-[26rem] rounded-full bg-brand-400/20 blur-3xl" />
        <header className="relative mx-auto flex max-w-6xl items-center justify-between px-4 py-5">
          <Logo light />
          <nav className="flex items-center gap-1 text-sm font-semibold">
            <Link to="/tariff" className="hidden rounded-lg px-3 py-2 text-brand-100 hover:bg-white/10 sm:block">Rates and charges</Link>
            <Link to={home} className="rounded-lg px-3 py-2 hover:bg-white/10">{me?.authenticated ? 'Open my account' : 'Sign in'}</Link>
            {!me?.authenticated && canRegister && <Link to="/register" className="rounded-xl bg-gold-400 px-4 py-2 text-ink hover:bg-gold-300">Open an account</Link>}
          </nav>
        </header>

        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 pb-20 pt-10 lg:grid-cols-2 lg:pb-28 lg:pt-16">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-bold text-gold-300">{config?.simulation ? <FlaskConical className="h-3.5 w-3.5" /> : null} Fair banking for Zimbabwe{config?.simulation ? ' · working simulation' : soon ? ' · opening soon' : ''}</span>
            <h1 className="mt-5 text-4xl font-extrabold leading-[1.1] tracking-tight sm:text-5xl lg:text-6xl">The bank that lets you <span className="text-gold-400">keep</span> what you earn.</h1>
            <p className="mt-5 max-w-xl text-lg text-brand-100">Savings that pay interest, loans with the full cost on the first page, and charges you can read in a minute. Built for people whose money is hard-earned.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              {canRegister
                ? <Link to="/register" className="inline-flex items-center gap-2 rounded-xl bg-gold-400 px-6 py-3.5 text-base font-bold text-ink shadow-pop transition hover:bg-gold-300">Open an account <ArrowRight className="h-5 w-5" /></Link>
                : <Link to="/login" className="inline-flex items-center gap-2 rounded-xl bg-gold-400 px-6 py-3.5 text-base font-bold text-ink shadow-pop transition hover:bg-gold-300">Sign in <ArrowRight className="h-5 w-5" /></Link>}
              <Link to="/tariff" className="inline-flex items-center gap-2 rounded-xl border border-white/25 px-6 py-3.5 text-base font-bold transition hover:bg-white/10">See every rate and charge</Link>
            </div>
            <dl className="mt-10 grid max-w-lg grid-cols-3 gap-4 border-t border-white/15 pt-6">
              <div><dt className="text-xs text-brand-200">Deposits</dt><dd className="font-display text-2xl font-bold">Free</dd></div>
              <div><dt className="text-xs text-brand-200">Fixed deposits up to</dt><dd className="font-display text-2xl font-bold">{best ? `${pct(best, 1)} a year` : '-'}</dd></div>
              <div><dt className="text-xs text-brand-200">Loans from</dt><dd className="font-display text-2xl font-bold">{pct(loan, 1)} a month</dd></div>
            </dl>
          </div>

          <div className="relative mx-auto w-full max-w-sm">
            <div className="rounded-3xl border border-white/15 bg-white/10 p-3 shadow-pop backdrop-blur">
              <div className="rounded-2xl bg-white p-5 text-ink">
                <div className="flex items-center justify-between"><Logo size={28} />{config?.simulation ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-extrabold uppercase text-red-600">Simulation</span> : soon ? <span className="rounded-full bg-gold-100 px-2 py-0.5 text-[10px] font-extrabold uppercase text-gold-600">Preview</span> : null}</div>
                <p className="mt-6 text-xs font-semibold text-ink-400">How your savings grow</p>
                <div className="mt-3 space-y-3">
                  {savings.slice(0, 3).map((p: any) => (
                    <div key={p.id} className="flex items-center justify-between rounded-2xl bg-ink-50 p-3.5">
                      <div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><PiggyBank className="h-5 w-5" /></span><div><p className="text-sm font-bold leading-tight">{p.name.replace(' (USD)', '')}</p><p className="text-xs text-ink-400">{p.termDays ? `Locked ${p.termDays} days` : 'Withdraw any time'}</p></div></div>
                      <p className="font-display text-lg font-bold text-brand-700">{pct(p.annualRateBps)}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-4 rounded-2xl bg-gradient-to-br from-brand-700 to-brand-900 p-4 text-white"><p className="text-xs text-brand-100">Send money to anyone with a Tatmaq account</p><p className="font-display mt-1 text-lg font-bold">Instant, and free</p></div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-20">
        <div className="max-w-2xl"><p className="text-sm font-bold uppercase tracking-widest text-brand-700">Why Tatmaq</p><h2 className="mt-2 text-3xl font-extrabold tracking-tight sm:text-4xl">Banking built on fairness you can check.</h2></div>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {features(soon, { loans: config?.features.loans ?? true, cards: config?.features.cards ?? true }).map((f) => (
            <div key={f.title} className="rounded-2xl border border-ink-100 bg-white p-6 shadow-card transition hover:-translate-y-1 hover:shadow-pop">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-700"><f.icon className="h-6 w-6" /></span>
              <h3 className="mt-4 text-lg font-extrabold">{f.title}</h3>
              <p className="mt-1.5 text-sm text-ink-500">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="bg-ink-50 py-20">
        <div className="mx-auto max-w-6xl px-4">
          <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">Open an account in three steps</h2>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {[['Tell us about you', 'Name, ID number, phone and address. It takes about three minutes on your phone.'], ['We verify you', 'Upload a photo of your ID. A member of our team checks it and approves your account.'], ['Start banking', 'You get your own 10 digit account number. Set a PIN, deposit, save, send and borrow.']].map(([t, b], i) => (
              <li key={t} className="rounded-2xl bg-white p-6 shadow-card"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-700 text-lg font-extrabold text-white">{i + 1}</span><h3 className="mt-4 text-lg font-extrabold">{t}</h3><p className="mt-1 text-sm text-ink-500">{b}</p></li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-20">
        <div className="max-w-2xl"><p className="text-sm font-bold uppercase tracking-widest text-brand-700">Trust</p><h2 className="mt-2 text-3xl font-extrabold tracking-tight sm:text-4xl">Designed so your money cannot quietly go missing.</h2></div>
        <div className="mt-10 grid gap-5 sm:grid-cols-2">
          {safety(soon).map((s) => (
            <div key={s.title} className="flex gap-4 rounded-2xl border border-ink-100 p-6">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gold-100 text-gold-600"><s.icon className="h-6 w-6" /></span>
              <div><h3 className="text-lg font-extrabold">{s.title}</h3><p className="mt-1 text-sm text-ink-500">{s.body}</p></div>
            </div>
          ))}
        </div>
      </section>

      {config?.mode !== 'PRODUCTION' && (
        <section className="mx-auto max-w-6xl px-4 pb-20">
          <div className="rounded-3xl border border-gold-300 bg-gold-50 p-8">
            <div className="flex items-start gap-4">{config?.simulation ? <FlaskConical className="mt-1 h-6 w-6 shrink-0 text-gold-600" /> : <Lock className="mt-1 h-6 w-6 shrink-0 text-gold-600" />}
              <div>
                <h2 className="text-xl font-extrabold">Where we are today</h2>
                <p className="mt-2 max-w-3xl text-sm text-ink-600">{config?.notice ?? 'Tatmaq is working through its licence application.'} {config?.simulation ? 'Tatmaq will take real deposits and lend only once the required licence and approvals are in place and the system has passed security and compliance review. Until then you can explore everything with simulated money.' : 'We will tell you in writing when real banking starts. Until then, please do not send money to Tatmaq.'}</p>
              </div>
            </div>
          </div>
        </section>
      )}

      <footer className="border-t border-ink-100 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-8 text-sm text-ink-400">
          <Logo size={26} />
          <div className="flex gap-5 font-semibold"><Link to="/tariff" className="hover:text-ink">Rates and charges</Link><Link to="/terms" className="hover:text-ink">Terms</Link><Link to="/privacy" className="hover:text-ink">Privacy</Link><Link to="/login" className="hover:text-ink">Sign in</Link>{canRegister && <Link to="/register" className="hover:text-ink">Open an account</Link>}</div>
          <p>Tatmaq Bank Limited · Zimbabwe</p>
          <div className="w-full sm:w-auto"><DisplayPicker /></div>
        </div>
      </footer>
    </div>
  );
}
