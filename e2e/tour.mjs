// Opens every page as a customer and as staff and checks nothing errors; runs every report; checks phone-sized layouts do not scroll sideways.
import { check, finish, launch, login, shot, visit } from './lib.mjs';

const CUSTOMER_PAGES = ['/app', '/app/accounts', '/app/accounts/1', '/app/send', '/app/deposit', '/app/withdraw', '/app/transactions', '/app/statements', '/app/savings', '/app/loans', '/app/loans/1', '/app/loans/apply', '/app/cards', '/app/documents', '/app/complaints', '/app/profile', '/app/security', '/app/notifications', '/app/more'];
const ADMIN_PAGES = ['/admin', '/admin/approvals', '/admin/customers', '/admin/customers/1', '/admin/cards', '/admin/complaints', '/admin/pricing', '/admin/deposits', '/admin/withdrawals', '/admin/transactions', '/admin/loans', '/admin/loans/1', '/admin/savings', '/admin/fund', '/admin/charges', '/admin/reports', '/admin/reconciliation', '/admin/compliance', '/admin/audit', '/admin/staff', '/admin/settings', '/admin/simulation', '/admin/notifications', '/admin/security'];
const all = [];
const overflows = (page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

// public pages
{
  const { browser, page, problems } = await launch();
  for (const p of ['/', '/tariff', '/terms', '/privacy', '/complaints', '/register', '/login', '/forgot']) {
    const r = await visit(page, problems, p);
    check(`public ${p}`, !r.loadError && r.problems.length === 0 && r.heading.length > 0, r.problems.join(' | '));
  }
  await shot(page, 'landing');
  all.push(...problems);
  await browser.close();
}

// customer, desktop then phone
for (const [label, viewport] of [['desktop', { width: 1280, height: 860 }], ['phone', { width: 390, height: 844 }]]) {
  const { browser, page, problems } = await launch(viewport);
  await login(page, 'tariro@demo.tatmaq.test');
  for (const p of CUSTOMER_PAGES) {
    const r = await visit(page, problems, p);
    check(`customer ${label} ${p}`, !r.loadError && r.problems.length === 0 && !(label === 'phone' && (await overflows(page))), r.problems.join(' | ') || (label === 'phone' ? 'sideways scroll?' : ''));
    if (p === '/app') await shot(page, `customer-${label}-home`);
  }
  all.push(...problems);
  await browser.close();
}

// staff, desktop then phone, plus every report
for (const [label, viewport] of [['desktop', { width: 1400, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
  const { browser, page, problems } = await launch(viewport);
  await login(page, 'admin@demo.tatmaq.test');
  for (const p of ADMIN_PAGES) {
    const r = await visit(page, problems, p);
    check(`admin ${label} ${p}`, !r.loadError && r.problems.length === 0 && !(label === 'phone' && (await overflows(page))), r.problems.join(' | ') || (label === 'phone' ? 'sideways scroll?' : ''));
    if (p === '/admin') await shot(page, `admin-${label}-dashboard`);
  }
  if (label === 'desktop') {
    await page.goto('/admin/reports');
    await page.waitForLoadState('networkidle');
    const names = await page.locator('ul li button p.text-sm.font-bold').allInnerTexts();
    check('15 reports are listed', names.length === 15, `found ${names.length}`);
    for (const n of names) {
      await page.locator('ul li button', { hasText: n }).first().click();
      await page.getByRole('button', { name: 'Run report' }).click();
      await page.waitForTimeout(600);
      const rows = await page.locator('table tbody tr').count();
      check(`report: ${n}`, rows > 0 && (await page.locator('[role=alert]').count()) === 0);
    }
  }
  all.push(...problems);
  await browser.close();
}

finish(all);
