/**
 * Prints fresh random values for every secret Tatmaq needs, ready to paste into the host's environment variables (Vercel: Settings,
 * Environment Variables). Run: npm run keys
 *
 * Store the values in a password manager. DOC_ENCRYPTION_KEY encrypts every stored document: if it is lost those documents can never be
 * opened again. BACKUP_ENCRYPTION_KEY opens the backups: keep it apart from them. Never commit any of these to GitHub.
 */
import crypto from 'node:crypto';

const hex = (bytes) => crypto.randomBytes(bytes).toString('hex');
const token = (bytes) => crypto.randomBytes(bytes).toString('base64url');

const lines = [
  ['SESSION_PEPPER', hex(32), 'keys the hash of every sign-in session'],
  ['PIN_PEPPER', hex(32), 'strengthens stored transaction PINs'],
  ['DOC_ENCRYPTION_KEY', hex(32), 'encrypts every stored document. LOSE THIS AND DOCUMENTS ARE GONE'],
  ['BACKUP_ENCRYPTION_KEY', hex(32), 'encrypts backups. Keep it apart from the backup files'],
  ['SETUP_TOKEN', token(24), 'lets you run first-time setup. Remove it once setup is done'],
  ['CRON_SECRET', token(24), 'lets the host call the nightly job. Vercel sends it automatically'],
];

console.log('# Paste these into your host\'s environment variables. Each value is new and random.\n');
for (const [name, value, why] of lines) console.log(`# ${why}\n${name}=${value}\n`);
console.error('Keep a copy of every value in a password manager. Do not commit them or paste them into chat.');
