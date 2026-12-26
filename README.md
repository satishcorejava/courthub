# CourtHub on React + Express + Spring Boot + PostgreSQL

```
Browser ──► frontend/ (React, Vite)
              │  /api
              ▼
            bff/ (Node.js + Express gateway, port 4000)
              │  session cookie → Bearer token, rate limits, CSRF check, security headers, + X-Internal-Key
              ▼
            backend/ (Spring Boot 3, Java 21, port 8080, local only)
              │  business rules, live updates (SSE), scheduled jobs, Flyway migrations
              ▼
            PostgreSQL
```

The original all-in-one Node prototype was removed from the repository; it is kept in history under the git tag
`prototype-final` (`git checkout prototype-final` to look at it).

## Build status

| Phase | Scope | Status |
|---|---|---|
| 1 | Foundation, sign-in, customer ordering, cart, test payments, live order tracking, kitchen screen, pickup board, branded sites | Done |
| 2 | Owner admin (dashboard with setup checklist, stalls, menu, orders, staff, branding, settings), platform admin, self-service sign-up with free trial | Done |
| 3 | Razorpay payments, webhooks and refunds; SMS/WhatsApp alerts (Twilio); email (Resend: invitations, password reset, email confirmation, billing); subscription billing with trial, grace period and reminders | Done |
| — | Menu in Telugu, Tamil, Hindi and Kannada (owner translations, phonetic typing, customer page in all five languages) | Done |
| — | Counter billing: Staff → Counter (and a Cashier role) for walk-in sales paid by cash, UPI or card, change, UPI QR for the exact amount, 80 mm receipts, phone orders paid at the counter, daily closing report | Done |
| — | Item photos: upload on the Menu tab (resized in the browser to 640×480), shown on the Counter and the customer page; dish icons when there is no photo | Done |
| — | Classic counter mode: item numbers (stall 1 → 101…, editable on the Menu tab), small numbered tiles, keypad with qty × number, keyboard entry; Pictures mode kept for touch screens | Done |
| — | Counter terminal redesign (stall list, numbered item grid, bill with keypad, separate pay step: F9 pay, F1–F3 method, Enter confirm) and kiosk mode at /staff/kiosk (full screen, no menus, screen kept awake, clock, offline warning) | Done |
| — | Self-order kiosk for customers at /kiosk/<slug>: welcome screen, 5 languages, picture menu, review, token number; orders held from kitchens until paid at the Counter, expire after 30 min unpaid; resets when left alone; optional token slip; launched from Settings (signs the device out) | Done |
| — | Item edit form (number, name, description, price, veg, available; all-or-nothing save) and custom item number series per stall (Stalls tab → Numbers: e.g. 1001–1099, no overlaps between stalls, optional renumber of the stall's items, back to the default hundred) | Done |
| — | Table service (on by default for restaurants, switch on the Tables tab): tables by area with printable A4 QR stickers; Waiter role; live Floor screen (free / seated / in the kitchen / food ready / served, timers, guest calls); rounds sent to the kitchen screens as tickets with table and round; guest QR page /t/<code> in 5 languages (order, see the bill, call waiter, ask for bill) with staff confirmation of guest orders; void lines, served, move and merge tables, discount (owner/cashier), printed bill, settle in one or split payments; closing report counts each payment part | Done |
| — | Table bookings: staff take bookings (Bookings tab: day list and by-table timeline, clash checks per table, confirm / no-show / cancel / restore); arrivals shown on the Floor and seated in one tap (opens the table's bill); online booking page /book/<business> in 5 languages with opening hours, table time, notice and party-size limits, smallest free table assigned, optional staff confirmation; guest link /r/<code> to see or cancel; SMS/WhatsApp confirmation, cancellation and reminder messages | Done |
| — | GST-ready bills: Simple tax or GST mode with GSTIN (checked) and registered name on a TAX INVOICE; a GST rate per item (0/5/12/18/28%), CGST + SGST split per rate; prices with or without tax included; service charge on table bills; per-item packaging on parcel and online orders; round-off; tax by rate and charges in the day report. The browser and the server use the same calculation | Done |
| — | Sizes and add-ons: option groups per item (e.g. Size: must pick one; Extras: up to 3) with priced choices that can be marked sold out; picked on the counter, the Floor, the online order page, the self-order kiosk and the table QR page; priced and checked on the server; shown on kitchen tickets, bills and receipts | Done |
| — | Cash drawer shifts: open with a float, cash in / cash out with a reason, close by counting notes and coins (or a total); cashiers count blind, owners see what the drawer should hold; over/short and a printable Z-report per shift; shift history on the closing report | Done |
| — | Counter UPI that confirms itself: a one-time Razorpay QR for the exact amount; the sale reaches the kitchen only once paid (Razorpay webhook, or the counter checking every 3 seconds); cancel to pay another way, or mark paid with the UPI reference; a test QR in development. Needs Razorpay connected, otherwise the business's own UPI QR with staff confirming as before | Done |
| — | Table bills by UPI QR on the Floor: the bill's UPI part (whole or one share of a split) gets a one-time QR; the bill settles by itself once paid, with its cash/card parts; if the bill changed meanwhile the UPI counts as received and staff settle the rest | Done |
| — | Menu categories (phase 1): the owner's own sections (Starters, Mains…), separate from kitchen stations. Add, rename with an icon, translate, order by drag or ↑ ↓ keys, order the items inside, move several items at once, and a "sold out today" switch for a whole section (those items cannot be ordered). Delete only when empty. Food court categories belong to one stall. The upgrade (V14) made one category per station, so menus looked the same on day one. The customer page and table QR page show section headings with chips that follow the scroll; the counter rail, kiosk and Floor chips list categories. Kitchens, tickets, reports and item numbers stay per station | Done |
| — | Menu categories (phase 2): per category, where it shows (ordering page, kiosk, tables, counter) and when it is served (days plus up to 3 time windows, past midnight allowed, in the business's time zone). Outside its hours guests don't see it and can't order it; the counter and Floor show it greyed and can still sell it. A photo or colour for its kiosk button and section heading. Enforced when an order is priced, not only on screen | Done |
| — | Menu categories (phase 3): an automatic 🔥 Popular section (top sellers of the last 14 days, paid orders, worked out once a day; at least 3 items) shown first on the ordering page, table QR page and kiosk, with an owner on/off switch; a suggested category when adding an item, from dish keywords ("Gulab jamun" → Desserts, "Masala dosa" → Tiffins), confirmed with one tap or offering to create it; and 8 ready-made category templates (tiffins, beverages, desserts, starters, Indo-Chinese, main course, breads, biryani & rice) whose items the owner keeps, prices and adds in one go | Done |
| — | Plans and add-ons (phase 1): 10 sellable features (table service, kiosk, bookings, self-confirming UPI, sizes and add-ons, cash shifts, menu languages, smart menu, SMS and WhatsApp alerts, own brand and web address), each with a monthly price. Each plan includes some (V17 plan_features); the platform switches any other on for one business, paid (amount, months, payment reference; early renewals add on to the end) or free (until a date, with a reason), and stops it at once. Every API refuses a locked feature (402 FEATURE_LOCKED); owners see what it does, its price and which plans include it, and can ask for it. The platform console shows requests, add-on revenue and each business's features with full history. On upgrade, businesses kept every feature they were already using (legacy grants) | Done |
| — | Plans and add-ons (phase 2): owners try any add-on free for 14 days (once each; V18 'trial' grants) and pay for it themselves on Billing: 1, 3, 6 or 12 months (a year costs ten) as a one-time Razorpay Checkout payment (orders API; mock test window in development). Paid time bought early starts when the current paid, trial or free time ends. The platform can email a payment link instead (Razorpay payment links, 7 days; also waiting on the owner's Billing page); a paid link or order switches the add-on on once, by Checkout confirmation or the billing webhook (order.paid / payment_link.paid). Paid time keeps working for the grace days (BILLING_GRACE_DAYS) after it ends. Hourly emails: ending within 7 days (trial 3), in grace, switched off; each once per grant. Add-on payments appear in Payment history (billing_invoices.feature, months) | Done |
| — | Plans and add-ons (phase 3): the platform console has a Plans and add-ons tab. Plans are edited in a side panel (name, price, limits, add-ons included, plan card lines) with a review of the effect before saving: features gained or lost, businesses over a new limit, subscribers keeping the old price. Features a plan stops including stay free for businesses already on it (legacy grants) unless switched off. Add-ons can be renamed, repriced (new purchases only) or taken off sale (hidden from businesses without it; those with it keep and can renew). Usage limits (V19) per plan: stalls, staff accounts, tables, menu items, SMS/WhatsApp a month (empty = no limit; max_stalls 999 = none); the platform can set one business's own limit. Limits stop adding more (402 PLAN_LIMIT), never remove anything; at the message allowance texts stop for the month and owners are emailed once. Plan changes check every limit. Owners see usage meters on Billing. Every edit is in a change log | Done |
| — | Platform owner security (phase A, V20): demo data refuses to start unless PUBLIC_URL is local, and leftover demo accounts are switched off when it is off. PLATFORM_ADMIN_EMAIL creates the first platform owner once and emails a set-password link (no password in config). Owners and access tab: invite owners by email (24-hour link), switch off (signed out at once), never yourself or the last one; every other owner is emailed. Break-glass: run the server once with --break-glass=email for a 30-minute link printed on the console. Passwords: common and simple ones refused for everyone (local list); platform owners need 12+ characters without their email name or CourtHub, get 30-minute reset links, and are locked 15 minutes after 5 wrong passwords (emailed) | Done |
| — | Platform owner security (phase B, V21): two-factor sign-in required for platform owners, set up on first sign-in (nothing else works until then). Passkeys (WebAuthn via webauthn4j 0.30.3, user verification required, attestation none) and authenticator apps (TOTP, secret encrypted, each code usable once), plus 10 one-time recovery codes (hashed). A password or reset link alone never gives a platform session: a 5-minute second-step token follows. Wrong codes count toward the 15-minute lockout. Platform sessions last 8 hours at most and end after 30 idle minutes. Every platform change needs two-factor confirmed in the last 15 minutes (a Confirm it's you dialog, then the request is sent again). Owners can manage their methods and reset another owner's; break-glass also removes two-factor. Every change is emailed | Done |
| — | Customer menu polish: business cover photo (Branding tab, 1200×400, cached link), the business name shown once on its ordering page, no Sign in button for customers (a small Staff sign in link in the footer), "incl. taxes" under the cart total | Done |
| — | Customer store redesign: top panel in the business's colour or cover photo, menu as a list with photos on the right, search (any menu language) and Veg only, order sheet on phones, live order progress at the top. Shared parts in `components/StoreParts.jsx`, also used by the Branding preview | Done |
| — | Table QR page in the same design: table number in the top panel, waiter and bill calls, menu or bill, order sheet to review before sending. The menu and cart lines are shared with the store in `components/StoreMenu.jsx` | Done |
| — | Staff app for phones, tablets and computers: sidebar, slim rail or bottom bar (`components/StaffNav.jsx`), tables that turn into cards when narrow (`components/TableWrap.jsx`), menu items as a list, one-hand counter and kitchen on phones | Done |
| — | Platform console at `/console` (V23): its own sign-in that accepts only platform owners, then two-factor. Businesses (search, filters, one page each: plan, trial, entitlements, limits, managers, suspend with a reason), an entitlements grid of every business against every feature, plans that can be created, copied, taken off sale or deleted, add-ons, team, emails, and a log of every change. New owners are emailed a link to choose their password (`pages/console/`) | Done |
| — | One design for every screen: the same frame for every staff role (cashiers, waiters and kitchen staff included), shared loading, error, empty and confirm states (`frontend/src/ui.jsx`), a "Not connected" notice while live updates are down, unsaved entries kept or asked about, a pickup board made for a TV, page titles, 44px touch targets, and AA contrast in light and dark for any brand colour | Done |
| — | Security hardening (V24): sessions end on the server when you sign out, sign-in lockout for every account, two-factor for business owners (optional) and password or second step asked again (15 minutes) for payment details and owners, the internal key checked on every request however its path is written, request size limits, start-up refused with development keys or mock payments on a public `PUBLIC_URL` (`ProductionChecks`), reserved web addresses, invitations only from a confirmed email, a limit on unpaid cash orders per phone, and cash totals hidden from a cashier until the drawer is counted | Done |
| — | Installable app (PWA): each business's ordering page installs under its own name, colour and logo; the staff app, console, kiosk and pickup board install as their own apps (`bff/pwa.js` makes the manifests and icons). A service worker (`frontend/pwa/sw.js`) keeps the app's files and the public menu, so both open without a connection; orders, sales and sign-in are never stored on the device, and ordering or paying needs a connection. Staff are told when a new version is ready; the pickup board and an idle kiosk reload by themselves | Done |

## Run it (development)

Maven is unpacked in `.tools/` (not committed). Use your own Maven or add it to PATH:

```powershell
$env:Path = "D:\Hotel\.tools\apache-maven-3.9.9\bin;$env:Path"
```

1. **Backend**, with your local PostgreSQL:
   ```powershell
   cd D:\Hotel\backend; .\mvnw.cmd spring-boot:run "-Dspring-boot.run.profiles=prod,local"
   ```
   The `local` profile reads `backend/config/application-local.yml`. That file is git-ignored and holds your database
   login, demo data and the development stand-ins. `application.yml` itself holds no passwords.
   Without a profile it starts its own embedded PostgreSQL instead (data in `.data/postgres`).
2. **Gateway:** `cd D:\Hotel\bff; npm start` → http://localhost:4000 (serves the built React app)
3. **React during development:** `cd D:\Hotel\frontend; npm run dev` → http://localhost:5173 (hot reload, `/api` goes to the gateway).
   For the gateway to serve it instead: `npm run build`.

The platform team signs in at http://localhost:4000/console; businesses and their staff at http://localhost:4000/login.

Demo sign-ins (password `demo1234`): `platform@courthub.test`, `admin@metromall.test`,
`burgerbarn@metromall.test`, `admin@techpark.test`, `owner@sindus.test`. Sindu's own address: http://sindus.localhost:4000

### Your local settings file

`backend/config/application-local.yml` (git-ignored) currently signs in to PostgreSQL as `postgres`. For anything
beyond your own machine, create a dedicated login that owns only the `courthub` database and put that in the file
(or in `DATABASE_USER` / `DATABASE_PASSWORD`) instead of the superuser.

Flyway creates the tables on the backend's first start, and the demo data is added automatically.

## Tests

```powershell
cd D:\Hotel\backend; .\mvnw.cmd test
```
```powershell
cd D:\Hotel\bff; npm test
```

- **Backend (about 2 minutes):** each run starts the real backend on its own throwaway embedded
  PostgreSQL, so your database is never touched. Razorpay calls go to a fake HTTP client, so no internet or keys are needed.
  - **Unit:** secret encryption, Razorpay payment and subscription signatures, webhook parsing, phone numbers,
    email escaping, order status.
  - **API:** gateway-only access, sign-in, server-side prices, unpaid orders kept from kitchens, refunds, the
    WhatsApp "ready" alert, the Razorpay payment and webhook path, walls between businesses, branded sites, plan
    limits, invitations, password reset and change (other sessions signed out), email confirmation, subscribing and
    cancelling, ordering pausing after the trial and grace period, menu translations, and counter billing (Cashier
    role limits, cash change, phone orders paid at the counter, closing report totals, UPI ID check), and item photos (real JPEG/PNG/WebP only, 400 KB limit, versioned links), and item numbers (unique per business, auto-numbered per stall, custom series per stall with overlap and full-series checks, renumbering), and table service (seating, rounds, guest QR orders held for confirmation, voids, served, move, merge, discount, split settlement, report, QR secrecy, switched off for food courts).
- **Gateway (25 tests, under a second):** the real `server.js` in front of a fake backend.
  - **Session cookie:** HttpOnly, never visible to scripts; browser-sent credentials and internal key dropped.
  - **Requests:** JSON-only writes, webhooks passed through byte-for-byte, rate limiting, live-update streams.
  - **Pages:** security headers, React page fallback, clear error when the backend is down.
  - **Installing:** manifest and icons per business, its own web address, missing or damaged logos.

- **Phonetic typing (5 tests, same command):** `idly` → ఇడ్లీ / இட்லி / इडली / ಇಡ್ಲಿ, word list, choices, learning from saved translations.
- **Customer page translations (4 tests, `npm test` in `frontend`):** every phrase exists in Telugu, Tamil, Hindi and Kannada,
  in the right script, with the same placeholders as English.
- **Bill calculation and cart lines (9 tests, same command):** the browser's tax maths matches the server's (rates, discount spread,
  service charge, packaging, prices with tax, round-off); items with options are kept, priced and sent correctly.
- **Installed app (4 tests, same command):** which app each page belongs to, and the service worker: what opens offline, that private data is never kept, and that prices are always the newest when online.

The React screens themselves have no automated tests yet; they are checked by building them and using them in the browser.
Customer page text lives in `frontend/src/i18n.js`; add a phrase there in all five languages before using it.
Phonetic typing in the menu Translate window runs in the browser (`frontend/src/translit.js`, word list in
`frontend/src/dishwords.js`); nothing is sent to an outside service.

## Production settings

| Part | Setting |
|---|---|
| Backend | `SPRING_PROFILES_ACTIVE=prod`, `DATABASE_URL`, `DATABASE_USER`, `DATABASE_PASSWORD` (required: there are no defaults), `JWT_SECRET` (32+ chars), `INTERNAL_KEY` |
| Encryption | `APP_ENCRYPTION_KEY`: 64 hex characters (32 bytes). Encrypts each business's Razorpay secrets. Back it up; if lost, businesses must reconnect Razorpay |
| Links in emails | `PUBLIC_URL`, e.g. `https://courthub.example.com` |
| Customer payments | `PAYMENT_PROVIDER=none` in production. Each business connects its own Razorpay keys on its Payments tab; its webhook URL is shown there |
| SMS / WhatsApp | `NOTIFY_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM`, `TWILIO_WHATSAPP_FROM`, optional `TWILIO_WHATSAPP_READY_CONTENT_SID` (approved WhatsApp template: 1 = business, 2 = order number, 3 = stalls) |
| Email | `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` (on a domain verified in Resend) |
| Plan billing | `BILLING_PROVIDER=razorpay`, `BILLING_RAZORPAY_KEY_ID`, `BILLING_RAZORPAY_KEY_SECRET`, `BILLING_RAZORPAY_WEBHOOK_SECRET` (the platform's own Razorpay account, Subscriptions enabled; webhook URL `/api/webhooks/billing`, subscription.* events), `BILLING_GRACE_DAYS` (default 3), `TRIAL_DAYS` (default 14) |
| Gateway | `NODE_ENV=production`, `INTERNAL_KEY` (same value), `BACKEND_URL`, `PORT`, `TRUST_PROXY` (`1` behind a hosting platform's proxy; without it all visitors share one rate limit) |

Email, SMS/WhatsApp and plan billing are each off until their keys are set: the backend starts without them and logs
"Not set up yet" with what is missing. Customers are only offered alerts that can really be sent.

## Library security

The "Library security" check (`.github/workflows/security.yml`) runs on every change and, on `main`, every morning. It
fails when a library in use has a known high or critical security hole. To run it here:

```
cd backend && ./mvnw -q dependency:list -DoutputFile=target/libs.txt && cd ..
node .github/scripts/check-libraries.mjs backend/target/libs.txt bff/package-lock.json frontend/package-lock.json
```

Holes with no fix that do not affect CourtHub are listed in the script with the reason and a date; after it the check fails
again. Dependabot opens the update pull requests.

### Docker images

| Service | Build | Public? |
|---|---|---|
| Gateway and website | `docker build -f bff/Dockerfile -t courthub-web .` (from the repository root) | Yes |
| Backend | `docker build -t courthub-backend backend` | No: only the gateway may reach it |

On a hosting platform, set the gateway service's root folder to the repository root and its Dockerfile to `bff/Dockerfile`
(with `bff` as the root folder the website is missing), and the backend service's root folder to `backend`. Both need the same
`INTERNAL_KEY`; the gateway's `BACKEND_URL` is the backend's private address, port 8080. Run one backend only.

## Development stand-ins

With the `mock` providers nothing leaves your machine:
- **Payments:** card/UPI open a "Test payment" window instead of Razorpay.
- **SMS/WhatsApp:** messages are written to the backend log (`[messaging:mock]`).
- **Email:** emails are written to the backend log, and the platform admin's **Emails** list shows their text, so reset, invitation and confirmation links can be opened from there.
- **Plan billing:** "Subscribe" opens an "Authorise (test)" window; nothing is charged.

In the `prod` profile all four default to `none` (off) unless set.

## Before going live

1. **Platform owner** — set `SEED_DEMO=false` (the server refuses demo data on a non-local `PUBLIC_URL`), set
   `PLATFORM_ADMIN_EMAIL`, start once, and set your password and two-factor from the emailed link. Invite a second
   owner so you can always let each other back in. Keep the break-glass command (`--break-glass=email`) in your runbook.
2. **Secrets** — set `JWT_SECRET`, `APP_ENCRYPTION_KEY` (back it up: without it stored Razorpay keys and
   authenticator secrets cannot be read) and the internal key shared by the gateway and the backend.
3. **Payments and billing** — each business connects Razorpay (test keys first) and adds the webhook. In your own
   Razorpay account set the `BILLING_RAZORPAY_*` keys and the billing webhook. Try everything with test keys first.
4. **Email** — a Resend account with a verified sending domain (SPF/DKIM), `RESEND_API_KEY`, `EMAIL_FROM`, and
   `PUBLIC_URL` set to the final HTTPS address (passkeys are tied to it).
5. **Alerts** — Twilio credentials, an approved WhatsApp template, and SMS templates registered on DLT (India).
6. **Custom domains** — automatic HTTPS certificates for businesses' own addresses (e.g. Caddy on-demand TLS or
   Cloudflare for SaaS).
7. **Installing the app** — phones only offer it over HTTPS (or on localhost). The service worker is part of `npm run build`; it does not run under the Vite dev server.
8. **Operations** — HTTPS, PostgreSQL backups, logging and monitoring.
