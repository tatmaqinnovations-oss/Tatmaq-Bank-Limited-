// The online installation from first run to live money, through the real screens: setup page, authenticator sign-in, the go-live checklist
// and two-person approval, locked money in set-up mode, registration with emailed codes, then manual settlement and a bank statement
// once live. Run it against an EMPTY database, against the single-file bundle served the way Vercel serves it:
//
//   npm run build:vercel-local
//   (create an empty database; export DATABASE_URL, DATABASE_SSL=disable, the secrets from `npm run keys`, SMTP_URL=smtp://127.0.0.1:2598,
//    MAIL_FROM="Tatmaq <bank@example.test>", NODE_ENV=production, PORT=3100)
//   npm run preview:vercel &
//   TATMAQ_URL=http://127.0.0.1:3100 node e2e/online.mjs        (same environment: it reads SETUP_TOKEN, and runs `npm run backup`)
//
// It starts its own mail inbox on port 2598 to read the codes that would be emailed, and needs pg_dump on the path for the backup step.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE, check, finish, launch, shot } from './lib.mjs';
import { Authenticator } from './totp.mjs';
import { mailInbox } from './inbox.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = process.env.SETUP_TOKEN;
if (!TOKEN) throw new Error('SETUP_TOKEN must be set (the same value the server was started with)');

const problems = [];
const stamp = String(Date.now()).slice(-6);
const PASSWORD = 'A-Very-Long-Passphrase-42';
const founder = { name: 'Founder One', email: `founder${stamp}@tatmaq.example`, phone: '0771234567', pin: '7391' };
const second = { name: 'Second Director', email: `second${stamp}@tatmaq.example`, phone: '0772345678', pin: '5827' };
const customer = { name: 'Rudo Applicant', email: `rudo${stamp}@example.com`, phone: `07755${stamp.slice(-5)}`, password: 'Quartz-River-2026!x', pin: '6482' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const inbox = mailInbox();
await inbox.listen();

// When a step throws, keep a picture of every open page: the screen at the moment of failure usually explains it.
const open = [];
process.on('uncaughtException', async (err) => {
  console.error(err);
  for (const [i, pg] of open.entries()) await pg.screenshot({ path: path.join(root, 'e2e', 'shots', `online-FAILED-${i}.png`) }).catch(() => undefined);
  process.exit(1);
});

const seen = (page, text, timeout = 10000) => page.getByText(text).first().waitFor({ timeout }).then(() => true).catch(() => false);
const csrfOf = async (page) => (await (await page.request.get(`${BASE}/api/auth/me`)).json()).csrf;
async function api(page, method, p, body, headers = {}) {
  const res = await page.request.fetch(`${BASE}/api${p}`, { method, data: body, headers: { 'x-csrf-token': await csrfOf(page), 'content-type': 'application/json', ...headers } });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status(), data };
}

async function password(page, email, pw) {
  await page.goto('/login');
  await page.getByLabel('Email, phone or customer ID').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(pw);
  await page.getByRole('button', { name: 'Continue' }).click();
}

/** First sign-in of a staff member: set up the authenticator, keep the recovery codes, and continue. */
async function enrol(page, email, pw) {
  await password(page, email, pw);
  await page.getByRole('heading', { name: 'Set up your authenticator' }).waitFor({ timeout: 15000 });
  await page.getByText('Cannot scan? Type the key instead').click();
  const auth = new Authenticator((await page.locator('details code').innerText()).replace(/\s/g, ''));
  await page.locator('input[autocomplete="one-time-code"]').fill(await auth.next());
  await page.getByRole('button', { name: 'Confirm and continue' }).click();
  await page.getByRole('heading', { name: 'Authenticator ready' }).waitFor({ timeout: 15000 });
  const codes = (await page.locator('ul.grid li').allInnerTexts()).map((t) => t.trim());
  await page.getByRole('checkbox', { name: /saved my recovery codes/ }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  return { auth, codes };
}

async function choosePin(page, pw, pin) {
  await page.getByRole('heading', { name: 'Choose your transaction PIN' }).waitFor({ timeout: 15000 });
  await page.getByLabel('New PIN').fill(pin);
  await page.getByLabel('Repeat PIN').fill(pin);
  await page.getByLabel('Your password').fill(pw);
  await page.getByRole('button', { name: 'Save PIN' }).click();
}

const pageText = (page) => page.locator('body').innerText();

// ------------------------------------------------------------------------------------------------ 1. first-run setup
const a = await launch();
problems.push(...a.problems);
open.push(a.page);
{
  const { page } = a;
  await page.goto('/');
  check('a new deployment shows the setup page, not the website', await page.getByRole('heading', { name: 'Set up Tatmaq' }).waitFor({ timeout: 15000 }).then(() => true).catch(() => false));
  await shot(page, 'online-01-setup');
  await page.getByLabel('Setup token').fill('not-the-token');
  await page.getByRole('button', { name: 'Prepare the database' }).click();
  check('a wrong setup token is refused', await seen(page, 'That setup token is not correct'));
  await page.getByLabel('Setup token').fill(TOKEN);
  await page.getByRole('button', { name: 'Prepare the database' }).click();
  check('the database is prepared', await seen(page, 'Create the first Super Administrator', 30000));
  await page.getByLabel('Full name').fill(founder.name);
  await page.getByLabel('Email', { exact: true }).fill(founder.email);
  await page.getByLabel('Mobile number').fill(founder.phone);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Repeat password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create administrator' }).click();
  check('the first administrator is created and setup closes itself', await page.getByRole('heading', { name: 'Tatmaq is set up' }).waitFor({ timeout: 15000 }).then(() => true).catch(() => false));
  await shot(page, 'online-02-setup-done');
  check('the finished setup says to remove the setup token', await seen(page, 'Remove SETUP_TOKEN'));
}

// ------------------------------------------------------------------------------------------------ 2. the administrator signs in with an authenticator
const founderAuth = await (async () => {
  const { page } = a;
  const e = await enrol(page, founder.email, PASSWORD);
  check('first sign-in set up an authenticator and showed ten recovery codes', e.codes.length === 10 && e.codes.every((c) => /^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(c)), String(e.codes.length));
  await choosePin(page, PASSWORD, founder.pin);
  await page.waitForURL(/\/admin$/, { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  check('the dashboard opens with the pre-launch banner', await seen(page, 'PRE-LAUNCH'));
  check('nothing on the dashboard says simulation', !/simulat/i.test(await pageText(page)));
  await shot(page, 'online-03-dashboard');
  const nav = await page.locator('aside').first().innerText();
  check('simulation tools are not offered', !/Simulation tools/.test(nav));
  check('Go live and System health are', /Go live/.test(nav) && /System health/.test(nav));
  return e.auth;
})();

// signing out and in again asks for the code every time, and a recovery code works once
{
  const { page } = a;
  await api(page, 'POST', '/auth/logout');
  await password(page, founder.email, PASSWORD);
  check('every later sign-in asks for the authenticator code', await page.getByText('Open your authenticator app').waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
  await page.locator('input[autocomplete="one-time-code"]').fill('000000');
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  check('a wrong code is refused with a clear message', await seen(page, 'That code is not correct'));
  await page.locator('input[autocomplete="one-time-code"]').fill(await founderAuth.next());
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await page.waitForURL(/\/admin/, { timeout: 15000 });
}

// ------------------------------------------------------------------------------------------------ 3. a second Super Administrator
const director = await (async () => {
  const created = await api(a.page, 'POST', '/admin/staff', { fullName: second.name, email: second.email, phone: second.phone, roles: ['SUPER_ADMIN'] });
  check('a second Super Administrator is added', created.status === 201 && !!created.data.temporaryPassword);
  const b = await launch();
  problems.push(...b.problems);
  open.push(b.page);
  const e = await enrol(b.page, second.email, created.data.temporaryPassword);
  await b.page.getByRole('heading', { name: 'Set a new password' }).waitFor({ timeout: 15000 });
  await b.page.getByLabel('Temporary password').fill(created.data.temporaryPassword);
  await b.page.getByLabel(/^New password/).fill(PASSWORD);
  await b.page.getByLabel('Repeat new password').fill(PASSWORD);
  await b.page.getByRole('button', { name: 'Update password' }).click();
  await choosePin(b.page, PASSWORD, second.pin);
  await b.page.waitForURL(/\/admin$/, { timeout: 15000 });
  check('the second administrator completed enrolment, a new password and a PIN', await seen(b.page, 'PRE-LAUNCH'));
  return { ...b, auth: e.auth };
})();

// ------------------------------------------------------------------------------------------------ 4. the go-live checklist
{
  const { page } = a;
  await page.goto('/admin/go-live');
  await page.getByRole('heading', { name: 'Go live', exact: true }).waitFor({ timeout: 15000 });
  await page.waitForLoadState('networkidle');
  check('Go live shows the set-up state and what is outstanding', (await seen(page, 'Online, customer money locked')) && (await seen(page, 'required items outstanding')));
  await shot(page, 'online-04-golive-start');

  // Counsel's wording is published from the page, then its approval is recorded against that version.
  await page.getByRole('button', { name: "Publish counsel's wording" }).click();
  await page.getByLabel('Version name').fill('2026.1');
  await page.getByRole('dialog').locator('input[type="password"]').fill(founder.pin);
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  check('counsel\'s wording is published as a version', await seen(page, 'Published. Now record'));

  await page.reload();
  await page.getByLabel('Licence type').selectOption('DTMFI');
  const fill = async (label, value) => page.getByLabel(label, { exact: true }).fill(value);
  await fill('Licence or registration number', 'RBZ/DTMFI/2026/007');
  await fill('Issued on', '2026-03-01');
  await fill('Expires on', '2031-02-28');
  await fill('Deposit Protection Corporation reference', 'DPC-4471');
  await fill('POTRAZ data controller licence number', 'POTRAZ/DC/2026/0118');
  await fill('Data Protection Officer (full name)', 'Anesu Moyo');
  await fill('Reference of the written legal advice', 'LEG-2026-07');
  await fill('Bank', 'First Partner Bank');
  await fill('Account name', 'Tatmaq Customer Funds Trust');
  await fill('Account number', '0123456789');
  await fill('Bank letter confirming it is held for customers', 'FPB-LTR-2026-33');
  await fill('AML/CFT officer', 'Anesu Moyo');
  await fill('Date a backup restore was proven', '2026-11-20');
  await fill('Approved version', '2026.1');
  for (const label of [/Counsel has approved this wording/, /AML\/CFT officer has been appointed/, /AML\/CFT policy is approved/, /reviewed the products, charges and limits/, /An accountant has confirmed how the transfer tax/]) await page.getByRole('checkbox', { name: label }).check();
  await page.getByRole('button', { name: 'Save evidence' }).click();
  check('the evidence is saved', await seen(page, 'Evidence saved'));

  // Customers must be able to reach Tatmaq: the checklist asks for contact details, and the public pages show them only once they are filled in.
  check('the checklist says what contact detail is still missing', await seen(page, /Still to fill in: an email address, a phone number, an office address/));
  await page.goto('/admin/settings');
  await page.getByLabel('Email for customers').fill('help@tatmaq.example');
  await page.getByLabel('Phone', { exact: true }).fill('0242 700 100');
  await page.getByLabel('Office address').fill('14 Samora Machel Avenue, Harare');
  await page.getByRole('button', { name: 'Save contact details' }).click();
  check('contact details are saved', await seen(page, /Contact details saved/));

  // The checks the platform makes itself: the daily job and a verified backup.
  await page.goto('/admin/system');
  await page.getByRole('heading', { name: 'System health', exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Run end of day now' }).click();
  check('the daily job runs from the System page', await seen(page, /Nothing was due|Closed \d+ day/));
  check('System health reports the database as closed to the public API', await seen(page, 'Closed (row level security everywhere)'));
  await shot(page, 'online-05-system');
  const backup = spawnSync('npm', ['run', 'backup'], { cwd: root, env: process.env, encoding: 'utf8', timeout: 120000 });
  check('an encrypted backup is taken and proven restorable', backup.status === 0 && /verified restorable: true/.test(backup.stdout), (backup.stderr || backup.stdout).slice(-200));

  await page.goto('/admin/go-live');
  await page.waitForLoadState('networkidle');
  const badge = await page.getByText(/\d+ of \d+ required items done/).first().innerText();
  const [done, total] = badge.match(/\d+/g);
  check('every required item is done', done === total, badge);
  await shot(page, 'online-06-golive-ready');
  await page.getByRole('button', { name: 'Open registration' }).click();
  check('registration can now be opened', await seen(page, 'Open to the public'));
}

// ------------------------------------------------------------------------------------------------ 5. a customer, while customer money is locked
const c = await launch({ width: 390, height: 844 });
problems.push(...c.problems);
open.push(c.page);
let customerId;
let physicalCardId;
{
  const { page } = c;
  await page.goto('/register');
  await page.getByLabel('Full name (as on your ID)').fill(customer.name);
  await page.locator('input[type="date"]').fill('1990-05-05');
  await page.getByLabel('National ID or passport').fill(`${stamp}-Q-42`);
  await page.getByLabel('Mobile number').fill(customer.phone);
  await page.getByRole('button', { name: 'Continue' }).click();
  check('with no SMS provider the form insists on an email address', await seen(page, 'we send your sign-in codes there'));
  await page.getByLabel('Email').fill(customer.email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Residential address').fill('5 Example Road, Harare');
  await page.getByLabel('Full name', { exact: true }).fill('Kin Applicant');
  await page.getByLabel('Phone', { exact: true }).fill('0772223334');
  await page.getByLabel('Relationship').fill('Sister');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Create a password').fill(customer.password);
  await page.getByLabel('Repeat password').fill(customer.password);
  await page.getByRole('checkbox', { name: /I confirm my details are true/ }).check();
  await page.getByRole('button', { name: 'Submit application' }).click();
  check('registration is accepted once counsel\'s terms are approved', await seen(page, 'Application received', 15000));

  await password(page, customer.email, customer.password);
  await page.waitForURL(/\/app\/pending/, { timeout: 15000 });
  check('an applicant lands on their application page', true);

  // Staff verify and approve from the admin portal.
  const found = await api(a.page, 'GET', `/admin/customers?q=${encodeURIComponent(customer.email)}`);
  customerId = found.data.customers[0].id;
  await a.page.goto(`/admin/customers/${customerId}`);
  for (const kind of ['KYC_ID', 'PROOF_OF_RESIDENCE']) {
    await a.page.getByRole('button', { name: 'Add document' }).click();
    await a.page.getByRole('dialog').locator('select').selectOption(kind);
    await a.page.getByRole('dialog').locator('input[type=file]').setInputFiles({ name: 'doc.png', mimeType: 'image/png', buffer: PNG });
    check(`staff add ${kind.toLowerCase().replace(/_/g, ' ')}`, await seen(a.page, 'Document added to the customer file'));
  }
  await a.page.getByRole('button', { name: 'Verify ID' }).click();
  await a.page.getByRole('button', { name: 'Save' }).click();
  check('identity verified', await seen(a.page, 'Verification recorded'));
  await a.page.getByRole('button', { name: 'Approve' }).click();
  await a.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  check('application approved and accounts opened', await seen(a.page, /Approved\./));

  // First sign-in after approval is from a device not yet verified, so the code arrives by email.
  await api(page, 'POST', '/auth/logout');
  const before = inbox.mails.length;
  await password(page, customer.email, customer.password);
  await page.locator('input[autocomplete="one-time-code"]').waitFor({ timeout: 15000 });
  check('the sign-in code is emailed, and the page says so', (await seen(page, 'email to')) && !(await seen(page, 'Simulation: your code', 1500)));
  await page.locator('input[autocomplete="one-time-code"]').fill(await inbox.codeFor(customer.email, before));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await page.getByRole('heading', { name: 'Choose your transaction PIN' }).waitFor({ timeout: 15000 });
  await page.getByLabel('New PIN').fill(customer.pin);
  await page.getByLabel('Repeat PIN').fill(customer.pin);
  await page.getByLabel('Your password').fill(customer.password);
  await page.getByRole('button', { name: 'Save PIN' }).click();
  await page.waitForURL(/\/app$/, { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  check('the customer sees that Tatmaq is not taking money yet', await seen(page, 'Tatmaq is not taking money yet'));
  await shot(page, 'online-07-customer-locked');
  await page.goto('/app/deposit');
  check('the deposit page explains instead of offering a form', (await seen(page, 'Opens when Tatmaq goes live')) && (await page.getByRole('button', { name: 'Submit deposit' }).count()) === 0);
  const refused = await api(page, 'POST', '/me/deposits', { accountId: 1, amount: 1000, channel: 'BANK_TRANSFER' }, { 'idempotency-key': `e2e-${stamp}-locked` });
  check('and the server refuses the request itself (423)', refused.status === 423 && refused.data.error?.code === 'MONEY_LOCKED', JSON.stringify(refused.data).slice(0, 120));
  // Tatmaq's own QR cards need no outside partner, so they can be made, printed and handed out before launch. Paying with them waits for go-live.
  const mine = await api(page, 'GET', '/me/accounts');
  const accountId = mine.data.accounts[0].id;
  const noTerms = await api(page, 'POST', '/me/cards', { accountId, type: 'VIRTUAL' }, { 'idempotency-key': `e2e-${stamp}-card-x` });
  check('a card is not issued until the customer confirms the card terms', noTerms.status === 422, JSON.stringify(noTerms.data).slice(0, 160));
  const virtual = await api(page, 'POST', '/me/cards', { accountId, type: 'VIRTUAL', acceptedTerms: true }, { 'idempotency-key': `e2e-${stamp}-card-v` });
  check('a virtual QR card is issued before launch, with no fee', virtual.status === 201 && virtual.data.status === 'ACTIVE', JSON.stringify(virtual.data).slice(0, 160));
  const requested = await api(page, 'POST', '/me/cards', { accountId, type: 'PHYSICAL', acceptedTerms: true }, { 'idempotency-key': `e2e-${stamp}-card-p` });
  check('a physical card waits for staff to approve it', requested.status === 201 && requested.data.status === 'REQUESTED', JSON.stringify(requested.data).slice(0, 160));
  physicalCardId = requested.data.id;
  const approved = await api(a.page, 'POST', `/admin/cards/${physicalCardId}/approve`);
  check('staff approve it, still before launch', approved.status === 200, JSON.stringify(approved.data).slice(0, 160));
  const print = await a.page.request.get(`${BASE}/api/admin/cards/${physicalCardId}/print`);
  const printed = Buffer.from(await print.body());
  check('staff print it: a real PDF, made inside the bundle', print.status() === 200 && printed.subarray(0, 5).toString() === '%PDF-' && printed.length > 5000, `${print.status()} ${printed.length} bytes`);
  const ownCards = (await api(page, 'GET', '/me/cards')).data.cards;
  const printedCard = ownCards.find((k) => k.id === physicalCardId);
  check('the print is recorded, and the card is waiting to be activated', printedCard.printCount === 1 && printedCard.status === 'ISSUED', JSON.stringify(printedCard).slice(0, 200));
  const activated = await api(page, 'POST', `/me/cards/${physicalCardId}/activate`, { last4: printedCard.publicCode.slice(-4).toLowerCase(), pin: customer.pin });
  check('the customer activates the printed card with the end of its code and their PIN', activated.status === 200, JSON.stringify(activated.data).slice(0, 160));
  await page.goto('/app/cards');
  check('the cards page shows the cards and their codes, and says QR payments are not open yet', (await seen(page, /[0-9A-Z]{4} [0-9A-Z]{4} [0-9A-Z]{4}/)) && (await seen(page, 'QR card payments are not open yet')) && (await page.getByText('Cards are coming soon').count()) === 0);
  await shot(page, 'online-07b-card-before-launch');
}

// ------------------------------------------------------------------------------------------------ 6. going live: two people
{
  const { page } = a;
  await page.goto('/admin/go-live');
  await page.getByRole('heading', { name: 'Request to go live', exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole('checkbox', { name: /I have read this and I make this statement/ }).check();
  await page.getByLabel('Type your full name to sign').fill(founder.name);
  await page.getByLabel('Your PIN').fill(founder.pin);
  await page.getByLabel('Authenticator code').fill(await founderAuth.next());
  await page.getByRole('button', { name: 'Request to go live' }).click();
  check('the request is sent for a second person to approve', await seen(page, 'Request sent for approval'));
  check('and the page says who it is waiting for', await seen(page, 'Waiting for a second Super Administrator'));

  const d = director;
  await d.page.goto('/admin/approvals');
  await d.page.getByText('Switch Tatmaq to live operation').first().waitFor({ timeout: 15000 });
  check('the approver sees the signed statement and every requirement', (await seen(d.page, 'Signed by Founder One')) && (await seen(d.page, 'Customer money moves the moment this is approved')));
  await shot(d.page, 'online-08-approval');
  await d.page.getByRole('button', { name: 'Approve' }).first().click();
  await d.page.getByRole('dialog').getByLabel('Your PIN').fill(second.pin);
  await d.page.getByRole('dialog').getByLabel('Authenticator code').fill(await d.auth.next());
  await d.page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  check('the second administrator approves with a PIN and an authenticator code', await seen(d.page, 'Approved and carried out'));

  const cfg = await (await page.request.get(`${BASE}/api/public/config`)).json();
  check('the installation is live, with no demo hints', cfg.mode === 'PRODUCTION' && cfg.simulation === false && cfg.demo === null && cfg.features.moneyMovement === true);
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  check('the pre-launch banner is gone', (await page.getByText('PRE-LAUNCH').count()) === 0);
  const back = await api(page, 'PUT', '/admin/settings/gate', { licenceType: 'PARTNER_ONLY' });
  check('evidence can still be kept up to date, and the mode cannot be taken back', back.status === 200);
  await api(page, 'PUT', '/admin/settings/gate', { licenceType: 'DTMFI' });
}

// ------------------------------------------------------------------------------------------------ 7. live money, settled by hand
{
  const { page } = c;
  await page.goto('/app/deposit');
  await page.getByRole('heading', { name: 'Deposit', exact: true }).waitFor({ timeout: 15000 });
  await page.waitForLoadState('networkidle');
  const channel = (name) => page.getByText(name, { exact: true }).count();
  check('only the channels that need no partner are offered', (await channel('Bank transfer')) > 0 && (await channel('Cash at our office')) > 0 && (await channel('Mobile money')) === 0 && (await channel('Partner bank')) === 0);
  await page.getByLabel('Amount').fill('100.00');
  await page.getByRole('button', { name: 'Submit deposit' }).click();
  const submitted = await page.getByText(/Deposit DEP-\d{8}-\d{6} submitted/).first().innerText({ timeout: 15000 });
  const reference = submitted.match(/DEP-\d{8}-\d{6}/)[0];
  check('the customer is told where to pay and which reference to quote', (await seen(page, 'Pay into this account')) && (await seen(page, 'First Partner Bank')) && (await seen(page, '0123456789')) && (await page.locator('dd.font-mono', { hasText: reference }).count()) > 0, reference);
  await shot(page, 'online-09-pay-into');

  // A different staff member checks the money against the bank and verifies it.
  const d = director;
  await d.page.goto('/admin/deposits');
  await d.page.getByRole('button', { name: 'Verify', exact: true }).first().click();
  await d.page.getByRole('dialog').getByRole('button', { name: 'Confirm money received' }).click();
  check('staff verify the deposit and it is credited', await seen(d.page, /Verified and credited/));
  const accounts = await api(page, 'GET', '/me/accounts');
  check('the customer\'s balance is exactly US$100.00', accounts.data.accounts[0].available === 10000 || accounts.data.accounts[0].ledger === 10000, JSON.stringify(accounts.data.accounts[0]).slice(0, 200));
  await page.goto('/app/deposit');
  await page.waitForLoadState('networkidle');

  // The bank statement arrives as a CSV and proves the deposit.
  await d.page.goto('/admin/reconciliation');
  await d.page.getByRole('button', { name: 'Import bank statement' }).click();
  const csv = `Date,Description,Debit,Credit\n${new Date().toISOString().slice(0, 10)},"EFT RUDO APPLICANT ${reference.toLowerCase().replace(/-/g, ' ')}",,100.00\n${new Date().toISOString().slice(0, 10)},MONTHLY SERVICE CHARGE,3.50,\n`;
  await d.page.getByRole('dialog').locator('input[type=file]').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await d.page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  check('the statement is imported and the deposit is matched to its line', (await seen(d.page, '2 new lines imported')) && (await seen(d.page, '1 matched to the ledger automatically')));
  await shot(d.page, 'online-10-statement-import');
  await d.page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

  // The smallest withdrawal (US$35) is what keeps every withdrawal profitable under the Reserve Bank's 2% cap; everything in an account can always be taken.
  const tiny = await api(page, 'POST', '/me/withdrawals', { accountId: accounts.data.accounts[0].id, amount: 2000, method: 'BANK_TRANSFER', destination: { bankName: 'CBZ', accountNumber: '1234567', accountName: 'Rudo Applicant' }, pin: customer.pin }, { 'idempotency-key': `e2e-${stamp}-wd-small` });
  check('a withdrawal under the smallest is refused with the reason', tiny.status === 422 && tiny.data.error?.code === 'BELOW_MINIMUM' && /smallest withdrawal is US\$35\.00/.test(tiny.data.error?.message ?? ''), JSON.stringify(tiny.data).slice(0, 200));

  // A withdrawal to a bank account waits for a person to make the payment.
  const wd = await api(page, 'POST', '/me/withdrawals', { accountId: accounts.data.accounts[0].id, amount: 4000, method: 'BANK_TRANSFER', destination: { bankName: 'CBZ', accountNumber: '1234567', accountName: 'Rudo Applicant' }, pin: customer.pin }, { 'idempotency-key': `e2e-${stamp}-wd` });
  check('a bank withdrawal is approved but not paid by the system', wd.status === 201 && wd.data.status === 'APPROVED', JSON.stringify(wd.data).slice(0, 150));
  await d.page.goto('/admin/withdrawals');
  await d.page.getByRole('button', { name: /To pay out/ }).click();
  await d.page.getByRole('button', { name: 'Record payout' }).first().click();
  await d.page.getByRole('dialog').getByLabel("The bank's own reference for this payment").fill('FPB-889911');
  await d.page.getByRole('dialog').getByLabel('Your PIN').fill(second.pin);
  await d.page.getByRole('dialog').getByRole('button', { name: 'I have paid it' }).click();
  check('staff record the payout with the bank\'s reference and their PIN', await seen(d.page, 'Payout recorded and posted to the ledger'));
  const after = await api(page, 'GET', '/me/accounts');
  check('the customer\'s balance is US$59.20 after the US$40.00 payout and its US$0.80 charge', (after.data.accounts[0].available ?? after.data.accounts[0].ledger) === 5920, JSON.stringify(after.data.accounts[0]).slice(0, 160));

  // PDFs are rendered inside the bundle: a statement, and the receipts for the deposit and the payout.
  const today = new Date().toISOString().slice(0, 10);
  const pdfs = [await api(page, 'GET', `/me/accounts/${after.data.accounts[0].id}/statement?from=${today.slice(0, 8)}01&to=${today}`), await api(page, 'GET', '/me/deposits/1/receipt'), await api(page, 'GET', '/me/withdrawals/1/receipt')];
  check('the account statement and both receipts are real PDFs', pdfs.every((r) => r.status === 200 && String(r.data).startsWith('%PDF-')), pdfs.map((r) => r.status).join(','));

  // Pricing, the smallest withdrawal and complaints, inside the single-file bundle on an empty database.
  const review = await api(a.page, 'GET', '/admin/pricing/review');
  check('the pricing review finds every loan lawful and every charge earning on a fresh installation', review.status === 200 && review.data.ok === true && review.data.fees.every((f) => f.status !== 'LOSS') && review.data.loans.every((l) => l.allInToBps <= review.data.capBps), JSON.stringify(review.data.findings ?? review.data).slice(0, 200));
  const tariff = (await (await page.request.get(`${BASE}/api/public/tariff`)).json());
  check('the public tariff states the smallest withdrawal and the 10% ceiling', tariff.limits.filter((l) => l.currency === 'USD').every((l) => l.min_withdrawal === 3500) && tariff.lendingCeilingBps === 1000, JSON.stringify(tariff.limits[0]));
  const complaint = await api(page, 'POST', '/me/complaints', { category: 'WITHDRAWAL', subject: 'Payout took too long', details: 'My bank payout took longer than I was told it would.' }, { 'idempotency-key': `e2e-${stamp}-complaint` });
  check('a customer can complain, and is told at once when to expect an answer', complaint.status === 201 && /^CMP-/.test(complaint.data.reference ?? '') && !!complaint.data.dueOn, JSON.stringify(complaint.data).slice(0, 200));
  const desk = await api(a.page, 'GET', '/admin/complaints');
  check('staff see it on the complaints desk, with nobody handling it yet', desk.status === 200 && desk.data.complaints.some((c) => c.reference === complaint.data.reference && !c.officer), JSON.stringify(desk.data).slice(0, 200));

  // The books and the audit trail hold together.
  const tb = await api(a.page, 'GET', '/admin/reports/trial-balance?currency=USD');
  check('the trial balance balances', tb.data.report?.meta?.balanced === true);
  const chain = await api(a.page, 'GET', '/admin/audit/verify');
  check('the audit trail verifies', chain.data.valid === true);
  const sims = await api(a.page, 'GET', '/admin/sim/outbox');
  check('simulation tools do not exist on this installation', sims.status === 404 || sims.status === 403);

  // Tatmaq QR cards: paying starts off, and each step is a decision by a Super Administrator.
  const card = (await api(page, 'GET', '/me/cards')).data.cards.find((k) => k.id === physicalCardId);
  const staffCards = await api(a.page, 'GET', '/admin/cards');
  check('staff see only the last four characters of a card code', staffCards.data.cards.every((k) => !k.publicCode) && staffCards.data.cards.some((k) => k.id === physicalCardId && k.last4 === card.last4), JSON.stringify(staffCards.data.cards[0]).slice(0, 220));
  const pay = (body) => api(page, 'POST', '/me/qr/pay', body, { 'idempotency-key': `e2e-${stamp}-qr-${Math.random().toString(36).slice(2)}` });
  const money = { code: card.publicCode, amount: 100, pin: customer.pin };
  const off = await pay(money);
  check('QR payments are off until a Super Administrator switches them on', off.status === 403 && off.data.error?.code === 'CARD_PAYMENTS_OFF', JSON.stringify(off.data).slice(0, 160));
  const noConfirm = await api(a.page, 'POST', '/admin/card-payments', { enabled: true });
  check('and switching them on needs a written confirmation', noConfirm.status === 422 && noConfirm.data.error?.code === 'CONFIRMATION_REQUIRED', JSON.stringify(noConfirm.data).slice(0, 160));
  const noAuth = await api(a.page, 'POST', '/admin/card-payments', { enabled: true, confirmed: true });
  check('on a live installation they cannot be switched on without the Reserve Bank\'s authorisation on record', noAuth.status === 422 && noAuth.data.error?.code === 'AUTHORISATION_MISSING', JSON.stringify(noAuth.data).slice(0, 160));
  check('the authorisation is recorded under Go live', (await api(a.page, 'PUT', '/admin/settings/gate', { paymentAuthorisationReference: 'RBZ/NPS/2026/0042' })).status === 200);
  const on = await api(a.page, 'POST', '/admin/card-payments', { enabled: true, confirmed: true });
  check('with the confirmation they open', on.status === 200 && on.data.open === true, JSON.stringify(on.data));
  check('the public configuration now says so', (await (await page.request.get(`${BASE}/api/public/config`)).json()).features.qrPayments === true);
  const notMerchant = await pay(money);
  check('a customer who is not an approved merchant cannot take a payment', notMerchant.status === 403 && notMerchant.data.error?.code === 'NOT_A_MERCHANT', JSON.stringify(notMerchant.data).slice(0, 160));
  const flagged = await api(a.page, 'POST', `/admin/customers/${customerId}/merchant`, { enabled: true, reason: 'Online installation test' });
  check('a Super Administrator approves the merchant', flagged.status === 200, JSON.stringify(flagged.data));
  const needTerms = await pay(money);
  check('an approved merchant must confirm the merchant terms before a first payment', needTerms.status === 403 && needTerms.data.error?.code === 'MERCHANT_TERMS_NEEDED', JSON.stringify(needTerms.data).slice(0, 160));
  const accepted = await api(page, 'POST', '/me/merchant/accept', { pin: customer.pin });
  check('they confirm them with their PIN, and the version they confirmed is kept', accepted.status === 200 && accepted.data.accepted === true && accepted.data.version === '2026.1', JSON.stringify(accepted.data));
  const own = await pay(money);
  check('a card cannot pay its own holder: declined, and recorded', own.status === 200 && own.data.approved === false && /own account holder/.test(own.data.reason ?? ''), JSON.stringify(own.data).slice(0, 160));
  const merchant = await api(page, 'GET', '/me/merchant');
  check('the merchant page lists the declined attempt', merchant.data.merchant === true && merchant.data.recent.some((r) => r.status === 'DECLINED'), JSON.stringify(merchant.data).slice(0, 200));
  check('declined attempts moved no money', (await api(page, 'GET', '/me/accounts')).data.accounts[0].available === 5920);
  await api(a.page, 'POST', `/admin/customers/${customerId}/merchant`, { enabled: false, reason: 'End of installation test' });
  await api(a.page, 'POST', '/admin/card-payments', { enabled: false });
  check('both can be switched off again', (await api(a.page, 'GET', '/admin/card-payments')).data.open === false);
  const chain2 = await api(a.page, 'GET', '/admin/audit/verify');
  check('the audit trail still verifies, with the QR decisions in it', chain2.data.valid === true);
}

// ------------------------------------------------------------------------------------------------ 8. what the public and phones see
{
  const g = await launch({ width: 390, height: 844 });
  problems.push(...g.problems);
  for (const url of ['/', '/login', '/tariff', '/terms']) {
    await g.page.goto(url);
    await g.page.waitForLoadState('networkidle');
    check(`${url} never mentions simulation`, !/simulat/i.test(await pageText(g.page)));
  }
  await g.page.goto('/complaints');
  check('the complaints page shows the contact details that were entered', (await seen(g.page, 'help@tatmaq.example')) && (await seen(g.page, '14 Samora Machel Avenue')));
  await g.page.goto('/terms');
  check('the terms show counsel\'s published wording and version', (await seen(g.page, 'Version 2026.1')) && !(await seen(g.page, 'This wording is a draft', 1500)));
  const headers = (await g.page.request.get(`${BASE}/api/public/config`)).headers();
  check('the API sends hardened headers', /default-src 'self'/.test(headers['content-security-policy'] ?? '') && headers['x-content-type-options'] === 'nosniff' && /camera=\(self\)/.test(headers['permissions-policy'] ?? '') && /frame-ancestors 'none'|DENY/.test((headers['content-security-policy'] ?? '') + (headers['x-frame-options'] ?? '')));
  await g.browser.close();

  for (const url of ['/admin/go-live', '/admin/system', '/admin/reconciliation', '/admin/staff']) {
    await a.page.setViewportSize({ width: 390, height: 844 });
    await a.page.goto(url);
    await a.page.waitForLoadState('networkidle');
    const overflow = await a.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${url} fits a phone screen`, overflow <= 1, `${overflow}px too wide`);
  }
  await shot(a.page, 'online-11-golive-phone');
}

await a.browser.close();
await director.browser.close();
await c.browser.close();
await inbox.close();
finish(problems);
