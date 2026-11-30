# Pack for your lawyer and your accountant

Everything in the software that rests on a legal or tax judgement, in one place: what the software already does, what the law appears to say, and the question that only a qualified person can answer.

The research was done in November 2026 from public sources (the Acts and Reserve Bank circulars as published, and the commentary of Zimbabwean law and accounting firms). Nothing here is legal or tax advice. Where a detail could not be confirmed from an official text it is marked *unverified*: treat those as questions, not facts.

**Who gets what.** Counsel: Part A, Part B and the draft customer terms and privacy notice (the **Terms** and **Privacy** pages of the site, or the PDFs they download as). Accountant: Part C. The owner: Part D, the list of things only you can fill in.

---

## Part A. For counsel

### A1. The name "Tatmaq Bank Limited"

* **Concern.** The Banking Act restricts the use of the word "bank" in a business name or title without the Registrar of Banking Institutions' consent. Deposit-taking microfinance institutions in Zimbabwe commonly trade as "... Microfinance Bank" with that consent. *Is "Tatmaq Bank Limited" allowed as it stands, and does it need the Registrar's consent or a different name?*
* **What the software does.** Until a licence is recorded, public pages say Tatmaq has not yet been registered or licensed by the Reserve Bank, is not a microfinance institution and is not a bank, and that it plans to apply to operate as a deposit-taking microfinance institution. They describe it as a microfinance institution only once a licence is on record, and never as a licensed bank or "the bank" (the wording follows counsel's section 1, below) (a browser check, `e2e/landing.mjs`, fails if a page claims bank status). The name is in settings (`branding.name`), the document templates, the QR card ("a Tatmaq Bank card") and a handful of public strings, and can be changed everywhere in one pass if counsel advises.

### A1b. Counsel's section 1 (version 2026.2, 30 November 2026)

Counsel's final text of the terms is the draft with two changes: the draft status is removed, and the first paragraph of section 1 is rewritten, partly in ChiShona: *"Tatmaq Bank Limited ("Tatmaq", "we", "us") haisati ya yatombotanga registration with the Reserve Bank of Zimbabwe as a deposit-taking microfinance institution under the Microfinance Act. Tatmaq haisi a microfinance institution. It is not a commercial bank, and haipi ma services e microfinance institution."* Every other word is the draft's. It is published exactly as written: the release of 30 November 2026 puts it on the live site as version 2026.2 (the audit trail records that the release did it), still marked as a draft until a Super Administrator records counsel's approval of that version under Go live.

The software now says the same thing everywhere else (home page, footer, the built-in draft): not yet registered or licensed, not yet a microfinance institution, not a commercial bank. *Please confirm in writing the English meaning counsel intends for the ChiShona phrases (read here as "has not yet started registration", "is not a microfinance institution" and "does not provide the services of a microfinance institution"), and whether a paragraph that mixes the two languages is how it should be published. The privacy notice was not in the file counsel returned: it is still a draft and needs the same review, because approving a version approves both documents.*

### A2. Licence route, capital and the use of deposits

* **Concern.** The route chosen is a **deposit-taking microfinance institution** (Microfinance Act [Chapter 24:30]). The platform records the licence type and reference and refuses to take deposits, pay deposit interest or lend without them. *Please confirm the licence conditions, the minimum capital required of a deposit-taking microfinance institution (the figure could not be confirmed and is not printed anywhere), and whether customers' deposits may be lent.*
* **What the software does.** Customer deposits sit in a separate **safeguarding account** at a licensed bank; Tatmaq lends only from its own funds (`fund.allow_deposit_funded_lending` is off). The Pricing page tells the owner that deposit-funded lending can be switched on once the licence is recorded, which puts customers' deposits to work at the loan rates. Deposit Protection Corporation membership is a required item for deposit-taking licences; no cover figure is printed because it could not be confirmed.

### A3. The customer terms and the privacy notice

The drafts are written in plain language (the Consumer Protection Act and the Microfinance Code of Conduct require it), in English only, and say nothing that is not recorded (no licence number, address, phone number or figure is printed unless it was entered). They are published as a draft and **cannot be approved as they stand**: counsel's final wording is pasted into **Go live**, published under a version name, and approval of that exact version is recorded. Registration opens only after that.

Please look especially at:

| Clause | What it says, and why it needs your eye |
|---|---|
| Terms 1, "Who we are, and where we are today" | Three versions, chosen by what is recorded: a simulation, an installation not yet registered (money switched off, "please do not send money to Tatmaq"), and a live one with the licence recorded. Counsel's own wording for the second is in A1b. Check each is accurate for its stage and that nothing implies deposits are protected before they are. Deposit protection is stated only once a membership reference is recorded |
| Terms 5, withdrawals | The smallest withdrawal (US$35 as seeded) and the exception for taking out everything in an account. *Is a smallest withdrawal acceptable, given that a customer can always take the whole balance?* |
| Terms 8, loans | The agreement is in writing and can be explained in English, ChiShona or isiNdebele before signing; the interest and the fees together never pass the Reserve Bank's limit and are shown as a rate per month and per year; the rate, fees and period cannot be changed without the customer's agreement (the Microfinance Act treats a one-sided change as void); early repayment is allowed with interest only to the day of settlement; no collection visit to a home or workplace without consent, no holding of bank cards or post-dated cheques, no taking belongings without a court order; interest and charges stop at the capital owed. *Please add the collection procedure and the notice before recovery action (a 14-day notice was mentioned in the research and could not be confirmed)* |
| Terms 9 and 10, cards and merchants | Tatmaq's own closed-loop QR card, not a Visa or Mastercard; the customer's PIN authorises every payment; the merchant pays the charge; each side accepts the terms before a first card or first payment (built, and recorded) |
| Terms 11, charges and taxes | Charges are described as "at most what the Reserve Bank allows". Counsel and the accountant to confirm VAT and the transfer tax wording |
| Terms 17, complaints | The timetable promised: acknowledgement at once, an officer named, an answer in ten working days, an update at least every seven days, and the way to the Reserve Bank. It matches what the software enforces (a test fails if they diverge) |
| Terms 18, changes | 30 days' notice of changes that matter, the right to close the account if they are not accepted, and no change to a loan's rate, fees or period without agreement |
| Privacy 5, "Where it is kept: outside Zimbabwe" | Names the database region (the European Union, Ireland, as the live project is set up), the hosting network (Vercel) and email (Google). **If any provider or region changes, this paragraph must change.** Counsel to confirm the notification to POTRAZ before the transfer and the written agreements with each provider |
| Privacy 7, how long we keep it | Seven years after an account closes for financial records and identity documents, up to ten for card payment records, complaint records with them. Confirm against the Companies Act, the Financial Intelligence Unit rules and the Reserve Bank's two-year minimum for complaint records |

**Not yet in the drafts, for counsel to decide**

* **ChiShona and isiNdebele.** The Code of Conduct expects agreements to be available in the customer's language. The terms promise that a loan agreement can be read out and explained in either language, but the written text is English only; translations should be made by someone qualified and then published like any other version.
* **A cooling-off period.** The Consumer Protection Act [Chapter 14:44], section 53, is understood to give a seven-day cooling-off period for electronic transactions. The drafts do **not** promise one, because it is not clear how it applies to a bank account or a loan already paid out. *Does it apply, and what should the terms say?*
* **Unfair terms.** Section 41 of the same Act. A test rejects wording the Act names as unfair ("no refund") but cannot judge the rest.

### A4. Loans: the ceiling and what counts toward it

* **Rule used.** The Reserve Bank's ceiling on what a microfinance lender may charge is **10% a month, interest and every fee together** (researched; confirm it is current for deposit-taking institutions). The software measures the **all-in monthly cost**: the rate at which the instalments repay the money the customer actually received, after the admin fee is taken out. At the shortest term (three months) that is 9.20% for private-sector salary loans and 9.45% for civil service; longer terms cost less. It refuses a price over the ceiling at any term it offers.
* **Decisions for counsel.** Whether any other charge (insurance, a late fee, a collection cost) would count toward the same 10%; none is charged today (the late fee is zero). Whether the 3% admin fee is a fee for the purposes of the Act. Whether an early repayment may carry any charge (none is charged, and the terms say interest stops on the day of settlement).

### A5. Complaints

The software follows the Reserve Bank's Consumer Protection Framework (1-2017/BSD): written acknowledgement within 48 hours (here, at once), a named officer, an answer in ten working days, updates at least every seven days if it takes longer, the outcome in writing with the right to go to the Reserve Bank (the Director, Bank Supervision Division, 80 Samora Machel Avenue, Harare) or the courts, records kept at least two years, and a quarterly return within 14 days of the quarter's end (a report). *Please confirm the timetable, name the complaints officer, and approve the written procedure that goes with it.*

### A6. Data protection

* **Cyber and Data Protection Act and SI 155 of 2024.** A data controller must be licensed by POTRAZ (Form DP1) and name a Data Protection Officer (Form DP2); a breach is reported to POTRAZ within 24 hours and to the people affected within 72; a transfer abroad must be notified. These are a required item on the go-live checklist (`data`).
* **Questions.** Which providers are processors, and the written agreements needed with each (the database host, the web host, the email provider and, if used, the SMS provider). Whether the retention periods are right. Whether anything more must be said about automated processing (the privacy draft says eligibility is worked out from fixed rules but a person reviews and decides every loan application, and a refused customer can ask why and ask for a review).

### A7. Payments: the QR card

* **Rule used.** The Reserve Bank's retail payment guidelines say no one may issue a retail payment instrument without its authorisation, that users **and merchants** must acknowledge the terms, and that nobody may be enrolled automatically. A Tatmaq QR card is a closed-loop instrument (it can pay only approved Tatmaq merchants), but whether that is outside the Reserve Bank's authorisation requirement is a question for counsel.
* **What the software does.** Cards can be issued, printed and activated, but **paying with them is off** until a Super Administrator records the Reserve Bank's authorisation reference and confirms counsel's view; the switch refuses without both. Nobody is given a card automatically: a customer asks for it and accepts the card terms, and a merchant accepts the merchant terms before a first payment. The audit trail keeps who confirmed what.

---

## Part B. What the public pages claim

So that counsel can check each public statement. The home page's figures are read from the live tariff and nothing is hand-typed, so they cannot drift from the system.

| Page | What it says |
|---|---|
| Home | Not yet registered or licensed, planning to apply as a deposit-taking microfinance institution, and not a bank, until a licence is recorded. The best savings rate and the lowest salary-loan rate on the Rates page (and that the loan ceiling is 10% a month all-in). It does not promise free transfers (they cost 1% above US$5), and it claims no licence that is not recorded |
| Rates and charges | Every price, charge, levy and limit as the system holds them, including the smallest withdrawal |
| Complaints | How to complain and what to expect. The contact details appear only once the owner has entered them |
| Terms, Privacy | The drafts, marked as drafts until counsel's approval is recorded |

---

## Part C. For your accountant

The software holds these as **settings that are off or conservative until you confirm them**. The go-live checklist has a required item, *Tax set-up confirmed by an accountant*; it cannot be ticked by the software.

| Item | What was built | Question |
|---|---|---|
| **Intermediated money transfer tax (IMTT)** | A levy on transfers and card payments: 2% for US dollar transactions and 1.5% for ZiG, paid by the sender, nothing on US$5 or less, capped at US$10,150, moving between a customer's own accounts exempt. Collected into account **2300 Levies and taxes payable**, never counted as income. **Off** | Does it apply to transfers between customers of a microfinance institution, and to card payments? Who remits (the report **Banking charges** lists what is held), and by when (the 10th of the following month was found)? |
| **Tax on savings interest** | Held back from interest paid, shown on the statement, posted to 2300. Rate 15%, individuals only. **Off** | Is Tatmaq required to withhold, at what rate, for which customers, and which exemptions apply (for example people aged 55 and over on a first amount of interest; *unverified*)? |
| **VAT on charges** | Charges are shown as the customer pays them; VAT is not added separately | Are Tatmaq's fees VAT-able (15.5% was found), and is interest exempt? If so, how should an invoice or receipt show it? |
| **Cost assumptions** | The pricing review uses estimates: a one-time code text US$0.04, systems US$0.01 a transaction, verifying a deposit US$0.40, paying out a withdrawal US$0.60, a physical card US$3.00, setting up a loan US$3.00, servicing a loan US$0.75 a month, the money lent costing 12% a year, 5% of the amount lent never repaid, and at least US$0.50 profit on every loan | Replace each with your own figures under **Pricing and profit**; the page recalculates, and the break-even sizes move with them |
| **Deposit Protection Corporation** | A required item (deposit-taking licences). No premium or cover figure is printed | Premium and basis |
| **Capital and liquidity** | The fund page tracks lending against own capital and liquidity against the 30% legal minimum | Confirm the minimum capital and the liquidity rule for the licence |
| **Provisioning** | 1% current, 5% for 1 to 30 days late, 20% for 31 to 60, 50% for 61 to 90, 100% beyond 90 | Agree with your auditor |

**Why prices are what they are.** The old prices (4% and 5% a month, a US$20 smallest loan, withdrawals at 1% after two free) lost money on small loans and small withdrawals once the cost of making and collecting them is counted. The loan prices are now 7.50% and 7.75% a month plus a 3% fee (9.20% and 9.45% all-in at the shortest term, under the 10% ceiling), withdrawals 2%, transfers 1%, merchant payments 1.5%. Deposits and balance enquiries are free by law and cost Tatmaq money; the earning prices pay for them.

---

## Part D. For the owner: what only you can fill in

1. **Contact details** (Settings, Contact details): email, phone and office address (a required go-live item). Nothing is shown to the public until then, and nothing is invented.
2. **POTRAZ data controller licence and the Data Protection Officer's name** (Go live).
3. **The Reserve Bank's authorisation reference for the QR card** (Go live), before payments are switched on under Cards.
4. **The accountant's confirmation of the tax set-up** (Go live), then, if they advise, the transfer tax and the tax on savings interest (Charges and limits, Government levies).
5. **Counsel's approved terms and privacy notice** (Go live), then registration can be opened.
6. **The complaints officer's name** and the written complaints procedure, for staff.
7. **Cost assumptions** (Pricing and profit).
8. **The domain** the site will use (set `PUBLIC_URL` before printing QR cards) and the name question in A1.
9. The licence, legal advice, safeguarding account, anti-money-laundering officer and policy, Deposit Protection Corporation reference and the backup restore drill, as the rest of the Go live checklist asks.
