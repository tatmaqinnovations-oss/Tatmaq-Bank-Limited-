import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['server/tests/**/*.test.ts'],
    environment: 'node',
    // Test backups go under data/ (git-ignored), never into the real backups folder.
    env: {
      BACKUP_DIR: new URL('./data/test-backups', import.meta.url).pathname,
      // An email provider and the secrets that online features need. The mail server is a fake one the tests start themselves (tests/smtp.ts).
      SMTP_URL: 'smtp://127.0.0.1:2599',
      MAIL_FROM: 'Tatmaq <bank@tatmaq.test>',
      CRON_SECRET: 'test-cron-secret-0123456789',
      SETUP_TOKEN: 'test-setup-token-0123456789abcdef',
    },
    // All suites share one PostgreSQL test database, so files run one at a time.
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
