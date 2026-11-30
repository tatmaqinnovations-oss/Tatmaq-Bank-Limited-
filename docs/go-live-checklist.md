# Go-live checklist

What stands between a new installation and real money. Nothing here is legal advice: items marked **counsel** need a qualified Zimbabwean lawyer, and items marked **regulator** need confirmation from the Reserve Bank of Zimbabwe (RBZ) or the relevant authority.

## 0. How the system enforces it

A new installation starts in **SETUP mode**: online, real records, customer money locked (services refuse the operation, and a database trigger refuses any ledger posting that touches a customer account or the account that holds customers' safeguarded funds). It reaches **PRODUCTION** only through **Go live** in the admin portal:

1. Every **required** item on the checklist is done. Items are either *attested* (a person records the reference) or *checked by the platform itself* (they cannot be typed in).
2. One Super Administrator **requests** to go live: they sign a statement with their full name, their PIN and a fresh authenticator code.
3. A **different** Super Administrator approves it in **Approvals**, with their own PIN and a fresh authenticator code. The system re-checks every item at that moment.
4. The database accepts the mode change only when an approved go-live request decided by a second person exists. Once PRODUCTION, it cannot be changed back (a trigger on `system_settings`).

The same checklist governs more than going live: opening public registration needs counsel's approved terms; lending and deposit interest follow the licence type recorded; paying with Tatmaq QR cards stays off until a Super Administrator switches it on and approves each merchant (see section 4).

## 1. Authorisation and evidence (recorded under Go live)

| Item | Owner | Done when | Required |
|---|---|---|---|
| Decide the licence route. The system models five: technology platform working under a licensed partner; payment service and card programme through authorised partners; credit-only microfinance institution (lending only, no deposits); deposit-taking microfinance institution; registered bank | Board, **counsel**, **regulator** | The type, the reference and (for a partner model) the partner and agreement date are recorded, and the licence has not expired. The type decides whether Tatmaq may take deposits, pay interest and lend | Yes |
| Professional legal advice on the whole operating model | **Counsel** | Reference recorded | Yes |
| **Safeguarding account** for customer money at a licensed bank, held separately from Tatmaq's own money | Board, bank | Bank, account name, number and the bank's letter confirming it is held for customers are recorded | Yes |
| Customer terms and privacy notice approved | **Counsel** | Counsel's wording is published as a named version and approval of that exact version is recorded. The built-in draft cannot be approved. The points for counsel are listed in `counsel-and-accountant-pack.md`. Counsel's wording of the terms (version 2026.2) was published by the release of 30 November 2026 (`server/src/content/counselTerms.ts`), so what is left is recording approval of version 2026.2; the privacy notice went out with it as the built-in text read that day and needs counsel's review before that approval is ticked | Yes |
| Registered with POTRAZ as a data controller, with a named Data Protection Officer | **Counsel**, **regulator** | The licence reference and the officer's name are recorded (Cyber and Data Protection Act, SI 155 of 2024; also notify POTRAZ that customer data is kept abroad) | Yes |
| Reserve Bank authorisation of the QR card as a retail payment instrument | **Counsel**, **regulator** | The Reserve Bank's reference is recorded. It is not needed to go live, but card payments cannot be switched on without it | Advised (required to switch card payments on) |
| AML/CFT officer appointed and policy approved; suspicious-transaction and cash-reporting procedures agreed with the Financial Intelligence Unit | Compliance officer, **counsel** | Officer named, both boxes ticked; rule thresholds in `services/compliance.ts` reviewed | Yes |
| Deposit Protection Corporation membership | **Regulator** | Reference recorded | Yes, for deposit-taking licences |
| Tax set-up confirmed by an accountant (the transfer tax, tax on savings interest and VAT on fees, and that the levy and charge settings match) | Accountant | Confirmed. The transfer tax and the tax on interest are switched off until then | Yes |
| Customers can reach us: email, phone and office address published | Management | Filled in under Settings, Contact details. They appear on the home page, the complaints page and the privacy notice, and nowhere before | Yes |
| Products, charges and limits reviewed and approved | Management | Confirmed (the starting values are defaults). Review the **Pricing and profit** page: the cost figures behind it are estimates | Yes |
| No deposit interest is offered without a deposit-taking licence | Management | Checked by the platform: no active interest-bearing product under another licence type | Yes |
| A backup restore has been practised | Operations | Date recorded after a real restore into an empty database (`npm run backup:restore`) | Yes |
| Independent security review or penetration test completed and findings closed | Security firm | Reference recorded | Advised (the regulator will expect it) |
| Other data-protection obligations (lawful basis, retention, customer rights, breach notification within 24 and 72 hours, processor agreements with the database, web and email providers) | **Counsel** | Documented. Documents already carry a retention date (seven years by default) | Outside the checklist |

## Checked by the platform itself

| Check | Why |
|---|---|
| At least two active Super Administrators, each with an authenticator app | Going live needs a second person |
| Every active staff member uses an authenticator app | No staff account may rely on a password alone |
| Email or SMS delivery is configured | Customers need one-time codes |
| A verified encrypted backup exists from the last 48 hours | Recoverability |
| End-of-day processing ran in the last 36 hours | Interest and loan housekeeping depend on it |
| Every table has row level security and the public Data API roles have no access | A Supabase project exposes `public` through its Data API |
| The database connection is encrypted | Customer data in transit |

## 2. Policy sign-off

Everything below is **configuration**, loaded by `seedChargesAndLimits`, `seedSavingsProducts` and `seedLoanProducts`, and changed in the app through two-person approvals. The starting values came from the planning discussion. Each needs a named approver.

* **Interest on deposits** (savings, fixed deposits). Currently 4.00% a year on everyday savings and 5.50 to 8.00% on fixed deposits in USD; 6.00 to 10.00% in ZiG. Check the legal floors per product type in `RBZ_DEPOSIT_FLOORS` (`services/products.ts`), and whether your licence lets you pay interest at all.
* **Loan pricing and eligibility**: 7.50% a month (private sector) and 7.75% (civil service) on the reducing balance, a 3.00% admin fee, US$100 smallest loan and three months shortest term, which is 9.20% and 9.45% a month all-in at the shortest term against the Reserve Bank's ceiling of 10% a month for interest and every fee together (the system refuses any price over it, at any term, and any price under which a loan would lose money). First loan up to 1.0x take-home pay and later loans up to 2.0x, a 40% policy cap on repayments against pay (the legal cap is 50%), at least six months in the job, half repaid and three on-time instalments before borrowing again. Confirm against the rules for your licence and the interest-rate and consumer-protection rules in force.
* **Provisioning**: 1% current, 5% for 1 to 30 days late, 20% for 31 to 60, 50% for 61 to 90, 100% beyond 90. Have your auditor agree.
* **Charges**: deposits and balance enquiries free by law; withdrawals 2% (the Reserve Bank's ceiling) from the first withdrawal over US$5, with a **smallest withdrawal of US$35** (below it the 2% cannot cover the cost of paying it out; a customer can always take out everything in an account); transfers to another customer 1%, never more than US$10; the merchant pays 1.5%, never more than US$20, on a card payment; transactions of US$5 or less free; no monthly fee; card issue at cost. The Reserve Bank rules encoded in `RBZ_RULES` (`services/fees.ts`) were researched while building this. **Regulator**: confirm they are current. **Cost assumptions** (a payout, a text message, setting up and collecting a loan, cost of funds, loans never repaid) are estimates under **Pricing and profit**: replace them.
* **Levies and tax**: the intermediated money transfer tax (transfers and card payments) and the tax on savings interest are built but **switched off** until your accountant confirms how they apply. Both are collected for the Zimbabwe Revenue Authority into 2300, never income, and switched on by a second person's approval.
* **Complaints**: name the complaints officer and approve the written procedure staff follow. The software enforces the Reserve Bank's timetable (acknowledged at once, answer in ten working days, update every seven days) and produces the quarterly return as a report.
* **Limits by verification level** (US$ per customer): Tier 1 holds up to 500 and moves 100 a day; Tier 2 holds 5,000 and moves 500 a day; Tier 3 holds 50,000 and moves 2,000 a day; Business holds 50,000 and moves 3,000 a day. A one-time code is demanded from US$50 / 100 / 200 / 200 respectively. Set them with your compliance officer and the partner bank.
* **Approval thresholds**: deposits above US$1,000, withdrawals above US$500 and loans above US$1,000 need a second person.
* **Lending and liquidity**: loans capped at 1.00x own funds, warning at 40% liquidity, lending stops at 35%, legal minimum 30%. Customer deposits are never lent (`fund.allow_deposit_funded_lending = false`).
* **Interest calculation**: which products use the daily closing balance and which the lowest balance in the month, and whether a 360 or 365 day year applies. Customers see the method in words before they open a product, so the wording must be approved with the rates.
* **Overdrafts**: whether to offer them at all, the cap (default US$200, ZiG equivalent), and the **price**. None is configured, so a facility is currently free credit from own funds. Overdrafts are lending: once live, the recorded licence type decides whether Tatmaq may offer them (`canLend`), as it decides whether deposit interest may accrue (`canOfferDepositInterest`).
* **Customer terms and privacy notice**: `server/src/content/legal.ts` is plain-language drafting marked as a draft, and cannot be approved as it stands. Counsel's final wording is pasted into **Go live → Customer terms and privacy notice**, published under the version name counsel used, and its approval recorded against that exact version. Changing the wording later needs a new version, and after go-live a second Super Administrator must approve the change.
* **Suspicious-activity rule thresholds** (`services/compliance.ts`) set by the compliance officer.

## 3. Technology hardening

Built in (and covered by tests or the browser suite):

* [x] Deployed instances never generate secrets and refuse to start without them; secrets and the database URL are the only things that differ between environments.
* [x] A deployed instance refuses to serve a demo database; the demo seeder refuses to run online or to erase SETUP/PRODUCTION data.
* [x] Staff sign in with an authenticator app and ten single-use recovery codes; a code can be used once; wrong codes lock the account like wrong passwords; resetting someone's authenticator is an audited action.
* [x] Customer money is locked in SETUP at three layers: service checks, the ledger service, and a database trigger. Mode changes are enforced by a database trigger.
* [x] Row level security on every table, with no access for the Data API roles, re-applied after every migration; default execute rights on functions revoked.
* [x] Rate limits are shared across instances (Postgres), sign-in lockouts are in the database, CSRF tokens, idempotency keys, hash-chained audit trail, AES-256-GCM documents (stored encrypted in the database), strict security headers.
* [x] Encrypted nightly backups with verification (GitHub Actions on Vercel; a timer on a long-running server) and a documented restore.
* [x] Production builds apply database updates before release; branch builds never touch the database.

Still yours to do:

* [ ] **Secrets custody**: keep every value from `npm run keys` in a password manager; losing `DOC_ENCRYPTION_KEY` makes stored documents unreadable. Rotate on a schedule you set.
* [ ] **Plans**: run on paid Vercel and Supabase plans (the free tiers are not for commercial use, pause when idle and have no backups).
* [ ] **Verify the database certificate**: set `DATABASE_CA_CERT` (the System health page shows whether the connection is only encrypted or also verified).
* [ ] **A dedicated database role** for the application, without the ability to drop or alter tables, and a separate migration role, if your threat model calls for it (the default Supabase `postgres` role is the owner of the tables).
* [ ] **Monitoring and alerts** for errors (Vercel logs), failed sign-ins, the nightly job, safeguarding shortfalls, reconciliation breaks; schedule `/admin/audit/verify` and alert on failure.
* [ ] **Off-site copies and a tested restore** at least quarterly, and written recovery objectives.
* [ ] Dependency audit (`npm audit`), a patching routine, a load test at expected peak (payday) including end of day and statement generation.
* [ ] Bot protection on registration and sign-in if you see abuse; a custom domain with email SPF and DKIM for your messages.
* [ ] Remove `SETUP_TOKEN` after setup. Keep the production Vercel environment variables, the GitHub secrets and the Supabase dashboard behind two-factor authentication and the fewest possible people.

## 4. Integrations (optional: none is needed to launch)

The seams are in `server/src/adapters/index.ts`.

* **Settlement without a partner (built).** Customers pay into the safeguarding account (shown to them with their reference) or in cash; staff verify deposits; staff make bank and mobile payouts and record the bank's reference; finance imports the bank's CSV statement and the system matches lines by the Tatmaq reference quoted in the payment. Anything unmatched is an exception for a person to resolve.
* **Email (built, SMTP) and SMS (built, Twilio).** Failures are recorded and retried by the nightly job, except one-time codes, which are never retried because they expire.
* **A payment partner (future).** Implement the payment channel interface (payout, inbound statement) for your bank's or mobile-money operator's API, verify webhook signatures, keep callbacks idempotent. Reconciliation already works on real statement lines.
* **Tatmaq QR cards (built, no partner needed).** Customers can have cards from the first day, and staff can approve and print them before launch. Paying with them is a separate decision, because it is a payment product. Before **Admin > Cards > Switch on**:
  * [ ] Counsel (and the regulator, where required) confirm that closed-loop QR payments between your own customers and approved merchants fit your licence, and the Reserve Bank's authorisation reference is recorded under Go live. The switch refuses without the reference, asks a Super Administrator to confirm counsel's view, and keeps the confirmation and their name in the audit trail.
  * [ ] Decide the merchants. Each is approved one by one on their customer page, by a Super Administrator, and must be an active customer with an active account.
  * [ ] Agree the limits: a payment stays below the amount that would need a one-time code, and every card has a daily cap that its owner can lower.
  * [ ] Decide who may print cards (`cards.manage`), where blank card stock is kept, and how a lost or found card is handled. Every print is recorded against the card.
  * [ ] Try it end to end with a staff-owned card and a staff-owned merchant account, on the phones merchants will use and in the light of a real shop, before opening to customers.
* **A Visa or Mastercard issuer (future).** A different product from the QR card: implement the issuer interface, and keep storing nothing but the last four characters. Nothing is connected.

## 5. Operations

* [ ] Named people for each role, with the separation of duties the system enforces: reviewer, approver and payer of a loan are three different people; so are the preparer and approver of interest runs, reconciliations and fund movements.
* [ ] Written procedures for: onboarding and KYC, cash handling and the cash-out acknowledgement, deposit verification, loan assessment, arrears and collections, complaints, fraud and incident response, suspicious-transaction reporting, closing the day and the month, reconciliation sign-off, access reviews and leavers.
* [ ] Staff training on the admin portal and on what never to ask customers for (passwords, PINs, codes).
* [ ] Customer communications: terms, charges (the public Rates and charges page is generated from the live tariff), complaints route, how to report a lost card or a suspected fraud.
* [ ] Independent audit of the books before and after launch. The trial balance, income statement and financial position reports come straight from the ledger.
* [ ] A pilot with a small, known group under the partner's supervision before opening to the public, with a go/no-go review at the end.

## 6. Day-one verification

On the live system, before the first customer deposit: sign in as each administrator and confirm the authenticator works; record capital through **Common fund** (it needs two staff members); run the trial balance (it must balance and show zero customer balances); verify the audit chain; make one real small deposit through the safeguarding account end to end, take one small QR card payment between two staff accounts if you are opening them, verify it, withdraw a small amount, record the payout, import the bank statement and see both lines matched; confirm **System health** shows the nightly job and a recent backup; and confirm no page mentions simulation.
