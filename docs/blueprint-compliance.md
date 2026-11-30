# Blueprint compliance

How each section of the *Project Development Blueprint: Tatmaq Digital Banking System* is met, where it lives, and how it was checked. Section numbers follow the blueprint.

**Status key**

* **Done**: works end to end and was exercised through the real screens and/or the automated tests (in the demo, and for the online features in an online installation).
* **Seam**: the interface and everything around it exist; the live partner connection does not (blueprint phases 4 and 5 need a contract and an integration).
* **Needs sign-off**: built and working, but the wording or the numbers are policy that someone accountable must approve before real operation.

Checks referred to below: **`server/tests`** (tests against a real PostgreSQL database) and **`e2e/`** (browser checks of the demo, and `e2e/online.mjs` for the online installation from first run to live money).

## 1. Project overview, and 2. Main objectives

| Requirement | Status | Where and how checked |
|---|---|---|
| Web app, mobile-friendly app, administrative portal | Done | `client/src`: customer `/app`, staff `/admin`, public pages. Responsive with a bottom tab bar on phones. `e2e/tour.mjs` opens every page at desktop and 390 px width and checks for sideways scrolling |
| Simulated and real transactions kept apart; real deposits, lending, interest and cards only through authorised structures | Done | Three modes enforced by the database (`009_modes_and_security.sql`): SIMULATION is demo-only and a deployed instance refuses it; SETUP is online with customer money locked at service, ledger and trigger level; PRODUCTION is reached only through a two-person go-live and never reverts. Lending and deposit interest follow the recorded licence type; paying with QR cards stays off until a Super Administrator switches it on. Every record carries `is_simulated`. (`modes.test.ts`, `setup.test.ts`, `e2e/online.mjs`) |
| 1 account per approved member, 2 accurate balances, 3 deposits through approved channels, 4 withdrawals, 5 transfers, 6 savings and interest, 7 lending, 8 revenue from permitted charges, 9 common fund, 10 cards through authorised partners, 11 audit trail, 12 real-time reports, 13 secure access | Done (10: Tatmaq's own QR cards are built; a Visa or Mastercard issuer would be a Seam) | Each is covered in the sections below |

## 3. User categories

| Role | Status | Where |
|---|---|---|
| **Super Administrator**: manage the platform, create and manage administrators, approve members, configure products, limits, charges and interest, monitor liquidity, reports, suspicious transactions, **manage system permissions**, review audit logs | Done | `services/rbac.ts`, `services/staff.ts`; **new**: a role editor (Staff and roles) lets a Super Administrator propose a role's permission set, and a second Super Administrator approves it (`ROLE_PERMISSIONS_CHANGE`). Authorities reserved for Super Administrators cannot be handed to other roles, the Super Administrator role is locked, and a removal survives restarts (`roles.test.ts`, 6 tests; `e2e/blueprint.mjs`) |
| **Banking Administrator**: review deposits and withdrawals, process authorised transactions, verify documents, manage accounts, **review transfers**, **generate financial statements**, **monitor account activity** | Done | **New**: staff view of every customer transfer (Transactions, "Customer transfers") and an account view with balances, holds, interest, period summary, recent activity and PDF/CSV statements (`pages/admin/Transactions.tsx`, `AccountView.tsx`) |
| **Finance Officer / Accountant**: reconcile, review deposits and withdrawals, income and expenditure, loan repayments, statements, trial balance, cash flows, management accounts | Done | `services/recon.ts`, `reports.ts`; **new**: settlement monitoring tab |
| **Customer**: balances, deposit, withdraw, transfer, history, statements, savings, loans, repayments, cards, card settings, personal information, notifications | Done | `pages/customer/*` |

## 4. Customer registration and account opening

| Requirement | Status | Where and how checked |
|---|---|---|
| Full name, date of birth, identity number, mobile, email (optional), address, next of kin, photograph where required | Done | `pages/public/Register.tsx`; the photograph and proof of residence are uploaded after sign-in, with prompts on the applicant page (`Pending.tsx`) |
| Identity verification and administrator approval | Done | `services/customers.ts`, `pages/admin/CustomerDetail.tsx` (staff can add paper documents for walk-in customers). `banking.test.ts`: no approval before KYC, nobody approves themselves |
| Automatically generates a unique customer ID, a unique permanent account number, a profile, an opening date and a status | Done | `lib/ids.ts` (10 digits: prefix, 7 digit sequence, Luhn check digit; never reused). **New**: an **account opening form** (PDF) is filed at approval (`services/forms.ts`, `documents.test.ts`) |
| Access credentials | Done | The applicant chooses a password at registration and a transaction PIN at first sign-in (better than issuing credentials); staff receive a one-time temporary password |
| Statuses: pending approval, active, suspended, restricted, closed | Done | `customers.status`, changed through `applyCustomerStatus` (protective actions at once; reinstatement or closure needs a second person) |

## 5. Bank account management

| Requirement | Status | Where |
|---|---|---|
| Current, savings, fixed-term and business accounts | Done | `services/accounts.ts`, `products.ts`, `savings.ts` |
| Institutional common fund (own capital and funding), never mixed with customer deposits | Done | Ledger accounts 1010 (safeguarded customer funds) and 1020 (own cash), equity 3000/3100; `services/fund.ts`, `safeguarding.ts`; `banking.test.ts`, `lending.test.ts` assert customer money stays fully backed |

## 6. Deposit management

| Requirement | Status | Where and how checked |
|---|---|---|
| Cash, bank transfer, mobile money, partner banks, other methods | Done | `services/deposits.ts`, `pages/customer/Deposit.tsx` |
| Every deposit makes a record and a receipt with customer, account, amount, currency, date and time, reference, method, **receiving officer**, **verification status** | Done | `services/statements.ts#receiptPdf` |
| Manual verification keeps a deposit pending; an unverified request never raises a balance | Done | `banking.test.ts` ("never credits a balance until the deposit is verified", "lets nobody verify a deposit they recorded themselves", second approver above the threshold) |

## 7. Withdrawal management

| Requirement | Status | Where and how checked |
|---|---|---|
| The nine-step process: balance check, PIN and further authentication, limits, authorised channel, record, receipt | Done | `services/withdrawals.ts`, `authorise.ts`, `limits.ts`; funds are held while a withdrawal is approved or paid. `banking.test.ts`; `e2e/money-flows.mjs` |
| A charge that covers its cost | Done | The Reserve Bank caps the charge on a withdrawal at 2%, and a payout costs about US$0.65, so a smaller withdrawal could never pay for itself. There is a **smallest withdrawal** (US$35 as seeded, a limit like the others), and a customer can always take out everything in an account. The refusal says what the smallest is and, for a small balance, the exact amount that takes everything. `minwithdrawal.test.ts`; `e2e/money-flows.mjs` (a US$20 withdrawal is refused, US$40 is paid out and debited with its US$0.80 charge) |
| Manual cash: acknowledgements from customer and officer, recorded or electronic | Done | The customer types their name and the officer confirms with a PIN; **new**: both acknowledgements are printed on the receipt (`acknowledgementRows`, `documents.test.ts`) |
| Never approved when the balance is insufficient, **unless an authorised overdraft facility exists** | Done | **New**: an overdraft is a small loan from own funds. It needs a Finance Officer's request and a Super Administrator's approval, a verified customer, a capped limit and own-funds lending capacity, and is counted as lending. The safeguarding sweep ignores overdrawn balances, so own cash (never other customers' deposits) funds it, and the reports show overdrawn accounts as money owed to the institution (`services/overdraft.ts`; `overdraft.test.ts`, 9 tests). No overdraft price is configured: see the go-live checklist |

## 8. Internal money transfers

| Requirement | Status | Where and how checked |
|---|---|---|
| Recipient account number, verified name, amount, confirmation, PIN, validation, posting, notifications to both | Done | `services/transfers.ts`, `pages/customer/Send.tsx`; `banking.test.ts` (verified name before money moves, both parties told) |
| Unique reference; sender, recipient, amount, time, status, charges kept | Done | `transfers` table |
| Reliable double-entry ledger | Done | One atomic balanced entry; database triggers enforce it (`ledger.test.ts`) |
| Charges | Done | 1% of the amount, never more than US$10, nothing up to US$5 and nothing between a customer's own accounts; the charge is shown before the PIN. `qrcharges.test.ts`, `banking.test.ts`; `e2e/money-flows.mjs` (a US$120 transfer moves US$120.00 plus a US$1.20 charge, to the cent) |

## 9. Savings and interest management

| Requirement | Status | Where and how checked |
|---|---|---|
| Configurable: interest rates, **interest calculation methods**, payment frequency, minimum deposits, minimum balances, withdrawal conditions, maturity periods | Done | **New**: each product chooses *daily closing balance* or *lowest balance in the month*, and a 365 or 360 day year, alongside the existing rate, payout frequency, minimums, notice, free withdrawals, penalty and term (`services/interest.ts`, `products.ts`, `pages/admin/Savings.tsx`). `interestMethods.test.ts` (4 tests, exact figures by hand: US$50.00 lowest balance over 12 days at 4% gives 6.575342 cents; 9,000 cents at 4% over 360 is exactly one cent a day) |
| Transparent and available to customers | Done | **New**: plain-language explanation on each product and account; an "Interest details" view with every accrual, the balance it used, payments, and (lowest-balance method) how this month stands so far |
| Customers see opening balance, deposits, withdrawals, interest earned, applicable charges, closing balance | Done | **New**: a period summary on the account page (this month, last month, last 3 months) with what each figure is made of, from the same ledger as the statement; the PDF statement carries the same summary (`accountPeriodSummary`; `e2e/blueprint.mjs` checks it closes on exactly the balance) |
| Accrued, approved and paid interest kept distinct | Done | `interest_accruals` states `ACCRUED`, `APPROVED`, `PAID`, `FORFEITED`; month-end runs approved by a second person (`lending.test.ts`) |

## 10. Loan management

| Requirement | Status | Where and how checked |
|---|---|---|
| Application captures account, amount, purpose, employment and income, obligations, period, supporting documents, guarantor | Done | `pages/customer/LoanApply.tsx`, `services/loans.ts` |
| Calculates principal, rate, interest, total, instalments, balance, dates | Done | `lib/loanMath.ts` (`loanMath.test.ts`: US$300 over 6 months at 4% matches the planning model, ends at exactly zero, true APR) |
| Workflow: application reference, finance review, credit assessment, approval, agreement, customer signs, disbursement, schedule active | Done | `lending.test.ts` ("runs the full workflow with four-eyes approval, a signed agreement and own-funds disbursement"); the whole lifecycle is also driven with four different staff in `e2e/staff-workflow.mjs` |
| Applications, approvals, disbursements, repayment tracking, early repayment, late payments, arrears monitoring, **loan statements**, loan closure | Done | **New**: a loan statement PDF (terms, where the loan stands, every instalment, every payment, settlement figure) for the borrower and for staff (`services/loanStatement.ts`, `lending.test.ts`) |
| Interest per the signed agreement and applicable law | Done | The quote is locked into the agreement; in duplum and the 50% deduction cap are enforced |
| A price the law allows and that earns a profit | Done; **Needs sign-off** | Salary loans are 7.50% a month (private sector) and 7.75% (civil service) plus a 3% admin fee, US$100 smallest loan, three months shortest term: 9.20% and 9.45% a month all-in at the shortest term. The Reserve Bank's ceiling is 10% a month, interest and every fee together. `services/pricing.ts` refuses a product over the ceiling at any term it offers and a product under which any loan it allows would lose money, when a change is proposed, when it is approved and when a customer applies. The cost figures behind "earns a profit" are estimates for the credit committee to replace (**Pricing and profit** page). `pricing.test.ts`, `loanMath.test.ts`; `e2e/pricing.mjs` |
| The customer sees the true cost before signing | Done | The quote, the agreement, the tariff and the home page all show the all-in monthly cost from one function (`effectiveMonthlyRateOf`), not just the headline rate. `lending.test.ts`, `e2e/landing.mjs` |

## 11. Common fund management, and 12. Banking charges and revenue

| Requirement | Status | Where |
|---|---|---|
| Fund dashboard: total balance, contributions, available capital, commitments, outstanding loans, repayments, expenditure, liquidity | Done | `services/fund.ts`, `pages/admin/Fund.tsx`; overdraft facilities are shown as lending |
| Customer deposits are not treated as lending capital | Done | Lending limited to own funds; `fund.allow_deposit_funded_lending` is off |
| Configurable, disclosed charges recorded as institutional revenue, never mixed with deposits | Done | `services/fees.ts`; changes need a second approver; the public Rates and charges page is generated from the same table; previews show charges before authorisation |
| Reserve Bank charge rules | Needs sign-off | `RBZ_RULES` rejects tariffs that break them (deposits and balance enquiries free, withdrawals at most 2%, card payments at most 1.5% and US$20 with no minimum, nothing up to US$5, no monthly fee up to US$100, card issue at cost); the rules were researched during this project (November 2026) and must be confirmed against current directives |
| Every transaction priced above what it costs, or free only because the law says so | Done; costs **Need sign-off** | **Pricing and profit** shows, for each charge, what it costs and what it keeps at sample sizes and from what size it earns; the free-by-law items are listed at their cost. The smallest withdrawal closes the one gap the law leaves (small withdrawals). `pricing.test.ts`, `minwithdrawal.test.ts` |
| Merchant charge on card payments | Done | 1.5%, never more than US$20, paid by the merchant out of the payment; the customer is debited exactly the amount asked for and the merchant sees what they will receive before the PIN. `qrcharges.test.ts`, `e2e/qrcard.mjs` |
| Transfer tax (IMTT) and tax on savings interest | Built, switched **off**; **Needs sign-off** | Collected for the Zimbabwe Revenue Authority into 2300, never income; switched on only by a second person's approval after an accountant confirms how they apply (`tax` item on the go-live checklist). `tax.test.ts`, `qrcharges.test.ts` |

## 13. Debit card management

| Requirement | Status | Where |
|---|---|---|
| Physical and virtual cards; no network branding; no card number, CVV or card PIN exists or is stored | Done: Tatmaq's own QR cards (not a Visa or Mastercard). Issuing, printing and activation work online from the first day; **paying is off until a Super Administrator switches it on** | `services/cards.ts`, `services/qrpay.ts`, `lib/cardcode.ts`, `adapters/index.ts` (`TatmaqQrCards`), migration `010_qr_cards.sql`. A card has a public code held in its QR; staff see only its last four characters (`qrcards.test.ts`, `e2e/qrcard.mjs`, `e2e/online.mjs`) |
| Print cards ourselves | Done | `GET /admin/cards/:id/print`: a front and back PDF in the standard card size with a vector QR and a four-module quiet zone; who printed it and how often is recorded. `e2e/qrcard.mjs` decodes the QR from the printed PDF |
| Pay with a card at a merchant, authorised by the customer's own PIN | Done | `POST /me/qr/lookup` and `/me/qr/pay` (idempotent). A transfer under the usual locks, limits and screening; declines are recorded; a wrong PIN counts toward the PIN lock. Scanning uses the phone camera in the browser (`e2e/qrcard.mjs` uses a simulated camera) |
| Who may take payments, and how much | Done | A Super Administrator approves each merchant (`cards.merchants`) and switches the facility on with a recorded confirmation. Each payment stays below the one-time-code threshold; every card has a daily cap its owner can lower; tier limits and balance caps still apply |
| A Visa or Mastercard through a licensed issuer | **Seam** | `CardIssuerAdapter` in `adapters/index.ts`. Nothing is connected |
| Request, activate, freeze, unfreeze, lost, **replacement**, limits, history | Done | **New**: replacement for damaged, expired or undelivered cards (closes the old card, files a new request, shows the replacement fee first) and a **card application form** filed for every request (`documents.test.ts`) |

## 14. Security and transaction authorisation

| Requirement | Status | Where and how checked |
|---|---|---|
| Secure login, unique usernames, password policy, PINs, MFA, OTP, sessions and devices, lockout, suspicious-transaction detection, reset, login notifications | Done | `services/auth.ts`, `otp.ts`, `authorise.ts`, `compliance.ts`. `http.test.ts` (new device, code, lockout), `banking.test.ts` (PIN lock, code bound to the payment) |
| Secrets never in plain text; high-value transactions need more verification; administrators cannot secretly alter balances | Done | scrypt hashing, hashed codes; no endpoint or SQL path sets a balance; adjustments are approved, balanced, reasoned entries |

## 15. Documentation and digital signatures

| Generated document | Status | Where |
|---|---|---|
| Account opening forms | Done | **New**: filed at approval with the accounts opened and the electronic acceptance of the terms (`forms.ts`) |
| Deposit receipts, withdrawal receipts, transfer confirmations, loan repayment receipts | Done | `statements.ts` (issuance is audited) |
| Loan agreements | Done | `pdf.ts`, `loans.ts`; signed with typed name and PIN, document hash recorded |
| Account statements | Done | PDF and CSV |
| Card application forms | Done | **New** |
| Customer terms and conditions, and a privacy notice | Needs sign-off | **New**: public `/terms` and `/privacy` pages and PDFs from one source (`content/legal.ts`), linked from registration; acceptance is recorded with the version and a hash of the exact text. The wording is a **draft for legal counsel to review and approve** |
| Unique references and timestamps; electronic acknowledgements; uploads; secure storage | Done | `documents.ts`: AES-256-GCM at rest, content checks, seven-year retention, every access audited |

## 16. Accounting and financial reporting

All fourteen required reports are produced from the ledger when run, in both currencies, with CSV export and print: statement of financial position, income statement, cash flow, trial balance, general ledger, customer deposit liabilities, loan portfolio, interest income, interest payable, banking charges, outstanding loans, daily transactions, monthly financial, bank reconciliation (`services/reports.ts`; `reports.test.ts`; `e2e/tour.mjs` runs each through the screen). Customer money, capital, revenue, expenses, loans and liabilities are distinct; overdrawn customer accounts appear as an asset, not netted against deposits.

## 17. Customer banking dashboard

**Done**, rebuilt against the blueprint: welcome message and customer name, account number, available balance, **total savings**, recent transactions, money received, money sent, interest information, outstanding loans, **debit card information**, and all **eight prominent buttons**: Deposit, Withdraw, Transfer, Apply for Loan, My Cards, Statements, Savings, Profile (`pages/customer/Dashboard.tsx`; checked by `e2e/blueprint.mjs`).

## 18. Administrative dashboard

**Done**: total registered members, active accounts, customer deposits, institutional capital, outstanding loans, loan repayments, **total withdrawals, total transfers, total deposits**, revenue from charges, operating expenses, liquidity position, pending transactions, pending loan applications and suspicious activities, with charts of monthly volumes, deposits, withdrawals, loan performance and a new **revenue and expenses trend** (`pages/admin/Dashboard.tsx`).

## 19. Notification system

**Done.** In-app notifications, plus email (SMTP) and SMS (Twilio) through the messaging adapter, queued inside the transaction, sent after it commits and retried (the demo shows a simulated outbox instead), for deposits, withdrawals, incoming and outgoing transfers, loan approvals, repayments and reminders, interest credits, card issuance and card transactions, account restrictions and suspicious sign-ins (`services/notifications.ts`).

## 20. Database and technical architecture

| Requirement | Status | Where |
|---|---|---|
| All 25 suggested entities | Done | Users, customers, accounts, products, journal entries and ledger lines, deposits, withdrawals, transfers, interest accruals, loans, applications, repayments, cards, card transactions, fee schedule and levies, fund movements through the ledger, documents, signatures, notifications, audit logs, employees, roles and permissions, reconciliation records (`migrations/001` to `007`) |
| PostgreSQL; immutable history, corrections by reversal only | Done | Append-only triggers, deferred balance constraint (`ledger.test.ts`) |
| Database transactions, idempotency, access restrictions | Done | `withTx` with retry; idempotency keys at journal and HTTP level; role checks on every route |
| **Regular encrypted backups** | Done | **New**: a scheduled and on-demand backup of the whole database and every stored document, sealed with AES-256-GCM under its own key, opened and checked straight after it is made, pruned by retention, recorded, with a staff panel and a CLI (`ops/backup.ts`; `backup.test.ts`: tamper and wrong-key detection, no plaintext, and a real restore drill that rewinds the database). Online, a nightly GitHub Actions workflow takes them (`.github/workflows/backup.yml`); documents are stored in the database, so they are inside every backup. A proven restore is a required go-live item, and key custody is the operator's |

## 21. Management and internal controls

**Done**: separation of duties (a reviewer is not the approver, the approver is not the payer, a verifier is not the second approver, nobody approves their own customer record or request), maker-checker for sensitive changes with the approver's own PIN, configurable limits and thresholds, and an audit trail of every administrative action that is append-only and hash-chained (`services/approvals.ts`, `audit.ts`; `lending.test.ts`, `banking.test.ts`; `e2e/staff-workflow.mjs`).

## 22. Legal and regulatory requirements

| Requirement | Status | Where |
|---|---|---|
| Distinguish the five models: simulated prototype, platform with a licensed institution, deposit-taking institution, lending or microfinance institution, payment service and card programme through partners | Done | The demo is the simulated prototype; the go-live evidence records which of `PARTNER_ONLY`, `PAYMENT_PARTNER`, `CREDIT_ONLY_MFI`, `DTMFI`, `COMMERCIAL_BANK` applies, and that choice switches lending and deposit interest on or off |
| No real deposits, promised deposit interest, pooled lending or regulated cards without approvals | Done | Locked SETUP mode, the two-person go-live with signed attestation, and the licence-driven limits (see section 1). The platform records what the operator attests; it cannot verify a licence or a legal opinion (`docs/go-live-checklist.md`). QR card payments add a further switch whose confirmation is kept in the audit trail |
| Customer identification, AML controls, transaction monitoring, privacy protections, record retention | Done; policy Needs sign-off | KYC tiers, risk rating, alert rules, encrypted documents, seven-year retention, privacy notice (draft). Thresholds and wording need the compliance officer and counsel |
| Customer terms and privacy notice in plain language | Drafted; **Needs counsel** | `content/legal.ts`, built from the facts the installation holds, so a licence, address or figure that is not recorded is never stated. Every promise in them is tested against what the software enforces (`legalContent.test.ts`: complaint timelines, charges, the smallest withdrawal, card and merchant terms, no placeholder text, no wording the Consumer Protection Act names as unfair). A draft cannot be approved, and registration cannot open until counsel's approval of a published version is recorded. Open points for counsel are in `docs/counsel-and-accountant-pack.md` |
| Complaints handling (Reserve Bank Consumer Protection Framework 1-2017/BSD; Microfinance Code of Conduct) | Done; procedure and officer **Need sign-off** | Written acknowledgement at once with a reference and due date, a named officer, an answer in ten working days, an update at least every seven days (the daily job sends a holding message), a written outcome with the way to take it to the Reserve Bank, records that cannot be deleted, staff can record complaints made in person, and the quarterly return is a report. `services/complaints.ts`; `complaints.test.ts`, `e2e/complaints.mjs` |
| Data protection (Cyber and Data Protection Act, SI 155 of 2024) | Evidence recorded; **Needs counsel** | A required go-live item records the POTRAZ data controller licence and the named Data Protection Officer. The privacy notice says what is kept, why, for how long, the rights of the customer, and that data is held with providers abroad; counsel to confirm the cross-border notification and the processor agreements |
| Reserve Bank authorisation of the QR card as a payment instrument | Switch refuses without it | Card payments cannot be switched on until a Super Administrator records the Reserve Bank's authorisation reference and confirms counsel's view; users and merchants each accept the terms before a first card or first payment. `qrcards.test.ts`, `e2e/qrcard.mjs` |
| Customers can reach the institution | Done | Contact details are a required go-live item; they are shown on the home page, the complaints page and the privacy notice, and only once filled in. `modes.test.ts`, `e2e/pricing.mjs` |

## 23. Development phases

| Phase | State |
|---|---|
| 1. Core banking prototype | Done |
| 2. Financial management (ledger, savings, interest, loans, common fund, reports) | Done |
| 3. Administration and security (roles, approvals, documents, PIN, MFA, audit, notifications) | Done |
| 4. Financial institution integration | **Manual settlement works without a partner** (safeguarding account, staff payouts, CSV bank statement import, reconciliation, settlement monitoring); an API integration with a licensed partner is a future seam |
| 5. Debit card integration | **Done for Tatmaq's own QR cards** (issue, print, activate, pay, limits, replacement). **Seam** for a Visa or Mastercard issuer: implement the issuer interface |
| 6. Expansion | Business accounts and a mobile-friendly web app are in; merchant services and further products are future work |

## 24. Design requirements, and 25. Final development instructions

**Done.** A premium, responsive, mobile-first interface with its own brand (`components/ui.tsx`, the Tatmaq mark and palette); clear transaction statuses; accessible statements. All modules work together: transfers, withdrawals, deposits, loans, fees and interest each post balanced ledger entries by the rules in sections 6 to 10 and 12. **A clean installation holds no balances or transactions**: only reference data (chart of accounts, roles, starting products, charges and limits), with the first administrator created on the first-run setup page. An online installation contains no demo data, demo logins or simulation tools. All demonstration data is produced by running the real workflows and flagged as simulated, and the demo seeder refuses to run on a deployed instance or to erase anything that is not simulated.

## Deliberate decisions worth knowing

* **Locked until the evidence is in.** A new installation is online but cannot move customer money until the go-live checklist is complete and two Super Administrators agree, as section 22 requires. No payment partner is needed to launch: settlement can be manual.
* **Interest is paid from the company's own funds** and shown as an expense. Whether and at what rate Tatmaq may pay interest on deposits depends on the licence type; the configured rates are inputs to be approved.
* **Policy numbers** (rates, limits, thresholds, provisioning, the 40% debt-to-income policy against the 50% legal cap, the overdraft cap) came from the planning discussion. They are configuration, not law.
* **The terms, privacy notice and overdraft pricing** are drafts or open decisions until counsel and management settle them. The loan and charge prices were raised to the Reserve Bank's limits so that every loan and every chargeable transaction earns a profit; the cost figures behind that claim are estimates. The one place the law leaves a loss, small withdrawals, is closed by a smallest withdrawal.
