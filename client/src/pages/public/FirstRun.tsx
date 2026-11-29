import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CircleCheck, ClipboardCopy, DatabaseZap, KeyRound, ServerCog, ShieldCheck, TriangleAlert, UserRoundCog } from 'lucide-react';
import { get, post } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { Banner, Button, Card, Field, Input, Loading, Logo, Stepper } from '../../components/ui';
import { errMsg, useAction } from '../../components/shared';

interface SetupStatus {
  state: 'CONFIG_INCOMPLETE' | 'DATABASE_UNREACHABLE' | 'NOT_INITIALISED' | 'MIGRATION_NEEDED' | 'SIMULATION_BLOCKED' | 'READY';
  message: string;
  problems: string[];
  setupTokenConfigured: boolean;
  initialised: boolean;
  adminExists: boolean;
  done: boolean;
  mode: string | null;
}

const STEPS = ['Check', 'Database', 'Administrator', 'Done'];

function stepOf(s: SetupStatus): number {
  if (s.done) return 3;
  if (s.state === 'READY') return 2;
  if (s.state === 'NOT_INITIALISED' || s.state === 'MIGRATION_NEEDED') return 1;
  return 0;
}

function Code({ children }: { children: string }) {
  return <code className="rounded bg-ink-50 px-1.5 py-0.5 font-mono text-[13px] font-semibold text-ink-800">{children}</code>;
}

/** The secret values a deployment needs. Same formats as scripts/keys.mjs: 64 hex characters, or a 32 character token. */
const SECRETS: Array<{ name: string; bytes: number; kind: 'hex' | 'token'; why: string }> = [
  { name: 'SESSION_PEPPER', bytes: 32, kind: 'hex', why: 'Secures sign-in sessions' },
  { name: 'PIN_PEPPER', bytes: 32, kind: 'hex', why: 'Strengthens stored transaction PINs' },
  { name: 'DOC_ENCRYPTION_KEY', bytes: 32, kind: 'hex', why: 'Encrypts every stored document. If it is lost, those documents can never be opened again' },
  { name: 'BACKUP_ENCRYPTION_KEY', bytes: 32, kind: 'hex', why: 'Encrypts backups. Keep it apart from the backup files' },
  { name: 'SETUP_TOKEN', bytes: 24, kind: 'token', why: 'Lets you run first-time setup. Remove it once setup is done' },
  { name: 'CRON_SECRET', bytes: 24, kind: 'token', why: 'Lets Vercel run the nightly job' },
];

function randomValue(bytes: number, kind: 'hex' | 'token'): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  if (kind === 'hex') return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Makes the secret values in the visitor's own browser, with the browser's secure random generator. Nothing is sent anywhere, so a
 * person without a developer's computer can still set the deployment up. The values are not stored: they are gone when the page closes.
 */
function SecretsHelper() {
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const make = () => setValues(Object.fromEntries(SECRETS.map((x) => [x.name, randomValue(x.bytes, x.kind)])));
  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
    } catch { /* the value is selected when clicked, so it can still be copied by hand */ }
  };
  if (!values) {
    return (
      <div className="rounded-xl border border-ink-100 p-4">
        <p className="flex items-center gap-2 text-sm font-semibold text-ink"><KeyRound className="h-4 w-4 text-gold-600" /> No developer tools needed</p>
        <p className="mt-1 text-sm text-ink-500">Make the six secret values here. They are created in your browser and are not sent to anyone, including us.</p>
        <Button className="mt-3" variant="gold" icon={<KeyRound className="h-4 w-4" />} onClick={make}>Make my secret values</Button>
      </div>
    );
  }
  const all = SECRETS.map((x) => `${x.name}=${values[x.name]}`).join('\n');
  return (
    <div className="space-y-3 rounded-xl border border-gold-300 bg-gold-50 p-4">
      <Banner tone="warn" title="Copy these now">They exist only on this screen. Save them in a password manager first: reloading the page makes different values, and the document key cannot be recovered if it is lost.</Banner>
      <Button full variant="primary" icon={<ClipboardCopy className="h-4 w-4" />} onClick={() => void copy('all', all)}>{copied === 'all' ? 'Copied: paste into the first box in Vercel' : 'Copy all six lines for Vercel'}</Button>
      <p className="text-xs text-ink-500">In Vercel open <b>Settings, Environment Variables</b>, click into the first <b>Key</b> box and paste. Vercel splits the lines into six variables. Tick <b>Production</b> only. Do not add a variable called NODE_ENV.</p>
      <ul className="space-y-2">
        {SECRETS.map((x) => (
          <li key={x.name} className="rounded-lg bg-white p-3">
            <div className="flex items-center justify-between gap-2"><span className="font-mono text-xs font-bold text-ink">{x.name}</span><button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => void copy(x.name, values[x.name]!)}>{copied === x.name ? 'Copied' : 'Copy'}</button></div>
            <input readOnly aria-label={x.name} value={values[x.name]} onFocus={(e) => e.currentTarget.select()} className="mt-1 w-full rounded border border-ink-100 bg-ink-50 px-2 py-1 font-mono text-[11px] text-ink-700" />
            <p className="mt-1 text-xs text-ink-400">{x.why}</p>
          </li>
        ))}
      </ul>
      <p className="text-xs text-ink-500">Also add <b>DATABASE_URL</b>: in Supabase open your project, click <b>Connect</b>, choose <b>Transaction pooler</b>, copy the string and replace [YOUR-PASSWORD] with your database password.</p>
      <button type="button" className="text-xs font-semibold text-ink-500 hover:underline" onClick={() => { if (window.confirm('Make new values? The ones shown now will no longer be the ones you copied.')) make(); }}>Make new values</button>
    </div>
  );
}

/**
 * First-run setup of a new deployment, and the status page for one that cannot serve yet. It tells a non-engineer exactly what is
 * missing, prepares the database, and creates the first Super Administrator. Everything it does needs the SETUP_TOKEN.
 */
export function FirstRun() {
  const { reloadConfig } = useAuth();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['setup-status'], queryFn: () => get<SetupStatus>('/setup/status'), refetchOnWindowFocus: true });
  const [token, setToken] = useState('');
  const [admin, setAdmin] = useState({ fullName: '', email: '', phone: '', password: '', again: '' });

  const recheck = async () => {
    await reloadConfig();
    await q.refetch();
  };
  const prepare = useAction(() => post('/setup/initialise', { token }), { success: 'Database prepared', onSuccess: () => void recheck() });
  const create = useAction(() => post('/setup/admin', { token, fullName: admin.fullName, email: admin.email, phone: admin.phone, password: admin.password }), {
    success: 'Administrator created',
    // Once an administrator exists the site takes over from this page, so stay on /setup, where the finished state is shown.
    onSuccess: () => { nav('/setup', { replace: true }); void recheck(); },
  });

  const s = q.data;
  const step = s ? stepOf(s) : 0;
  const tokenField = (
    <Field label="Setup token" hint="The SETUP_TOKEN value from your deployment's environment variables">
      <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
    </Field>
  );
  const needsToken = s && !s.setupTokenConfigured && (s.state === 'NOT_INITIALISED' || s.state === 'MIGRATION_NEEDED' || (s.state === 'READY' && !s.adminExists));
  const passwordsDiffer = admin.again.length > 0 && admin.again !== admin.password;

  return (
    <div className="min-h-dvh bg-ink-50 px-4 py-10">
      <div className="mx-auto max-w-xl">
        <div className="mb-6 flex justify-center"><Logo /></div>
        <Card className="p-6 sm:p-8">
          <h1 className="text-2xl font-extrabold tracking-tight">{s?.done ? 'Tatmaq is set up' : 'Set up Tatmaq'}</h1>
          <p className="mt-1 text-sm text-ink-400">{s?.done ? 'The first administrator exists, so this page has finished its job.' : 'A few minutes, once. Nothing here is visible to customers.'}</p>
          <div className="my-6"><Stepper steps={STEPS} current={step} /></div>

          {q.isError && <Banner tone="error" title="Cannot reach the service">{errMsg(q.error)} If you have just deployed, wait a minute and try again.</Banner>}
          {!s && !q.isError && <Loading />}

          {s && s.state === 'CONFIG_INCOMPLETE' && (
            <div className="space-y-4">
              <Banner tone="warn" title="Some settings are missing">The deployment needs these environment variables before it can start. Add them in your host's project settings (Vercel: Settings, Environment Variables), then redeploy.</Banner>
              <ul className="space-y-2 rounded-xl bg-ink-50 p-4 text-sm">
                {s.problems.map((p) => <li key={p} className="flex items-start gap-2"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-gold-500" /><span>{p}</span></li>)}
              </ul>
              <SecretsHelper />
              <Button full variant="outline" icon={<ServerCog className="h-4 w-4" />} loading={q.isFetching} onClick={() => void recheck()}>Check again</Button>
            </div>
          )}

          {s && s.state === 'DATABASE_UNREACHABLE' && (
            <div className="space-y-4">
              <Banner tone="error" title="The database cannot be reached">{s.message}</Banner>
              <ul className="list-disc space-y-1 pl-5 text-sm text-ink-600">
                <li>Check <Code>DATABASE_URL</Code>: use the pooled connection string from Supabase (Connect, Transaction pooler) and the right password.</li>
                <li>If the password has symbols such as @ or /, they must be URL-encoded in the connection string.</li>
                <li>Make sure the Supabase project is running (free projects pause after a week of no use).</li>
              </ul>
              <Button full variant="outline" icon={<ServerCog className="h-4 w-4" />} loading={q.isFetching} onClick={() => void recheck()}>Try again</Button>
            </div>
          )}

          {s && s.state === 'SIMULATION_BLOCKED' && (
            <Banner tone="error" title="This database holds demo data">{s.message}</Banner>
          )}

          {needsToken && (
            <div className="space-y-3">
              <Banner tone="warn" title="Setup is switched off">Choose a long random value (at least 24 characters) and add it as <b>SETUP_TOKEN</b> in your host's environment variables, then redeploy. Only someone who controls the deployment can do that, which is what keeps strangers from setting it up.</Banner>
              <Button full variant="outline" loading={q.isFetching} onClick={() => void recheck()}>Check again</Button>
            </div>
          )}

          {s && s.setupTokenConfigured && (s.state === 'NOT_INITIALISED' || s.state === 'MIGRATION_NEEDED') && (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void prepare.run(); }}>
              <Banner tone="info" title={s.state === 'MIGRATION_NEEDED' ? 'Database updates are waiting' : 'The database is empty'}>
                {s.state === 'MIGRATION_NEEDED' ? 'A newer version of Tatmaq needs changes to the database. Applying them is safe and keeps all your data.' : 'This creates the tables, the chart of accounts, roles, and the starting products and charges. It adds no customers and no money, and puts Tatmaq in set-up mode where customer money is locked.'}
              </Banner>
              {tokenField}
              <Button type="submit" full size="lg" loading={prepare.busy} disabled={!token} icon={<DatabaseZap className="h-4 w-4" />}>{s.state === 'MIGRATION_NEEDED' ? 'Apply database updates' : 'Prepare the database'}</Button>
            </form>
          )}

          {s && s.setupTokenConfigured && s.state === 'READY' && !s.adminExists && (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void create.run(); }}>
              <Banner tone="info" title="Create the first Super Administrator">This person can configure everything and approves going live together with a second administrator. At first sign-in they set up an authenticator app on their phone.</Banner>
              {tokenField}
              <Field label="Full name"><Input autoComplete="name" value={admin.fullName} onChange={(e) => setAdmin({ ...admin, fullName: e.target.value })} /></Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Email"><Input type="email" autoComplete="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} /></Field>
                <Field label="Mobile number"><Input type="tel" autoComplete="tel" value={admin.phone} onChange={(e) => setAdmin({ ...admin, phone: e.target.value })} placeholder="0771234567" /></Field>
              </div>
              <Field label="Password" hint="At least 10 characters, mixing three of: lower case, upper case, numbers, symbols. A long phrase is best."><Input type="password" autoComplete="new-password" value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} /></Field>
              <Field label="Repeat password" error={passwordsDiffer ? 'The passwords do not match' : undefined}><Input type="password" autoComplete="new-password" value={admin.again} onChange={(e) => setAdmin({ ...admin, again: e.target.value })} /></Field>
              <Button type="submit" full size="lg" loading={create.busy} disabled={!token || admin.fullName.trim().length < 3 || !admin.email || admin.phone.length < 9 || admin.password.length < 10 || admin.password !== admin.again} icon={<UserRoundCog className="h-4 w-4" />}>Create administrator</Button>
            </form>
          )}

          {s?.done && (
            <div className="space-y-4">
              <div className="flex items-center gap-3 rounded-xl bg-emerald-50 p-4 text-emerald-800"><CircleCheck className="h-6 w-6 shrink-0" /><p className="text-sm font-semibold">Tatmaq is in <b>{s.mode === 'PRODUCTION' ? 'live' : 'set-up'}</b> mode. {s.mode === 'SETUP' && 'Customer money is locked until you go live.'}</p></div>
              <ol className="list-decimal space-y-2 pl-5 text-sm text-ink-600">
                <li>Sign in as the administrator and set up your authenticator app.</li>
                <li>Under <b>Go live</b>, work through the checklist: licence, safeguarding account, approved terms, a second administrator.</li>
                <li>Remove <Code>SETUP_TOKEN</Code> from the environment variables now. It is not needed again.</li>
              </ol>
              <Link to="/login"><Button full size="lg" icon={<ShieldCheck className="h-4 w-4" />}>Go to sign in</Button></Link>
            </div>
          )}
        </Card>
        <p className="mt-4 text-center text-xs text-ink-400">Step-by-step instructions are in DEPLOY.md, included with the code.</p>
      </div>
    </div>
  );
}
