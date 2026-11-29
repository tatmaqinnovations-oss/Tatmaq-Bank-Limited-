/**
 * Backup commands for the server's operators.
 *   npm run backup                                          take, verify and record a backup now
 *   npm run backup:verify -- --file backups/<file>.tar.enc  prove a backup file can be opened and restored
 *   npm run backup:restore -- --file <f> --target-url <postgres url> --uploads-dir <folder> [--force]
 * Restoring replaces the target database, so the target is never assumed: name it.
 */
import { assertConfigured, config } from '../config';
import { pool } from '../db/pool';
import { createBackup, pruneBackups, restoreBackup, verifyBackupFile } from './backup';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  assertConfigured();
  const cmd = process.argv[2];
  if (cmd === 'backup') {
    const run = await createBackup({ trigger: 'MANUAL' });
    console.log(`Backup written: ${config.backup.dir}/${run.fileName}\n  size ${run.sizeBytes} bytes, verified restorable: ${run.verifiedOk}\n  contents: ${JSON.stringify(run.summary)}`);
    console.log('Copy it off this server. Keep the backup key (BACKUP_ENCRYPTION_KEY or data/secrets.json) somewhere else.');
  } else if (cmd === 'verify') {
    const file = arg('file');
    if (!file) throw new Error('Usage: npm run backup:verify -- --file <path to .tar.enc>');
    const r = await verifyBackupFile(file);
    console.log(r.ok ? `OK: ${r.message} (${r.tables} tables, ${r.documents} stored documents)` : `FAILED: ${r.message}`);
    if (!r.ok) process.exitCode = 1;
  } else if (cmd === 'restore') {
    const file = arg('file');
    const target = arg('target-url');
    if (!file || !target) throw new Error('Usage: npm run backup:restore -- --file <f> --target-url <postgres url> [--uploads-dir <folder>] [--force]');
    const r = await restoreBackup({ file, databaseUrl: target, uploadsDir: arg('uploads-dir'), force: process.argv.includes('--force') });
    console.log(`Restored ${r.tables} tables${arg('uploads-dir') ? ` and ${r.documents} stored documents` : ''}.`);
    if (!arg('uploads-dir')) console.log('No --uploads-dir given, so uploaded documents were not restored.');
  } else if (cmd === 'prune') {
    console.log(`Removed ${await pruneBackups()} old backup file(s).`);
  } else {
    console.error('Commands: backup | verify | restore | prune');
    process.exitCode = 2;
  }
}

main().catch((e) => { console.error(e.message ?? e); process.exitCode = 1; }).finally(() => pool.end());
