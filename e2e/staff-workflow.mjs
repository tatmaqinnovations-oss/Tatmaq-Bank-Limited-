// The people-and-process side of the bank, through the real screens: onboarding an applicant, a two-person approval, and a loan from
// credit review to payout with a different staff member at each controlled step. Changes demo data: run against a freshly seeded
// database (npm run seed:demo -- --reset). It relies on the seeded ids: applicant 10 (Tapiwa) and loan application 5 (Nomsa).
import { PIN, as, check, finish, shot } from './lib.mjs';

const problems = [];
const done = (page, text) => page.getByText(text).first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

// 1. The banking administrator onboards the walk-in applicant: paper proof of residence added at the desk, ID verified, account approved.
await as('officer@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/customers/10');
  await page.getByRole('button', { name: 'Add document' }).click();
  await page.getByRole('dialog').locator('select').selectOption('PROOF_OF_RESIDENCE');
  await page.getByRole('dialog').locator('input[type=file]').setInputFiles({ name: 'bill.png', mimeType: 'image/png', buffer: PNG });
  check('staff can add a document to a customer file', await done(page, 'Document added to the customer file'));
  await page.getByRole('button', { name: 'Verify ID' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  check('identity verified', await done(page, 'Verification recorded'));
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  check('application approved and accounts opened', await done(page, /Approved\./));
}, problems);

// 2. Maker-checker: finance asked to pay rent; the super admin approves with their own PIN.
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/approvals');
  await page.getByRole('button', { name: 'Approve' }).first().click();
  await page.getByRole('dialog').locator('input[type="password"]').fill(PIN);
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  check('expense request approved by a second person with their PIN', await done(page, 'Approved and carried out'));
}, problems);

// 3. The finance officer records the credit review and cannot also decide it.
await as('finance@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/loans/applications/5');
  await page.getByRole('button', { name: 'Record review' }).click();
  await page.getByRole('dialog').locator('textarea').fill('Employment and income confirmed with the employer');
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as reviewed' }).click();
  check('credit review recorded', await done(page, /Review recorded/));
  await page.reload();
  // Wait for the page itself, then look: counting buttons while it is still loading would pass for the wrong reason.
  await page.getByRole('heading', { name: /LNA-/ }).waitFor();
  const decide = page.getByRole('button', { name: 'Decide' });
  await decide.waitFor();
  check('the reviewer cannot decide their own review', await decide.isDisabled());
  check('and is told why', (await page.getByText('so a different person must decide it').count()) > 0);
}, problems);

// 4. A different person decides and issues the agreement.
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/loans/applications/5');
  await page.getByRole('button', { name: 'Decide' }).click();
  await page.getByRole('dialog').locator('textarea').fill('Within policy, affordability checked');
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  check('loan approved', await done(page, 'Approved'));
  await page.getByRole('button', { name: 'Issue agreement' }).click();
  check('agreement issued', await done(page, /Agreement issued/));
}, problems);

// 5. The customer reads and e-signs on a phone-sized screen with their typed name and PIN.
await as('nomsa@demo.tatmaq.test', { width: 390, height: 844 }, async (page) => {
  await page.goto('/app/loans/applications/5');
  await page.waitForLoadState('networkidle');
  await shot(page, 'workflow-agreement-phone');
  await page.getByRole('button', { name: /Sign now/ }).click();
  await page.getByRole('dialog').locator('input:not([type="password"])').first().fill('Nomsa Dlamini');
  await page.getByRole('dialog').locator('input[type="password"]').fill(PIN);
  await page.getByRole('dialog').getByRole('button', { name: 'Sign agreement' }).click();
  check('customer signed the agreement', await done(page, /Agreement signed/));
}, problems);

// 6. The person who approved cannot pay out: the button is disabled with an explanation. The director pays out.
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/loans/applications/5');
  check('the approver cannot pay out their own approval', await page.getByRole('button', { name: 'Pay out the loan' }).isDisabled());
  check('and is told why', (await page.getByText('so a different person must pay it out').count()) > 0);
}, problems);
await as('director@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/loans/applications/5');
  await page.getByRole('button', { name: 'Pay out the loan' }).click();
  check('a different person paid out the loan', await done(page, 'Loan paid out'));
}, problems);

// 7. The newly approved applicant's first sign-in forces a transaction PIN before anything else.
await as('tapiwa@demo.tatmaq.test', { width: 390, height: 844 }, async (page) => {
  await page.waitForLoadState('networkidle');
  check('first sign-in asks for a transaction PIN', (await page.getByText('Choose your transaction PIN').count()) > 0);
  const inputs = page.locator('input[type="password"]');
  await inputs.nth(0).fill('7391');
  await inputs.nth(1).fill('7391');
  await inputs.nth(2).fill('Demo-Pass-2026!');
  await page.getByRole('button', { name: 'Save PIN' }).click();
  check('after setting the PIN the customer reaches their home screen', await done(page, 'Available balance'));
  await shot(page, 'workflow-new-customer-home');
}, problems);

finish(problems);
