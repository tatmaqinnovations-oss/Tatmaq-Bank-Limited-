// Complaints through the real screens: the public page that explains them, a customer making one, an officer taking it, updating and answering it,
// the customer reading the answer, and staff writing down a complaint made in person. The Reserve Bank's rules shape what is checked: acknowledged
// at once, a named officer, an answer in 10 working days, and the way to take it further.
// Changes demo data: run against a freshly seeded database (npm run seed:demo -- --reset), as part of npm run e2e.
import { check, finish, launch, login, shot } from './lib.mjs';

const stamp = String(Date.now()).slice(-5);
const subject = `Payout never arrived ${stamp}`;
const seen = (page, text, timeout = 8000) => page.getByText(text).first().waitFor({ timeout }).then(() => true).catch(() => false);
const sessions = [];
async function open(who, viewport) {
  const s = await launch(viewport);
  sessions.push(s);
  if (who) await login(s.page, who);
  return s;
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

// ------------------------------------------------------------------------------------------------ the public page
const visitor = await open(null);
await visitor.page.goto('/complaints');
await visitor.page.waitForLoadState('networkidle');
const info = await visitor.page.locator('body').innerText();
check('anyone can read how complaints are handled', /How we handle complaints/.test(info));
check('it promises written acknowledgement within 48 hours, a named officer, an answer in 10 working days and an update every 7 days', /48 hours/.test(info) && /named officer/i.test(info) && /10 working days/.test(info) && /every 7 days/.test(info));
check('it says where to go if the customer is not satisfied: the Reserve Bank, with its address', /Director, Bank Supervision Division/.test(info) && /80 Samora Machel Avenue, Harare/.test(info));
check('it shows the contact details that have been filled in, and only those', /help@demo\.tatmaq\.test/.test(info) && /\+263 242 000 000/.test(info) && /Monday to Friday/.test(info) && !/WhatsApp/.test(info));
check('it asks no one to share a PIN', /Never write your PIN or password/.test(info));
await shot(visitor.page, 'complaints-public');
await visitor.page.setViewportSize({ width: 390, height: 844 });
await visitor.page.goto('/complaints');
check('and fits a phone screen', (await overflow(visitor.page)) <= 1);

// ------------------------------------------------------------------------------------------------ a customer complains
const tariro = await open('tariro@demo.tatmaq.test');
await tariro.page.goto('/app/complaints');
await tariro.page.getByRole('heading', { name: 'Help and complaints' }).waitFor();
check('the customer sees what to expect before making a complaint', await seen(tariro.page, /We acknowledge your complaint at once/));
await tariro.page.getByRole('button', { name: 'Make a complaint' }).first().click();
const dialog = tariro.page.getByRole('dialog');
check('the form will not send an empty complaint', await dialog.getByRole('button', { name: 'Send complaint' }).isDisabled());
await dialog.getByLabel('What is it about?').selectOption('WITHDRAWAL');
await dialog.getByLabel('A short title').fill(subject);
await dialog.getByLabel('What happened?').fill('I asked for US$80.00 to be sent to my EcoCash number on Monday and it has not arrived.');
await dialog.getByLabel(/A reference, if you have one/).fill('WDR-TEST-1');
await shot(tariro.page, 'complaints-customer-form');
await dialog.getByRole('button', { name: 'Send complaint' }).click();
const toast = await tariro.page.getByText(/Complaint CMP-\d{8}-\d{6} received/).first().innerText({ timeout: 10000 });
const reference = toast.match(/CMP-\d{8}-\d{6}/)[0];
check('the complaint is acknowledged at once, with a reference and the date the answer is due', /We will answer by/.test(toast), toast);
await tariro.page.getByText(subject).first().waitFor();
check('it appears in the list as received, with its due date', (await tariro.page.getByText(/Answer due by/).count()) > 0 && (await seen(tariro.page, 'Received')));
await tariro.page.getByText(subject).first().click();
const detail = tariro.page.getByRole('dialog');
await detail.getByText('What has happened so far').waitFor();
const written = await detail.innerText();
check('the written acknowledgement is on the record, with the reference and ten working days', written.includes(reference) && /ten working days/.test(written) && /written acknowledgement/.test(written));
await shot(tariro.page, 'complaints-customer-detail');
await detail.getByRole('button', { name: 'Close' }).last().click();

// ------------------------------------------------------------------------------------------------ an officer takes it, updates it and answers it
const desk = await open('officer@demo.tatmaq.test');
await desk.page.goto('/admin/complaints');
await desk.page.getByRole('heading', { name: 'Complaints' }).waitFor();
await desk.page.getByText(subject).first().waitFor();
check('staff see the new complaint, with nobody handling it yet', (await desk.page.locator('tr', { hasText: subject }).getByText('Nobody yet').count()) === 1);
await shot(desk.page, 'complaints-desk');
await desk.page.getByText(subject).first().click();
const work = desk.page.getByRole('dialog');
await work.getByRole('button', { name: 'I will handle this' }).click();
check('the officer takes it, and the customer is told who is handling it', await seen(desk.page, /Assigned\. The customer has been told who is handling it/));
await work.getByLabel('Add an update').fill('We have asked the mobile money operator for the payout trace and will tell you what they say.');
await work.getByRole('button', { name: 'Send update' }).click();
check('an update can be sent to the customer', await seen(desk.page, 'Update sent to the customer'));
await work.getByLabel('Add an update').fill('Internal: operator confirms the number was mistyped by the customer.');
await work.getByRole('checkbox', { name: /Send this to the customer/ }).uncheck();
await work.getByRole('button', { name: 'Save note' }).click();
check('and an internal note can be kept that the customer never sees', await seen(desk.page, 'Note saved'));
await work.getByRole('button', { name: 'Give the answer' }).click();
check('the answer warns that it cannot be changed afterwards', await seen(desk.page, /cannot be changed afterwards/));
await work.getByLabel('Outcome').selectOption('PARTLY_UPHELD');
await work.getByLabel('What we found and what we did').fill('The payout went to a number with a digit missing. We have recovered the money from the operator and sent it to the right number today.');
await work.getByRole('button', { name: 'Send the answer' }).click();
check('the answer is sent to the customer', await seen(desk.page, 'The answer has been sent to the customer'));
check('an answered complaint can no longer be answered again', await work.getByRole('button', { name: 'Give the answer' }).waitFor({ state: 'detached', timeout: 8000 }).then(() => true).catch(() => false));

// ------------------------------------------------------------------------------------------------ the customer reads the answer
await tariro.page.goto('/app/complaints');
await tariro.page.getByText(subject).first().waitFor();
check('the customer sees it answered, partly upheld, and who handled it', (await seen(tariro.page, 'Answered')) && (await seen(tariro.page, 'Partly upheld')) && (await seen(tariro.page, /Handled by Tendai Moyo/)));
await tariro.page.getByText(subject).first().click();
await tariro.page.getByRole('dialog').getByText('What has happened so far').waitFor();
const answer = await tariro.page.getByRole('dialog').innerText();
check('the answer is in writing with what was found, and the way to take it further', /recovered the money/.test(answer) && /Reserve Bank of Zimbabwe/.test(answer) && /Bank Supervision Division/.test(answer));
check('the update was sent, and the internal note stayed internal', /asked the mobile money operator/.test(answer) && !/Internal: operator confirms/.test(answer));
await shot(tariro.page, 'complaints-customer-answered');

// ------------------------------------------------------------------------------------------------ staff write down a complaint made in person
await desk.page.goto('/admin/complaints');
await desk.page.getByRole('button', { name: 'Record a complaint' }).click();
const rec = desk.page.getByRole('dialog');
await rec.getByLabel('Who is complaining?').fill('Tafara');
await rec.getByRole('button', { name: /Tafara Zulu/ }).first().click();
await rec.getByLabel('What is it about?').selectOption('CARD');
await rec.getByLabel('A short title').fill(`Card payment taken twice ${stamp}`);
await rec.getByLabel('What the customer said').fill('He says a card payment at his shop was taken from the customer twice on Friday afternoon.');
await rec.getByRole('button', { name: 'Record it' }).click();
check('a complaint made in person is recorded, acknowledged in writing to the customer, and assigned to whoever wrote it down', await seen(desk.page, /Recorded as CMP-\d{8}-\d{6}\. It is assigned to you/));
await desk.page.getByRole('tab', { name: /Mine/ }).click().catch(() => desk.page.getByText('Mine', { exact: true }).click());
check('it shows under Mine for that officer', await seen(desk.page, `Card payment taken twice ${stamp}`));
await desk.page.setViewportSize({ width: 390, height: 844 });
await desk.page.goto('/admin/complaints');
await desk.page.waitForLoadState('networkidle');
check('the desk fits a phone screen', (await overflow(desk.page)) <= 1);
await tariro.page.setViewportSize({ width: 390, height: 844 });
await tariro.page.goto('/app/complaints');
await tariro.page.waitForLoadState('networkidle');
check('the customer page fits a phone screen', (await overflow(tariro.page)) <= 1);

// ------------------------------------------------------------------------------------------------ the quarterly return and the dashboard
const boss = await open('admin@demo.tatmaq.test', { width: 1400, height: 900 });
await boss.page.goto('/admin');
check('the dashboard counts open complaints', await seen(boss.page, 'Open complaints'));
const ret = await boss.page.evaluate(async () => (await (await fetch('/api/admin/reports/complaints?from=2000-01-01&to=2100-01-01')).json()).report);
check('the complaints return counts what was received and answered, for the Reserve Bank', ret.rows.at(-1).received >= 4 && ret.rows.at(-1).resolved >= 2 && /Average days to answer/.test(ret.notes.join(' ')), JSON.stringify(ret.rows.at(-1)));

for (const s of sessions) await s.browser.close();
finish(sessions.flatMap((s) => s.problems));
