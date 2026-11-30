import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity, ArrowDownToLine, ArrowUpFromLine, Banknote, Bell, BookOpen, Building2, ChartColumn, ClipboardCheck, CreditCard, FileText, FlaskConical, HandCoins, HeartPulse, History, House, IdCard, LayoutDashboard,
  LifeBuoy, Lock, LogOut, Menu, MessageSquare, PiggyBank, Receipt, Rocket, Scale, ScanLine, ScrollText, Send, Settings, ShieldCheck, Siren, Smartphone, TrendingUp, UserCog, Users, Vault, X,
} from 'lucide-react';
import { get } from '../lib/api';
import { fmtDate, timeAgo } from '../lib/format';
import { useAuth } from '../state/auth';
import { Avatar, Badge, Loading, Logo, cx } from './ui';
import { DisplayPicker } from './DisplayToggle';
import { PublicFooter } from './PublicFooter';

/**
 * A strip across the top that says which kind of installation this is: a demo (SIMULATION), or a real one that is not yet allowed to move
 * customer money (SETUP). A live system shows nothing. It also publishes its height as --banner, so sticky headers sit just below it.
 */
export function ModeBanner() {
  const { config, me } = useAuth();
  const shown = !!config?.ready && config.mode !== 'PRODUCTION';
  useEffect(() => {
    document.documentElement.style.setProperty('--banner', shown ? '29px' : '0px');
    return () => document.documentElement.style.setProperty('--banner', '0px');
  }, [shown]);
  if (!shown) return null;
  const staff = me?.actor?.kind === 'STAFF';
  return (
    <div className="no-print sticky top-0 z-40 flex h-[29px] items-center justify-center gap-2 overflow-hidden bg-ink-900 px-3 text-center text-[11px] font-semibold text-gold-300 sm:text-xs">
      {config.simulation ? <FlaskConical className="h-3.5 w-3.5 shrink-0" /> : <Lock className="h-3.5 w-3.5 shrink-0" />}
      {config.simulation ? (
        <span className="truncate"><b className="text-white">SIMULATION MODE</b> · no real money moves, no real deposits are taken{me?.businessDate ? ` · business date ${fmtDate(me.businessDate)}` : ''}</span>
      ) : (
        <span className="truncate"><b className="text-white">PRE-LAUNCH</b> · online, but customer money is locked until Tatmaq goes live{staff ? ' · finish the checklist under Go live' : ''}</span>
      )}
    </div>
  );
}

/** In simulation the "SMS" a real bank would send is shown here, so one-time codes can be used without a phone. */
export function SmsInbox({ staff }: { staff?: boolean }) {
  const { config } = useAuth();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['sim-outbox', staff],
    queryFn: () => get<{ messages: any[] }>(staff ? '/admin/sim/outbox' : '/me/sim/outbox'),
    enabled: !!config?.simulation && open,
    refetchInterval: open ? 3000 : false,
  });
  if (!config?.simulation) return null;
  return (
    <>
      <button onClick={() => setOpen((o) => !o)} className="no-print fixed bottom-20 right-3 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-ink text-gold-300 shadow-pop transition hover:scale-105 lg:bottom-5 lg:right-5" aria-label="Simulated SMS inbox" title="Simulated SMS inbox">
        <Smartphone className="h-5 w-5" />
      </button>
      {open && (
        <div className="no-print fixed bottom-36 right-3 z-40 w-[min(22rem,calc(100vw-1.5rem))] animate-fade overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-pop lg:bottom-20 lg:right-5">
          <div className="flex items-center justify-between bg-ink px-4 py-3 text-white">
            <div className="flex items-center gap-2 text-sm font-bold"><MessageSquare className="h-4 w-4 text-gold-300" /> Simulated SMS inbox</div>
            <button onClick={() => setOpen(false)} aria-label="Close"><X className="h-4 w-4" /></button>
          </div>
          <div className="max-h-80 space-y-2 overflow-y-auto bg-ink-50 p-3">
            <p className="text-[11px] text-ink-400">A live system would text these. Nothing here was sent to a real phone.</p>
            {(q.data?.messages ?? []).length === 0 && <p className="py-6 text-center text-sm text-ink-400">No messages yet.</p>}
            {(q.data?.messages ?? []).map((m) => (
              <div key={m.id} className="rounded-xl rounded-tl-sm bg-white p-3 text-sm shadow-sm">
                <div className="mb-1 flex items-center justify-between text-[11px] text-ink-400"><span>{m.channel} to {staff ? m.username ?? m.to_address : m.to_address}</span><span>{timeAgo(m.created_at)}</span></div>
                {m.subject && <p className="font-bold">{m.subject}</p>}
                <p className="text-ink-700">{m.body}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

export function NotificationBell({ to }: { to: string }) {
  const { me } = useAuth();
  const q = useQuery({
    queryKey: ['unread'],
    queryFn: () => get<{ notifications: any[] }>(to.startsWith('/admin') ? '/admin/notifications?unread=1' : '/me/notifications?unread=1'),
    refetchInterval: 20_000,
    enabled: !!me?.authenticated,
  });
  const n = q.data?.notifications.length ?? 0;
  return (
    <Link to={to} className="relative rounded-xl p-2 text-ink-500 hover:bg-ink-50" aria-label="Notifications">
      <Bell className="h-5 w-5" />
      {n > 0 && <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-gold-400 px-1 text-[10px] font-extrabold text-ink">{n > 9 ? '9+' : n}</span>}
    </Link>
  );
}

// ------------------------------------------------------------------------------------------------ customer app

const CUSTOMER_NAV = [
  { to: '/app', label: 'Home', icon: House, end: true },
  { to: '/app/send', label: 'Send money', icon: Send },
  { to: '/app/deposit', label: 'Deposit', icon: ArrowDownToLine },
  { to: '/app/withdraw', label: 'Withdraw', icon: ArrowUpFromLine },
  { to: '/app/savings', label: 'Savings', icon: PiggyBank },
  { to: '/app/loans', label: 'Loans', icon: HandCoins },
  { to: '/app/cards', label: 'Cards', icon: CreditCard },
  { to: '/app/transactions', label: 'Transactions', icon: History },
  { to: '/app/statements', label: 'Statements', icon: FileText },
  { to: '/app/documents', label: 'Documents', icon: ScrollText },
  { to: '/app/complaints', label: 'Help and complaints', icon: LifeBuoy },
  { to: '/app/profile', label: 'Profile', icon: IdCard },
  { to: '/app/security', label: 'Security', icon: ShieldCheck },
];
/** Merchants (customers a Super Administrator has allowed to take QR card payments) also get the page to take them, right after Cards. */
const customerNav = (merchant: boolean) => (merchant ? [...CUSTOMER_NAV.slice(0, 7), { to: '/app/accept', label: 'Accept payments', icon: ScanLine }, ...CUSTOMER_NAV.slice(7)] : CUSTOMER_NAV);
const TABS = [
  { to: '/app', label: 'Home', icon: House, end: true },
  { to: '/app/send', label: 'Send', icon: Send },
  { to: '/app/cards', label: 'Cards', icon: CreditCard },
  { to: '/app/loans', label: 'Loans', icon: HandCoins },
  { to: '/app/more', label: 'More', icon: Menu },
];
/** Until an application is approved only these pages work, so the phone tab bar offers nothing else. */
const APPLICANT_TABS = [
  { to: '/app/pending', label: 'Application', icon: ClipboardCheck, end: false },
  { to: '/app/documents', label: 'Documents', icon: ScrollText, end: false },
  { to: '/app/profile', label: 'Profile', icon: IdCard, end: false },
  { to: '/app/security', label: 'Security', icon: ShieldCheck, end: false },
];
const APPLICANT_PATHS = ['/app/documents', '/app/profile', '/app/security'];

export function CustomerLayout() {
  const { me, signOut, config } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const pending = ['PENDING_APPROVAL', 'REJECTED'].includes(me?.profile?.status);
  const nav_ = customerNav(!!me?.profile?.merchant);
  const items = pending ? nav_.filter((i) => APPLICANT_PATHS.includes(i.to)) : nav_;
  const tabs = pending ? APPLICANT_TABS : TABS;
  return (
    <div className="min-h-dvh bg-ink-50">
      <ModeBanner />
      <div className="mx-auto flex max-w-7xl">
        <aside className="no-print sticky top-[calc(var(--banner)_+_3px)] hidden h-[calc(100dvh-var(--banner)_-_3px)] w-64 shrink-0 flex-col px-4 py-6 lg:flex">
          <Link to="/app" className="mb-8 px-2"><Logo /></Link>
          <nav className="flex-1 space-y-1 overflow-y-auto scroll-thin">
            {pending && <NavLink to="/app/pending" className={({ isActive }) => cx('flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold', isActive ? 'bg-brand-700 text-white' : 'text-ink-500 hover:bg-white')}><ClipboardCheck className="h-[18px] w-[18px]" /> My application</NavLink>}
            {items.map((i) => (
              <NavLink key={i.to} to={i.to} end={i.end} className={({ isActive }) => cx('flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition', isActive ? 'bg-brand-700 text-white shadow-sm' : 'text-ink-500 hover:bg-white hover:text-ink')}>
                <i.icon className="h-[18px] w-[18px]" /> {i.label}
              </NavLink>
            ))}
          </nav>
          <div className="mt-3 border-t border-ink-100 px-2 pt-3"><DisplayPicker /></div>
          <button onClick={async () => { await signOut(); nav('/login'); }} className="mt-2 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-ink-400 hover:bg-white hover:text-red-600"><LogOut className="h-[18px] w-[18px]" /> Sign out</button>
        </aside>
        <div className="min-w-0 flex-1">
          <header className="no-print sticky top-[var(--banner)] z-30 flex items-center justify-between border-b border-ink-100 bg-ink-50/85 px-4 py-3 backdrop-blur lg:top-[calc(var(--banner)_+_3px)] lg:border-0 lg:bg-ink-50/90 lg:px-8 lg:pb-3 lg:pt-6">
            <Link to="/app" className="lg:hidden"><Logo size={30} /></Link>
            <p className="hidden text-sm text-ink-400 lg:block">Welcome back, <b className="text-ink">{me?.actor?.label.split(' ')[0]}</b></p>
            <div className="flex items-center gap-1">
              <NotificationBell to="/app/notifications" />
              <Link to="/app/profile" aria-label="Profile"><Avatar name={me?.actor?.label ?? '?'} size={34} /></Link>
            </div>
          </header>
          <main className="px-4 pb-28 pt-4 lg:px-8 lg:pb-12">
            {config && !config.features.moneyMovement && !pending && (
              <div className="mb-4 flex items-start gap-3 rounded-2xl border border-gold-300 bg-gold-50 px-4 py-3 text-sm text-ink-700"><Lock className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" /><p><b>Tatmaq is not taking money yet.</b> Deposits, withdrawals, transfers and loans open when Tatmaq goes live. Please do not send money to Tatmaq before then.</p></div>
            )}
            <div key={loc.pathname} className="animate-fade"><Outlet /></div>
          </main>
        </div>
      </div>
      <nav className="no-print pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-ink-100 bg-white/95 backdrop-blur lg:hidden">
        <div className="mx-auto grid max-w-lg" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map((t) => (
            <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => cx('flex flex-col items-center gap-0.5 py-2.5 text-[11px] font-semibold', isActive ? 'text-brand-700' : 'text-ink-400')}>
              <t.icon className="h-5 w-5" /> {t.label}
            </NavLink>
          ))}
        </div>
      </nav>
      <SmsInbox />
    </div>
  );
}

export function MorePage() {
  const { me, signOut } = useAuth();
  const nav = useNavigate();
  return (
    <div>
      <h1 className="mb-4 text-2xl font-extrabold tracking-tight">More</h1>
      <div className="grid grid-cols-3 gap-3">
        {customerNav(!!me?.profile?.merchant).filter((i) => !['/app', '/app/send', '/app/cards', '/app/loans'].includes(i.to)).map((i) => (
          <Link key={i.to} to={i.to} className="flex flex-col items-center gap-2 rounded-2xl border border-ink-100 bg-white p-4 text-center text-xs font-bold text-ink-700 shadow-card">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><i.icon className="h-5 w-5" /></span>{i.label}
          </Link>
        ))}
        <Link to="/tariff" className="flex flex-col items-center gap-2 rounded-2xl border border-ink-100 bg-white p-4 text-center text-xs font-bold text-ink-700 shadow-card"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gold-100 text-gold-600"><Receipt className="h-5 w-5" /></span>Charges</Link>
        <button onClick={async () => { await signOut(); nav('/login'); }} className="flex flex-col items-center gap-2 rounded-2xl border border-ink-100 bg-white p-4 text-center text-xs font-bold text-red-600 shadow-card"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50"><LogOut className="h-5 w-5" /></span>Sign out</button>
      </div>
      <div className="mt-4 rounded-2xl border border-ink-100 bg-white p-4 shadow-card"><DisplayPicker /></div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ admin portal

interface NavItem { to: string; label: string; icon: typeof House; perm?: string[]; badge?: string; end?: boolean; simulation?: boolean }
const ADMIN_NAV: Array<{ group: string; items: NavItem[] }> = [
  { group: 'Overview', items: [{ to: '/admin', label: 'Dashboard', icon: LayoutDashboard, end: true, perm: ['reports.view'] }, { to: '/admin/approvals', label: 'Approvals', icon: ClipboardCheck, badge: 'approvals', perm: ['approvals.view'] }] },
  { group: 'Customers', items: [{ to: '/admin/customers', label: 'Customers', icon: Users, badge: 'customerApplications', perm: ['customers.view'] }, { to: '/admin/cards', label: 'Cards', icon: CreditCard, badge: 'cards', perm: ['cards.view'] }, { to: '/admin/complaints', label: 'Complaints', icon: LifeBuoy, badge: 'complaints', perm: ['complaints.view', 'complaints.manage'] }] },
  { group: 'Banking', items: [
    { to: '/admin/deposits', label: 'Deposits', icon: ArrowDownToLine, badge: 'deposits', perm: ['deposits.view'] },
    { to: '/admin/withdrawals', label: 'Withdrawals', icon: ArrowUpFromLine, badge: 'withdrawals', perm: ['withdrawals.view'] },
    { to: '/admin/transactions', label: 'Transactions', icon: Activity, perm: ['reports.view', 'transfers.view'] },
  ] },
  { group: 'Lending & savings', items: [
    { to: '/admin/loans', label: 'Loans', icon: HandCoins, badge: 'loanApplications', perm: ['loans.view'] },
    { to: '/admin/savings', label: 'Savings & interest', icon: PiggyBank, badge: 'interestRuns', perm: ['savings.products', 'interest.create_run', 'interest.approve_run', 'reports.view'] },
    { to: '/admin/fund', label: 'Common fund', icon: Vault, perm: ['fund.view'] },
  ] },
  { group: 'Control', items: [
    { to: '/admin/charges', label: 'Charges & limits', icon: Banknote, perm: ['fees.manage', 'limits.manage', 'reports.view', 'settings.manage'] },
    { to: '/admin/pricing', label: 'Pricing & profit', icon: TrendingUp, perm: ['fees.manage', 'settings.manage', 'reports.view'] },
    { to: '/admin/reports', label: 'Reports', icon: ChartColumn, perm: ['reports.view'] },
    { to: '/admin/reconciliation', label: 'Reconciliation', icon: Scale, badge: 'reconciliationItems', perm: ['reconciliation.manage', 'reports.view'] },
    { to: '/admin/compliance', label: 'Compliance', icon: Siren, badge: 'suspiciousAlerts', perm: ['compliance.view'] },
    { to: '/admin/audit', label: 'Audit trail', icon: BookOpen, perm: ['audit.view'] },
  ] },
  { group: 'Platform', items: [
    { to: '/admin/staff', label: 'Staff & roles', icon: UserCog, perm: ['staff.manage'] },
    { to: '/admin/go-live', label: 'Go live', icon: Rocket, perm: ['settings.manage', 'system.golive'] },
    { to: '/admin/settings', label: 'Settings', icon: Settings, perm: ['settings.manage', 'fund.view'] },
    { to: '/admin/system', label: 'System health', icon: HeartPulse, perm: ['system.operate'] },
    { to: '/admin/simulation', label: 'Simulation tools', icon: FlaskConical, perm: ['simulation.use'], simulation: true },
  ] },
];

export function AdminLayout() {
  const { me, can, signOut, config } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const firstRender = useRef(true);
  useEffect(() => { if (firstRender.current) { firstRender.current = false; return; } setOpen(false); }, [loc.pathname]);
  const dash = useQuery({ queryKey: ['admin-pending'], queryFn: () => get<{ pending: Record<string, number> }>('/admin/dashboard'), refetchInterval: 30_000, enabled: can('reports.view') });
  const pending = dash.data?.pending ?? {};
  const sidebar = (
    <div className="flex h-full flex-col bg-ink-800 text-ink-200">
      <div className="flex items-center gap-2 px-5 py-5"><Logo light size={32} /><Badge tone="amber" className="ml-1">Admin</Badge></div>
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-4 scroll-thin">
        {ADMIN_NAV.map((g) => {
          const items = g.items.filter((i) => (!i.perm || i.perm.some((p) => can(p))) && (!i.simulation || config?.simulation));
          if (!items.length) return null;
          return (
            <div key={g.group}>
              <p className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-widest text-ink-300">{g.group}</p>
              {items.map((i) => {
                const n = i.badge ? pending[i.badge] ?? 0 : 0;
                return (
                  <NavLink key={i.to} to={i.to} end={i.end} className={({ isActive }) => cx('flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-semibold transition', isActive ? 'bg-brand-700 text-white' : 'text-ink-300 hover:bg-ink-700 hover:text-white')}>
                    <i.icon className="h-4 w-4" /> <span className="flex-1">{i.label}</span>
                    {n > 0 && <span className="rounded-full bg-gold-400 px-1.5 text-[11px] font-extrabold text-ink">{n}</span>}
                  </NavLink>
                );
              })}
            </div>
          );
        })}
      </nav>
      <div className="border-t border-ink-700 p-3">
        <div className="px-2 pb-2"><DisplayPicker tone="dark" /></div>
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <Link to="/admin/security" className="flex min-w-0 flex-1 items-center gap-3 rounded-lg transition hover:opacity-80" title="My security">
            <Avatar name={me?.actor?.label ?? '?'} size={34} />
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold text-white">{me?.actor?.label}</p><p className="truncate text-xs text-ink-300">{me?.actor?.roles.map((r) => r.replace(/_/g, ' ').toLowerCase()).join(', ')}</p></div>
          </Link>
          <button onClick={async () => { await signOut(); nav('/login'); }} className="rounded-lg p-2 text-ink-300 hover:bg-ink-700 hover:text-white" aria-label="Sign out"><LogOut className="h-4 w-4" /></button>
        </div>
      </div>
    </div>
  );
  return (
    <div className="min-h-dvh bg-ink-50">
      <ModeBanner />
      <div className="flex">
        <aside className="no-print sticky top-[var(--banner)] hidden h-[calc(100dvh-var(--banner))] w-64 shrink-0 lg:block">{sidebar}</aside>
        {open && (
          <div className="no-print fixed inset-0 z-50 lg:hidden"><div className="absolute inset-0 bg-ink-900/60" onClick={() => setOpen(false)} /><div className="absolute inset-y-0 left-0 w-72 animate-fade">{sidebar}</div></div>
        )}
        <div className="min-w-0 flex-1">
          <header className="no-print sticky top-[var(--banner)] z-30 flex items-center justify-between border-b border-ink-100 bg-white/90 px-4 py-3 backdrop-blur lg:px-8">
            <div className="flex items-center gap-3"><button className="rounded-lg p-2 text-ink-500 hover:bg-ink-50 lg:hidden" onClick={() => setOpen(true)} aria-label="Menu"><Menu className="h-5 w-5" /></button><div className="flex items-center gap-2 text-sm text-ink-400"><Building2 className="h-4 w-4" /> Tatmaq operations</div></div>
            <NotificationBell to="/admin/notifications" />
          </header>
          <main className="px-4 pb-24 pt-5 lg:px-8"><div key={loc.pathname} className="animate-fade"><Suspense fallback={<Loading />}><Outlet /></Suspense></div></main>
        </div>
      </div>
      <SmsInbox staff />
    </div>
  );
}

/** `narrow` suits a form, `reading` a long document, `wide` a table. The header and footer are the same on every public page and stay centred whatever the width. */
export function PublicShell({ children, wide, size }: { children: ReactNode; wide?: boolean; size?: 'narrow' | 'reading' | 'wide' }) {
  const { config } = useAuth();
  const width = size ?? (wide ? 'wide' : 'narrow');
  return (
    <div className="flex min-h-dvh flex-col bg-ink-50">
      <ModeBanner />
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
        <Link to="/"><Logo /></Link>
        <nav className="flex items-center gap-1 text-sm font-semibold">
          <Link to="/tariff" className="hidden rounded-lg px-3 py-2 text-ink-500 hover:bg-white sm:block">Rates and charges</Link>
          <Link to="/login" className="rounded-lg px-3 py-2 text-ink-700 hover:bg-white">Sign in</Link>
          {config?.registrationOpen !== false && <Link to="/register" className="rounded-xl bg-brand-700 px-4 py-2 text-white hover:bg-brand-800">Open an account</Link>}
        </nav>
      </header>
      <main className={cx('mx-auto w-full flex-1 px-4 pb-12', width === 'wide' ? 'max-w-6xl' : width === 'reading' ? 'max-w-3xl' : 'max-w-xl')}>{children}</main>
      <PublicFooter tone="plain" />
    </div>
  );
}
