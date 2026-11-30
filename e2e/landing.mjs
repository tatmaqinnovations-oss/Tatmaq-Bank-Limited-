// The first page, judged by measurement: accurate, and perfectly aligned and centred.
//
// At six screen widths, in both displays, it measures the page in the browser and checks that
//   - every block that should sit on the centre line does (its centre is within one pixel of the page's centre),
//   - the left and right margins of every section are equal, and the header and the card grids share the same edges,
//   - the cards in every grid are the same width, and the cards in each row are the same height,
//   - nothing runs off the side of the screen, and no heading is left with a single word on its last line,
// and it reads what the page says: no claim of being a bank, a licence only if recorded, rates that match the Rates and charges page.
//
// It needs no sign-in and changes nothing, so it can run against any installation. Run it with: node e2e/landing.mjs
import { chromium } from 'playwright';
import { BASE, check, finish, shot } from './lib.mjs';

const WIDTHS = [[1440, 900], [1280, 800], [1024, 768], [768, 1024], [390, 844], [360, 740]];
const browser = await chromium.launch();
const problems = [];

/** Runs in the browser: returns every measurement the checks need, in plain numbers. */
const measure = () => {
  const cw = document.documentElement.clientWidth;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, height: r.height, top: r.top, centre: (r.left + r.right) / 2 }; };
  const one = (sel) => { const el = document.querySelector(sel); return el ? rect(el) : null; };
  const all = (sel) => [...document.querySelectorAll(sel)];
  const lastLineWords = (el) => {
    // How many words sit on the last line of a heading: a single word alone is an orphan.
    const range = document.createRange();
    const text = [...el.childNodes].flatMap((n) => (n.nodeType === 3 ? [n] : [...n.childNodes].filter((c) => c.nodeType === 3)));
    const words = [];
    for (const node of text) {
      const re = /\S+/g;
      let m;
      while ((m = re.exec(node.textContent))) { range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length); const r = range.getBoundingClientRect(); words.push({ top: Math.round(r.top), w: m[0] }); }
    }
    if (!words.length) return null;
    const lastTop = Math.max(...words.map((w) => w.top));
    return { lines: new Set(words.map((w) => w.top)).size, last: words.filter((w) => w.top === lastTop).length };
  };
  const grids = all('[data-testid="grid"]').map((g) => {
    const kids = [...g.children].map(rect);
    const rows = new Map();
    for (const k of kids) { const key = Math.round(k.top); rows.set(key, [...(rows.get(key) ?? []), k]); }
    return { box: rect(g), kids, rows: [...rows.values()] };
  });
  return {
    cw,
    overflow: document.documentElement.scrollWidth - cw,
    header: one('[data-testid="landing-header"]'),
    headerChildren: [...document.querySelector('[data-testid="landing-header"]').children].map(rect),
    h1: one('h1'), h1Words: lastLineWords(document.querySelector('h1')),
    lede: one('[data-testid="hero-lede"]'), actions: one('[data-testid="hero-actions"]'), stats: one('dl[aria-label="Headline figures"]'), preview: one('[data-testid="hero-preview"]'),
    heads: all('[data-testid="section-head"]').map(rect), headWords: all('[data-testid="section-head"] h2').map(lastLineWords),
    grids, status: one('[data-testid="status-box"]'),
    footer: one('[data-testid="public-footer"] > div'), footerKids: [...document.querySelector('[data-testid="public-footer"] > div').children].map(rect),
    text: document.body.innerText,
  };
};

const close = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const fmt = (n) => Math.round(n * 10) / 10;

for (const display of ['executive', 'classic']) {
  for (const [width, height] of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width, height }, baseURL: BASE });
    await ctx.addInitScript((d) => localStorage.setItem('tatmaq.display', d), display);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => problems.push(`PAGEERROR ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`CONSOLE ${m.text().slice(0, 160)}`); });
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    const m = await page.evaluate(measure);
    const where = `${display} ${width}px`;
    const centre = m.cw / 2;

    check(`${where}: nothing runs off the side of the screen`, m.overflow <= 0, `${m.overflow}px too wide`);
    const centred = { 'headline': m.h1, 'introduction': m.lede, 'buttons': m.actions, 'headline figures': m.stats, 'savings preview': m.preview, 'status box': m.status, 'footer': m.footer };
    for (const [name, box] of Object.entries(centred)) check(`${where}: the ${name} sit${name.endsWith('s') ? '' : 's'} on the centre line`, !!box && close(box.centre, centre), `${name} centre ${fmt(box?.centre ?? NaN)} against ${fmt(centre)}`);
    m.heads.forEach((h, i) => check(`${where}: section heading ${i + 1} is on the centre line`, close(h.centre, centre), `centre ${fmt(h.centre)} against ${fmt(centre)}`));
    m.footerKids.forEach((k, i) => check(`${where}: footer row ${i + 1} is on the centre line`, close(k.centre, centre), `centre ${fmt(k.centre)} against ${fmt(centre)}`));

    // The same left and right edge for the header and every grid, and equal margins either side.
    const edges = [m.header, ...m.grids.map((g) => g.box)];
    edges.forEach((e, i) => check(`${where}: ${i === 0 ? 'the header' : `grid ${i}`} has equal margins on both sides`, close(e.left, m.cw - e.right), `left ${fmt(e.left)}, right ${fmt(m.cw - e.right)}`));
    const gridEdges = m.grids.map((g) => g.box);
    check(`${where}: every grid shares one left and right edge`, gridEdges.every((e) => close(e.left, gridEdges[0].left) && close(e.right, gridEdges[0].right)), gridEdges.map((e) => `${fmt(e.left)}-${fmt(e.right)}`).join(' '));
    const [logo, nav] = [m.headerChildren[0], m.headerChildren[m.headerChildren.length - 1]];
    check(`${where}: the logo and the navigation sit on the grid's own edges`, close(logo.left, m.grids[0].box.left) && close(nav.right, m.grids[0].box.right), `logo ${fmt(logo.left)} nav ${fmt(nav.right)} grid ${fmt(m.grids[0].box.left)}-${fmt(m.grids[0].box.right)}`);

    // Cards: every card in a grid the same width, and every row the same height.
    m.grids.forEach((g, i) => {
      const widths = g.kids.map((k) => k.width);
      check(`${where}: the cards in grid ${i + 1} are all the same width`, widths.every((w) => close(w, widths[0])), widths.map(fmt).join(', '));
      check(`${where}: the cards in each row of grid ${i + 1} are the same height`, g.rows.every((row) => row.every((k) => close(k.height, row[0].height))), g.rows.map((row) => row.map((k) => fmt(k.height)).join('/')).join(' | '));
      const full = g.rows.filter((r) => r.length === g.rows[0].length);
      const left = Math.min(...g.kids.map((k) => k.left));
      const right = Math.max(...g.kids.map((k) => k.right));
      check(`${where}: grid ${i + 1} fills its width from edge to edge`, close(left, g.box.left) && close(right, g.box.right) && full.length > 0, `${fmt(left)}-${fmt(right)} in ${fmt(g.box.left)}-${fmt(g.box.right)}`);
    });

    // Typography: no heading ends with a single word on its own line, and the headline never needs more than three lines.
    check(`${where}: the headline has no orphan word and fits in three lines`, !!m.h1Words && m.h1Words.lines <= 3 && (m.h1Words.lines === 1 || m.h1Words.last >= 2), JSON.stringify(m.h1Words));
    m.headWords.forEach((w, i) => check(`${where}: section heading ${i + 1} has no orphan word`, !w || w.lines === 1 || w.last >= 2, JSON.stringify(w)));

    if (width === 1440 || width === 390) await shot(page, `landing-${display}-${width}`);
    await ctx.close();
  }
}

// What the page says.
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: BASE });
const page = await ctx.newPage();
await page.goto('/', { waitUntil: 'networkidle' });
const text = await page.locator('body').innerText();
const tariff = await (await page.request.get(`${BASE}/api/public/tariff`)).json();
const config = await (await page.request.get(`${BASE}/api/public/config`)).json();
check('it never calls Tatmaq "the bank" or a licensed bank, and says it is not a commercial bank', !/the bank that|Tatmaq is a (licensed )?bank|our bank\b/i.test(text) && /not a commercial bank/.test(text));
check('it calls Tatmaq a microfinance institution only once a licence is recorded, and until then says it is not one', config.institution.licence ? /deposit-taking microfinance institution/.test(text) : /plans to apply to operate as a deposit-taking microfinance institution/.test(text) && /Tatmaq is not a microfinance institution/.test(text) && !/It is a microfinance institution/.test(text));
check('it claims no licence that is not recorded', config.institution.licence ? /registration [A-Za-z0-9/.-]+/.test(text) : !/registration (reference|number)? ?[A-Z]{2,}\//.test(text) && /has not yet been registered or licensed by the Reserve Bank/.test(text));
const best = Math.max(...tariff.savings.filter((p) => p.currency === 'USD').map((p) => p.annualRateBps));
const loan = Math.min(...tariff.loans.filter((p) => p.currency === 'USD').map((p) => p.monthlyRateBps));
check('the savings rate shown is the best rate on the Rates and charges page', text.includes(`${(best / 100).toFixed(2)}%`), `expected ${(best / 100).toFixed(2)}%`);
// Where lending is switched off (no licence recorded yet) the page must not advertise a loan rate at all; where it is on, it shows the lowest one and the ceiling.
const offersLoans = config.features.loans !== false;
check(offersLoans ? 'the loan rate shown is the lowest salary loan rate, and the ceiling is stated' : 'no loan rate is advertised while lending is switched off', offersLoans ? text.includes(`${(loan / 100).toFixed(2)}%`) && /never exceed 10% a month/.test(text) : !text.includes(`${(loan / 100).toFixed(2)}%`) && !/Salary loans from/i.test(text), `loans ${offersLoans ? 'on' : 'off'}, lowest rate ${(loan / 100).toFixed(2)}%`);
check('it does not promise free transfers, because transfers above US$5 carry a charge', !/Instant, and free/.test(text) && /Free up to US\$5\.00/.test(text));
const smallest = Math.min(...tariff.limits.filter((l) => l.currency === 'USD' && l.min_withdrawal > 0).map((l) => l.min_withdrawal));
check('it states the smallest withdrawal the Rates and charges page states, and that everything in an account can always be taken', Number.isFinite(smallest) ? text.includes(`The smallest withdrawal is US$${(smallest / 100).toFixed(2)}`) && /you can always take out everything in an account/.test(text) : true, `expected US$${(smallest / 100).toFixed(2)}`);
check('it links to the complaints page, terms and privacy', (await page.locator('a[href="/complaints"]').count()) >= 2 && (await page.locator('a[href="/terms"]').count()) >= 1 && (await page.locator('a[href="/privacy"]').count()) >= 1);
await ctx.close();

await browser.close();
finish(problems);
