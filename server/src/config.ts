import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const env = process.env;
const isTest = env.NODE_ENV === 'test';
const onVercel = !!env.VERCEL;
/** Set by the Vercel build (scripts/build-api.mjs): this code is running inside the single-file serverless bundle. */
const bundled = process.env.TATMAQ_BUNDLED === '1';
/** Any deployed instance. A deployed instance never invents its own secrets: it takes them from the environment or refuses to serve. */
const isProduction = env.NODE_ENV === 'production' || onVercel;

const root = env.TATMAQ_ROOT ? path.resolve(env.TATMAQ_ROOT) : path.resolve(import.meta.dirname ?? process.cwd(), '..', '..');
const dataDir = env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.join(root, 'data');

/** Everything that stops the system from serving requests safely. Reported by /api/setup/status and refused with a 503 until empty. */
const problems: string[] = [];
/** Things that work but should be fixed before real use. */
const warnings: string[] = [];

const HEX64 = /^[0-9a-fA-F]{64}$/;

/**
 * Secrets come from the environment. In development and tests they are generated once and kept in data/ so that restarts keep
 * sessions, PINs and encrypted documents readable. A deployed instance has no writable disk and must not generate them: losing
 * or changing the document key would make every stored document unreadable.
 */
function loadSecrets(): { sessionPepper: string; pinPepper: string; docKey: Buffer; backupKey: Buffer } {
  const file = path.join(dataDir, isTest ? 'secrets.test.json' : 'secrets.json');
  let stored: Record<string, string> = {};
  if (!isProduction && fs.existsSync(file)) stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  let changed = false;
  const pick = (envName: string, key: string, valid: (v: string) => boolean, rule: string): string => {
    const fromEnv = env[envName]?.trim();
    if (fromEnv) {
      if (valid(fromEnv)) return fromEnv;
      if (!isProduction) throw new Error(`${envName} ${rule}`);
      problems.push(`${envName} ${rule}`);
    } else if (isProduction) {
      problems.push(`${envName} is not set`);
    }
    if (isProduction) return crypto.randomBytes(32).toString('hex'); // throwaway: requests are refused while problems exist
    if (!stored[key]) {
      stored[key] = crypto.randomBytes(32).toString('hex');
      changed = true;
    }
    return stored[key];
  };
  const longEnough = (v: string) => v.length >= 32;
  const sessionPepper = pick('SESSION_PEPPER', 'sessionPepper', longEnough, 'must be at least 32 characters');
  const pinPepper = pick('PIN_PEPPER', 'pinPepper', longEnough, 'must be at least 32 characters');
  const docKeyHex = pick('DOC_ENCRYPTION_KEY', 'docKey', (v) => HEX64.test(v), 'must be 32 bytes (64 hex characters)');
  // Backups use their own key so that the people who handle backup files never hold the key that opens customer documents.
  const backupKeyHex = pick('BACKUP_ENCRYPTION_KEY', 'backupKey', (v) => HEX64.test(v), 'must be 32 bytes (64 hex characters)');
  if (changed) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(stored, null, 2), { mode: 0o600 });
  }
  return { sessionPepper, pinPepper, docKey: Buffer.from(docKeyHex, 'hex'), backupKey: Buffer.from(backupKeyHex, 'hex') };
}

const secrets = loadSecrets();

const databaseUrl = ((isTest ? env.TEST_DATABASE_URL : env.DATABASE_URL) ?? '').trim();
if (!databaseUrl) problems.push(isTest ? 'TEST_DATABASE_URL is not set' : 'DATABASE_URL is not set');

const sslMode = (env.DATABASE_SSL ?? 'auto').toLowerCase();
if (!['auto', 'disable', 'require', 'verify'].includes(sslMode)) problems.push('DATABASE_SSL must be auto, disable, require or verify');
if (isProduction && sslMode === 'disable') warnings.push('DATABASE_SSL=disable: the database connection is not encrypted');

const publicUrl = env.PUBLIC_URL ?? (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined);

export const config = {
  root,
  dataDir,
  /** Only used by the optional DOCUMENT_STORAGE=disk driver and to read documents stored on disk by earlier versions. */
  uploadDir: path.join(dataDir, 'uploads'),
  port: Number(env.PORT ?? 3000),
  isTest,
  databaseUrl,
  database: {
    /** Used for migrations, backups and anything else that needs a real session. Falls back to DATABASE_URL. */
    sessionUrl: (env.DATABASE_SESSION_URL ?? '').trim() || databaseUrl,
    ssl: sslMode as 'auto' | 'disable' | 'require' | 'verify',
    /** PEM text of the CA that signed the database's certificate (Supabase: Database settings, SSL configuration). Enables full verification. */
    caCert: env.DATABASE_CA_CERT?.replace(/\\n/g, '\n').trim() || undefined,
    // Serverless instances multiply, so each keeps a small pool; a long-running server can hold more.
    poolMax: Number(env.DATABASE_POOL_MAX ?? (onVercel ? 4 : 12)),
  },
  secrets,
  clientDist: path.join(root, 'client', 'dist'),
  storage: {
    /** 'database' keeps encrypted documents in Postgres (works on serverless and is covered by every database backup). */
    driver: (env.DOCUMENT_STORAGE ?? 'database') as 'database' | 'disk',
    /** Vercel rejects request bodies over 4.5 MB, so uploads stop short of that everywhere. */
    maxUploadBytes: Math.min(Number(env.MAX_UPLOAD_MB ?? 4), 4) * 1024 * 1024,
  },
  backup: {
    dir: env.BACKUP_DIR ? path.resolve(env.BACKUP_DIR) : path.join(root, 'backups'),
    /** Hours between scheduled backups taken by a long-running server. 0 switches the schedule off. */
    everyHours: Number(env.BACKUP_EVERY_HOURS ?? 24),
    /** How many successful backups to keep on disk. */
    keep: Number(env.BACKUP_KEEP ?? 14),
  },
  session: {
    cookieName: 'tm_session',
    deviceCookieName: 'tm_did',
    idleMinutes: Number(env.SESSION_IDLE_MINUTES ?? 30),
    absoluteHours: 12,
  },
  deployment: {
    vercel: onVercel,
    bundled,
    production: isProduction,
    /**
     * Simulation (demo data, demo logins, simulated SMS) is a local and sandbox feature. A deployed instance refuses to serve a
     * database in SIMULATION mode, so demo data can never be shown to the public by accident.
     */
    allowSimulation: env.ALLOW_SIMULATION ? env.ALLOW_SIMULATION === 'true' : !isProduction,
    /** A long-running server applies pending migrations when it starts. On Vercel the build does it (scripts/prepare-database). */
    autoMigrate: env.AUTO_MIGRATE ? env.AUTO_MIGRATE === 'true' : !onVercel && !bundled,
    /** Background timers (end of day, backups) only make sense in a process that stays alive. Serverless uses cron endpoints. */
    timers: !onVercel && !bundled && !isTest,
    /** Only when ALLOW_EMBEDDING=true is set on purpose: cookies must then survive being framed by another site. */
    crossSiteCookies: env.ALLOW_EMBEDDING === 'true',
    cronSecret: env.CRON_SECRET?.trim() || undefined,
    setupToken: env.SETUP_TOKEN?.trim() || undefined,
    publicUrl,
  },
  messaging: {
    smtpUrl: env.SMTP_URL?.trim() || undefined,
    mailFrom: env.MAIL_FROM?.trim() || undefined,
    twilio: {
      accountSid: env.TWILIO_ACCOUNT_SID?.trim() || undefined,
      authToken: env.TWILIO_AUTH_TOKEN?.trim() || undefined,
      from: env.TWILIO_FROM?.trim() || undefined,
      messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID?.trim() || undefined,
    },
  },
  problems,
  warnings,
};

if (config.messaging.smtpUrl && !config.messaging.mailFrom) problems.push('MAIL_FROM is required when SMTP_URL is set');
if (config.deployment.setupToken && config.deployment.setupToken.length < 24) problems.push('SETUP_TOKEN must be at least 24 characters');
if (isProduction && !config.deployment.cronSecret) warnings.push('CRON_SECRET is not set, so scheduled end-of-day processing cannot run');

/** For command-line tools: stop early with a readable message instead of a connection error later. */
export function assertConfigured(): void {
  if (problems.length) throw new Error(`Configuration problems:\n - ${problems.join('\n - ')}`);
}
