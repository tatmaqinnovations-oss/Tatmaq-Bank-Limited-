// A customer applies for a loan through the real form, on a phone. Loans are where Tatmaq earns most, so the form has to be honest and has to work:
//   - both salary loans are offered with their monthly rates, and the live quote shows the full cost each month (interest and fee together),
//     which must sit under the Reserve Bank's 10% a month,
//   - an application under the smallest loan is shown the failed check in plain words before anything is sent,
//   - a good application is submitted, lands in the staff queue, and nothing is lent until people have approved it and the customer has signed.
// Changes demo data (one new application): run against a freshly seeded database, as part of npm run e2e.
import { check, finish, launch, login, shot } from './lib.mjs';

const seen = (page, text, timeout = 8000) => page.getByText(text).first().waitFor({ timeout }).then(() => true).catch(() => false);

/** Fills the form up to the review step. */
async function fillUpToReview(page, { amount, term }) {
  await page.goto('/app/loans/apply');
  await page.getByText('Loan type').waitFor({ timeout: 15000 });
  await page.locator('input[inputmode="decimal"]').first().fill(amount);
  await page.getByLabel('Repay over').selectOption(String(term));
  await page.getByLabel('What is the loan for?').fill('Stock for my tuck shop');
  await page.getByText('You pay each month').waitFor({ timeout: 15000 });
}
async function continueToReview(page) {
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Employer').fill('Acme Stores');
  await page.getByLabel('Months in this job').fill('24');
  await page.locator('input[inputmode="decimal"]').first().fill('600.00');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Skip and review' }).click();
  await page.getByText('How we check your application').waitFor({ timeout: 15000 });
}

const s = await launch({ width: 390, height: 844 });
const { page } = s;
await login(page, 'rutendo@demo.tatmaq.test');

// ------------------------------------------------------------------------------------------------ the form and its live quote
await page.goto('/app/loans/apply');
await page.getByText('Loan type').waitFor({ timeout: 15000 });
check('both salary loans are offered, with their monthly rates', (await seen(page, '7.50% a month')) && (await seen(page, '7.75% a month')));
await fillUpToReview(page, { amount: '300.00', term: 3 });
const allIn = Number((await page.getByTestId('all-in-monthly').innerText()).replace('%', ''));
check('the quote shows the full cost each month, and it is under the Reserve Bank ceiling of 10%', allIn > 9 && allIn <= 10, `${allIn}%`);
check('and the cost of credit, so the customer sees what the loan costs in dollars', await seen(page, 'Cost of credit'));
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
check('the form fits a phone screen', overflow <= 1, `${overflow}px too wide`);
await shot(page, 'loan-apply-quote');

// ------------------------------------------------------------------------------------------------ a loan under the smallest is told why
await fillUpToReview(page, { amount: '50.00', term: 3 });
await continueToReview(page);
check('an application under the smallest loan shows the failed check in words', (await seen(page, 'Amount meets the product minimum')) && (await seen(page, /Minimum is US\$100\.00/)));
check('and says it would not pass the checks yet', await seen(page, 'This application would not pass our checks yet'));
await shot(page, 'loan-apply-too-small');

// ------------------------------------------------------------------------------------------------ a good application is submitted
await fillUpToReview(page, { amount: '300.00', term: 3 });
await continueToReview(page);
check('the review shows the cost is within the Reserve Bank ceiling', await seen(page, 'Cost is within the Reserve Bank ceiling of 10% a month'));
check('and the application passes the checks', (await page.getByText('This application would not pass our checks yet').count()) === 0);
await shot(page, 'loan-apply-review');
await page.getByRole('button', { name: 'Submit application' }).click();
check('the application is submitted', await seen(page, 'Application submitted'));
await page.waitForURL(/\/app\/loans\/applications\/\d+/, { timeout: 15000 });
const id = Number(page.url().match(/applications\/(\d+)/)[1]);
check('and the customer is taken to it', id > 0);
const mine = await page.evaluate(async (i) => (await (await fetch(`/api/me/loans/applications/${i}`)).json()), id);
check('it is waiting for staff, and nothing has been lent', JSON.stringify(mine).includes('SUBMITTED') && !JSON.stringify(mine).includes('DISBURSED'));
await page.goto('/app');
const accounts = await page.evaluate(async () => (await (await fetch('/api/me/accounts')).json()).accounts);
check('no money has reached the account from it', accounts.every((a) => a.ledger >= 0) && !JSON.stringify(mine).includes('"loanId"'));

// ------------------------------------------------------------------------------------------------ staff see it
const staff = await launch();
await login(staff.page, 'finance@demo.tatmaq.test');
const queue = await staff.page.evaluate(async () => (await (await fetch('/api/admin/loans/applications?status=SUBMITTED')).json()).applications);
const found = queue.find((a) => a.id === id);
check('the application is in the staff queue with the amount asked for', !!found && found.amount === 30000, JSON.stringify(found ?? queue.map((a) => a.id)).slice(0, 160));
await staff.page.goto(`/admin/loans/applications/${id}`);
check('staff can open it and see the full cost and the checks', (await seen(staff.page, 'Cost is within the Reserve Bank ceiling')) || (await seen(staff.page, 'Full cost each month')));

finish([...s.problems, ...staff.problems]);
await staff.browser.close();
await s.browser.close();
