# AucBill

A standalone React and Express invoicing workspace with a MongoDB ledger. Run one Node server for the UI, API, client portal and background jobs. The ZIP includes the built interface under `dist` and the editable source. Each company starts empty. No seed command or default password is required.

## What is new in this release

- **AI assistant** (Tools → Assistant): ask plain-language questions about receivables, get a dashboard briefing, and see a client risk ranking. Works with Anthropic, OpenAI or a local Ollama model, and falls back to rule-based answers without a provider.
- **Insights and forecasts** on the dashboard: overdue and due-soon amounts, high-risk clients, unopened invoices, stale drafts, unanswered estimates and expected payment dates.
- **Collections automation** (Settings → Automation): escalating firm and final reminders, estimate follow-ups, thank-you receipts, tone control and per-invoice pause.
- **Reminders with tone** on each invoice, AI-written or templated, editable before sending, plus one-click reminders for every overdue invoice.
- **Draft from a sentence** on New invoice, and "From history" to reuse a client's usual items.
- **Bank statement matching** on Payments: paste statement rows, review proposed matches, record in one step.
- **Receivables aging** in Reports, **payment behaviour** on client pages, a **risk column** on Clients, and **CSV client import**.
- **Time and expense tracking** (Billing → Work): a running timer, logged hours and costs with markup, categories and projects, "ready to bill" per client, and an **Unbilled work** button in the invoice editor that turns entries into lines and marks them billed. Voiding the invoice releases them.
- **Client statements by email** from the client page, and **monthly statements** to every client with a balance from Settings → Automation.
- **Dark mode** (toggle in the header, follows the system by default), a **command palette** (Ctrl/⌘ K or `/`) that runs actions as well as search, **keyboard shortcuts** (`?` lists them), a **timeline** on every document showing issues, sends, reminders, opens and queue status, and a one-click **JSON backup** of the whole workspace in Settings → Account.

See [AI.md](AI.md) for configuration, what data is sent to a provider, and the rule-based fallbacks. No database migration is required.

## Updating an existing installation

This release refreshes the browser interface and adds connector tests. The billing API and database schema are unchanged. Back up your deployment, extract to a new directory, and copy your existing private `.env` into that directory **before** installing dependencies. Keep the same APP_KEY and database. The built UI is in `dist`. For a UI-only update of the previous release, serve this new `dist` in place of the original and refresh the browser. No database import, reseeding or connector reinstallation is needed.

## Navigation

- On a phone, use Home, Invoices, Clients and Payments in the bottom bar. Tap More for estimates, services, templates, reports, activity or settings.
- In the editor, switch between Edit and Preview on smaller screens. Open Notes, files & more for custom fields, attachments and repeat schedules. On issued documents, More actions contains printing, the client view, WhatsApp sharing and owner controls.
- On desktop, open search with Ctrl+K or Command+K. Use Escape to close a sheet.
- Use the dashboard currency picker to switch currencies. The chart groups invoicing and net collections by month. The totals above it cover all recorded dates. The period selector changes the chart only.

## Start on Windows

Install Node.js 24 LTS. Choose either Docker Desktop for a local database or an existing MongoDB Atlas database. Extract the whole ZIP first.

**Local with Docker Desktop**  
Start Docker Desktop. Open `Start-Windows.cmd` and choose Y to start a new local MongoDB replica set on port 27017. Wait for the ready message. Visit [http://localhost:5010](http://localhost:5010) exactly. The first install needs internet access. The local database volume persists after a restart.

**Atlas or an existing replica set**  
In the extracted AucBill folder, run the following in PowerShell or a terminal.

```sh
npm ci
node setup.js
```

Open `.env` and put your database connection string in MONGO_URI. Include a database name. Use the driver URI from your own cluster and URL-encode credentials. Example format only:

```dotenv
MONGO_URI=mongodb+srv://USER:PASSWORD@YOUR_CLUSTER/aucbill?retryWrites=true&w=majority
```

Allow the server IP on Atlas, create a database user with access to this database, then run:

```sh
npm start
```

**Local from a terminal**  
With Node and Docker running, use these commands instead.

```sh
npm ci
node setup.js
docker compose up -d --wait
npm start
```

Compose starts only MongoDB, bound to local loopback. Stop the app with Ctrl+C. Stop the local database with `docker compose stop`. Never remove its volume unless you intentionally want to erase that data. Use an isolated test environment when first trying the application.

**Why a replica set**  
Invoice counters, allocations, payment records and balances commit in MongoDB transactions. A plain standalone mongod will fail the startup check. Use Atlas or the included single-node replica set. A single node provides no redundancy and is intended for local development.

## First invoice

1. Select **Create a new workspace**. Enter your company, currency, email and password. The browser supplies the initial time zone.
2. In **Settings → Company**, confirm your legal business name, address, tax ID, payment instructions, invoice prefix, terms, time zone and default currency.
3. In **Templates**, open a preset. Upload a letterhead PDF, JPEG or PNG. Use a page with the intended aspect ratio. Adjust top, bottom and side margins, drag the logo or guides, then save. Set it as default. Review a long test PDF before sending a real invoice. The background is scaled to fill each page. Page two of an uploaded PDF can be a continuation design. Logo and signature must be PNG or JPEG. Individual uploads are limited to 4 MB.
4. Create a client or use **New client** in the editor. Save standard services and their tax rates in **Services**. Tax presets supply labels. Set the applicable rates yourself.
5. Open **New invoice**, select the client, add items and review the preview. Save a draft to keep editing, or issue the invoice. Issuing does not automatically send it. Use Send, WhatsApp, Copy link, Print or PDF. A QR code on an issued PDF opens its client page. A localhost link is only usable on your own machine.
6. To record an advance, issue the invoice and record the amount received as a partial payment. For a single payment covering multiple invoices, use **Payments → Record payment** and distribute it across open invoices for one client and currency. Record a reference for each entry. One fee is assigned to the first allocation. Select **Reconcile** to enter a payout reference, date and fee.
7. The client page shows transactions and an account statement per currency. To see a different currency, use the currency picker. Select a receipt number to open its PDF. Client history on a shared link requires a code delivered to the current billing email.
8. Estimates can be accepted or declined online. Acceptance creates one invoice draft for review. A correction request appears on the original document. To replace an unpaid issued document, void and duplicate it. Use credits for adjustments after payment. Refund transfers must be completed with the processor or bank first, then recorded against the original receipt. Recording a refund reopens the corresponding balance. A credit reduces what the client owes.
9. **Reports** provides currency and date filters, CSV, XLSX and print-to-PDF. Invoice reports use current balances of documents issued in the selected range. The transactions report uses payment dates. Currencies are never summed together.
10. **Settings → Team** accepts an existing user's email and their account ID from Settings → Account. Viewers can read and export workspace data, including secure links. Editors can create and send documents, maintain clients and record payments. Owners also manage access, credentials, voids, refunds, settlements and credits.

## Configuration

The first `npm ci` or `node setup.js` generates a unique 32-byte APP_KEY if there is no .env. Back up the key with your database using separate secure storage. It protects Razorpay credentials and signs links. Losing or changing it breaks existing links and encrypted credentials. Do not commit .env. Restart after editing it.

- APP_URL must be the exact public origin, including port where applicable. Use HTTPS outside localhost. PORT defaults to 5010. Node serves the frontend and API from the same origin. Set TRUST_PROXY to the exact trusted reverse proxy hop count only when the deployment needs it.
- ALLOW_SIGNUP=true opens registration. For private use, create the intended accounts locally or behind access controls, then set it to false before public exposure. A completely empty database permits the first signup. Existing accounts can create additional workspaces. Use an access-controlled ingress if public signup is inappropriate.
- SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and MAIL_FROM enable email including Brevo SMTP. Use a verified sender. Port 465 uses implicit TLS. Test password recovery and OTP delivery before onboarding clients. A code lasts 10 minutes with five attempts and a 60-second resend interval. Client history sessions last 15 minutes.
- The manual WhatsApp share button opens a compose screen. Automated WhatsApp delivery needs WA_TOKEN, WA_PHONE_ID, WA_VERSION, WA_TEMPLATE and WA_LANG. Use a supported Graph API version and an approved template with three text body variables in order, document title, amount and link. Enter a full country-code number and record consent before use.
- The job queue runs every 15 seconds. Check Activity for provider acceptance or failures. Queued messages are retried up to three times. Email reminders, if enabled, run 3 days before, on the due date and 3 and 7 days after. The scheduler checks every 5 minutes while the service runs. Recurrence creates new drafts unless automatic issue/email is selected with SMTP and a recipient. Stop recurrence on the source document. Do not let a deployment sleep if you need scheduled runs.
- AI_PROVIDER, AI_API_KEY, AI_MODEL and AI_BASE_URL enable the assistant. See [AI.md](AI.md). Automation rules in Settings → Automation run inside the same 5-minute scheduler and only send email.
- See [PAYMENTS.md](PAYMENTS.md) for Stripe, Razorpay and optional SaaS plans. See [integrations/README.md](integrations/README.md) for AucWin and Oment/Corecase. No provider account or existing application is changed by starting the standalone server.

## Development and verification

```sh
npm run build
npm start
npm test
```

Run the build after changes to `src`, `index.html`, `public` or `shared.js`. The server does not need a separate Vite process. Run the full integration suite with a disposable local replica set and an explicit database named aucbill_test. The suite writes synthetic test records there. Never point it at a company database.

```powershell
$env:TEST_MONGO_URI="mongodb://127.0.0.1:27017/aucbill_test?replicaSet=rs0"
npm test
```

Bash users can run `TEST_MONGO_URI="mongodb://127.0.0.1:27017/aucbill_test?replicaSet=rs0" npm test`. Without TEST_MONGO_URI only the calculation, parser, matching, metrics and message-template tests run. The integration suite uses local signed test events and mocked email delivery. It does not call payment providers.

## Deployment and scope

- On a Node host use Node 24, install with `npm ci`, build with `npm run build` and start with `npm start`. Alternatively the Dockerfile packages the existing dist for use with an external MongoDB replica set. Supply the environment as runtime secrets. Check GET /health. Keep one always-on process initially. The included compose file is for local MongoDB only.
- Configure backups and restore drills, TLS, provider sandbox checks and monitoring before live payments. Protect links as confidential bearer credentials. Use Replace link to revoke a shared URL and regenerate its PDF. Public invoice access includes attachments. Do not attach sensitive case documents. Use a malware scanning and retention policy for public uploads.
- Designed for small teams. The current state endpoint loads all company documents and transactions into the authenticated browser. Use server-side pagination before large deployments. Activity shows the latest 150 entries per category. Database records persist beyond that display limit. There is no automatic backup service.
- The guided designer offers presets, draggable logo and margins, adjustable positioning, branding, signature images and custom fields. It is not a full free-form canvas. PDFs target Latin text. Test language coverage, long item names and branded layouts. Unsupported characters may be replaced. Signature images are visual marks only.
- Amounts use integer minor units for supported two-decimal currencies. Per-line subtotals, percentage discounts and each additive tax round half-up. Prices exclude tax. There is no currency conversion, automated tax determination, statutory e-invoice filing, certified digital signing or accounting general ledger. Review the document fields and tax rules for your jurisdiction.
- Basic security controls are included. A public SaaS launch still needs independent security, compliance, data-retention and load reviews. Windows and Compose launch paths are supplied for convenience. The included test run used Linux, Node 24 and a real local MongoDB 7 replica set.
