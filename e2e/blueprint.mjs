// Checks the parts of the blueprint that are about what people see and do, through the real screens: both dashboards, the documents,
// interest transparency, card replacement, an overdraft with two-person approval, settlement monitoring, encrypted backups and the
// role editor. Changes demo data: run against a freshly seeded database (npm run seed:demo -- --reset).
import { PIN, as, check, finish, launch, login, shot } from './lib.mjs';

const problems = [];
const done = (page, text) => page.getByText(text).first().waitFor({ timeout: 12000 }).then(() => true).catch(() => false);
const isPdf = (page, url) => page.evaluate(async (u) => { const r = await fetch(u); const b = new Uint8Array(await r.arrayBuffer()); return r.ok && String.fromCharCode(...b.slice(0, 5)) === '%PDF-'; }, url);

// ---------------------------------------------------------------- the customer's side
{
  const { browser, page, problems: p } = await launch();
  await login(page, 'tariro@demo.tatmaq.test');

  await page.goto('/app');
  await page.waitForLoadState('networkidle');
  check('home greets the customer by name', /Good (morning|afternoon|evening), Tariro/.test(await page.getByRole('heading', { level: 1 }).innerText()));
  const actions = await page.getByRole('navigation', { name: 'Quick actions' }).getByRole('link').allInnerTexts();
  check('home offers all eight prominent actions', JSON.stringify(actions.map((a) => a.trim())) === JSON.stringify(['Deposit', 'Withdraw', 'Transfer', 'Apply for loan', 'My cards', 'Statements', 'Savings', 'Profile']), actions.join(' | '));
  for (const label of ['Total savings', 'Money received', 'Money sent', 'Interest earned', 'Recent transactions', 'Debit cards', 'Available balance']) check(`home shows "${label}"`, (await page.getByText(label, { exact: false }).count()) > 0);
  check('home shows card information', (await page.getByText(/code ending [0-9A-Z]{4}/).count()) > 0);
  await shot(page, 'blueprint-customer-home');

  await page.goto('/app/accounts/1');
  await page.getByText('Closing balance', { exact: true }).waitFor(); // the summary loads after its heading
  for (const label of ['Opening balance', 'Deposits and money received', 'Withdrawals and money sent', 'Interest earned', 'Charges', 'Closing balance']) check(`account summary shows "${label}"`, (await page.getByText(label, { exact: true }).count()) > 0);
  const same = await page.evaluate(async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Harare' });
    const sum = await (await fetch(`/api/me/accounts/1/summary?from=2026-01-01&to=${today}`)).json();
    const acc = await (await fetch('/api/me/accounts/1')).json();
    return sum.closingBalance === acc.account.ledger;
  });
  check('the summary closes on exactly the account balance', same);

  await page.goto('/app/savings');
  await page.waitForLoadState('networkidle');
  check('savings explains how interest is worked out', (await page.getByText('How your interest works.').count()) > 0);
  await page.getByRole('button', { name: 'Interest details' }).first().click();
  await page.getByRole('dialog').getByText('Recent daily interest').waitFor();
  check('interest details list the daily accruals with the balance used', (await page.getByRole('dialog').locator('tbody tr').count()) > 0);
  await shot(page, 'blueprint-interest-details');

  check('a loan statement PDF opens for the borrower', await isPdf(page, '/api/me/loans/1/statement'));

  await page.goto('/app/documents');
  await page.waitForLoadState('networkidle');
  check('the customer file holds an account opening form and the terms', (await page.getByText('Account opening form').count()) > 0 && (await page.getByText('Terms and conditions').count()) > 0);

  await page.goto('/app/cards');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Replace', exact: true }).last().click(); // the virtual card, which is issued at once
  check('replacing a card shows the fee before confirming', await done(page, /Replacement fee/));
  await page.getByRole('button', { name: 'Close this card and replace it' }).click();
  check('the card is replaced', await done(page, /Replacement requested/));
  problems.push(...p.map((x) => `[customer] ${x}`));
  await browser.close();
}

// ---------------------------------------------------------------- the public documents
{
  const { browser, page, problems: p } = await launch();
  for (const [path, title] of [['/terms', 'Customer terms and conditions'], ['/privacy', 'Privacy notice']]) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    check(`${path} is public and readable`, (await page.getByRole('heading', { name: title }).count()) > 0 && (await page.getByText('DRAFT: pending approval by legal counsel').count()) > 0);
    check(`${path} downloads as a PDF`, await isPdf(page, `/api${path === '/terms' ? '/public/legal/terms/pdf' : '/public/legal/privacy/pdf'}`));
  }
  problems.push(...p.map((x) => `[public] ${x}`));
  await browser.close();
}

// ---------------------------------------------------------------- the staff side
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  const labels = ['Registered members', 'Customer deposits', 'Institutional capital', 'Liquidity position', 'Outstanding loans', 'Loan repayments received', 'Total deposits', 'Total withdrawals', 'Total transfers', 'Revenue from charges', 'Operating expenses', 'Pending transactions', 'Pending loan applications', 'Suspicious activities'];
  for (const l of labels) check(`admin dashboard shows "${l}"`, (await page.getByText(l, { exact: true }).count()) > 0);
  for (const c of ['Money moving, month by month', 'Loan book by arrears', 'Revenue and expenses']) check(`admin dashboard charts "${c}"`, (await page.getByText(c).count()) > 0);
  await shot(page, 'blueprint-admin-dashboard');

  await page.goto('/admin/transactions');
  await page.getByRole('button', { name: 'Customer transfers' }).click();
  await page.locator('tbody tr').first().waitFor();
  check('staff can review customer transfers', (await page.locator('tbody tr').count()) > 5);

  await page.goto('/admin/customers/1');
  await page.getByText('USD main account').first().click();
  await page.getByRole('dialog').getByText('Period summary').waitFor();
  check('staff can open an account: summary, statements and activity', (await page.getByRole('dialog').getByText('Statement (PDF)').count()) > 0 && (await page.getByRole('dialog').getByText('Recent activity').count()) > 0);

  await page.goto('/admin/reconciliation');
  await page.getByRole('button', { name: 'Settlement' }).click();
  await page.getByText('Channel settlement, last 14 days').waitFor();
  check('settlement monitoring compares the ledger with partner statements', (await page.locator('tbody tr').count()) > 0 && (await page.getByText('Customer money is fully backed').count()) > 0);
  await shot(page, 'blueprint-settlement');

  await page.goto('/admin/settings');
  await page.getByRole('button', { name: 'Back up now' }).click();
  check('a backup is taken, encrypted and proven restorable', (await done(page, /Backup taken, encrypted and checked/)) && (await done(page, 'Restorable')));
  await page.getByRole('button', { name: 'Check again' }).first().click();
  check('and can be checked again on request', await done(page, /Backup checked again/));
  await shot(page, 'blueprint-backups');
}, problems);

// an overdraft: raised by finance, approved by someone else, then visible to the customer
await as('finance@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/customers/1');
  await page.getByText('USD main account').first().click();
  await page.getByRole('button', { name: 'Request an overdraft' }).click();
  const dialog = page.getByRole('dialog').last();
  await dialog.locator('input[inputmode="decimal"]').fill('50.00');
  await dialog.locator('textarea').fill('Salary is paid into this account every month');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  check('finance can request an overdraft, which waits for approval', await done(page, /Sent for approval/));
}, problems);
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/approvals');
  const card = page.locator('div.rounded-2xl', { has: page.getByText(/overdraft for Tariro/i) });
  await card.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').locator('input[type="password"]').fill(PIN);
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  check('a different person approves it with their own PIN', await done(page, 'Approved and carried out'));
}, problems);
{
  const { browser, page, problems: p } = await launch();
  await login(page, 'tariro@demo.tatmaq.test');
  await page.goto('/app/accounts/1');
  check('the customer sees the authorised overdraft on the account', await done(page, 'Overdraft facility'));
  problems.push(...p.map((x) => `[customer] ${x}`));
  await browser.close();
}

// the role editor: proposed by one Super Administrator, approved by another
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/staff');
  await page.waitForLoadState('networkidle');
  const finance = page.locator('div.p-5', { hasText: 'Credit assessment, loans, interest' });
  await finance.getByRole('button', { name: 'Edit permissions' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: /compliance\.review/ }).uncheck();
  await dialog.locator('textarea').fill('Compliance review moves to the compliance officer');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  check('a role change is sent for approval, not applied', await done(page, /Sent for approval/));
}, problems);
await as('director@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/approvals');
  const card = page.locator('div.rounded-2xl', { has: page.getByText(/Change what Finance Officer/i) });
  await card.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').locator('input[type="password"]').fill(PIN);
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  check('a second Super Administrator approves the role change', await done(page, 'Approved and carried out'));
  const perms = await page.evaluate(async () => (await (await fetch('/api/admin/staff')).json()).roles.FINANCE_OFFICER.permissions);
  check('the role no longer holds that permission', Array.isArray(perms) && !perms.includes('compliance.review') && perms.includes('loans.review'));
}, problems);

finish(problems);
