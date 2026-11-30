# Deploying Tatmaq: GitHub, Supabase and Vercel

This takes about an hour the first time. You need no server and no command line, apart from one optional step. At the end you have Tatmaq running online at your own web address, with its database in Supabase, and **customer money locked** until you complete the go-live steps described at the end.

> **What "online" means here.** A new installation starts in **set-up mode**. It is the real system with a real database: people can register, upload documents and be verified, and your staff can configure products, charges and limits. But no deposit, withdrawal, transfer or loan can happen, and the database itself refuses to record one. Going live is a deliberate step taken by two Super Administrators once the licence, the safeguarding account and the other evidence are recorded in the app (**Go live** page). Nothing is a demo any more: there is no demo data, no demo sign-ins and no simulated SMS.

## What you need

| | |
|---|---|
| A **GitHub** account | Holds the code. Use a **private** repository. |
| A **Supabase** account | Holds the database. |
| A **Vercel** account | Runs the website and the API. |
| An **email service** | Customers receive their sign-in codes by email. Any SMTP provider works (Brevo, Resend, Zoho, Mailgun, Gmail with an app password). SMS through Twilio is optional. |
| A phone with an **authenticator app** | Every staff member signs in with one (Google Authenticator, Microsoft Authenticator, Authy...). |
| A password manager | The secrets below must be kept safe, and one of them can never be recovered if lost. |

**Plans.** Vercel's free *Hobby* plan is for personal, non-commercial projects, so a business should use a paid plan (Pro). Supabase's free plan pauses a project after a week of inactivity and has no backups; for real customers use a paid plan. Check the providers' current terms and prices.

## Step 1. Put the code on GitHub

1. Unzip the folder you were given. It holds **254 files**.
2. On GitHub choose **New repository**, name it (for example `tatmaq-bank`) and choose **Private**. Customer-facing code and, later, backup files belong in a private repository. (If it was created public, change it under **Settings → General → Danger Zone → Change visibility**.)
3. Get **every** file into it. **Read the warning below first.**
4. Do **not** upload a `.env` file or any file holding passwords. There is none in the zip, and `.gitignore` keeps it that way.

> **GitHub's website accepts at most 100 files in one upload, and it stops at 100 without telling you.** A repository that looks fine can be missing whole folders, and the build then fails with `Could not resolve ".../server/src/vercel.ts"` or `[check] FAILED: N files the build needs are not in this repository`. Use one of these:
>
> * **Safest: GitHub Desktop** (free, from `desktop.github.com`). Choose **File → Clone repository** and pick your new repository, copy all the unzipped files into the folder it creates (including the hidden `.github` folder), then in GitHub Desktop write a summary such as "Add Tatmaq", choose **Commit to main**, then **Push origin**. There is no file limit.
> * **Only a browser:** on the repository page choose **Add file → Upload files** and drag in **a few folders at a time**, keeping each batch under 100 files: for example first `server/src/services` and `server/tests`, then the rest of `server`, then everything else. Commit after each batch.
>
> The hidden `.github` folder (the automatic tests and the nightly backup) is easy to miss: on Windows turn on **View → Show hidden items**; on a Mac press **Cmd+Shift+.** in Finder. If you would rather add it later, use **Add file → Create new file**, type `.github/workflows/backup.yml` as the name and paste the file's text.
>
> When you are done, open `server/src/vercel.ts` on GitHub to confirm the `server` folder is there. The build also checks for you: its log starts with `[check] all 253 files of the project are present`, or lists exactly what is missing. Only the automatic tests, the browser checks, the documents and `.github` may be left out without stopping the build; a note says so.

`api/index.mjs` is the whole server in one file. It is generated from the code (`npm run build:api`) and committed on purpose, so Vercel finds it. If you ever change the server code, rebuild it before you commit (the check on GitHub fails if you forget). If you add or remove files, run `node scripts/check-upload.mjs --update` and commit `scripts/manifest.txt`.

## Step 2. Create the database in Supabase

1. **New project.** Choose a strong database password and save it in your password manager. Choose the region closest to your customers (South Africa, Cape Town, if offered).
2. When it is ready, click **Connect** at the top of the project. You need two connection strings. Replace `[YOUR-PASSWORD]` in each with your real password. If the password contains characters such as `@`, `/`, `#` or `?`, change the password to letters and numbers only: it is much simpler than encoding them.
   * **Transaction pooler** (port **6543**) is `DATABASE_URL`. The website uses this one.
   * **Session pooler** (port **5432**, on the same pooler host) is `DATABASE_SESSION_URL`. Database updates and backups use this one.
3. Optional but recommended: in **Project Settings → Database → SSL configuration** download the certificate. Its text becomes `DATABASE_CA_CERT`, which lets Tatmaq verify it is really talking to your database, not just encrypt the connection.
4. In **Project Settings → Data API** (or **API**), turn the Data API off, or remove `public` from the exposed schemas. Tatmaq does not use it. The tables are already closed to it (row level security is switched on for every table and the public roles have no access), so this is a second lock rather than the only one. Supabase's security advisor will list "RLS enabled, no policy" for each table: that is intended.

## Step 3. Make the secrets

Tatmaq refuses to run without these. The easiest way needs no tools at all: once the site is deployed (Step 4), its setup page shows a **Make my secret values** button. It makes all six in your own browser (nothing is sent anywhere) and has one button that copies them as six lines you can paste into Vercel in one go. You can also make them on any computer with Node installed: `npm install`, then `npm run keys`. Or use your password manager's generator: 64 hexadecimal characters for the two `*_KEY` values and the two peppers, and 32 or more random characters for the others.

| Name | What it is | Keep in mind |
|---|---|---|
| `SESSION_PEPPER` | secures sign-in sessions | 32+ characters |
| `PIN_PEPPER` | strengthens stored transaction PINs | 32+ characters |
| `DOC_ENCRYPTION_KEY` | encrypts every stored document | 64 hex characters. **If you lose it, stored documents can never be opened again.** Keep a copy somewhere else. |
| `BACKUP_ENCRYPTION_KEY` | encrypts backups | 64 hex characters. Keep it apart from the backups. |
| `SETUP_TOKEN` | lets you run first-time setup | 24+ characters. You remove it afterwards. |
| `CRON_SECRET` | lets Vercel run the nightly job | random |

Save all six in your password manager now. Never put them in GitHub, in a chat or in an email.

In Vercel's **Environment Variables** page you can click into the first **Key** box and paste all six `NAME=value` lines at once: Vercel splits them into six variables.

## Step 4. Deploy on Vercel

1. In Vercel choose **Add New → Project** and import the GitHub repository. Vercel reads `vercel.json`, so leave the framework as **Other** and do not change the build settings.
2. Open **Environment Variables** and add the following, for **Production only**. A preview deployment of some other branch then has no database and shows only the setup page, which is what you want: code that has not been released must never run against live customer data.

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | the Transaction pooler string |
   | `DATABASE_SESSION_URL` | the Session pooler string |
   | `DATABASE_CA_CERT` | the certificate text (optional) |
   | `SESSION_PEPPER`, `PIN_PEPPER`, `DOC_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY` | from Step 3 |
   | `SETUP_TOKEN`, `CRON_SECRET` | from Step 3 |
   | `SMTP_URL` and `MAIL_FROM` | your email service (see Step 6) |
   | `PUBLIC_URL` | your site's address, once you know it (optional) |
   | `VITE_DEFAULT_DISPLAY` | `classic` or `executive`: the look first-time visitors see (optional; Executive if left out). Everyone can switch with the Display control, and their choice is remembered on their own device. It is applied when the site is built, so redeploy after changing it. |

   **Do not set `NODE_ENV`.** Vercel sets it itself, and setting it by hand stops the build from installing what it needs.
3. Choose **Deploy**. The build prepares the web app, builds the server bundle, and, because this is a production build, applies the database schema and the starting data to your Supabase database. In the build log you should see `[prepare] new installation: SETUP mode`.
4. In **Project Settings → Functions**, set the **Function Region** to the one nearest your Supabase region (for Cape Town, `cpt1`). Redeploy once so it takes effect. This makes every page noticeably faster.

If the build fails at `[prepare]`, the log says why (almost always a wrong connection string or password). Fix the variable and redeploy. To deploy without touching the database, add `SKIP_DATABASE_PREPARE=1`, then apply updates yourself with `npm run migrate` from your computer.

## Step 5. First-run setup

1. Open your site. A new deployment shows the **Set up Tatmaq** page instead of the website. It checks the settings and tells you if anything is missing.
2. Enter the `SETUP_TOKEN`. If the database is not prepared yet it prepares it now (the build normally has done this already).
3. Create the first **Super Administrator**: name, email, mobile number and a password you choose (a long phrase is best).
4. Sign in as that person. Tatmaq shows a QR code: scan it with the authenticator app, enter the 6 digit code, and **save the ten recovery codes** it then shows (they appear only once). Then choose your transaction PIN.
5. In Vercel, **delete `SETUP_TOKEN`** and redeploy. It is not needed again, and without it nobody can reach the setup page.

Lost the phone and the recovery codes? Another Super Administrator can reset your authenticator from **Staff and roles**. If you are the only one, run `npm run reset-mfa -- --email you@example.com` with the same `DATABASE_URL` set on your computer.

## Step 6. Email for sign-in codes

A customer signing in from a new device, and anyone resetting a password, gets a 6 digit code by email. Without an email service nobody can verify a sign-in, and registration cannot be opened.

1. Create an account with an SMTP email provider and verify your sending domain (add the SPF and DKIM records they give you, or messages land in spam).
2. Set `SMTP_URL` to the provider's URL, for example `smtps://username:password@smtp.example.com:465`, and `MAIL_FROM` to something like `Tatmaq <no-reply@your-domain.example>`. Redeploy.
3. Optional SMS through Twilio: set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM` (or `TWILIO_MESSAGING_SERVICE_SID`). When both exist, customers with a phone number receive codes by SMS.

Check **System health** in the admin portal: it shows what messages are delivered by, and how many are waiting or failed.

## Step 7. The nightly job and backups

* **Nightly job.** `vercel.json` asks Vercel to call `/api/cron/daily` at 22:05 UTC (00:05 in Harare). It closes the business day (interest, maturities, loan housekeeping, reconciliation matching), retries undelivered messages and tidies expired codes. It works because `CRON_SECRET` is set. **System health** shows when it last ran and has a **Run end of day now** button if you ever need it.
* **Backups.** A serverless host has no disk and no database tools, so backups run in GitHub instead. In the repository open **Settings → Secrets and variables → Actions** and add the secrets `DATABASE_URL`, `DATABASE_SESSION_URL` and `BACKUP_ENCRYPTION_KEY` (the same values as in Vercel). Then open **Actions → Backups → Run workflow** once. Each night after that it dumps the database, encrypts it, proves it can be restored, records the result in Tatmaq (**System health** shows it), and keeps the encrypted file as a downloadable artifact for 30 days (set the repository variable `BACKUP_RETENTION_DAYS` to change that). Use a private repository. Supabase's own daily backups on a paid plan are a useful second copy.
* **Practise a restore.** Download a backup artifact, and into an empty scratch database run `npm run backup:restore -- --file <the file> --target-url <that database's URL>` with `BACKUP_ENCRYPTION_KEY` set. Check the customers and balances match, then record the date on the **Go live** page. A backup nobody has restored is a hope.

## Step 8. Configure the business, then go live

Sign in as the Super Administrator and open **Go live**. The checklist has three parts: **Authorisation**, **Operations** and **Platform**. The Platform items are checked by the system itself and turn green on their own (two Super Administrators with authenticators, every staff member enrolled, email configured, nightly job ran, a verified backup, database closed to the public API, encrypted connection). The rest you record as you obtain it:

1. **Add a second Super Administrator** under **Staff and roles**. Going live needs two different people.
2. **Fill in your contact details** under **Settings, Contact details**: an email address, a phone number and your office address. The home page, the complaints page and the privacy notice show them, and show nothing until you fill them in. They are a required item, because customers must be able to reach you and the Reserve Bank expects complaints to be easy to make.
3. **Review the prices, products, charges and limits** (**Pricing and profit**, Savings, **Charges and limits**, Settings) and tick that you have approved them. The starting values are defaults, not approved policy. **Pricing and profit** shows what every loan and every charge earns after what it costs; the cost figures behind it are estimates, so replace them with your own first. Loan prices are held under the Reserve Bank's ceiling of 10% a month (interest and every fee together) and the system refuses a price over it, or one under which a loan would lose money. Changes to a price need a second Super Administrator's approval.
4. **Customer terms and privacy notice.** Take counsel's approved wording, paste it into **Customer terms and privacy notice** on the Go live page (the built-in text is a plain-language draft for your lawyers to correct; `docs/counsel-and-accountant-pack.md` lists what they should look at), give it the version name counsel used, and publish it. Then record counsel's approval of that version. Registration cannot be opened to the public until this is done, so nobody ever accepts a draft.
5. **Record the evidence**: licence type and reference (or the licensed partner and the date of your signed agreement), the written legal advice, the **safeguarding account** for customer money and the bank's letter confirming it, the AML/CFT officer and policy, the Deposit Protection Corporation reference if you take deposits, the **POTRAZ data controller licence and the name of your Data Protection Officer**, your **accountant's confirmation of the tax set-up** (the transfer tax and the tax on savings interest are switched off until then), and the date a restore was proven. The Reserve Bank's authorisation reference for the QR card is recorded here too; it is not needed to go live, but card payments cannot be switched on without it.
6. **Open registration.** From now on people can apply and be verified. No money moves.
7. When every required item is done, one Super Administrator uses **Request to go live**: they sign a statement with their name, PIN and an authenticator code. A **different** Super Administrator then approves it in **Approvals**, with their own PIN and authenticator code. The system checks everything again at that moment. The database itself will not change the mode without that approval, and once live it cannot be switched back.

### What happens when you go live

Customer money starts moving as soon as the second person approves. Deposits are made by bank transfer to the safeguarding account (customers are shown the account and their payment reference) or in cash at your office; staff verify each one. Withdrawals by bank or mobile wallet are paid by your staff from the safeguarding account, who then record the bank's reference; the **Reconciliation** page imports your bank's statement (a CSV) and matches it to the ledger by the reference. All of that works with no payment partner. A payment partner, a Visa or Mastercard issuer or SMS can be added later without changing the banking logic. Tatmaq's own QR cards need no partner: customers can have them from the first day, and **paying with them stays off until a Super Administrator switches it on** (**Admin > Cards**) and approves each merchant on their customer page. The licence type you record decides whether Tatmaq may lend and pay deposit interest.

**Printing QR cards.** Staff with the card permission print a card from **Admin > Cards** (a PDF with the front and the back, in the standard card size, ready for a card printer). The QR holds your site's address followed by the card's code, so set `PUBLIC_URL` to your final domain before printing; if the domain ever changes, printed cards still work for payments, because only the code is read. Print on blank PVC card stock at 300 dpi or better, and test a printed card with the phones your merchants will use before handing out any.

### A note about responsibility

The Go live page records what **you** attest. It cannot check a licence number, a bank letter or a lawyer's opinion, and it does not replace any of them. Taking deposits without the authorisation your country requires is unlawful and puts customers' money at risk. The two-person gate, the evidence trail and the locked set-up mode exist so that this step is taken deliberately and with the right people in the room. Have counsel review the terms, the safeguarding arrangement and your licence position before you approve.

## Day-to-day

* **Updates.** Change the code on GitHub and Vercel redeploys. Production builds apply any new database updates automatically before the new version goes live. Branch (preview) builds never touch the database.
* **Roll back.** In Vercel choose an older deployment and **Promote to Production**. Database updates only add things, so an older version keeps working.
* **System health** (admin portal) shows the mode, the nightly job, backups, message delivery and database protection at a glance.
* **Complaints** (admin portal): someone with the complaints permission checks the desk every working day. The nightly job warns staff of complaints that are overdue or have nobody handling them, and sends the customer a holding message on one that has gone quiet. The Reserve Bank's quarterly return is the **Complaints return** report.
* **Pricing and profit** (admin portal): review it whenever a cost, a rate or a fee changes. It shows what each loan and each charge earns, the sizes below which a transaction costs more than it earns, and refuses a price that breaks the Reserve Bank's ceiling.
* **Audit trail** records every administrative action and can be verified from the admin portal.
* **Costs to watch.** Vercel and Supabase plan limits, your email provider's quota, and SMS credit if you use it.

## Troubleshooting

| What you see | What it means |
|---|---|
| The site shows **Set up Tatmaq** with a list of settings | Those environment variables are missing or invalid. Add them in Vercel and redeploy. |
| **The database cannot be reached** | Check `DATABASE_URL` is the *pooler* string (port 6543) and the password is right. The direct connection (`db.<ref>.supabase.co`) is IPv6 only and will not work from Vercel. |
| **This database holds demo data** | You pointed the site at a demo database. Use a new, empty Supabase project. |
| Build fails with `Could not resolve ".../server/src/vercel.ts"`, or `[check] FAILED: N files the build needs are not in this repository` | The upload to GitHub is incomplete (the website stops at 100 files). Add the missing files, see Step 1. |
| Build fails with `vercel.json must rewrite /api/... to /api/index` | `vercel.json` lost its first rewrite, the one that sends every `/api/...` address to the server. Restore the file from the project: its `rewrites` list has two rules, the `/api/(.*)` one first. Without it Vercel would answer 404 to every sign-in and every action. |
| Build fails at `[prepare]` | Read the line below it; usually a wrong `DATABASE_SESSION_URL`. Use the Session pooler string (port 5432). |
| **N database updates are waiting** | A new version needs a schema change and the build did not apply it. Open the setup page and enter `SETUP_TOKEN`, or run `npm run migrate` with the same `DATABASE_URL`. |
| No sign-in code arrives | Check **System health → Messages** for failures, your provider's logs and your spam folder, and that your domain's SPF and DKIM records are set. |
| End of day never ran | `CRON_SECRET` is not set in Vercel, or the plan does not allow the schedule. Press **Run end of day now** and fix the cause. |
| An upload is refused | Files are limited to 4 MB (the host's request limit). Ask for a smaller photo or a PDF. |
| Everything is slow | Set Vercel's Function Region next to your Supabase region (Step 4). |

## Reference: environment variables

See `.env.example` for the full list with comments. The ones that matter in production are `DATABASE_URL`, `DATABASE_SESSION_URL`, `DATABASE_CA_CERT`, `SESSION_PEPPER`, `PIN_PEPPER`, `DOC_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY`, `SETUP_TOKEN` (only during setup), `CRON_SECRET`, `SMTP_URL`, `MAIL_FROM`, and optionally `TWILIO_*`, `PUBLIC_URL`, `SESSION_IDLE_MINUTES`, `SKIP_DATABASE_PREPARE`.

## Trying the production build on your own computer

```bash
npm install
npm run build:vercel-local        # the web app and the single-file server bundle
# set DATABASE_URL (an empty database), the secrets from `npm run keys`, SETUP_TOKEN, NODE_ENV=production
npm run preview:vercel            # http://localhost:3100, served the way Vercel serves it
```

For a long-running server instead of Vercel (a VM or a container), `npm run build && npm start` works with the same variables: it applies database updates when it starts and runs the nightly job and backups on a timer.
