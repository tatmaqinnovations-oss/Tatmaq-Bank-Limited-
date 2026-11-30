// Pricing, profit and the contact details, through the real screens.
//   - The Pricing page: every loan price is lawful (under the Reserve Bank's 10% a month, interest and fees together) and earns a profit,
//     and every transaction is priced above what it costs us, or is free because the law says so.
//   - The guard: a price over the ceiling, and a price that loses money, are refused before anyone is asked to approve them; a lawful
//     change goes to a second Super Administrator, who can reject it, and the price stays as it was.
//   - The cost assumptions behind it: change one and the page recalculates, then put it back.
//   - Charges and limits: the levies and the tax on savings interest are there and switched off until an accountant confirms them.
//   - Settings: the contact details appear on the public pages once filled in, and vanish when cleared.
// Changes demo data (and puts it back): run it against a freshly seeded demo database, as part of npm run e2e.
import { PIN, as, check, finish, shot } from './lib.mjs';

const problems = [];
const seen = (page, text, timeout = 10000) => page.getByText(text).first().waitFor({ timeout }).then(() => true).catch(() => false);
const review = (page) => page.evaluate(async () => (await fetch('/api/admin/pricing/review')).json());
const PRIVATE = 'Salary Loan - private sector';

// ------------------------------------------------------------------------------------------------ what the page says about prices
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/pricing');
  check('the page says every loan price is lawful and earns a profit', await seen(page, 'Every loan price is lawful and earns a profit'));
  const text = await page.locator('body').innerText();
  check('both salary loans are shown at their monthly rates', /7\.50% a month/.test(text) && /7\.75% a month/.test(text));
  check('the Reserve Bank ceiling is stated', /ceiling is 10\.00% a month/.test(text));

  const allIn = [...text.matchAll(/(\d+\.\d\d)% to (\d+\.\d\d)%/g)].map((m) => Number(m[2]));
  check('the dearest all-in cost of every loan, at every term, is under the ceiling', allIn.length >= 2 && Math.max(...allIn) <= 10, `all-in ${allIn.join(', ')}`);

  const profits = await page.evaluate(() => [...document.querySelectorAll('table')].filter((t) => t.querySelector('th')?.textContent === 'Loan').flatMap((t) => [...t.querySelectorAll('tbody tr')].map((tr) => ({ text: tr.children[5].textContent, losing: tr.children[5].className.includes('red') }))));
  check('every example loan earns a profit after what it costs us', profits.length >= 8 && profits.every((p) => !p.losing && !p.text.includes('-')), `${profits.length} examples, ${profits.filter((p) => p.losing).length} losing`);

  check('no charge is marked as losing money', (await page.getByText('Loses on some sizes').count()) === 0);
  check('withdrawals, transfers and card payments are shown as earning', (await page.locator('tr', { hasText: /withdrawal/i }).getByText('Earns').count()) > 0 && (await page.locator('tr', { hasText: /card payment|merchant/i }).getByText('Earns').count()) > 0);
  check('what the law makes free is shown as a cost the earning prices must carry', (await page.getByText('Free by law').count()) > 0);
  check('the savings rates are set against what loans earn', await seen(page, /Against what loans earn/));
  await shot(page, 'pricing-page');
}, problems);

// ------------------------------------------------------------------------------------------------ the guard refuses bad prices
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/pricing');
  await page.locator('tr', { hasText: PRIVATE }).getByRole('button', { name: 'Change' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Interest (% a month)').fill('12');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  check('a price over the Reserve Bank ceiling is refused, with the reason', await seen(page, /ceiling is 10\.00% a month/));
  await dialog.getByLabel('Interest (% a month)').fill('1');
  await dialog.getByLabel('Admin fee (% once)').fill('0');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  check('a price that would lose money is refused, with the reason', await seen(page, /after costs/));
  check('the price is unchanged after both refusals', (await review(page)).loans.find((p) => p.name.startsWith(PRIVATE)).monthlyRateBps === 750);
  await dialog.getByLabel('Interest (% a month)').fill('7.6');
  await dialog.getByLabel('Admin fee (% once)').fill('3');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  check('a lawful change is sent to a second person, not applied', await seen(page, 'Sent for approval'));
  check('and the price is still the old one until they decide', (await review(page)).loans.find((p) => p.name.startsWith(PRIVATE)).monthlyRateBps === 750);
}, problems);

await as('director@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/approvals');
  const card = page.locator('div.rounded-2xl', { has: page.getByText(/Change loan product PAYROLL-PRIVATE-USD: 7\.6% a month plus 3% admin fee/) });
  await card.getByRole('button', { name: 'Reject' }).waitFor();
  check('another Super Administrator sees the change with its new price', (await card.count()) === 1);
  await card.getByRole('button', { name: 'Reject' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Why are you rejecting it?').fill('Holding the price until the credit committee meets');
  await dialog.locator('input[type="password"]').fill(PIN);
  await dialog.getByRole('button', { name: 'Reject' }).click();
  check('and can reject it', await seen(page, 'Request rejected'));
  check('the price stays at 7.50% a month', (await review(page)).loans.find((p) => p.name.startsWith(PRIVATE)).monthlyRateBps === 750);
}, problems);

// ------------------------------------------------------------------------------------------------ the cost assumptions behind the review
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/pricing');
  const field = page.getByLabel('Least every loan must earn');
  const original = await field.inputValue();
  try {
    await field.fill('500.00');
    await page.getByRole('button', { name: 'Save assumptions' }).click();
    check('a cost assumption is saved', await seen(page, 'Cost assumptions saved'));
    check('the page recalculates: with that demand, today\'s prices are flagged', await seen(page, 'These prices need fixing'));
  } finally {
    await field.fill(original);
    await page.getByRole('button', { name: 'Save assumptions' }).click();
  }
  check('putting it back restores the all-clear', await seen(page, 'Every loan price is lawful and earns a profit', 15000));
  check('the figure is back as it was', (await page.getByLabel('Least every loan must earn').inputValue()) === original);
}, problems);

// ------------------------------------------------------------------------------------------------ charges, levies and tax on interest
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  await page.goto('/admin/charges');
  check('the rules built into the system are stated', await seen(page, /Withdrawals cost at most 2%/));
  await page.getByRole('button', { name: 'Government levies' }).click();
  check('the transfer tax is listed and is not charged until confirmed', (await page.locator('tr', { hasText: /transfer tax|IMTT/i }).getByText('Not charged').count()) > 0);
  check('the tax on savings interest is explained and is off', (await seen(page, 'Tax on savings interest')) && (await seen(page, 'Not held back')));
  await page.getByRole('button', { name: 'Change' }).last().click();
  check('switching it on says it is the government\'s money, not ours', await seen(page, /tax collected for the government, not our income/));
  await shot(page, 'pricing-interest-tax');
}, problems);

// ------------------------------------------------------------------------------------------------ contact details on the public pages
await as('admin@demo.tatmaq.test', undefined, async (page) => {
  const save = async (v) => {
    await page.goto('/admin/settings');
    await page.getByLabel('Email for customers').fill(v.email);
    await page.getByLabel('Phone', { exact: true }).fill(v.phone);
    await page.getByRole('button', { name: 'Save contact details' }).click();
    return seen(page, /Contact details saved/);
  };
  const publicText = async (url) => {
    await page.goto(url);
    await page.waitForLoadState('networkidle');
    return page.locator('body').innerText();
  };
  const email = 'complaints@demo.tatmaq.test';
  const phone = '0772 555 019';
  try {
    check('contact details are saved', await save({ email, phone }));
    const onComplaints = await publicText('/complaints');
    check('the complaints page now shows them', onComplaints.includes(email) && onComplaints.includes(phone));
    const onHome = await publicText('/');
    check('the home page shows them', onHome.includes(email) && onHome.includes(phone));
    check('the privacy notice shows them', (await publicText('/privacy')).includes(email));
  } finally {
    await save({ email: '', phone: '' });
  }
  const after = (await publicText('/complaints')) + (await publicText('/'));
  check('cleared details disappear from the public pages again', !after.includes(email) && !after.includes(phone));
}, problems);

// The refusals the guard is meant to give are expected; anything else is a real problem.
finish(problems.filter((p) => !/HTTP 422 POST \/api\/admin\/loans\/products\/propose|status of 422/.test(p)));
