// Tatmaq QR cards through the real screens: a customer shows a card, a merchant takes a payment by scanning it or typing its code, the
// customer's own PIN approves it, staff print the card and decide who may take payments, and strangers learn nothing from a scanned card.
// The QR itself is proved, not assumed: it is decoded from the screen and from the printed PDF, and a fake camera feeds the scanner a video of
// it. Changes demo data: run against a freshly seeded database (npm run seed:demo -- --reset), as part of npm run e2e.
//
// Needs poppler (pdftoppm, pdftotext) to read the printed card; without it those checks are skipped and say so.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import QRCode from 'qrcode';
import { BASE, PIN, check, finish, launch, login, shot } from './lib.mjs';

const require = createRequire(import.meta.url);
const JSQR = require.resolve('jsqr');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tatmaq-qr-'));
const sessions = [];

async function open(who, viewport, options) {
  const s = await launch(viewport, options);
  sessions.push(s);
  if (who) await login(s.page, who);
  return s;
}
/** The browser reports every 4xx as a console error. Where this script asks for one on purpose, forget it; anything else still counts. */
const expected = (s, from) => { for (let i = s.problems.length - 1; i >= from; i--) if (/^HTTP 4\d\d |status of 4\d\d/.test(s.problems[i])) s.problems.splice(i, 1); };
const json = (page, url) => page.evaluate(async (u) => (await fetch(u)).json(), url);
const spaced = (code) => code.replace(/(.{4})(?=.)/g, '$1 ');
const dashed = (code) => code.replace(/(.{4})(?=.)/g, '$1-');

/** Reads a QR out of a picture, the way a phone would: jsQR running in a blank page. */
async function decodeQr(context, png) {
  const page = await context.newPage();
  try {
    await page.addScriptTag({ path: JSQR });
    return await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, canvas.width, canvas.height);
      const hit = window.jsQR(data.data, canvas.width, canvas.height);
      return hit ? hit.data : null;
    }, png.toString('base64'));
  } finally { await page.close(); }
}

/** A short "video" of a QR, in the format Chromium's fake camera plays on a loop. The scanner reads it as it would a card held up to a phone. */
function cameraFile(text) {
  const W = 640, H = 480;
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  const quiet = 4;
  const cells = qr.size + quiet * 2;
  const scale = Math.floor(400 / cells);
  const x0 = Math.floor((W - cells * scale) / 2);
  const y0 = Math.floor((H - cells * scale) / 2);
  const luma = Buffer.alloc(W * H, 235);
  for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) {
    if (!qr.get(r, c)) continue;
    for (let dy = 0; dy < scale; dy++) {
      const start = (y0 + (r + quiet) * scale + dy) * W + x0 + (c + quiet) * scale;
      luma.fill(16, start, start + scale);
    }
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, Buffer.alloc((W / 2) * (H / 2) * 2, 128)]);
  const file = path.join(work, 'card.y4m');
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...Array(10).fill(frame)]));
  return file;
}

/** True once the text appears on the page, false if it has not within a few seconds. Unlike isVisible, it waits for the answer to arrive. */
const seen = (page, text, timeout = 8000) => page.getByText(text).first().waitFor({ timeout }).then(() => true).catch(() => false);
const haveTool = (name) => spawnSync('which', [name]).status === 0;
const minor = (n) => (n / 100).toFixed(2);
/** The merchant's charge on a card payment: 1.5% of it, rounded to the cent, and nothing on US$5 or less. */
const charge = (n) => (n <= 500 ? 0 : Math.round(n * 0.015));

// ------------------------------------------------------------------------------------------------ 1. the cardholder
const tariro = await open('tariro@demo.tatmaq.test');
const cards = (await json(tariro.page, '/api/me/cards')).cards;
// Other scripts may have replaced one of her cards, so take the card the page offers first, and the physical card for the printing.
const card = cards.find((c) => c.status === 'ACTIVE' && c.publicCode);
const physical = cards.find((c) => c.status === 'ACTIVE' && c.cardType === 'PHYSICAL' && c.publicCode);
check('Tariro has an active Tatmaq card with a public code', !!card && /^[0-9A-HJKMNP-TV-Z]{12}$/.test(card.publicCode), JSON.stringify(cards[0] ?? null).slice(0, 160));
check('and an active physical card, ready to print', !!physical, cards.map((c) => `${c.cardType}/${c.status}`).join(' '));
check('the API never carries a card number, CVV or card PIN', !/"(pan|cardNumber|cvv|cvc|cardPin)"/i.test(JSON.stringify(cards)));
const address = `${BASE}/c/${card.publicCode}`;

await tariro.page.goto('/app/cards');
await tariro.page.waitForLoadState('networkidle');
check('the card shows its code instead of a card number', await tariro.page.getByText(spaced(card.publicCode)).first().isVisible());
check('the page says these are Tatmaq\'s own cards', await tariro.page.getByText(/not Visa or Mastercard/).first().isVisible());
check('the card says what it can do: payment size and daily total', (await tariro.page.getByText(/QR payments: up to/).count()) > 0);
await shot(tariro.page, 'qr-01-customer-cards');

await tariro.page.getByRole('button', { name: 'Show to pay' }).first().click();
const dialog = tariro.page.getByRole('dialog');
await dialog.getByText(spaced(card.publicCode)).waitFor();
const onScreen = await dialog.locator('svg[role="img"]').screenshot();
check('the QR on screen decodes to this card\'s address', (await decodeQr(tariro.context, onScreen)) === address, `expected ${address}`);
await shot(tariro.page, 'qr-02-show-to-pay');
await dialog.getByRole('button', { name: 'Close' }).last().click();

const accountsOf = async (page) => (await json(page, '/api/me/accounts')).accounts;
const ledgerOf = async (page, number) => (await accountsOf(page)).find((a) => a.accountNumber === number).ledger;
const payerAccount = card.accountNumber;
const perPayment = card.qrLimits.perPayment;
check('the card reports a limit for a QR payment', perPayment > 0, `limit ${perPayment}`);

// ------------------------------------------------------------------------------------------------ 2. the merchant, typing the code
const shop = await open('tafara@demo.tatmaq.test');
const overview = await json(shop.page, '/api/me/merchant');
check('Tafara is an approved merchant and card payments are open in the demo', overview.merchant === true && overview.open === true);
const shopAccount = overview.accounts.find((a) => a.currency === card.currency).accountNumber;

async function startPayment(s, amount) {
  await s.page.goto('/app/accept');
  await s.page.getByText('Amount to charge').waitFor();
  await s.page.locator('input[inputmode="decimal"]').first().fill(amount);
  await s.page.getByRole('button', { name: /Next: the customer's card/ }).click();
}
async function typeCode(s, code) {
  await s.page.getByRole('button', { name: 'Type the code instead' }).click();
  await s.page.getByLabel('Card code').fill(code);
  await s.page.getByRole('button', { name: 'Check this card' }).click();
}
async function pay(s, pin) {
  await s.page.locator('input[type="password"]').fill(pin);
  await s.page.getByRole('button', { name: 'Take payment' }).click();
}

const payerBefore = await ledgerOf(tariro.page, payerAccount);
const shopBefore = await ledgerOf(shop.page, shopAccount);

await startPayment(shop, '6.40');
await typeCode(shop, dashed(card.publicCode).toLowerCase());
await shop.page.getByText('Card holder').waitFor();
check('the merchant sees the holder as a first name and an initial only', await shop.page.getByText('Tariro M.', { exact: true }).first().isVisible() && (await shop.page.getByText('Mutasa').count()) === 0);
const quoted = await shop.page.locator('body').innerText();
check('before the PIN the merchant sees what the customer pays and what they will receive after the charge', /Customer pays\s*US\$6\.40/.test(quoted) && /You receive\s*US\$6\.30/.test(quoted) && /merchant charge\s*US\$0\.10/.test(quoted), quoted.slice(0, 400));
await shot(shop.page, 'qr-03-merchant-pin');
await pay(shop, PIN);
await shop.page.getByText('Paid by').waitFor({ timeout: 15000 });
const receipt = (await shop.page.locator('body').innerText()).match(/Reference\s+(TRF-[\w-]+)/)?.[1];
check('the payment is approved and the merchant gets a reference', /^TRF-/.test(receipt ?? ''), receipt);
await shot(shop.page, 'qr-04-merchant-paid');
check('the cardholder is charged exactly 6.40 and the merchant receives 6.40 less the 0.10 charge', (await ledgerOf(tariro.page, payerAccount)) === payerBefore - 640 && (await ledgerOf(shop.page, shopAccount)) === shopBefore + 640 - charge(640));
check('the receipt says what the merchant keeps, after the charge', /You receive\s*US\$6\.30\s*after the US\$0\.10 merchant charge/.test(await shop.page.locator('body').innerText()));
const afterOne = { payer: payerBefore - 640, shop: shopBefore + 640 - charge(640) };

const history = (await json(tariro.page, `/api/me/cards/${card.id}/transactions`)).transactions;
check('the cardholder\'s card history lists the payment to Tafara Zulu', history.some((t) => t.status === 'APPROVED' && t.amount === 640 && /Tafara/.test(t.merchant ?? '')), JSON.stringify(history[0]).slice(0, 200));
const notes = (await json(tariro.page, '/api/me/notifications')).notifications ?? [];
check('and the cardholder is told, with the merchant\'s name', notes.some((n) => /Card payment/.test(n.title) && /Tafara Zulu/.test(n.body)), JSON.stringify(notes[0] ?? null).slice(0, 200));

// a wrong PIN, an unknown card and an over-limit payment: none of them moves money
let from = shop.problems.length;
await startPayment(shop, '2.00');
await typeCode(shop, '0000-0000-0000');
check('an unknown code gets the same plain answer as any unusable card', await seen(shop.page, 'That card was not recognised or cannot be used.'));
await shop.page.getByLabel('Card code').fill(dashed(card.publicCode));
await shop.page.getByRole('button', { name: 'Check this card' }).click();
await shop.page.getByText('Card holder').waitFor();
await pay(shop, '0000');
check('a wrong PIN is refused, and says how many tries are left', await seen(shop.page, /Incorrect PIN\. \d attempts? left/));
check('nothing was taken after the wrong PIN', (await ledgerOf(tariro.page, payerAccount)) === afterOne.payer);
await shot(shop.page, 'qr-05-wrong-pin');
expected(shop, from);

from = shop.problems.length;
await startPayment(shop, minor(perPayment + 100));
await typeCode(shop, card.publicCode);
await shop.page.getByText('Card holder').waitFor();
await pay(shop, PIN);
await shop.page.getByText('Declined', { exact: true }).first().waitFor({ timeout: 15000 });
check('a payment over the QR limit is declined with the reason, and the screen says nothing was taken', (await seen(shop.page, /limit for a QR payment/)) && (await seen(shop.page, 'Nothing was taken from the customer.')));
check('no money moved on the declined payment', (await ledgerOf(tariro.page, payerAccount)) === afterOne.payer && (await ledgerOf(shop.page, shopAccount)) === afterOne.shop);
await shot(shop.page, 'qr-06-declined');
expected(shop, from);
const recent = (await json(shop.page, '/api/me/merchant')).recent;
check('the merchant\'s list shows the approved payment and the declined one', recent.some((r) => r.status === 'DECLINED') && recent.some((r) => r.status === 'APPROVED' && r.amount === 640));

// ------------------------------------------------------------------------------------------------ 3. the merchant, scanning with the camera
const y4m = cameraFile(address);
const phone = await open('tafara@demo.tatmaq.test', { width: 390, height: 844 }, {
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`],
  permissions: ['camera'],
});
await startPayment(phone, '3.10');
await phone.page.getByText('Card holder').waitFor({ timeout: 20000 });
check('pointing the camera at the card finds it by itself and moves on to the PIN', await phone.page.getByText('Tariro M.', { exact: true }).first().isVisible());
await phone.page.evaluate(() => window.scrollTo(0, 0));
await shot(phone.page, 'qr-07-camera-found-card');
await pay(phone, PIN);
await phone.page.getByText('Paid by').waitFor({ timeout: 15000 });
check('the scanned payment is taken: exactly 3.10 from the cardholder, 3.10 less the 0.05 charge to the merchant', (await ledgerOf(tariro.page, payerAccount)) === afterOne.payer - 310 && (await ledgerOf(shop.page, shopAccount)) === afterOne.shop + 310 - charge(310));
for (const url of ['/app/accept', '/app/cards']) {
  await phone.page.goto(url);
  await phone.page.waitForLoadState('networkidle');
  const over = await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${url} fits a phone screen`, over <= 1, `${over}px too wide`);
}
await shot(phone.page, 'qr-08-phone-cards');

// ------------------------------------------------------------------------------------------------ 4. staff
const admin = await open('admin@demo.tatmaq.test');
const staffCards = (await json(admin.page, '/api/admin/cards?status=ACTIVE')).cards;
check('staff can list cards but never receive a whole card code', staffCards.length > 0 && staffCards.every((c) => !('publicCode' in c)) && staffCards.some((c) => c.id === physical.id && c.last4 === physical.last4));
await admin.page.goto('/admin/cards');
await admin.page.waitForLoadState('networkidle');
check('the cards page says QR payments are on in the demo', await admin.page.getByText('QR card payments are on in this demo').isVisible());
await admin.page.locator('select').first().selectOption('ACTIVE');
await admin.page.getByText('Tariro Mutasa').first().waitFor();
const printLink = admin.page.locator(`a[href="/api/admin/cards/${physical.id}/print"]`);
check('a physical card has a Print link', (await printLink.count()) === 1);
await shot(admin.page, 'qr-09-staff-cards');

const res = await admin.page.request.get(`${BASE}/api/admin/cards/${physical.id}/print`);
const pdf = Buffer.from(await res.body());
check('printing gives a real PDF', res.status() === 200 && pdf.subarray(0, 5).toString() === '%PDF-' && pdf.length > 5000, `${res.status()} ${pdf.length} bytes`);
fs.writeFileSync(path.join(work, 'card.pdf'), pdf);
fs.copyFileSync(path.join(work, 'card.pdf'), path.join(path.dirname(new URL(import.meta.url).pathname), 'shots', 'qr-printed-card.pdf'));
const after = (await json(admin.page, '/api/admin/cards?status=ACTIVE')).cards.find((c) => c.id === physical.id);
check('the print is recorded against the card', after.printCount >= 1 && !!after.printedAt);
if (haveTool('pdftoppm') && haveTool('pdftotext')) {
  const text = spawnSync('pdftotext', [path.join(work, 'card.pdf'), '-'], { encoding: 'utf8' }).stdout;
  const flat = text.replace(/\s+/g, '').toUpperCase(); // the code is printed in groups, the card's title is letter-spaced, and lines wrap
  check('the printed card carries the code and is plain that it is not a Visa or Mastercard', flat.includes(physical.publicCode) && flat.includes('NOTAVISAORMASTERCARD') && flat.includes('TATMAQ'), text.slice(0, 400).replace(/\s+/g, ' '));
  check('and carries no card number layout of 16 digits', !/\b\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}\b/.test(text));
  spawnSync('pdftoppm', ['-r', '300', '-png', path.join(work, 'card.pdf'), path.join(work, 'page')]);
  const pages = fs.readdirSync(work).filter((f) => /^page-\d+\.png$/.test(f)).sort();
  const decoded = [];
  for (const f of pages) decoded.push(await decodeQr(admin.context, fs.readFileSync(path.join(work, f))));
  check('the QR printed on the card decodes to the card\'s own address', decoded.includes(`${BASE}/c/${physical.publicCode}`), `pages ${pages.length}, read ${JSON.stringify(decoded)}`);
  if (pages[0]) fs.copyFileSync(path.join(work, pages[0]), path.join(path.dirname(new URL(import.meta.url).pathname), 'shots', 'qr-10-printed-card-page1.png'));
  if (pages[1]) fs.copyFileSync(path.join(work, pages[1]), path.join(path.dirname(new URL(import.meta.url).pathname), 'shots', 'qr-11-printed-card-page2.png'));
} else console.log('SKIP  reading the printed card needs poppler (pdftoppm and pdftotext) on the path');

// who may take payments is a Super Administrator's decision, one customer at a time
const found = (await json(admin.page, '/api/admin/customers?q=tafara')).customers[0];
await admin.page.goto(`/admin/customers/${found.id}`);
await admin.page.getByText(/can accept/).first().waitFor();
await admin.page.getByRole('button', { name: 'Stop accepting payments' }).click();
await admin.page.getByRole('dialog').locator('textarea, input').first().fill('Shop closed for stocktake');
await admin.page.getByRole('dialog').getByRole('button', { name: 'Stop' }).click();
await admin.page.getByText('Card payments switched off for this customer').waitFor();
from = shop.problems.length;
const blocked = await shop.page.evaluate(async () => (await fetch('/api/me/merchant')).json());
check('stopping a merchant takes effect at once', blocked.merchant === false);
await shop.page.goto('/app/accept');
check('and their Accept page explains it', await seen(shop.page, 'Your account is not set up to accept card payments'));
await admin.page.getByRole('button', { name: 'Allow to accept payments' }).click();
await admin.page.getByRole('dialog').locator('textarea, input').first().fill('Stocktake finished, shop open again');
await admin.page.getByRole('dialog').getByRole('button', { name: 'Allow' }).click();
await admin.page.getByText('This customer can now accept').waitFor();
check('allowing them again restores it', (await shop.page.evaluate(async () => (await fetch('/api/me/merchant')).json())).merchant === true);
expected(shop, from);

// ------------------------------------------------------------------------------------------------ 4b. the acknowledgements the Reserve Bank's guidelines ask for
// Nobody is enrolled in a card scheme automatically: a customer who asks for a card confirms they have read the card terms, and a merchant
// who has just been (re)approved confirms the merchant terms before the first payment.
{
  const chipo = await open('chipo@demo.tatmaq.test', { width: 390, height: 844 });
  await chipo.page.goto('/app/cards');
  await chipo.page.getByRole('button', { name: 'Get a card' }).first().click();
  const ask = chipo.page.getByRole('dialog');
  const requestBtn = ask.getByRole('button', { name: 'Request card' });
  check('a card is not given automatically: the request waits until the customer says they have read the card terms', await requestBtn.isDisabled());
  check('the request states the main points, including that it is not a Visa or Mastercard', (await ask.getByText(/not a Visa or Mastercard/).count()) > 0);
  await shot(chipo.page, 'qr-11a-card-terms');
  await ask.getByRole('checkbox', { name: /I have read the card section/ }).check();
  check('ticking the box allows the request', await requestBtn.isEnabled());
  await requestBtn.click();
  check('and a virtual card is issued', await seen(chipo.page, 'Your virtual card is ready'));

  await shop.page.goto('/app/accept');
  check('a merchant who was just allowed again must read and confirm the merchant terms before taking a payment', await seen(shop.page, 'Before you take card payments'));
  const confirmTerms = shop.page.getByRole('button', { name: 'Confirm and start taking payments' });
  check('the confirm button waits for the tick and their PIN', await confirmTerms.isDisabled());
  check('the terms state the merchant charge the tariff sets', await seen(shop.page, /at most 1\.50% of the payment, never more than US\$20\.00, with no minimum/));
  await shot(shop.page, 'qr-11b-merchant-terms');
  await shop.page.getByRole('checkbox', { name: /I have read the merchant terms/ }).check();
  await shop.page.locator('input[type="password"]').fill(PIN);
  await confirmTerms.click();
  check('with the tick and their PIN they can take payments again', await seen(shop.page, 'Thank you. You can now take card payments'));
  const overview = await json(shop.page, '/api/me/merchant');
  check('and the server records that they confirmed', overview.merchant === true && overview.termsAccepted === true);
}

// ------------------------------------------------------------------------------------------------ 5. a stranger who scans the card
const stranger = await open(null, { width: 390, height: 844 });
for (const [label, url] of [['a real card', `/c/${card.publicCode}`], ['a made-up code', '/c/ZZZZZZZZZZZZ']]) {
  await stranger.page.goto(url);
  await stranger.page.waitForLoadState('networkidle');
  const text = await stranger.page.locator('body').innerText();
  check(`scanning ${label} shows only that it is a Tatmaq Bank card`, /This is a Tatmaq Bank card/.test(text) && !/Tariro|Mutasa|3010000|\bUS\$/.test(text));
}
const over = await stranger.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
check('the page fits a phone screen', over <= 1, `${over}px too wide`);
await shot(stranger.page, 'qr-12-stranger-scan');
from = stranger.problems.length;
const anon = await stranger.page.evaluate(async (code) => (await fetch('/api/me/qr/lookup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).status, card.publicCode);
check('the lookup is closed to anyone who is not signed in', anon === 401 || anon === 403, String(anon));
expected(stranger, from);

for (const s of sessions) await s.browser.close();
fs.rmSync(work, { recursive: true, force: true });
finish(sessions.flatMap((s) => s.problems));
