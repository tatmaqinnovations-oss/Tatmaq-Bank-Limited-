// What a member of the public does without staff: register, see the restricted applicant experience, and reset a forgotten password.
// Registers a new applicant each run (unique ID, phone and email), so it can be repeated.
import { check, finish, launch, login, shot } from './lib.mjs';

const problems = [];
const stamp = String(Date.now());
const email = `applicant${stamp.slice(-5)}@example.com`;
const password = 'Quartz-River-2026!x'; // must not contain the applicant's name, phone or email

{
  const { browser, page, problems: p } = await launch({ width: 390, height: 844 });
  await page.goto('/register');
  await page.getByLabel('Full name (as on your ID)').fill('Rudo Applicant');
  await page.locator('input[type="date"]').fill('1990-05-05');
  await page.getByLabel('National ID or passport').fill(`${stamp.slice(-6)}-Q-${stamp.slice(-2)}`);
  await page.getByLabel('Mobile number').fill(`07755${stamp.slice(-5)}`);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Residential address').fill('5 Example Road, Harare');
  await page.getByLabel('Full name', { exact: true }).fill('Kin Applicant');
  await page.getByLabel('Phone', { exact: true }).fill('0772223334');
  await page.getByLabel('Relationship').fill('Sister');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Create a password').fill(password);
  await page.getByLabel('Repeat password').fill(password);
  await page.getByRole('checkbox', { name: /I confirm my details are true/ }).check();
  await page.getByRole('button', { name: 'Submit application' }).click();
  check('registration is accepted', await page.getByText('Application received').waitFor({ timeout: 10000 }).then(() => true).catch(() => false));

  await login(page, email, password);
  await page.waitForLoadState('networkidle');
  check('an unapproved applicant lands on their application page', new URL(page.url()).pathname === '/app/pending');
  await shot(page, 'self-service-applicant');
  await page.goto('/app/send');
  await page.waitForLoadState('networkidle');
  check('and cannot reach banking pages', new URL(page.url()).pathname === '/app/pending');
  problems.push(...p);
  await browser.close();
}

{
  const { browser, page, problems: p } = await launch();
  await page.goto('/forgot');
  await page.getByLabel('Email or mobile number').fill('blessing@demo.tatmaq.test');
  await page.getByRole('button', { name: 'Send me a code' }).click();
  const code = await page.waitForFunction(() => document.body.innerText.match(/\b(\d{6})\b/)?.[1] ?? null, null, { timeout: 10000 }).then((h) => h.jsonValue()).catch(() => null);
  check('the simulated SMS shows the reset code for a demo account', !!code);
  if (code) {
    await page.locator('input[autocomplete="one-time-code"]').fill(String(code));
    await page.getByLabel('New password').fill('Demo-Pass-2026!'); // same as before, so the demo account keeps working
    await page.getByRole('button', { name: 'Reset password' }).click();
    check('password reset returns to sign-in', await page.waitForURL(/\/login/, { timeout: 10000 }).then(() => true).catch(() => false));
  }
  problems.push(...p);
  await browser.close();
}

finish(problems);
