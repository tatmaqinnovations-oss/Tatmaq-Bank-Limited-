// A customer moves money through the real screens. Balances are read back from the API and must match to the cent.
// Changes demo data: run against a freshly seeded database (npm run seed:demo -- --reset).
import { PIN, check, finish, launch, login, shot } from './lib.mjs';

const { browser, page, problems } = await launch();
const MAIN = '3010000010'; // Tariro's USD account

const balance = () => page.evaluate(async (n) => (await (await fetch('/api/me/accounts')).json()).accounts.find((a) => a.accountNumber === n).ledger, MAIN);
/** Money can land a moment after the screen says done, so poll briefly instead of sleeping. */
async function balanceBecomes(expected) {
  for (let i = 0; i < 25; i++) { if ((await balance()) === expected) return true; await page.waitForTimeout(200); }
  return false;
}

await login(page, 'tariro@demo.tatmaq.test');
await page.waitForLoadState('networkidle');
let expected = await balance();

async function send(amount, narrative) {
  await page.goto('/app/send');
  await page.getByPlaceholder('3010000036').fill('3010000036');
  await page.getByRole('button', { name: 'Find' }).click();
  await page.locator('input[inputmode="decimal"]').first().fill(amount);
  await page.getByPlaceholder(/School fees/).fill(narrative);
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Confirm with PIN' }).click();
  await page.locator('input[type="password"]').fill(PIN);
  await page.getByRole('button', { name: 'Send money' }).click();
  // a larger payment asks for a one-time code bound to this payment
  const otp = await page.getByText('Simulation: your "SMS"').waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
  if (otp) {
    await page.getByRole('button', { name: 'Use this code' }).click({ timeout: 8000 });
    await shot(page, 'flow-one-time-code');
    await page.getByRole('button', { name: 'Send money' }).click();
  }
  await page.getByText('Money sent').waitFor({ timeout: 10000 });
  return otp;
}

check('small transfer needs only the PIN', (await send('5.00', 'Small test')) === false);
expected -= 500;
check('small transfer moved exactly US$5.00', await balanceBecomes(expected));

check('large transfer also needs a one-time code', (await send('120.00', 'Large test')) === true);
expected -= 12000;
check('large transfer moved exactly US$120.00', await balanceBecomes(expected));
await shot(page, 'flow-transfer-done');

// deposit by mobile money, then the simulated channel confirms it
await page.goto('/app/deposit');
await page.locator('input[inputmode="decimal"]').first().fill('50.00');
await page.getByPlaceholder(/MP260115/).fill('EC999111');
await page.getByRole('button', { name: 'Submit deposit' }).click();
await page.getByText(/submitted/).first().waitFor({ timeout: 8000 });
check('deposit is not credited before it is verified', (await balance()) === expected);
await page.getByRole('button', { name: 'Confirm payment' }).first().click();
expected += 5000;
check('deposit is credited once the channel confirms', await balanceBecomes(expected));

// withdrawal to mobile money
await page.goto('/app/withdraw');
await page.locator('input[inputmode="decimal"]').first().fill('20.00');
await page.getByPlaceholder('0771234567').fill('0771100001');
await page.getByRole('button', { name: 'Review withdrawal' }).click();
await page.getByText('Total taken from account').waitFor({ timeout: 8000 });
await shot(page, 'flow-withdrawal-review');
await page.getByRole('button', { name: 'Confirm with PIN' }).click();
await page.locator('input[type="password"]').fill(PIN);
await page.getByRole('button', { name: 'Withdraw', exact: true }).click();
expected -= 2000;
check('withdrawal of US$20.00 is paid out and debited', await balanceBecomes(expected));

finish(problems);
await browser.close();
