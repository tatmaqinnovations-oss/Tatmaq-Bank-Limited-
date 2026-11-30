# Browser checks

Playwright scripts that drive the real web app the way people do and check what happens, including balances read back from the API.

| Script | What it covers |
|---|---|
| `landing.mjs` | The first page, judged by measurement at six screen widths in both displays: every block on the centre line (within one pixel), equal margins, one shared left and right edge for the header and every card grid, equal-width cards and equal-height rows, no headline left with a lone word, nothing running off the side. It also reads what the page says: it never claims to be a bank, claims a licence only if one is recorded, and shows the same savings and loan rates as the Rates and charges page. Needs no sign-in and changes nothing |
| `tour.mjs` | Every public, customer and admin page at desktop and phone width (no console errors, no failed requests, no sideways scrolling on a phone), plus all 15 reports |
| `blueprint.mjs` | The blueprint's visible requirements: both dashboards, the eight customer actions, period summary, interest details, loan statement, generated documents, card replacement, public terms and privacy, customer transfers and account view for staff, settlement monitoring, an encrypted backup, an overdraft raised by one person and approved by another, and a role change approved by a second Super Administrator |
| `money-flows.mjs` | A small transfer (PIN only, no charge), a large one (PIN plus one-time code, with its 1% charge), a deposit that is only credited after confirmation, a withdrawal under the smallest (refused, with the reason) and one above it (paid out, with its 2% charge). Balances are checked to the cent |
| `qrcard.mjs` | Tatmaq QR cards: the cardholder's card and its QR (decoded from the screen), a merchant taking payments by typing the code and by scanning with a fake camera, the customer's own PIN, a wrong PIN, an unknown card and an over-limit payment, staff printing the card (the QR is decoded from the printed PDF too), stopping and re-allowing a merchant, and what a stranger sees when they scan a card. Balances are checked to the cent. Reading the PDF needs poppler (`pdftoppm`, `pdftotext`) |
| `complaints.mjs` | Complaints through the real screens: the public page that explains them, a customer making one and being told at once the date an answer is due, an officer taking it, updating it (the customer sees the update, never the internal note) and answering it, the customer reading the written answer with the way to the Reserve Bank, staff writing down a complaint made in person, and the quarterly return counting it |
| `pricing.mjs` | Pricing and profit: every loan price lawful (all-in under the 10% ceiling at every term) and every example loan profitable, no charge losing money, a price over the ceiling and a price that loses money refused with the reason, a lawful change sent to a second Super Administrator who rejects it, a cost assumption changed and put back (the page recalculates), the levies and the tax on savings interest present and off, and contact details appearing on the public pages once filled in and vanishing when cleared |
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

Set `TATMAQ_URL` to test another address. Screenshots are written to `e2e/shots/`. `blueprint`, `money-flows`, `qrcard`, `complaints`, `pricing`, `staff-workflow` and `self-service` change demo data (`pricing` puts back what it changes), so re-seed before running them again. `landing` and `tour` change nothing. Do not run them against anything but a demo database.
