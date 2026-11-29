# Browser checks

Playwright scripts that drive the real web app the way people do and check what happens, including balances read back from the API.

| Script | What it covers |
|---|---|
| `tour.mjs` | Every public, customer and admin page at desktop and phone width (no console errors, no failed requests, no sideways scrolling on a phone), plus all 14 reports |
| `blueprint.mjs` | The blueprint's visible requirements: both dashboards, the eight customer actions, period summary, interest details, loan statement, generated documents, card replacement, public terms and privacy, customer transfers and account view for staff, settlement monitoring, an encrypted backup, an overdraft raised by one person and approved by another, and a role change approved by a second Super Administrator |
| `money-flows.mjs` | A small transfer (PIN only), a large one (PIN plus one-time code), a deposit that is only credited after confirmation, a withdrawal. Balances are checked to the cent |
| `qrcard.mjs` | Tatmaq QR cards: the cardholder's card and its QR (decoded from the screen), a merchant taking payments by typing the code and by scanning with a fake camera, the customer's own PIN, a wrong PIN, an unknown card and an over-limit payment, staff printing the card (the QR is decoded from the printed PDF too), stopping and re-allowing a merchant, and what a stranger sees when they scan a card. Balances are checked to the cent. Reading the PDF needs poppler (`pdftoppm`, `pdftotext`) |
| `staff-workflow.mjs` | Onboarding an applicant, a two-person approval, and a loan from credit review to payout with a different staff member at each controlled step, customer e-signature on a phone, forced PIN at first sign-in |
| `self-service.mjs` | Registering through the form, the restricted applicant experience, forgotten password |
| `online.mjs` | **Not part of `npm run e2e`.** The online installation, against an empty database and the single-file production bundle served the way Vercel serves it: first-run setup, authenticator enrolment and recovery codes, a second administrator, the go-live checklist and counsel's published terms, locked customer money, registration with emailed codes, the two-person go-live, then manual settlement (deposit instructions, verification, bank payout, CSV statement import and matching). See the comment at the top of the file for how to start it |

## Run

```bash
npm install
npx playwright install chromium          # once; on Linux also: sudo npx playwright install-deps chromium
npm run seed:demo -- --reset             # the workflow scripts rely on the seeded data
npm start                                # keep it running
npm run e2e                              # or: node e2e/tour.mjs
```

Set `TATMAQ_URL` to test another address. Screenshots are written to `e2e/shots/`. `blueprint`, `money-flows`, `qrcard`, `staff-workflow` and `self-service` change demo data, so re-seed before running them again. Do not run them against anything but a demo database.
