# CourtHub — SaaS for food courts and fast-food restaurants

A multi-tenant web app. Two kinds of business (tenants) subscribe to one platform:

- **Food courts** — customers order from any stall in one cart and pay once; each stall gets its own kitchen screen.
- **Standalone fast-food restaurants** — the same engine with "kitchen stations" (e.g. Grill, Drinks) instead
  of stalls, sold **white-label**: the owner's logo, colours and their own web address, with no CourtHub branding.

A TV shows pickup numbers; the business owner manages menus, staff, payments and sales; the platform owner
manages subscriptions.

## Run it

Requires Node.js 22.13 or newer (uses the built-in `node:sqlite`, so there is no native build step).

```
npm install
npm run dev        # http://localhost:3000, restarts on code changes
npm test           # API tests against an in-memory database
npm run seed       # wipe the database and recreate demo data
```

On start, any missing demo business is added: two food courts and one white-label restaurant, with past orders.

### Demo sign-ins (password for all: `demo1234`, set in `server/seed.js`)

| Role | Email | Lands on |
|---|---|---|
| Platform admin (you, the SaaS owner) | platform@courthub.test | Tenants, plans, revenue |
| Food court admin — Metro Mall (Pro plan) | admin@metromall.test | Dashboard, stalls, menu, orders, staff, settings |
| Stall staff — Burger Barn | burgerbarn@metromall.test | Burger Barn kitchen screen only |
| Food court admin — Tech Park (Basic plan) | admin@techpark.test | Same as above, for Tech Park |
| Restaurant owner — Sindu's (Solo Restaurant plan, white-label) | owner@sindus.test | Same, with "Kitchen stations" and Branding |

Customers need no account: open `/#/c/metro-mall`. The pickup board is `/#/board/metro-mall`.

**White-label demo:** open <http://sindus.localhost:3000>. Browsers send any `*.localhost` address to this
computer, so this shows exactly what Sindu's customers would see on their own domain: only the Sindu's
brand, the ordering page as the home page, and `/#/login` for Sindu's staff only.

## Screens

| URL | Who | What |
|---|---|---|
| `/#/c/<court>` | Customers (QR code / kiosk) | Browse all stalls, one cart, pay, live order tracking |
| `/#/board/<court>` | TV at the pickup counter | "Preparing" and "Ready" order numbers, live |
| `/#/staff` (stall staff) | Each stall | Kitchen tickets New → Preparing → Ready → Handed over, sound on new orders, open/close stall |
| `/#/staff/*` (court admin) | Food court owner | Sales dashboard (per stall, per day, top items), kitchen, stalls, menu & sold-out, orders & cash/refunds, staff accounts, settings, customer & board links |
| `/#/staff` (platform admin) | SaaS owner | Monthly recurring revenue, onboard food courts with their admin, change plans, suspend/reactivate |

## Architecture

```
public/            Browser app (plain ES modules, no build step)
  js/app.js        Router, sign-in, shared event handling
  js/customer.js   Customer ordering + pickup board
  js/staff.js      Kitchen, food court admin, platform admin
server/
  index.js         Starts the server
  app.js           Express app: security headers, CSRF guard, routes, error handling
  db.js            SQLite schema + migrations
  auth.js          Password hashing (scrypt), JWT session cookie, role checks, login rate limit
  orders.js        Order placement (server-side pricing, tax, one ticket per stall), status rules
  events.js        Live updates (Server-Sent Events)
  checkout.js      Payment flow: start, confirm, webhook, expiry, refunds
  payments.js      Razorpay gateway + development simulator
  secrets.js       Encryption for stored payment keys
  notifications.js SMS/WhatsApp queue with retries (messaging.js: Twilio + test mode)
  routes/          public · auth · kitchen · admin · platform · webhooks
test/              End-to-end API tests: orders, alerts, payments, branding
```

**Multi-tenancy.** Every tenant-owned row has `tenant_id`, and every staff query is scoped to the signed-in
user's tenant. Stall staff are further limited to their own stall. Tests check that one food court's
admin cannot read or change another's data.

**Orders.** The server prices every order from the database (client prices are ignored), adds tax, and
splits it into one ticket per stall. The order is "ready" only when every stall's ticket is ready.
Money is stored in integer minor units (paise/cents).

**Plans** (placeholder prices, set in the `plans` table). Solo Restaurant (₹2,999/mo, 3 kitchen stations,
white-label, alerts), Basic (₹3,999/mo, 4 stalls), Pro (₹9,999/mo, 12 stalls, alerts), Enterprise
(₹27,999/mo, unlimited, alerts, white-label). Limits are enforced
when adding stalls and when downgrading.

**Online payments (Razorpay).** Each business connects **its own** Razorpay account in the admin
**Payments** tab, so customer money settles straight to the business; the platform never holds it. Card/UPI
orders wait as "payment pending" and reach the kitchens only once paid. The server creates a Razorpay order
for the exact amount, the browser opens Razorpay Checkout, and the server checks Razorpay's signature before
accepting the payment. A webhook (`/api/webhooks/razorpay/<web-address>`, events `payment.captured` and
`order.paid`) confirms payments even if the customer closes the page; it checks the signature and the
amount, and handles duplicates. Unpaid orders expire after 30 minutes (late payments are still honoured).
Refunds go back through Razorpay. Key secrets are stored encrypted (AES-256-GCM). Cash at the counter
always works. Until a business connects Razorpay: in development, card/UPI use a simulated payment
window; in production, that business takes cash only.

**Self-service sign-up.** Owners start at `/#/signup` (or the "Start free" buttons on the home page):
choose restaurant or food court, name the business (the web address fills in and is checked live), pick a
plan, and create their account. They land signed in on a 14-day free trial with a **setup checklist** on
the dashboard (kitchen stations, menu, logo and colour, Razorpay, staff, a test order), which ticks itself off
from their data. Sign-up is limited to 5 per hour per IP address, has a hidden spam-trap field, blocks
reserved web addresses (admin, api, login, ...), and is not available on a business's own branded address.
The platform admin sees self sign-ups and trial end dates; businesses on trial are not counted in revenue.

**Subscription billing (Razorpay Subscriptions).** Businesses pay their plan fee to the platform's **own**
Razorpay account (separate from each business's account for customer orders). On the **Billing** tab an owner
picks a plan and sets up UPI AutoPay or a card mandate in Razorpay Checkout; if they are still on their free
trial, the first charge is on the day the trial ends. Razorpay then charges monthly and reports through the
webhook `/api/webhooks/billing` (events: `subscription.authenticated`, `.activated`, `.charged`, `.pending`,
`.halted`, `.cancelled`, `.completed`). The server checks every signature, records each payment once in the
owner's payment history, and keeps the status up to date. Owners can change plan (applied in Razorpay at once,
kitchen-station/stall limits checked) or cancel (no more charges; ordering stays on until the paid period ends).

What happens when money stops: a trial that ends without a subscription, or a subscription whose payments
Razorpay gives up on ("halted"), gets a **3-day grace period** with a warning on every admin screen; after that
the business's online ordering **pauses** (customers see the menu and "please order at the counter"). Owners
can still sign in, manage everything and subscribe, which turns ordering straight back on. A failed payment
that Razorpay is still retrying only shows a warning. Businesses the platform bills by hand ("Bill directly"
in the platform admin, and all businesses created by the platform admin) are never paused. The platform admin
sees paying businesses, revenue from paying businesses only, payment problems and paused businesses, and can
extend a trial by 14 days.

**Email.** Sent through [Resend](https://resend.com) (`server/email.js`; other services only need a `send()`
function). Every email is saved first and sent in the background with 3 retries, and each event emails at most
once. Emails sent:

- **Accounts:** welcome + confirm-your-email after sign-up; "set your password" invitations for owners added by
  the platform admin and for staff added by an owner (no more sharing temporary passwords); password reset
  (`/#/forgot`, link valid 1 hour, single use); "your password was changed" security notice.
- **Billing:** subscription confirmed, payment receipt, payment failed, subscription stopped, subscription cancelled.
- **Reminders** (checked hourly): trial ends in 3 days, trial has ended, online ordering paused.

Security: one-time links are stored only as SHA-256 hashes; "forgot password" gives the same answer whether or
not an account exists; changing or resetting a password signs the user out on every other device. Owners see a
banner until they confirm their email, and can resend the link or change their password on the **Account** page.
The platform admin has a "Recent emails" log; in development (`EMAIL_PROVIDER=mock`) it also shows each email's
text with clickable links, so you can follow reset and invitation links without a real inbox.

**Branding and white-label.** Every business can set a logo, brand colour and tagline (admin **Branding**
tab); they appear on its ordering page, pickup board, kitchen and admin screens, browser tab title and icon.
On the Solo Restaurant and Enterprise plans, "Powered by CourtHub" disappears and the business can use its
own web address (e.g. `order.sindus.com`): the owner adds a CNAME record pointing to the platform, and
requests on that address show only that business. On a branded address only that business's staff can
sign in, and other businesses' pages and orders are hidden.

**SMS & WhatsApp alerts** (Pro and Enterprise plans). At checkout the customer picks WhatsApp, SMS or
no alert and enters a mobile number (local numbers get the food court's country code, default +91). When
the last stall marks its part ready, the customer gets one message with the order number and the stalls
to collect from. Food court admins can also send a confirmation when the order is placed, switch each
channel off, and see a message log with a Retry button on the "SMS & WhatsApp" tab. Messages are saved
first and sent in the background (`server/notifications.js`), so a slow provider never holds up the
kitchen; failures retry 3 times with backoff, and a customer never gets the same alert twice. The platform
admin sees messages sent per food court, for usage billing.

To send real messages, set `NOTIFY_PROVIDER=twilio` and the `TWILIO_*` values (see `.env.example`).
For WhatsApp outside the Twilio sandbox, Meta requires an approved message template for business-started
messages: create one with variables {{1}} food court, {{2}} order number, {{3}} stalls, and set
`TWILIO_WHATSAPP_READY_CONTENT_SID`. Other providers (MSG91, Gupshup, Meta's WhatsApp Cloud API) only need
a `send()` function in `server/messaging.js`. For SMS in India, sender IDs and templates must also be
registered on DLT through your provider.

**Security.** HttpOnly SameSite session cookie; state-changing requests must be JSON (blocks cross-site
form posts); scrypt password hashes; login rate limit; suspension and deactivation take effect on the next
request; customer order tracking uses a secret token; public live events carry order numbers only, no names.

## Configuration (`.env`, see `.env.example`)

| Variable | Default | |
|---|---|---|
| `PORT` | 3000 | |
| `DB_PATH` | `data/courthub.db` | |
| `JWT_SECRET` | insecure dev value | **Required** when `NODE_ENV=production` |
| `NODE_ENV` | | `production` also makes the cookie HTTPS-only |
| `SEED_DEMO` | `true` | Set `false` in production |
| `PAYMENT_PROVIDER` | `mock` (dev), `none` (production) | For businesses without Razorpay: `mock` simulates card/UPI; `none` = cash only. `mock` is refused in production |
| `APP_ENCRYPTION_KEY` | derived from `JWT_SECRET` in dev | **Required** in production: 32 bytes (64 hex characters). Encrypts stored Razorpay secrets |
| `AWAITING_PAYMENT_MINUTES` | 30 | When an unpaid card/UPI order expires |
| `TRIAL_DAYS` | 14 | Free trial length for self-service sign-ups |
| `SIGNUP_ENABLED` | `true` | Set `false` to close self-service sign-up |
| `BILLING_PROVIDER` | `mock` (dev); in production `razorpay` if keys are set, else `none` | `none` = nothing charged or paused. `mock` is refused in production |
| `BILLING_RAZORPAY_KEY_ID`, `BILLING_RAZORPAY_KEY_SECRET` | | The **platform's** Razorpay keys for plan fees |
| `BILLING_RAZORPAY_WEBHOOK_SECRET` | | Secret for the `/api/webhooks/billing` webhook |
| `BILLING_GRACE_DAYS` | 3 | Days after a trial ends / payments stop before online ordering pauses |
| `PUBLIC_URL` | `http://localhost:3000` | This site's address, used in email links. **Set it in production** |
| `EMAIL_PROVIDER` | `mock` (dev); in production `resend` if `RESEND_API_KEY` is set, else `none` | `mock` writes emails to the log and is refused in production; `none` records emails as not sent |
| `RESEND_API_KEY` | | From your Resend account |
| `EMAIL_FROM` | `CourtHub <no-reply@courthub.test>` | Sender; its domain must be verified in Resend |
| `NOTIFY_PROVIDER` | `mock` | `mock` prints messages to the server log; `twilio` sends real ones |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | | Required for `twilio` |
| `TWILIO_SMS_FROM`, `TWILIO_WHATSAPP_FROM` | | Sender numbers (at least one) |
| `TWILIO_WHATSAPP_READY_CONTENT_SID` | | Approved WhatsApp template for "order ready" |

## Before going live

1. **Payments** — each business connects Razorpay (test keys first, then live) and adds the webhook. Turn on automatic capture in Razorpay. Back up `APP_ENCRYPTION_KEY`: without it, stored keys cannot be read.
2. **Billing** — in your Razorpay account, enable Subscriptions and UPI AutoPay, set the `BILLING_RAZORPAY_*` keys, and add the webhook `https://<your-domain>/api/webhooks/billing` with the subscription events above. Try it with test keys first. Add GST invoices / tax details if you need them (Razorpay can send its own invoices).
3. **Email & sign-up** — create a Resend account, verify your sending domain (SPF/DKIM records), set `RESEND_API_KEY`, `EMAIL_FROM` and `PUBLIC_URL`. Add Terms / Privacy pages to link from the sign-up form.
4. **Database** — SQLite suits one server. For several servers, move to PostgreSQL and send live events through Redis.
5. **Alerts** — add Twilio credentials, get the WhatsApp template approved, and register SMS templates on DLT (India). Consider deleting phone numbers after a set period.
6. **Custom domains** — HTTPS certificates for businesses' own addresses, issued automatically (e.g. Caddy on-demand TLS, or Cloudflare for SaaS).
7. **Operations** — HTTPS, backups, logging and monitoring; a remove demo accounts (`SEED_DEMO=false`).
8. **Extras** — printable QR codes, stall commission and payouts, order number reset per day, receipts.
