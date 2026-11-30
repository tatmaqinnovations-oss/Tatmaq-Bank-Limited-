# Architecture

## Shape of the system

```
Browser (React single-page app, mobile-first)
   |  HTTPS, cookies + CSRF token, Idempotency-Key on every money request
   v
Express API ── http/ (readiness guard, auth, CSRF, shared rate limits, idempotency, validation with Zod)
   |
   v
services/  ── ledger, deposits, withdrawals, transfers, savings, interest, loans, fund,
   |          approvals, compliance, reports, reconciliation, documents, cards, eod,
   |          pricing, fees and tax, complaints, legal documents, gate and go-live,
   |          authenticator (TOTP), statement import ...
   |            |
   |            +── adapters/  messaging (SMTP, Twilio), payment settlement (manual), cards (Tatmaq QR cards)
   |                           (simulated versions only in a demo)
   v
PostgreSQL ── the ledger, the mode, its triggers and constraints are the last line of defence
```

The browser only ever talks to one origin, so cookies stay `SameSite=Lax`, `HttpOnly` (and `Secure` over HTTPS). Two ways to run the same code:

* **Vercel + Supabase**: the CDN serves `client/dist`; every `/api/...` request is rewritten (see `vercel.json`) to one serverless function, `api/index.mjs`, which is the whole server bundled into a single file (esbuild: dependencies, the SQL migrations and the PDF fonts included, so a cold start reads one file and nothing can be missing at run time). The database is Supabase Postgres reached through its pooler. Nothing runs in the background: the nightly job is a Vercel cron call, backups run in GitHub Actions.
* **A long-running server** (a VM, a container, the sandbox): `npm start` serves both, applies database updates at start, and runs the nightly job and backups on a timer.

## Modes, and how they are enforced

`system.mode` is `SIMULATION`, `SETUP` or `PRODUCTION`, and it is set once, when the installation is initialised.

* A trigger on `system_settings` (`protect_system_mode`) refuses to delete or truncate the mode, refuses any change except SETUP to PRODUCTION, and accepts that only while an **approved** `GO_LIVE` approval request exists whose decider is not its requester. The application cannot flip it by itself, and nothing can flip it back.
* In SETUP, customer money is locked in three places: services check first and say why (`assertMoneyOpen`, HTTP 423 `MONEY_LOCKED`); `postEntry` maps the failure; and a `BEFORE INSERT` trigger on `ledger_lines` refuses any line on a customer account or on `1010` (the safeguarded customer funds), so a missed service check cannot move money. The institution's own accounts (capital, expenses) stay usable.
* `runtime.ts` decides whether a deployment may serve at all (missing settings, unreachable or unmigrated database, a SIMULATION database where simulation is not allowed) and answers 503 with the reason, which the web app turns into its setup and status page. A deployed instance (`NODE_ENV=production` or Vercel) never serves SIMULATION and never invents secrets.
* The go-live checklist (`services/gate.ts`) mixes attested evidence with checks the platform makes itself; `services/goLive.ts` holds the signed request and the approval executor, which re-checks everything at the moment of approval.
* The recorded licence type feeds `canLend` and `canOfferDepositInterest`: under a licence that does not allow them, loan applications and overdrafts are refused, interest does not accrue and interest-bearing products cannot be active.

## Database connection and exposure

`db/connection.ts` turns the URL into node-postgres options and decides TLS in one place (`DATABASE_SSL`, `DATABASE_CA_CERT`); `sslmode` in the URL is ignored on purpose. Supabase's pooler runs in transaction mode, so the application uses only transaction-scoped features (`pg_advisory_xact_lock`, no session state, no named prepared statements). Migrations and backups, which need a session, use `DATABASE_SESSION_URL`.

Supabase exposes the `public` schema through its Data API. After every migration `hardenSchema` enables row level security on every table (no policies, so only the owner reads), revokes the Data API roles' privileges and execute rights, and the health page and the go-live gate re-audit it.

## Serverless specifics

* **Documents** are encrypted (AES-256-GCM) and stored as `bytea` in `document_blobs` (a disk driver remains for earlier installations), so a database backup contains them. Uploads are limited to 4 MB, below the platform's request limit.
* **Rate limits** are counted in Postgres so they hold across instances; sign-in and PIN lockouts were already in the database. The sign-in and one-time-code limits count only the attempts that fail (30 per 15 minutes from one address), so a branch full of staff behind one address is never locked out by successful sign-ins, while guessing is still stopped.
* **Messages** are inserted `QUEUED` inside the business transaction and sent after it commits (`afterCommit`), so a rolled-back payment never announces itself; failures are retried by the nightly job. One-time codes are sent inline, reported to the person if delivery fails, and stored masked.
* **Scheduled work**: `GET /api/cron/daily` (bearer `CRON_SECRET`, which Vercel sends itself) runs `runDailyJobs`: close business days, retry messages, tidy expired sessions and codes; every run is logged in `job_runs`. The same function is behind **Run end of day now**.
* **Bundling pitfalls handled in `scripts/build-api.mjs`**: the SQL migrations are embedded, `unicode-properties` is pointed at its inline-data variant, and `lib/pdfFonts.ts` registers the PDF fonts explicitly. The script `npm run preview:vercel` and `e2e/online.mjs` run the bundle from a directory with no `node_modules`, which is how those were found.

## Money

* All amounts are **integer minor units** (cents) in `BIGINT` columns and JavaScript safe integers. There are no floating point amounts anywhere in the ledger path. The client parses what people type with `toMinor()`, which accepts at most two decimals.
* Interest is accrued in **micro-cents** (1e-6 of a cent) using `BigInt` arithmetic. The fraction that does not make a whole cent is carried forward per account (`interest_carry`), so nobody loses interest to rounding and the books still balance to the cent.
* Dates that matter for banking are **business dates** in `Africa/Harare`. `DATE` columns come back to the application as plain `YYYY-MM-DD` strings, never as `Date` objects, so there is no timezone drift.
* Currencies are `USD` and `ZWG`. Every journal entry has exactly one currency and each ledger line is tied to a ledger account of that currency by a composite foreign key.

## The ledger

A strict double-entry ledger (`journal_entries`, `ledger_lines`) with these guarantees enforced **by PostgreSQL**, not by application code:

| Guarantee | Mechanism |
|---|---|
| Entries and lines can never be updated, deleted or truncated | `BEFORE UPDATE/DELETE` and `TRUNCATE` triggers raise an error (`*_append_only`, `*_no_truncate`) |
| Every entry balances (debits = credits) per currency | Deferred constraint trigger `ledger_lines_balanced`, checked at commit |
| A line's currency matches its account's currency | Composite foreign key |
| Balances are always current and cannot breach floors | Trigger `ledger_lines_apply` maintains `ledger_balances`; `CHECK` constraints stop customer accounts going negative (no overdraft) and stop system cash going below zero |
| A correction is visible | The only way to fix an entry is a **reversal** entry that references it (`reverses_entry_id`); the original remains |
| A retry cannot post twice | Journal-level idempotency keys, plus an `Idempotency-Key` header on every money-moving HTTP endpoint |

Deadlocks are avoided by a fixed lock order: customer accounts first (sorted by id), then system rows. `withTx` retries on serialization failures and deadlocks.

### Chart of accounts (one set per currency)

| Code | Class | Name |
|---|---|---|
| 1010 | Asset | Customer funds held with partner bank (safeguarded) |
| 1020 | Asset | Institutional operating cash |
| 1100 | Asset | Loans receivable, principal |
| 1110 | Asset | Interest receivable, loans |
| 1190 | Asset (contra) | Allowance for loan losses |
| 2200 | Liability | Interest payable, customer deposits |
| 2300 | Liability | Levies and taxes payable |
| 2400 | Liability | Unallocated receipts (suspense) |
| 2500 | Liability | Borrowings and other authorised funding |
| 3000 / 3100 / 3900 | Equity | Institutional capital / member contributions / retained earnings |
| 4100-4900 | Income | Loan interest, account fees, transaction fees, card fees, loan processing and late fees, other |
| 5100-5390 | Expense | Interest on deposits, loan loss provision, salaries, premises, technology, compliance and legal, marketing, bank charges, other |

Each customer account is a **liability ledger account** `CA-<accountNumber>`. A customer's balance is therefore not a column that can be edited: it is the sum of ledger lines, kept in `ledger_balances` by the trigger. There is no endpoint, and no SQL path for the application role, that sets a balance directly.

## Customer money versus the company's money

* Customer deposits are backed by account **1010** (the safeguarded account at the partner bank). The company's own cash is **1020**. They are never merged.
* An end-of-day **sweep** tops 1010 up from 1020 when customer liabilities exceed it, and releases any surplus back. A shortfall that cannot be covered raises a notification to staff.
* Before any payout the system calls `ensureSettlementFunds`, so money is actually there to settle with.
* **Loans are funded only from the company's own money.** The lending ceiling is own equity times a configurable ratio (default 1.00x), a liquidity stop level blocks new loans if liquid assets fall too low, and `fund.allow_deposit_funded_lending` is `false` and stays that way unless licence and policy allow it.

## Security model

* **Passwords** hashed with scrypt. The transaction **PIN** is hashed with scrypt plus an HMAC pepper. Policies reject weak secrets: common passwords, passwords containing the person's name, phone or email, long repeats, and PINs that are common, repeated or a run of consecutive digits.
* **Lockouts**: 5 wrong passwords lock sign-in for 15 minutes; 3 wrong PINs lock transactions for 30 minutes. PIN checks run in their own committed statement, so a failed attempt is counted even if the surrounding transaction rolls back.
* **Sessions**: opaque random tokens stored only as HMAC hashes, idle timeout, per-session CSRF token (`x-csrf-token`), a device cookie to recognise known devices, and a list of devices the user can sign out remotely. A password change signs out every other session.
* **Second factor**: staff of a real installation use an **authenticator app** (RFC 6238 TOTP; secrets encrypted at rest; each time step usable once; ten single-use recovery codes; enrolment at first sign-in; replacing a phone needs the password and a current code; a Super Administrator can reset a colleague, and `npm run reset-mfa` is the last resort). The demo keeps texted codes. Customers get a **one-time code** by email or SMS on a new device: 6 digits, stored hashed, 5-minute life, single use. For payments the code is **bound to the exact transaction** (a context hash of type, accounts, amount, destination), so a code issued for one payment is useless for another. The API signals this with `428 OTP_REQUIRED`, and the client repeats the identical request with the code and the same idempotency key.
* **Role-based access**: 47 permission codes grouped into three staff roles (Super Administrator holds all of them). Routes check permissions server-side; the UI hides what a role cannot use but never relies on that.
* **Maker-checker** (`approval_requests`): fees, levies, limits, products, fund contributions and expenses, manual adjustments, journal reversals, customer reinstatement or closure, and loan write-offs are *requests* that a **different** person approves, with their own PIN. A database `CHECK` (`decided_by <> requested_by`) backs this up. Further separation: a loan's reviewer cannot approve it, its approver cannot pay it out, a verifier cannot be the second approver of the same deposit, nobody can approve their own customer record.
* **Audit trail** (`audit_logs`): append-only by trigger, and **hash-chained**: each row's hash covers the previous row's hash, so editing or removing history breaks the chain. `GET /admin/audit/verify` (and the *Verify integrity* button) recomputes it.
* **Documents** are encrypted with AES-256-GCM at rest (in the database), content-sniffed by magic bytes (type claims are not trusted), size-limited, given a retention date, and every access is logged.
* **Cards**: a Tatmaq QR card has a public code instead of a card number. The code identifies the card and is useless without the customer's own PIN; staff see only its last four characters. No card number, CVV or card PIN exists or is stored, and no payment-network branding is shown.
* **HTTP hardening**: Helmet with a strict Content-Security-Policy, rate limits on sign-in, registration, reset and recipient look-up, request validation with Zod on every route, no stack traces to clients, request ids in error responses.

## Interest calculation methods

A savings product chooses how its interest is worked out. **Daily closing balance** accrues one row per account per day (balance times rate over 360 or 365, in micro-cents). **Lowest balance in the month** records each day's closing balance in `interest_balance_snapshots` and, on the last day of the month, accrues once on the lowest of them for every day the account was open, so a mid-month withdrawal costs interest exactly as the product says. Both feed the same accrued, approved and paid sub-ledger and the same month-end runs. `interestDetail` returns what a customer needs to check any figure: the explanation in words, each accrual with the balance it used, payments, and (lowest-balance method) the month so far. Products and the explanation text are validated and generated server-side (`products.ts`), so a screen, a PDF and the public tariff always describe interest the same way.

## Overdraft facilities

Without a facility no account can go below zero: the database refuses it (`ledger_balances.max_net_debit = 0`). A facility is a small loan from own funds. It is proposed by a Finance Officer, approved by a Super Administrator (maker-checker), and allowed only for a verified, active customer rated below high risk with no loan in arrears, on a current or business account, up to a cap, and only while own-funds lending capacity (which counts every authorised limit, used or not) can cover it. On approval the limit and the database ceiling change together. The safeguarding sweep counts only positive balances, so what an overdraft draws out of the safeguarded account is topped up from own cash, never from other customers' money. Reports show overdrawn accounts gross: customer deposits as a liability, overdrawn accounts as an asset (1200). Customers are reminded weekly. No price is configured.

## Documents and acceptance

The terms and privacy notice live in `content/legal.ts` and feed the public pages, the PDFs and the acceptance record, which stores the version and a hash of the exact text next to the customer's typed name and network address. They are written as plain-language drafts for counsel (the Consumer Protection Act and the Microfinance Code of Conduct require plain language) and are built from the facts the installation holds (`services/institution.ts`: licence route, whether deposits are kept apart, which contact details are filled in), so they never state a licence, address or figure that has not been recorded. A draft can never be approved: counsel's wording is published as a named version in **Go live**, its approval is recorded against that exact version, and only then can registration open. Cards and merchant accounts carry their own acknowledgement (`scheme_acknowledgements`, migration 013): a customer accepts the card terms when asking for a card, and a merchant accepts the merchant terms before taking a first payment, as the Reserve Bank's retail payment guidelines expect of both users and merchants. Approval files an account opening form and the terms in the customer's encrypted document store; every card request files an application form; loans have statements; cash receipts carry both handover acknowledgements. Receipt issuance is audited.

## Backups

`ops/backup.ts` builds one archive of a `pg_dump` (documents included, because they live in the database; the uploads folder too where the disk driver was used) and seals it with AES-256-GCM (own key; the authentication tag catches a single changed bit). Each backup is opened and its `pg_restore` catalogue read straight away, recorded in `backup_runs` only once the file exists (so a dump never holds a record of itself), and older files are pruned by retention. An advisory lock prevents overlap; the server's existing 15-minute timer starts one when none is due-and-done, retrying a failure after an hour and alerting staff. Restore refuses a target that already holds data unless forced. Secrets are deliberately outside the archive.

## Roles and permissions

Roles are defined in code and stored in `role_permissions`. A Super Administrator can propose a role's permission set; a different Super Administrator approves it; the audit trail records exactly what was added and removed and holders of the role are told. Authorities that only the Super Administrator holds by default are reserved and cannot be granted elsewhere, the Super Administrator role is locked to everything, and the seeder grants a default only the first time it sees it (`rbac.granted_defaults`), so a deliberate removal survives restarts while a permission introduced by a later release is still granted as designed.

## Pricing, fees and tax

**Loans.** A loan is priced as a monthly interest rate on the reducing balance plus an admin fee taken from the amount lent, so what the Reserve Bank's ceiling bounds is the **all-in monthly cost**: the rate at which the instalments repay the money the customer actually received (`effectiveMonthlyRateOf` in `lib/loanMath.ts`, the one function behind the figure on the quote, the agreement and the tariff). `services/pricing.ts` refuses a loan product whose all-in cost passes `lending.max_effective_monthly_bps` (10%) at any term it offers, and one under which a loan the product allows would earn less than the least profit configured, after the cost of the money lent, loans never repaid and the work of making and collecting each loan (`pricing.costs`: estimates you replace with your own). The same guard runs three times: when a change is proposed (HTTP 422 `PRICING_GUARD`), again when the second person approves it (`LOAN_PRODUCT_CHANGE`), and when a customer applies (a `PRICE_CEILING` check blocks a product that has somehow drifted over the ceiling). A customer who is refused is never told a price the law does not allow.

**Charges.** `services/fees.ts` holds the Reserve Bank's rules (`RBZ_RULES`: deposits and balance enquiries free, withdrawals at most 2%, card payments at most 1.5% and US$20 with no minimum, nothing on US$5 or less, no monthly fee up to US$100, card issue at cost) and `validateFeeConfig` refuses any schedule that breaks them, when it is proposed and when it is approved. `computeCharges` returns the fee lines (income, ledger 4210) and the levy lines (held in 2300, not income). Moving money between a customer's own accounts has no charge and no levy. A card payment's charge is paid by the **merchant**, out of the payment: the customer is debited exactly what the merchant asked for, and the merchant sees what they will receive before the PIN. The **smallest withdrawal** (`limit_policies.min_withdrawal`, US$35 as seeded, migration 014) exists because 2% of a smaller withdrawal cannot cover the cost of paying it out; a customer can always take out everything in an account (`largestWithdrawal` finds the amount that, with its charge, uses the whole balance, and the refusal names it).

**Tax.** The intermediated money transfer tax is built as a levy on transfers and card payments (paid by the sender, US$5 or less exempt, capped, collected into 2300 for the Zimbabwe Revenue Authority) and the tax on savings interest as a withholding (`tax.interest_withholding`: held back from interest paid, shown on the statement, posted to 2300). Both are **off**, and switched on only by a second person's approval (`LEVY_CHANGE`, `INTEREST_TAX_CHANGE`) after an accountant confirms how they apply (the `tax` item on the go-live checklist). The **Banking charges** report lists what is held.

**The review.** `reviewPricing` powers the Pricing and profit page: for every loan product and every charge, what it earns against what it costs us at sample sizes, with the break-even size. Where the law makes a transaction free (deposits, balance enquiries) it is still listed at what it costs, so the page shows how much the earning prices have to carry. Every figure on the page recalculates when a cost assumption changes.

## Complaints

`services/complaints.ts` (migration 012) follows the Reserve Bank's Consumer Protection Framework (1-2017/BSD) and the Microfinance Code of Conduct: a complaint is acknowledged in writing at once, with a reference and the date an answer is due (ten working days, weekends skipped); an officer is named to the customer when one takes it; an update goes out at least every seven days, and the daily job sends a holding message on any overdue complaint that has gone quiet and tells staff what needs attention; the outcome is written (upheld, partly upheld, not upheld, withdrawn) with the customer's right to go to the Reserve Bank, and cannot be changed afterwards; internal notes never reach the customer; a complaint made in person, by phone or by email can be recorded by staff on the customer's behalf. A complaint can never be deleted, a resolved one cannot be rewritten, and the responses on it cannot be changed or deleted (database triggers). The **Complaints return** report counts what was received, what it was about, how many were answered and how many in time, for the Reserve Bank's quarterly return. Permissions: `complaints.view`, `complaints.manage`.

## Settlement without a partner, and statement import

With no payment partner the settlement is **manual**: customers pay into the safeguarding account quoting their deposit reference (or in cash), staff verify, and bank or mobile payouts wait in a staff queue until someone pays from the bank and records the bank's reference with their PIN (`processManualPayout`). Nothing invents the bank's side: finance uploads the bank's CSV statement (`services/statementImport.ts` copes with comma, semicolon and tab, several date and amount layouts, and skips lines already imported) and `autoMatch` finds the Tatmaq reference inside each narrative however the bank spaced it. What is left over is a real exception.

## Settlement monitoring

`settlementReport` compares, per channel and day, what the ledger says was collected and paid out with the net movement on the partner statement lines, lists payouts waiting and failed, and restates whether customer money is fully backed. Statement lines are matched to ledger entries automatically in the end-of-day run; only real exceptions remain for a person.

## Workflows

* **Deposit**: customer declares → system verifies against the channel (or staff verify) → above a threshold a second person approves → credited with a ledger entry. Customers cannot credit themselves.
* **Withdrawal**: limits, the smallest withdrawal and charges previewed → PIN (+ code above a threshold) → funds placed on **hold** → approval if large → payout (electronic: through the channel adapter; cash: handed over against the customer's typed acknowledgement and the officer's PIN) → hold captured and ledger posted. Failure releases the hold.
* **Transfer**: recipient looked up by account number and shown by name → preview → PIN (+ code) → one atomic ledger entry. Charges per the tariff (1%, never more than US$10, nothing on US$5 or less or between a customer's own accounts).
* **Savings and interest**: daily accrual per account into a sub-ledger (`ACCRUED`), month-end draft **interest run**, approved by a second person (`APPROVED`), paid with PIN (`PAID`). The three states are kept distinct on the customer's screen. Fixed deposits lock until maturity, pay out at maturity, and forfeit interest on early closure.
* **Loans**: application with a live quote and eligibility checks → credit review → decision (a different person) → agreement PDF → customer e-signs with typed name + PIN (the document hash is recorded) → payout from own funds → reducing-balance schedule → daily accrual, arrears buckets and provisioning → repayment, early settlement (interest only to the settlement day) or approved write-off.
* **Cards**: request (virtual instantly, physical after approval) → physical cards are printed by staff → activate with the last four characters of the code + PIN → show the QR to pay at an approved merchant, who scans it while the customer enters their PIN → freeze/unfreeze, limits, report lost. See *Tatmaq QR cards* below. In simulation a separate endpoint can also pretend a shop is taking a payment.

## Tatmaq QR cards

Tatmaq's cards are its own, not a Visa or Mastercard. A card has no card number, chip or magnetic stripe. It has a **public code** (12 characters from an alphabet without I, L, O or U: 60 random bits), printed on it and held in a QR that opens `<site address>/c/<code>`. The code only identifies the card. **The customer's own transaction PIN** authorises each payment, so a photographed or copied card is useless on its own, and the PIN lock after repeated wrong attempts protects it.

* **Who can take a payment**: a customer a Super Administrator has approved as a merchant (`cards.merchants`, one by one, with a reason; approval and removal are audited and the customer is told). The merchant opens **Accept payments**, enters the amount, scans the card with the phone camera (decoded in the browser, never recorded) or types the code, and the customer enters their PIN on that device. The merchant sees the holder as a first name and an initial.
* **What a payment is**: a transfer from the cardholder's account to the merchant's (`transfers.channel = 'QR_CARD'`, plus a `card_transactions` row for the card's history). It posts one balanced ledger entry under the same account locks, tier limits and balance caps as any transfer, and is screened for compliance like one.
* **Limits**: each payment stays below the amount at which a transfer needs a one-time code, because the merchant's device cannot collect one, and every card has a daily total that its owner can lower. Larger payments are made in the app.
* **Declines are answers, not errors**: a card that cannot pay, a limit, insufficient funds or a merchant at its balance cap returns `approved: false` with a plain reason. Nothing moves, and the attempt is recorded for both sides. A wrong PIN is an error and counts toward the PIN lock. A card cannot pay its own account holder.
* **Safe to retry**: the payment endpoint is idempotent per merchant, and the Accept page keeps one key until the server has answered, so a dropped connection cannot charge a customer twice.
* **What staff see**: the last four characters of a code, never the whole code. Printing a physical card (`cards.manage`) renders a front and back PDF in the standard card size with a vector QR, and records who printed it and how often. The back says plainly that the card is not a Visa or Mastercard.
* **What a stranger sees**: scanning a card with any camera opens a page that says it is a Tatmaq Bank card and where to return it. It is identical for every code, real or made up.
* **Off until switched on**: cards can be issued, printed and activated as soon as the installation is online, but paying with them is off until a Super Administrator switches it on, confirming that QR card payments are permitted under Tatmaq's licence and have been reviewed by counsel; the confirmation is kept in the audit trail. Customer money still cannot move before go-live (`MONEY_LOCKED`). In the demo they are always on.

Code: `lib/cardcode.ts`, `services/cards.ts`, `services/qrpay.ts`, migration `010_qr_cards.sql`. Tests: `server/tests/qrcards.test.ts` and `e2e/qrcard.mjs`, which decodes the QR from the screen and from the printed PDF and feeds the scanner a simulated camera.

## End-of-day engine and the simulation clock

`services/eod.ts` closes one business day: accrue interest, mature fixed deposits, loan accruals and overdue handling and provisioning, month-end interest runs and fees, automatic statement matching, then the safeguarding sweep. It runs under an advisory lock and never twice for the same date. In simulation the business date is a setting that follows the real calendar (a timer catches up) and can be advanced by staff to see months of behaviour in seconds. In live operation the date follows the calendar and the advance tools do not exist.

## Adapters

`adapters/index.ts` defines three seams: payment channel, messaging (SMS/email) and card issuer, and each answers according to the mode. In SIMULATION they write to the database (`outbox_messages`, `channel_statement_lines`) so everything is observable. Online, messaging goes to SMTP and Twilio, settlement is manual, and Tatmaq's own QR cards need no outside partner (`TatmaqQrCards`; a Visa or Mastercard issuer would be a new class selected there). A partner integration is a new class selected there, and `services/gate.ts` reports the checklist for going live.

## Frontend

React 19, Vite, Tailwind, React Router 7, TanStack Query, Recharts. `App.tsx` holds the route tree and guards: signed-out visitors go to sign-in, staff and customers are kept in their own areas, applicants who are not yet approved see only their application, documents, profile and security pages, and a forced step asks for a new password (staff with a temporary one) and then a transaction PIN. The admin portal and charts are lazy-loaded, so customers on mobile data download about 150 kB (gzipped) rather than the whole app. Every money request goes through `StepUpModal`, which handles PIN, the one-time code step and idempotency in one place.

### Two displays: Classic and Executive

The interface has two looks, switched by a small control in every layout and remembered on the person's own device (Executive is the default). Components never name a colour, corner radius or typeface: they use the `ink`, `brand` and `gold` scales, `rounded-*` and `font-display`, and `client/src/index.css` decides what those mean. `:root` holds Executive (deep navy and gold, Playfair Display headings, crisp corners); `html[data-display='classic']` swaps in Classic (warm paper, Oxford navy and brass, Source Serif headings, near-square corners, flat cards). Colours are stored as `r g b` variables so Tailwind's opacity shortcuts keep working. `state/display.ts` holds the choice and `public/theme-init.js` applies it before first paint (a separate file because the content security policy forbids inline scripts). Charts read the active colours with `useThemeColors()`, since chart colours are attributes and cannot use CSS variables. The fonts are bundled with the site (`@fontsource-variable/*`) because the policy only allows fonts from the site itself. Printed documents (`services/pdf.ts`) use one fixed navy-and-gold style in both displays: paperwork does not switch looks. Every colour pair the interface uses was checked against WCAG contrast (`npm run check:contrast` reads the real values from `index.css` and runs in CI: all pass in both displays). To add a third look, add one more `html[data-display='...']` block and an entry in `DISPLAYS`.

## Verification

* `server/tests`: 239 tests in 25 files, against a real PostgreSQL database, cover the modes and the database rules around them (the one-way mode, the SETUP money lock at service and trigger level, the two-person go-live and its evidence checks, upgrading a pre-modes database), first-run setup of an empty database and every reason a deployment refuses to serve, authenticator sign-in (RFC 6238 test vectors, single-use codes, recovery codes, lockout, reset), real emails against a stand-in mail server (post-commit sending, masking, retries), concurrent migrations, documents stored in the database, shared rate limits, the daily job, bank statement parsing and import, manual payouts, published legal wording, cookie attributes, and, as before, pricing (the ceiling at every term, the profit guard, the smallest withdrawal and the review of every charge), fees and tax, complaints and their timetable, the published legal wording against what the software enforces, the sign-in rate limit, ledger immutability and balance rules, the banking flows and their limits, loan maths (to the cent), lending policy, interest methods with hand-worked figures, overdrafts (including that own cash funds them and the books still balance), role changes, generated documents, encrypted backups (including a restore drill that rewinds the database, and detection of a single altered byte), reports, and the HTTP layer (CSRF, idempotency, permissions).
* `e2e/`: 741 checks drive the real UI of the demo with Playwright (`npm run e2e` prints how many each script made), and `e2e/online.mjs` (95 checks) drives the single-file production bundle against an empty database from first-run setup to live money. The demo checks cover: the first page, measured (centre lines, margins, equal cards, orphan words, at six widths in both displays) and read for accuracy; every page as customer and as staff; all 15 reports; both dashboards against the blueprint; money flows including the one-time code step and the smallest withdrawal; a customer applying for a loan on a phone and the application reaching staff; the QR card from request (with its terms) to a scanned payment and a printed card; complaints from the customer's first message to the written answer; pricing and profit, with a price over the ceiling and a price that loses money refused; onboarding an applicant; a loan from application to payout with four different people; an overdraft raised by one person and approved by another; a backup taken and checked; a role change approved by a second Super Administrator; registration; password reset; and phone-sized layouts with an overflow check.

## Known limits

* The production build runs on Vercel itself (verified on the live site: the build, the single-file server, routing of every `/api/...` path, JSON bodies, the setup page's status checks). It has not yet been exercised against a real Supabase database: the first connection may need small adjustments, and DEPLOY.md's troubleshooting table covers the likely ones.
* No real payment partner, Visa or Mastercard issuer or SMS provider has been integrated or tested. QR card payments run entirely inside the system and are tested at every layer (the rules, HTTP, the browser with a simulated camera, and the single-file bundle), but they have not been tried with real customers, in daylight on the phones merchants will use, or on a real card printer. Do that before opening them. Email goes through SMTP (tested against a stand-in mail server) and SMS through Twilio's API (not exercised against Twilio).
* The application's database traffic was also run through a transaction-mode PgBouncer (the same pooling mode as Supabase's) and the suite passed, except the backup restore drill, which needs a direct connection by design.
* There is no automated front-end unit test suite; the browser scripts are smoke tests, not a full regression suite.
* The cost figures behind the pricing review (what a payout, a text message, setting up and collecting a loan, the money lent and loans never repaid cost) are estimates. The prices are held under the Reserve Bank's limits whatever they are, but "earns a profit" is only as true as those figures: replace them with your own.
* The tax details (the transfer tax, the tax on savings interest, VAT on fees) were researched from public sources and are switched off until an accountant confirms how they apply. The QR scanner was tested with a simulated camera, not yet on a range of real phones.
* Rate and limit values are policy inputs from planning, not approved policy. The Reserve Bank rules built into `services/fees.ts` (`RBZ_RULES`) were researched during this project; confirm them against current directives before relying on them.
* Single-region, single-database deployment. Backups, disaster recovery, monitoring and an independent security review are go-live items (see `go-live-checklist.md`).
