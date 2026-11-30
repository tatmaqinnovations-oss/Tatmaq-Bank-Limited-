# Tatmaq Digital Banking System

A complete digital banking platform for **Tatmaq Bank Limited** (Zimbabwe): a customer web app (mobile-first), a staff admin portal, and a double-entry ledger underneath both. It covers onboarding with KYC, current/savings/fixed-term/business accounts, deposits, withdrawals, internal transfers, interest, lending, Tatmaq's own QR cards (printed by Tatmaq, accepted by approved merchants with the customer's PIN), charges, a complaints desk that follows the Reserve Bank's rules, a pricing review that shows what every loan and every charge earns, reconciliation, compliance monitoring, financial reports and a tamper-evident audit trail.

It deploys to **Vercel** (website and API) with **Supabase** (PostgreSQL), straight from GitHub. **Start with [DEPLOY.md](DEPLOY.md).**

## The three modes

Every installation is in exactly one mode, stored in its database. The database itself enforces how the mode may change.

| Mode | What it is | Customer money |
|---|---|---|
| **SIMULATION** | A demo with generated data, demo logins and a simulated SMS inbox. For your own computer and sandboxes only. A deployed instance refuses to serve it. | Simulated |
| **SETUP** | A real, online installation with no demo data. People can register and be verified; staff configure products, charges, limits and the evidence for going live. This is where every new installation starts. | **Locked.** Services refuse any deposit, withdrawal, transfer or loan, and a database trigger refuses the ledger posting even if a service forgot to. |
| **PRODUCTION** | Live. Reached only from SETUP, through a go-live request that one Super Administrator signs and a *different* Super Administrator approves (each with a PIN and an authenticator code), once every required item on the checklist is done. The database refuses the switch without that approval and refuses to ever switch back. | Real |

The go-live checklist (**Go live** in the admin portal, `server/src/services/gate.ts`) separates what people attest (licence or licensed-partner agreement, legal advice, the safeguarding account and the bank's letter, approved customer terms, AML officer and policy, reviewed tariff, a proven backup restore) from what the platform checks itself (two Super Administrators and every staff member on an authenticator app, email delivery configured, the nightly job running, a verified backup in the last 48 hours, the database closed to the public Data API, an encrypted database connection).

**No partner is required to launch.** Without a payment partner, deposits arrive by bank transfer to the safeguarding account or in cash, staff verify each one, staff make bank and mobile payouts by hand and record the bank's reference, and finance imports the bank's CSV statement to reconcile. A card issuer, a payment partner or SMS can be added later behind the interfaces in `server/src/adapters/` without touching the banking logic; until a card issuer exists, cards are off.

> The platform records what you attest. It cannot check a licence number or a lawyer's opinion and it is not a substitute for either. Taking deposits without the authorisation Zimbabwe requires is unlawful and puts customers' money at risk. See `docs/go-live-checklist.md`.

The rates, limits and thresholds loaded into a new installation are the policy numbers from the planning discussion. **They are starting points, not approved policy**: your lawyers, compliance officer and credit committee must confirm them.

## Run the demo on your computer

Requirements: Node 22+, PostgreSQL 15.

```bash
npm install
cp .env.example .env            # set DATABASE_URL and TEST_DATABASE_URL
npm run build                   # builds the web app into client/dist
npm run seed:demo -- --reset    # a demo database: realistic data produced by the real workflows
npm start                       # http://localhost:3000  (API and web app on one origin)
```

The demo seeder refuses to run on a deployed instance, and refuses to erase a database that is in SETUP or PRODUCTION mode or holds anything not marked simulated.

### A real, empty installation on your computer

Point `DATABASE_URL` at an empty database and start the server: it applies the schema and shows the first-run setup page. Set `SETUP_TOKEN` (24+ random characters) in `.env` to use it, or create the first administrator from the shell:

```bash
npm run create-admin -- --name "Your Name" --email you@company.example --phone 0771234567
```

A new database is put in SETUP mode. Secrets for local use are generated into `data/` (git-ignored). **A deployed instance never generates secrets**: it takes them from the environment and refuses to run without them (`npm run keys` prints fresh ones).

For development run `npm run dev:server` and `npm run dev:client` (Vite on :5173 proxies `/api` to :3000).

## Commands

| Command | What it does |
|---|---|
| `npm start` | The long-running server: applies pending database updates, serves the API and the web app, runs the nightly job and backups on a timer |
| `npm run build` | Builds the web app into `client/dist` |
| `npm run build:api` | Bundles the whole server and the SQL migrations into one file, `api/index.mjs`, which Vercel runs as a function (`vercel.json` sends every `/api/...` request to it) |
| `npm run build:vercel` | What Vercel runs: web app, server bundle, then `prepare:database` (production builds only) |
| `npm run preview:vercel` | Serves the production build locally, the way Vercel serves it |
| `npm run keys` | Prints fresh random values for every secret |
| `npm run dev:mailbox` | A development inbox that shows the emails (sign-in codes) an installation sends, so you can try the online flows without an email service |
| `npm run migrate` / `prepare:database` | Applies database updates / updates plus reference data |
| `npm run create-admin` / `reset-mfa` | Creates the first administrator / removes a locked-out person's authenticator |
| `npm run backup`, `backup:verify`, `backup:restore` | Encrypted backups (see below) |
| `npm run seed:demo` | Demo data (local only) |
| `npm test`, `typecheck`, `e2e` | Checks |

## Demo accounts

Available only in a demo installation (SIMULATION mode, local or sandbox use), and shown on the sign-in page. An online installation has none of this.

| Who | Sign in | Notes |
|---|---|---|
| Customer: Tariro Mutasa | `tariro@demo.tatmaq.test` | USD and ZiG accounts, savings, a loan, cards |
| Customer: Blessing Ncube | `blessing@demo.tatmaq.test` | Savings and a loan |
| Customer: Kudzai Mapfumo | `kudzai@demo.tatmaq.test` | A loan 60 days in arrears |
| Applicant: Tapiwa Marufu | `tapiwa@demo.tatmaq.test` | Application waiting for approval |
| Super Administrator | `admin@demo.tatmaq.test` | Everything |
| Banking Administrator | `officer@demo.tatmaq.test` | Onboarding, deposits, withdrawals, cards |
| Finance Officer | `finance@demo.tatmaq.test` | Credit review, interest, reconciliation, reports |
| Accountant (second finance officer) | `accountant@demo.tatmaq.test` | For two-person approvals |

Password `Demo-Pass-2026!`, transaction PIN `2468`. Staff always get a one-time code. In the demo the "SMS" appears on the sign-in page and in the phone button at the bottom right, because nothing is sent to a real phone. (A real installation uses an authenticator app for staff and email or SMS for customers.)

## What is in it

**Customer app** (`/app`): a home screen with the balance, total savings, money in and out, QR cards and eight one-tap actions; accounts with a period summary (opening balance, deposits, withdrawals, interest, charges, closing balance) and statements (PDF/CSV); send money (recipient name check, PIN, one-time code above a threshold); deposit; withdraw; savings and fixed deposits (accrued, approved and paid interest shown separately, with an "Interest details" view of how each figure was worked out); loans (apply with a live quote, the all-in monthly cost and eligibility checks, e-sign the agreement, repay, settle early, loan statements); cards (request, activate, show the QR to pay, freeze, limits, replace, report lost) and, for approved merchants, **Accept payments** (scan or type a card's code; the customer sees what the merchant will receive, then enters their own PIN); **complaints** (make one, follow it, read the written answer); documents (account opening form, terms, receipts, agreements); profile and limits; security and devices.

**Admin portal** (`/admin`): dashboard with every KPI and charts (including revenue and expenses), approvals queue, customers and KYC, account views with statements, deposits, withdrawals (cash handed over against the customer's acknowledgement), the general journal with customer transfers and manual adjustments, loans (review, decision, agreement, payout, arrears), savings products (including how interest is calculated) and interest runs, common fund, charges and limits, cards (approve, **print**, and the switch for QR payments), approving merchants, overdraft facilities, **Pricing and profit** (what every loan and every charge earns against what it costs, with the Reserve Bank's ceiling enforced), **Complaints** (a desk with due dates and the Reserve Bank's quarterly return), 15 financial reports, reconciliation and **settlement monitoring**, compliance alerts, audit trail with integrity check, staff and **role permissions**, go-live checklist and two-person go-live, settings and **encrypted backups**, system health, bank statement import, and (demo only) simulation tools.

**Tatmaq QR cards**: Tatmaq's own cards, not a Visa or Mastercard. A card has no card number, chip or magnetic stripe: it has a public code, printed on it and held in a QR, and the customer's own PIN authorises every payment. Staff print the card from **Admin > Cards**; a customer a Super Administrator has approved as a merchant scans it (or types its code) on **Accept payments**, and the customer enters their PIN on that phone. A payment is an ordinary transfer into the merchant's account, with the usual limits, a smaller cap per payment and a daily cap per card. Cards can be issued from the first day, but **paying with them is off until a Super Administrator switches it on**. See `docs/architecture.md`.

**How Tatmaq earns, within the law.** Every price is held under a Reserve Bank rule, and the **Pricing and profit** page shows what each one earns after what it costs us. The cost figures (a payout, a text message, setting up and collecting a loan, the cost of the money lent, loans never repaid) are estimates you replace with your own.

| | Price | Notes |
|---|---|---|
| Salary loans | **7.50% a month** (private sector) and **7.75%** (civil service) on the reducing balance, plus a **3%** admin fee; smallest loan US$100, shortest term three months | 9.20% and 9.45% a month all-in at the shortest term. The Reserve Bank's ceiling is **10% a month, interest and every fee together**: the system refuses a price over it at any term, and any price under which a loan would lose money. Changing a price needs a second Super Administrator |
| Withdrawals | **2%** (the Reserve Bank's ceiling), nothing on US$5 or less, **smallest withdrawal US$35** | A payout costs about US$0.65, which 2% covers from US$32.50. A customer can always take out everything in an account, whatever it holds |
| Transfers to another customer | **1%**, never more than US$10 | Nothing up to US$5, nothing between your own accounts |
| Card payments | the **merchant** pays **1.5%**, never more than US$20 | Nothing up to US$5. The customer sees what the merchant receives before entering their PIN |
| Deposits, balance enquiries | free by law | Shown on the pricing page as a cost the earning prices carry |
| Transfer tax (IMTT), tax on savings interest | built, **switched off** | Collected for the Zimbabwe Revenue Authority, never income. They stay off until your accountant confirms how they apply |

Every figure is a starting point for your credit committee and accountant to confirm, and each is changed in the app with a second person's approval.

**Two displays**: the whole interface comes in a **Classic** look (warm paper, Oxford navy and brass) and an **Executive** look (deep navy and gold), switched by a small control in every layout and remembered per device. See `docs/architecture.md`.

**Public**: a landing page whose every figure is read from the live tariff and whose layout is checked by measurement (`e2e/landing.mjs`), registration (opened by an administrator once counsel has approved the terms), password reset, a rates-and-charges page generated from the live tariff, how to complain, and the customer terms and privacy notice (written as plain-language drafts for your lawyer: nothing can be accepted until counsel's approval of a published version is recorded).

Roles: Super Administrator, Banking Administrator, Finance Officer / Accountant, Customer. Nobody approves their own work: reviewers cannot approve, approvers cannot pay out, requesters cannot decide their own requests.

## Layout

```
api/index.mjs       the generated single-file server that Vercel runs (committed on purpose; rebuild with npm run build:api)
server/src/
  db/               connection and TLS, migrations (embedded in the bundle), row level security hardening
  services/         banking logic: ledger, deposits, withdrawals, transfers, interest, loans, fund, reports, gate, go-live, TOTP, statement import...
  adapters/         messaging (SMTP, Twilio), payment settlement (manual), cards (Tatmaq's own QR cards need no outside issuer), plus the simulated versions for the demo
  http/             Express routes, auth/CSRF/idempotency/rate-limit middleware
  ops/              backups, the nightly job, database preparation
  runtime.ts        what stops a deployment from serving (missing settings, unreachable or unmigrated database, demo data online)
  seed/             demo data, first administrator, authenticator reset
server/tests/       tests against a real PostgreSQL database
client/src/         the web app: public, customer, admin, shared
e2e/                browser checks (Playwright), see e2e/README.md
scripts/            bundler, key generator, local Vercel preview
.github/workflows/  CI and nightly encrypted backups
docs/               architecture, blueprint compliance, go-live checklist, the pack for your lawyer and accountant
```

## Checks

```bash
npm test            # server tests against a separate test database
npm run typecheck   # server and client
npm run e2e         # browser checks of the demo (needs the server running on a fresh demo seed, see e2e/README.md)
node e2e/online.mjs # the online installation from first run to live money, including QR cards (see the header of that file)
```

## Backups

A backup is one file holding the whole database (documents included, encrypted), sealed with AES-256-GCM under its own key and opened and checked straight after it is made.

* On Vercel, a GitHub Actions workflow (`.github/workflows/backup.yml`) takes one every night; see DEPLOY.md.
* On a long-running server, the server takes one every 24 hours (`BACKUP_EVERY_HOURS`, `BACKUP_KEEP`, `BACKUP_DIR`) and staff can take one from **Settings**.

```bash
npm run backup                                                   # take, verify and record a backup now
npm run backup:verify -- --file backups/<file>.tar.enc           # prove a backup file can be opened and restored
npm run backup:restore -- --file <f> --target-url <postgres url> [--uploads-dir <folder>]   # replaces the target; needs --force if it holds data
```

The keys and peppers are **not** inside the backups. Keep them in a password manager or secret manager, apart from the backups, and rehearse a restore.

See `docs/architecture.md` for the design, `docs/blueprint-compliance.md` for how each blueprint requirement is met and verified, `docs/go-live-checklist.md` for what stands between this and real money, and `docs/counsel-and-accountant-pack.md` for every point that only a lawyer or an accountant can settle (the name, the terms, tax, data protection, complaints, the QR card).
