import { lazy, type ComponentType, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { useAuth } from './state/auth';
import { Button, Loading } from './components/ui';
import { Needs } from './components/shared';
import { AdminLayout, CustomerLayout, MorePage } from './components/layout';

import { FirstRun } from './pages/public/FirstRun';
import { Landing } from './pages/public/Landing';
import { Login } from './pages/public/Login';
import { Register } from './pages/public/Register';
import { ForgotPage } from './pages/public/Forgot';
import { TariffPage } from './pages/public/Tariff';
import { LegalPage } from './pages/public/Legal';
import { ComplaintsInfoPage } from './pages/public/ComplaintsInfo';
import { ComplaintsPage } from './pages/customer/Complaints';
import { ChangePasswordPage, SetPinPage } from './pages/shared/Setup';
import { NotificationsPage } from './pages/shared/Notifications';
import { SecurityPage } from './pages/shared/Security';

import { Dashboard } from './pages/customer/Dashboard';
import { AccountDetail, AccountsPage } from './pages/customer/Accounts';
import { DepositPage } from './pages/customer/Deposit';
import { WithdrawPage } from './pages/customer/Withdraw';
import { SendPage } from './pages/customer/Send';
import { CardLandingPage } from './pages/public/CardLanding';
import { AcceptPage } from './pages/customer/Accept';
import { TransactionsPage } from './pages/customer/Transactions';
import { StatementsPage } from './pages/customer/Statements';
import { SavingsPage } from './pages/customer/Savings';
import { LoansPage } from './pages/customer/Loans';
import { LoanApplyPage } from './pages/customer/LoanApply';
import { ApplicationDetailPage, LoanDetailPage } from './pages/customer/LoanDetail';
import { CardsPage } from './pages/customer/Cards';
import { ProfilePage } from './pages/customer/Profile';
import { DocumentsPage } from './pages/customer/Documents';
import { PendingPage } from './pages/customer/Pending';


/** The admin portal and its charts load on demand, so customers on mobile data never download them. */
function lazyPage<M extends Record<string, ComponentType<any>>, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] })));
}
const AdminDashboard = lazyPage(() => import('./pages/admin/Dashboard'), 'AdminDashboard');
const ApprovalsPage = lazyPage(() => import('./pages/admin/Approvals'), 'ApprovalsPage');
const CustomersPage = lazyPage(() => import('./pages/admin/Customers'), 'CustomersPage');
const CustomerDetailPage = lazyPage(() => import('./pages/admin/CustomerDetail'), 'CustomerDetailPage');
const DepositsPage = lazyPage(() => import('./pages/admin/Deposits'), 'DepositsPage');
const WithdrawalsPage = lazyPage(() => import('./pages/admin/Withdrawals'), 'WithdrawalsPage');
const TransactionsAdminPage = lazyPage(() => import('./pages/admin/Transactions'), 'TransactionsAdminPage');
const LoansAdminPage = lazyPage(() => import('./pages/admin/Loans'), 'LoansAdminPage');
const LoanAdminPage = lazyPage(() => import('./pages/admin/LoanAdmin'), 'LoanAdminPage');
const LoanApplicationAdminPage = lazyPage(() => import('./pages/admin/LoanAdmin'), 'LoanApplicationAdminPage');
const SavingsAdminPage = lazyPage(() => import('./pages/admin/Savings'), 'SavingsAdminPage');
const FundPage = lazyPage(() => import('./pages/admin/Fund'), 'FundPage');
const ChargesPage = lazyPage(() => import('./pages/admin/Charges'), 'ChargesPage');
const CardsAdminPage = lazyPage(() => import('./pages/admin/Cards'), 'CardsAdminPage');
const ComplaintsAdminPage = lazyPage(() => import('./pages/admin/Complaints'), 'ComplaintsAdminPage');
const PricingPage = lazyPage(() => import('./pages/admin/Pricing'), 'PricingPage');
const ReportsPage = lazyPage(() => import('./pages/admin/Reports'), 'ReportsPage');
const ReconciliationPage = lazyPage(() => import('./pages/admin/Reconciliation'), 'ReconciliationPage');
const ComplianceAdminPage = lazyPage(() => import('./pages/admin/Compliance'), 'ComplianceAdminPage');
const AuditPage = lazyPage(() => import('./pages/admin/Audit'), 'AuditPage');
const StaffPage = lazyPage(() => import('./pages/admin/Staff'), 'StaffPage');
const SettingsPage = lazyPage(() => import('./pages/admin/Settings'), 'SettingsPage');
const SimulationPage = lazyPage(() => import('./pages/admin/Simulation'), 'SimulationPage');
const GoLivePage = lazyPage(() => import('./pages/admin/GoLive'), 'GoLivePage');
const SystemPage = lazyPage(() => import('./pages/admin/System'), 'SystemPage');

const Splash = () => <div className="grid min-h-dvh place-items-center bg-ink-50"><Loading label="Starting Tatmaq" /></div>;

/** Pages an applicant may open before their account is approved. */
const APPLICANT_PATHS = ['/app/pending', '/app/documents', '/app/profile', '/app/security', '/app/notifications', '/app/more', '/app/complaints'];

function GuestOnly({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  if (loading) return <Splash />;
  if (me?.authenticated) return <Navigate to={me.actor?.kind === 'STAFF' ? '/admin' : me.profile?.status === 'ACTIVE' ? '/app' : '/app/pending'} replace />;
  return <>{children}</>;
}

/** Forces the one-time setup steps before anything else: a replaced temporary password, then a transaction PIN. */
function Setup({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  if (me?.user?.mustChangePassword) return <ChangePasswordPage />;
  if (me?.user && !me.user.hasPin && (me.actor?.kind === 'STAFF' || me.profile?.status === 'ACTIVE')) return <SetPinPage />;
  return <>{children}</>;
}

function RequireCustomer() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Splash />;
  if (!me?.authenticated) return <Navigate to="/login" replace />;
  if (me.actor?.kind === 'STAFF') return <Navigate to="/admin" replace />;
  const applicant = ['PENDING_APPROVAL', 'REJECTED'].includes(me.profile?.status);
  if (applicant && !APPLICANT_PATHS.some((p) => loc.pathname === p || loc.pathname.startsWith(`${p}/`))) return <Navigate to="/app/pending" replace />;
  return <Setup><CustomerLayout /></Setup>;
}

function RequireStaff() {
  const { me, loading } = useAuth();
  if (loading) return <Splash />;
  if (!me?.authenticated) return <Navigate to="/login" replace />;
  if (me.actor?.kind !== 'STAFF') return <Navigate to="/app" replace />;
  return <Setup><AdminLayout /></Setup>;
}

/** Shows a polite refusal when the signed-in staff member lacks every listed permission. The server enforces the same rule. */
function Perm({ any, children }: { any: string[]; children: ReactNode }) {
  const { can } = useAuth();
  if (!any.some((p) => can(p))) {
    return (
      <div className="mx-auto mt-16 max-w-md text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-ink-50 text-ink-400"><Lock className="h-6 w-6" /></span>
        <h1 className="mt-4 text-xl font-extrabold">You do not have access to this page</h1>
        <p className="mt-1 text-sm text-ink-400">Your role does not include it. If you think it should, ask a Super Administrator.</p>
        <Link to="/admin"><Button className="mt-5" variant="outline">Back to the start</Button></Link>
      </div>
    );
  }
  return <>{children}</>;
}

/** Staff land on the dashboard if they may see it, otherwise on the first area their role covers. */
function AdminHome() {
  const { can } = useAuth();
  if (can('reports.view')) return <AdminDashboard />;
  const first = [['customers.view', '/admin/customers'], ['deposits.view', '/admin/deposits'], ['withdrawals.view', '/admin/withdrawals'], ['loans.view', '/admin/loans'], ['cards.view', '/admin/cards'], ['compliance.view', '/admin/compliance']].find(([p]) => can(p!));
  return <Navigate to={first?.[1] ?? '/admin/notifications'} replace />;
}

const NotFound = () => (
  <div className="grid min-h-dvh place-items-center bg-ink-50 px-4 text-center">
    <div><p className="text-6xl font-extrabold text-brand-700">404</p><h1 className="mt-2 text-xl font-extrabold">We could not find that page</h1><p className="mt-1 text-sm text-ink-400">The link may be old or mistyped.</p><Link to="/"><Button className="mt-5">Go to the start</Button></Link></div>
  </div>
);

/** Shown when even the public configuration cannot be fetched: the service is down or still starting. */
const Unavailable = () => (
  <div className="grid min-h-dvh place-items-center bg-ink-50 px-4 text-center">
    <div className="max-w-sm"><p className="text-5xl font-extrabold text-brand-700">Tatmaq</p><h1 className="mt-3 text-xl font-extrabold">We cannot reach the service right now</h1><p className="mt-1 text-sm text-ink-400">It may be restarting. Your money and records are not affected. Please try again in a minute.</p><Button className="mt-5" onClick={() => window.location.reload()}>Try again</Button></div>
  </div>
);

export function App() {
  const { config, loading } = useAuth();
  if (loading) return <Splash />;
  if (!config) return <Unavailable />;
  // A deployment that cannot serve yet shows the setup and status page, whatever address was opened.
  if (!config.ready || config.setupRequired) return <FirstRun />;
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/setup" element={<FirstRun />} />
      <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
      <Route path="/register" element={<GuestOnly><Register /></GuestOnly>} />
      <Route path="/forgot" element={<GuestOnly><ForgotPage /></GuestOnly>} />
      <Route path="/tariff" element={<TariffPage />} />
      <Route path="/c/:code" element={<CardLandingPage />} />
      <Route path="/terms" element={<LegalPage slug="terms" />} />
      <Route path="/complaints" element={<ComplaintsInfoPage />} />
      <Route path="/privacy" element={<LegalPage slug="privacy" />} />

      <Route path="/app" element={<RequireCustomer />}>
        <Route index element={<Dashboard />} />
        <Route path="accounts" element={<AccountsPage />} />
        <Route path="accounts/:id" element={<AccountDetail />} />
        <Route path="send" element={<Needs feature="moneyMovement"><SendPage /></Needs>} />
        <Route path="deposit" element={<Needs feature="moneyMovement"><DepositPage /></Needs>} />
        <Route path="withdraw" element={<Needs feature="moneyMovement"><WithdrawPage /></Needs>} />
        <Route path="transactions" element={<TransactionsPage />} />
        <Route path="statements" element={<StatementsPage />} />
        <Route path="savings" element={<SavingsPage />} />
        <Route path="loans" element={<LoansPage />} />
        <Route path="loans/apply" element={<Needs feature="loans"><LoanApplyPage /></Needs>} />
        <Route path="loans/applications/:id" element={<ApplicationDetailPage />} />
        <Route path="loans/:id" element={<LoanDetailPage />} />
        <Route path="cards" element={<Needs feature="cards"><CardsPage /></Needs>} />
        <Route path="accept" element={<AcceptPage />} />
        <Route path="complaints" element={<ComplaintsPage />} />
        <Route path="documents" element={<DocumentsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="security" element={<SecurityPage />} />
        <Route path="notifications" element={<NotificationsPage base="/me" />} />
        <Route path="pending" element={<PendingPage />} />
        <Route path="more" element={<MorePage />} />
        <Route path="*" element={<Navigate to="/app" replace />} />
      </Route>

      <Route path="/admin" element={<RequireStaff />}>
        <Route index element={<AdminHome />} />
        <Route path="approvals" element={<Perm any={['approvals.view', 'fund.approve', 'settings.manage', 'adjustments.approve', 'accounts.close']}><ApprovalsPage /></Perm>} />
        <Route path="customers" element={<Perm any={['customers.view']}><CustomersPage /></Perm>} />
        <Route path="customers/:id" element={<Perm any={['customers.view']}><CustomerDetailPage /></Perm>} />
        <Route path="cards" element={<Perm any={['cards.view']}><CardsAdminPage /></Perm>} />
        <Route path="complaints" element={<Perm any={['complaints.view', 'complaints.manage']}><ComplaintsAdminPage /></Perm>} />
        <Route path="pricing" element={<Perm any={['fees.manage', 'settings.manage', 'reports.view']}><PricingPage /></Perm>} />
        <Route path="deposits" element={<Perm any={['deposits.view']}><DepositsPage /></Perm>} />
        <Route path="withdrawals" element={<Perm any={['withdrawals.view']}><WithdrawalsPage /></Perm>} />
        <Route path="transactions" element={<Perm any={['reports.view', 'transfers.view']}><TransactionsAdminPage /></Perm>} />
        <Route path="loans" element={<Perm any={['loans.view']}><LoansAdminPage /></Perm>} />
        <Route path="loans/applications/:id" element={<Perm any={['loans.view']}><LoanApplicationAdminPage /></Perm>} />
        <Route path="loans/:id" element={<Perm any={['loans.view']}><LoanAdminPage /></Perm>} />
        <Route path="savings" element={<Perm any={['savings.products', 'interest.create_run', 'interest.approve_run', 'reports.view']}><SavingsAdminPage /></Perm>} />
        <Route path="fund" element={<Perm any={['fund.view']}><FundPage /></Perm>} />
        <Route path="charges" element={<Perm any={['fees.manage', 'limits.manage', 'reports.view', 'settings.manage']}><ChargesPage /></Perm>} />
        <Route path="reports" element={<Perm any={['reports.view']}><ReportsPage /></Perm>} />
        <Route path="reconciliation" element={<Perm any={['reconciliation.manage', 'reports.view']}><ReconciliationPage /></Perm>} />
        <Route path="compliance" element={<Perm any={['compliance.view']}><ComplianceAdminPage /></Perm>} />
        <Route path="audit" element={<Perm any={['audit.view']}><AuditPage /></Perm>} />
        <Route path="staff" element={<Perm any={['staff.manage']}><StaffPage /></Perm>} />
        <Route path="go-live" element={<Perm any={['settings.manage', 'system.golive']}><GoLivePage /></Perm>} />
        <Route path="settings" element={<Perm any={['settings.manage', 'fund.view']}><SettingsPage /></Perm>} />
        <Route path="system" element={<Perm any={['system.operate']}><SystemPage /></Perm>} />
        <Route path="simulation" element={config.simulation ? <Perm any={['simulation.use']}><SimulationPage /></Perm> : <Navigate to="/admin" replace />} />
        <Route path="notifications" element={<NotificationsPage base="/admin" />} />
        <Route path="security" element={<SecurityPage />} />
        <Route path="*" element={<Navigate to="/admin" replace />} />
      </Route>

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
