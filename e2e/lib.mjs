import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE = process.env.TATMAQ_URL ?? 'http://127.0.0.1:3000';
export const PASSWORD = 'Demo-Pass-2026!';
export const PIN = '2468';
const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const failures = [];

/** Prints PASS or FAIL and remembers failures so the run exits non-zero. */
export function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(label);
}

/** Call at the end of a script: reports anything the browser or network complained about, then sets the exit code. */
export function finish(problems = []) {
  const real = problems.filter((p) => !/HTTP 428 POST \/api\/me\/transfers|status of 428/.test(p)); // 428 is the expected one-time-code challenge
  check('no console errors or failed requests', real.length === 0, real.slice(0, 5).join(' | '));
  if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exitCode = 1; } else console.log('\nall checks passed');
}

/** `options.args` are extra browser flags and `options.permissions` are granted up front (the QR scanner test gives the page a fake camera). */
export async function launch(viewport = { width: 1280, height: 860 }, options = {}) {
  const browser = await chromium.launch({ args: options.args ?? [] });
  const context = await browser.newContext({ viewport, baseURL: BASE, permissions: options.permissions ?? [] });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`PAGEERROR ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`CONSOLE ${m.text().slice(0, 200)}`); });
  page.on('response', (r) => {
    const u = r.url();
    if (u.startsWith(BASE) && r.status() >= 400 && !(r.status() === 401 && u.endsWith('/auth/me'))) problems.push(`HTTP ${r.status()} ${r.request().method()} ${u.replace(BASE, '')}`);
  });
  return { browser, context, page, problems };
}

/** Signs in through the real form, using the simulated SMS code the page shows. Approved applicants-to-be sign in without a code. */
export async function login(page, email, password = PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email, phone or customer ID').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
  const next = await Promise.race([
    page.waitForSelector('input[autocomplete="one-time-code"]', { timeout: 15000 }).then(() => 'otp'),
    page.waitForURL(/\/(app|admin)/, { timeout: 15000 }).then(() => 'done'),
  ]);
  if (next === 'done') return;
  const code = await page.waitForFunction(() => document.body.innerText.match(/\b(\d{6})\b/)?.[1] ?? null, null, { timeout: 15000 }).then((h) => h.jsonValue());
  await page.locator('input[autocomplete="one-time-code"]').fill(String(code));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await page.waitForURL(/\/(app|admin)/, { timeout: 15000 });
}

export async function shot(page, name) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** Opens a page and reports its heading, whether the page showed a load error, and any new console or network problems. */
export async function visit(page, problems, url) {
  const before = problems.length;
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  const heading = (await page.locator('h1').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  const loadError = (await page.getByText('This page could not be loaded').count()) > 0;
  return { heading, loadError, problems: problems.slice(before) };
}

/** Runs the steps as a given user in a fresh browser, so sessions never leak between people. */
export async function as(email, viewport, fn, collect = []) {
  const s = await launch(viewport);
  try { await login(s.page, email); await fn(s.page); } finally { collect.push(...s.problems.map((p) => `[${email}] ${p}`)); await s.browser.close(); }
}
